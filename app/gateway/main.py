import json
import os
import re
import secrets
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional
from urllib.parse import quote, urlparse

from fastapi import Body, Cookie, FastAPI, File, Form, HTTPException, Path as ApiPath, Query, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
import httpx
from pydantic import BaseModel, Field, field_validator
from starlette.requests import Request

try:
    from prometheus_client import CONTENT_TYPE_LATEST, Counter, Gauge, Histogram, generate_latest
    HAS_PROMETHEUS = True
except ImportError:
    HAS_PROMETHEUS = False


def _resolve_root_dir() -> Path:
    env_root = os.getenv("DEPLOYMIND_ROOT")
    if env_root:
        return Path(env_root).resolve()
    here = Path(__file__).resolve().parent
    if (here / "deploymind_core").is_dir():
        return here
    repo_root = here.parents[1]
    if (repo_root / "deploymind_core").is_dir():
        return repo_root
    return here


ROOT_DIR = _resolve_root_dir()
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from deploymind_core.auth import (
    OPERATOR_SESSION_COOKIE,
    OperatorSessionStore,
    is_secure_cookie_request,
    require_deployment_operator,
    resolve_principal,
    token_auth_configured,
    verify_api_token,
)
from deploymind_core.canary import CanaryController, CanaryRolloutConfig, CanaryState
from deploymind_core.change_analyzer import ChangeAnalyzer
from deploymind_core.dependency_analyzer import DependencyAnalyzer
from deploymind_core.github_client import (
    GITHUB_SESSION_COOKIE,
    GitHubClient,
    GitHubIntegrationError,
    GitHubSessionStore,
)
from deploymind_core.pipeline.orchestrator import DeployMindPipeline
from deploymind_core.project_analyzer import (
    ArchiveValidationError,
    MAX_COMPRESSED_BYTES,
    ProjectStaticAnalyzer,
    analyze_external_project,
    read_project_file_list,
    safe_extract_archive,
)
from validation.health_checks.checker import HealthChecker

app = FastAPI(
    title="API Gateway",
    description="FastAPI API Gateway, DeployMind Analysis Engine & Canary Traffic Controller",
)

raw_origins = os.getenv(
    "CORS_ORIGINS",
    "http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173",
)
cors_origins = [o.strip() for o in raw_origins.split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials="*" not in cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)

if HAS_PROMETHEUS:
    REQUEST_COUNT = Counter(
        "http_requests_total",
        "Total HTTP requests",
        ["method", "endpoint", "status"],
    )

    REQUEST_LATENCY = Histogram(
        "http_request_duration_seconds",
        "HTTP request duration in seconds",
        ["method", "endpoint"],
    )

    CANARY_ROUTED_REQUESTS = Counter(
        "deploymind_canary_routed_requests_total",
        "Requests routed between stable and canary upstreams",
        ["track", "status"],
    )

    CANARY_WEIGHT_GAUGE = Gauge(
        "deploymind_canary_weight_percent",
        "Current traffic weight percentage routed to canary version",
    )

    CANARY_ROLLBACKS_TOTAL = Counter(
        "deploymind_canary_rollbacks_total",
        "Total automatic or manual canary rollbacks triggered",
    )

    @app.middleware("http")
    async def metrics_middleware(request: Request, call_next):
        if request.url.path.rstrip("/") == "/metrics":
            return await call_next(request)

        start_time = time.perf_counter()
        response = await call_next(request)

        endpoint = request.scope.get("route")
        endpoint = endpoint.path if endpoint else request.url.path

        REQUEST_COUNT.labels(
            request.method, endpoint, str(response.status_code)
        ).inc()

        REQUEST_LATENCY.labels(
            request.method, endpoint
        ).observe(time.perf_counter() - start_time)

        return response

    @app.get("/metrics", include_in_schema=False)
    def prometheus_metrics():
        return Response(content=generate_latest(), media_type=CONTENT_TYPE_LATEST)
else:
    _FALLBACK_REQ_COUNTS: Dict[tuple, int] = {}
    _FALLBACK_LOCK = threading.Lock()

    @app.middleware("http")
    async def fallback_metrics_middleware(request: Request, call_next):
        if request.url.path.rstrip("/") == "/metrics":
            return await call_next(request)
        response = await call_next(request)
        endpoint = request.scope.get("route")
        endpoint_path = endpoint.path if endpoint else request.url.path
        key = (request.method, endpoint_path, str(response.status_code))
        with _FALLBACK_LOCK:
            _FALLBACK_REQ_COUNTS[key] = _FALLBACK_REQ_COUNTS.get(key, 0) + 1
        return response

    @app.get("/metrics", include_in_schema=False)
    def fallback_prometheus_metrics():
        lines = [
            "# HELP http_requests_total Total HTTP requests",
            "# TYPE http_requests_total counter",
        ]
        with _FALLBACK_LOCK:
            items = list(_FALLBACK_REQ_COUNTS.items())
        for (method, endpoint, status), count in items:
            lines.append(
                f'http_requests_total{{method="{method}",endpoint="{endpoint}",status="{status}"}} {count}'
            )
        return Response(
            content="\n".join(lines) + "\n",
            media_type="text/plain; version=0.0.4; charset=utf-8",
        )

TASK_SERVICE_URL = os.getenv("TASK_SERVICE_URL", "http://task_service:8001").rstrip("/")
CANARY_TASK_SERVICE_URL = os.getenv("CANARY_TASK_SERVICE_URL", "").strip().rstrip("/") or None
GATEWAY_SELF_URL = os.getenv("GATEWAY_URL", "http://127.0.0.1:8000").rstrip("/")
CANARY_HISTORY_PATH = os.getenv("CANARY_HISTORY_PATH", "/tmp/deploymind_canary_history.json")

canary_controller = CanaryController(
    stable_url=TASK_SERVICE_URL,
    canary_url=CANARY_TASK_SERVICE_URL,
    history_path=CANARY_HISTORY_PATH,
)

github_session_store = GitHubSessionStore()
operator_session_store = OperatorSessionStore()

_SAFE_TASK_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_SAFE_GH_SLUG_RE = re.compile(r"^[A-Za-z0-9_.\-]{1,100}$")
_analysis_verdicts: Dict[str, Dict[str, Any]] = {}
_analysis_verdicts_lock = threading.Lock()


def _record_analysis_verdict(report: Dict[str, Any]) -> str:
    aid = str(uuid.uuid4())[:12]
    report["analysis_id"] = aid
    entry = {
        "final_decision": report.get("final_decision"),
        "risk_score": report.get("risk_score"),
        "risk_level": report.get("risk_level"),
        "reason": report.get("reason", ""),
        "analysis_scope": report.get("analysis_scope"),
        "created_at": time.time(),
    }
    with _analysis_verdicts_lock:
        if len(_analysis_verdicts) >= 200:
            oldest = min(_analysis_verdicts.keys(), key=lambda k: _analysis_verdicts[k]["created_at"])
            _analysis_verdicts.pop(oldest, None)
        _analysis_verdicts[aid] = entry
    return aid


def _validated_frontend_url() -> str:
    raw = os.getenv("FRONTEND_URL", "http://localhost:5173").strip().rstrip("/")
    parsed = urlparse(raw)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return "http://localhost:5173"
    return raw


def _get_github_client() -> GitHubClient:
    return GitHubClient()


def _resolve_session_token(deploymind_gh_sid: Optional[str]) -> Optional[str]:
    sess = github_session_store.get_session(deploymind_gh_sid)
    return sess.access_token if sess else None


class OperatorLoginRequest(BaseModel):
    token: str = Field(..., min_length=1, max_length=256)


class GitHubTokenConnectRequest(BaseModel):
    token: str = Field(..., min_length=8, max_length=256, description="Scoped GitHub Personal Access Token (stored backend-only)")

    @field_validator("token")
    @classmethod
    def _validate_token(cls, v: str) -> str:
        cleaned = v.strip()
        if len(cleaned) < 8 or any(ch.isspace() for ch in cleaned):
            raise ValueError("GitHub token must be at least 8 characters with no whitespace.")
        return cleaned


class GitHubAnalyzeRequest(BaseModel):
    owner: str = Field(..., min_length=1, max_length=100)
    repo: str = Field(..., min_length=1, max_length=100)
    pr_number: Optional[int] = Field(default=None, ge=1, le=10_000_000)
    base_branch: Optional[str] = Field(default=None, min_length=1, max_length=200)
    head_branch: Optional[str] = Field(default=None, min_length=1, max_length=200)

    @field_validator("owner", "repo")
    @classmethod
    def _validate_slug(cls, v: str) -> str:
        cleaned = v.strip()
        if not _SAFE_GH_SLUG_RE.match(cleaned):
            raise ValueError("Invalid GitHub owner or repository name.")
        return cleaned


def _sync_canary_prom_metrics(prev_state: Optional[CanaryState] = None) -> None:
    if not HAS_PROMETHEUS:
        return
    CANARY_WEIGHT_GAUGE.set(canary_controller.canary_weight)
    if prev_state == CanaryState.IN_PROGRESS and canary_controller.state == CanaryState.ROLLED_BACK:
        CANARY_ROLLBACKS_TOTAL.inc()


class TaskRequest(BaseModel):
    title: Optional[str] = Field(default=None, max_length=200)
    payload: Optional[dict] = None

    @field_validator("title")
    @classmethod
    def _validate_title(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Task title must not be empty or whitespace only.")
        return cleaned

    @field_validator("payload")
    @classmethod
    def _validate_payload(cls, v: Optional[dict]) -> Optional[dict]:
        if v is not None and len(json.dumps(v)) > 65536:
            raise ValueError("Task payload exceeds 64 KB size limit.")
        return v


class AnalyzeRequest(BaseModel):
    diff_text: str = Field(
        ...,
        min_length=1,
        max_length=2_000_000,
        description="Unified or git diff text describing the proposed code change",
    )
    execute_validations: bool = Field(
        default=True,
        description="Run live health checks, API tests, and load tests against services",
    )


class CanaryDeployRequest(BaseModel):
    initial_weight: int = Field(default=10, ge=1, le=100)
    steps: Optional[List[int]] = Field(default=None, min_length=1, max_length=10)
    step_interval_seconds: float = Field(default=2.5, ge=0.2, le=60.0)
    max_error_rate_pct: float = Field(default=5.0, ge=0.0, le=100.0)
    max_latency_ms: float = Field(default=1500.0, ge=50.0, le=30000.0)
    auto_progress: bool = True
    risk_score: Optional[float] = Field(default=None, ge=0.0, le=100.0)
    risk_level: Optional[Literal["LOW", "MEDIUM", "HIGH"]] = None
    decision: Literal["SAFE", "CANARY", "BLOCKED"] = "CANARY"
    decision_reason: str = Field(default="", max_length=1000)
    analysis_id: Optional[str] = Field(default=None, max_length=64)

    @field_validator("steps")
    @classmethod
    def _validate_steps(cls, v: Optional[List[int]]) -> Optional[List[int]]:
        if v is None:
            return None
        for step in v:
            if step < 1 or step > 100:
                raise ValueError("Each canary traffic step must be between 1 and 100.")
        if len(set(v)) != len(v):
            raise ValueError("Canary steps must not contain duplicate weights.")
        if v != sorted(v):
            raise ValueError("Canary steps must be strictly increasing.")
        return v

    @field_validator("risk_level", "decision", mode="before")
    @classmethod
    def _normalize_upper(cls, v: Optional[str]) -> Optional[str]:
        if isinstance(v, str):
            return v.strip().upper()
        return v


class CanaryProbeRequest(BaseModel):
    count: int = Field(default=10, ge=1, le=50)


class CanaryFaultRequest(BaseModel):
    unhealthy: bool = False
    error_rate: float = Field(default=0.0, ge=0.0, le=1.0)
    latency_ms: int = Field(default=0, ge=0, le=30000)


@app.get("/")
def read_root():
    return {"message": "API Gateway is running"}


@app.get("/health")
def health_check():
    return {"status": "healthy"}


@app.get("/analyze/architecture")
def get_architecture():
    """Return the service dependency graph discovered from codebase and docker-compose."""
    analyzer = DependencyAnalyzer(root_dir=str(ROOT_DIR))
    return analyzer.analyze().to_dict()


@app.post("/analyze")
async def analyze_deployment(req: AnalyzeRequest):
    """Run the full DeployMind analysis, validation, and decision pipeline for a git diff."""
    if not req.diff_text.strip():
        raise HTTPException(status_code=422, detail="diff_text must not be empty or whitespace only.")

    pre_change = ChangeAnalyzer().analyze_diff(req.diff_text)
    if len(pre_change.changed_files) == 0:
        raise HTTPException(
            status_code=422,
            detail=(
                "Invalid or unrecognized diff_text: no changed files could be parsed. "
                "Provide a valid git or unified diff containing file headers such as 'diff --git a/... b/...' or '--- a/...\\n+++ b/...'."
            ),
        )

    def _run() -> dict:
        pipeline = DeployMindPipeline(root_dir=str(ROOT_DIR))
        report = pipeline.run_pipeline(
            diff_text=req.diff_text,
            execute_validations=req.execute_validations,
            gateway_url=GATEWAY_SELF_URL,
            service_urls=HealthChecker.resolve_service_urls(),
        ).to_dict()
        c_status = canary_controller.get_status()
        report["canary_execution"] = {
            "mode": c_status["traffic_splitting_mode"],
            "canary_configured": c_status["canary_configured"],
            "traffic_splitting_active": c_status["state"] == CanaryState.IN_PROGRESS.value,
            "canary_state": c_status["state"],
            "canary_weight": c_status["canary_weight"],
            "aws_provisioning_active": False,
            "note": (
                "Local weighted traffic splitting is configured between task_service (stable) and task_service_canary (canary). "
                "AWS ALB weighted target group / ECS rollout automation requires live AWS infrastructure."
                if c_status["canary_configured"]
                else "CANARY_TASK_SERVICE_URL is not configured; local canary execution requires a canary upstream container."
            ),
        }
        _record_analysis_verdict(report)
        return report

    return await run_in_threadpool(_run)


# ─── Project Archive Upload & Isolated Analysis Endpoints ──────────────────
async def _read_bounded_upload(upload: UploadFile, max_bytes: int = MAX_COMPRESSED_BYTES) -> bytes:
    chunk_size = 256 * 1024
    buf = bytearray()
    while True:
        chunk = await upload.read(chunk_size)
        if not chunk:
            break
        buf.extend(chunk)
        if len(buf) > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"Uploaded file '{upload.filename}' exceeds maximum upload limit ({max_bytes // (1024 * 1024)} MB).",
            )
    return bytes(buf)


@app.post("/projects/inspect")
async def inspect_project_archive(archive: UploadFile = File(...)):
    """Safely extract an uploaded project archive in an isolated temp dir and return detected structure & files."""
    payload = await _read_bounded_upload(archive)
    filename = archive.filename or "project.zip"

    def _run_inspect() -> dict:
        try:
            with safe_extract_archive(payload, filename=filename) as ws:
                summary = ProjectStaticAnalyzer(ws.root_dir, ws.analyzed_files).analyze().to_dict()
                files = read_project_file_list(ws.root_dir, ws.analyzed_files)
                return {
                    "archive_name": ws.archive_name,
                    "archive_format": ws.archive_format,
                    "compressed_bytes": ws.compressed_bytes,
                    "uncompressed_bytes": ws.uncompressed_bytes,
                    "total_files": ws.total_files,
                    "ignored_entries_count": ws.ignored_entries_count,
                    "stripped_prefix": ws.stripped_prefix,
                    "execution_policy": "static_only_no_code_executed",
                    "summary": summary,
                    "files": files[:300],
                }
        except ArchiveValidationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc))

    return await run_in_threadpool(_run_inspect)


@app.post("/projects/analyze-archive")
async def analyze_project_archive(
    archive: UploadFile = File(...),
    baseline_archive: Optional[UploadFile] = File(default=None),
    diff_file: Optional[UploadFile] = File(default=None),
    diff_text: Optional[str] = Form(default=None),
    selected_files: Optional[str] = Form(default=None),
):
    """Safely analyze an uploaded project archive (plus optional baseline ZIP, diff file, or selected files)."""
    cand_bytes = await _read_bounded_upload(archive)
    cand_name = archive.filename or "project.zip"

    base_bytes: Optional[bytes] = None
    base_name = "baseline.zip"
    if baseline_archive is not None and (baseline_archive.filename or "").strip():
        base_bytes = await _read_bounded_upload(baseline_archive)
        base_name = baseline_archive.filename or "baseline.zip"

    explicit_diff = (diff_text or "").strip()
    if diff_file is not None and (diff_file.filename or "").strip():
        diff_raw = await _read_bounded_upload(diff_file, max_bytes=2 * 1024 * 1024)
        explicit_diff = diff_raw.decode("utf-8", errors="replace").strip()

    parsed_selected: Optional[List[str]] = None
    if selected_files and selected_files.strip():
        try:
            loaded = json.loads(selected_files)
            if isinstance(loaded, list):
                parsed_selected = [str(x).strip() for x in loaded if str(x).strip()]
        except json.JSONDecodeError:
            parsed_selected = [s.strip() for s in selected_files.split(",") if s.strip()]

    def _run_external() -> dict:
        try:
            with safe_extract_archive(cand_bytes, filename=cand_name) as cand_ws:
                archive_meta = {
                    "archive_name": cand_ws.archive_name,
                    "archive_format": cand_ws.archive_format,
                    "compressed_bytes": cand_ws.compressed_bytes,
                    "uncompressed_bytes": cand_ws.uncompressed_bytes,
                    "total_files": cand_ws.total_files,
                    "ignored_entries_count": cand_ws.ignored_entries_count,
                    "stripped_prefix": cand_ws.stripped_prefix,
                }
                project_name = Path(cand_name).stem
                if base_bytes is not None:
                    with safe_extract_archive(base_bytes, filename=base_name) as base_ws:
                        report = analyze_external_project(
                            project_root=cand_ws.root_dir,
                            rel_files=cand_ws.analyzed_files,
                            source_type="zip_upload",
                            project_name=project_name,
                            baseline_root=base_ws.root_dir,
                            baseline_files=base_ws.analyzed_files,
                            archive_metadata=archive_meta,
                        )
                else:
                    report = analyze_external_project(
                        project_root=cand_ws.root_dir,
                        rel_files=cand_ws.analyzed_files,
                        source_type="zip_upload",
                        project_name=project_name,
                        explicit_diff_text=explicit_diff or None,
                        selected_files=parsed_selected,
                        archive_metadata=archive_meta,
                    )
        except ArchiveValidationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc))

        c_status = canary_controller.get_status()
        report["canary_execution"] = {
            "mode": "static_external_project",
            "canary_configured": c_status["canary_configured"],
            "traffic_splitting_active": False,
            "canary_state": c_status["state"],
            "canary_weight": c_status["canary_weight"],
            "aws_provisioning_active": False,
            "note": (
                "External archive evaluated via isolated static inspection (no uploaded code was executed). "
                "Live traffic splitting runs only against connected DeployMind runtime targets."
            ),
        }
        _record_analysis_verdict(report)
        return report

    return await run_in_threadpool(_run_external)


# ─── Operator Authentication & Session Endpoints ───────────────────────────
@app.get("/auth/status")
async def get_auth_status(request: Request):
    """Return current operator authentication and role authorization status (never exposes secrets)."""
    principal = None
    try:
        principal = resolve_principal(request, operator_session_store, github_session_store)
    except HTTPException:
        principal = None
    allowed_gh = bool(os.getenv("DEPLOYMIND_ALLOWED_GITHUB_USERS", "").strip()) or (
        os.getenv("DEPLOYMIND_GITHUB_OAUTH_OPERATOR", "false").strip().lower() == "true"
    )
    base = {
        "token_auth_configured": token_auth_configured(),
        "github_operator_configured": allowed_gh,
    }
    if principal is None:
        return {
            **base,
            "authenticated": False,
            "subject": None,
            "role": None,
            "can_deploy": False,
            "auth_method": None,
        }
    return {**base, **principal.to_public_dict()}


@app.post("/auth/login")
async def operator_login(
    req: OperatorLoginRequest,
    request: Request,
    response: Response,
    deploymind_op_sid: Optional[str] = Cookie(default=None),
):
    """Exchange an operator/admin/viewer token for an HttpOnly session cookie."""
    verified = verify_api_token(req.token)
    if not verified:
        raise HTTPException(
            status_code=401,
            detail="Invalid DeployMind operator token.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    subject, role = verified
    operator_session_store.revoke_session(deploymind_op_sid)
    sess = operator_session_store.create_session(subject=subject, role=role)
    response.set_cookie(
        key=OPERATOR_SESSION_COOKIE,
        value=sess.session_id,
        httponly=True,
        samesite="lax",
        secure=is_secure_cookie_request(request),
        path="/",
        max_age=operator_session_store.ttl_seconds,
    )
    return {
        "authenticated": True,
        "subject": sess.subject,
        "role": sess.role,
        "can_deploy": sess.role in ("operator", "admin"),
        "auth_method": "operator_session",
    }


@app.post("/auth/logout")
async def operator_logout(
    request: Request,
    response: Response,
    deploymind_op_sid: Optional[str] = Cookie(default=None),
):
    operator_session_store.revoke_session(deploymind_op_sid)
    response.delete_cookie(
        key=OPERATOR_SESSION_COOKIE,
        path="/",
        httponly=True,
        samesite="lax",
        secure=is_secure_cookie_request(request),
    )
    return {"authenticated": False, "subject": None, "role": None, "can_deploy": False, "auth_method": None}


# ─── GitHub OAuth / Session & Repository Analysis Endpoints ────────────────
@app.get("/github/status")
async def get_github_status(deploymind_gh_sid: Optional[str] = Cookie(default=None)):
    """Return backend GitHub integration capabilities & current HttpOnly session status."""
    sess = github_session_store.get_session(deploymind_gh_sid)
    return {
        "oauth_configured": GitHubClient.oauth_configured(),
        "server_token_configured": bool(os.getenv("GITHUB_TOKEN", "").strip()),
        "authenticated": sess is not None,
        **(sess.to_public_dict() if sess else {"auth_method": None, "user": None, "expires_at": None}),
    }


@app.get("/github/oauth/login")
async def github_oauth_login(mode: Literal["redirect", "json"] = Query(default="redirect")):
    """Initiate backend GitHub OAuth 2.0 flow cleanly with single-use CSRF state."""
    gh = _get_github_client()
    state = github_session_store.issue_oauth_state()
    try:
        authorize_url = gh.build_oauth_authorize_url(state=state)
    except GitHubIntegrationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc))

    if mode == "json":
        return {"authorize_url": authorize_url}
    return RedirectResponse(url=authorize_url, status_code=302)


@app.get("/github/oauth/callback")
async def github_oauth_callback(
    request: Request,
    code: Optional[str] = Query(default=None, max_length=256),
    state: Optional[str] = Query(default=None, max_length=256),
    error: Optional[str] = Query(default=None, max_length=200),
    deploymind_gh_sid: Optional[str] = Cookie(default=None),
):
    """Exchange OAuth code on the backend, create HttpOnly session cookie, redirect cleanly."""
    frontend_redirect = _validated_frontend_url()
    if error:
        safe_err = quote(error[:200], safe="")
        return RedirectResponse(url=f"{frontend_redirect}/?github_error={safe_err}#risk", status_code=302)
    if not code or not github_session_store.consume_oauth_state(state):
        raise HTTPException(status_code=400, detail="Invalid or expired GitHub OAuth CSRF state parameter.")

    gh = _get_github_client()
    try:
        token = await gh.exchange_oauth_code(code)
        user = await gh.get_user(token)
    except GitHubIntegrationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc))

    github_session_store.revoke_session(deploymind_gh_sid)
    sess = github_session_store.create_session(access_token=token, auth_method="oauth", user=user)
    resp = RedirectResponse(url=f"{frontend_redirect}/?github_connected=1#risk", status_code=302)
    resp.set_cookie(
        key=GITHUB_SESSION_COOKIE,
        value=sess.session_id,
        httponly=True,
        samesite="lax",
        secure=is_secure_cookie_request(request),
        path="/",
        max_age=github_session_store.ttl_seconds,
    )
    return resp


@app.post("/github/session/connect")
async def connect_github_pat_session(
    req: GitHubTokenConnectRequest,
    request: Request,
    response: Response,
    deploymind_gh_sid: Optional[str] = Cookie(default=None),
):
    """Authenticate a developer session on the backend using a PAT stored exclusively server-side."""
    gh = _get_github_client()
    try:
        user = await gh.get_user(req.token)
    except GitHubIntegrationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc))

    github_session_store.revoke_session(deploymind_gh_sid)
    sess = github_session_store.create_session(
        access_token=req.token,
        auth_method="pat",
        user=user,
    )
    response.set_cookie(
        key=GITHUB_SESSION_COOKIE,
        value=sess.session_id,
        httponly=True,
        samesite="lax",
        secure=is_secure_cookie_request(request),
        path="/",
        max_age=github_session_store.ttl_seconds,
    )
    return sess.to_public_dict()


@app.delete("/github/session")
@app.post("/github/session/disconnect")
async def disconnect_github_session(
    request: Request,
    response: Response,
    deploymind_gh_sid: Optional[str] = Cookie(default=None),
):
    github_session_store.revoke_session(deploymind_gh_sid)
    response.delete_cookie(
        key=GITHUB_SESSION_COOKIE,
        path="/",
        httponly=True,
        samesite="lax",
        secure=is_secure_cookie_request(request),
    )
    return {"authenticated": False, "auth_method": None, "user": None}


@app.get("/github/repos")
async def list_github_repos(
    owner: Optional[str] = Query(default=None, min_length=1, max_length=100),
    deploymind_gh_sid: Optional[str] = Cookie(default=None),
):
    token = _resolve_session_token(deploymind_gh_sid)
    gh = _get_github_client()
    try:
        repos = await gh.list_repos(token=token, owner=owner)
        return {"repos": repos}
    except GitHubIntegrationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc))


@app.get("/github/repos/{owner}/{repo}/branches")
async def list_github_branches(
    owner: str = ApiPath(..., pattern=r"^[A-Za-z0-9_.\-]{1,100}$"),
    repo: str = ApiPath(..., pattern=r"^[A-Za-z0-9_.\-]{1,100}$"),
    deploymind_gh_sid: Optional[str] = Cookie(default=None),
):
    token = _resolve_session_token(deploymind_gh_sid)
    gh = _get_github_client()
    try:
        repo_meta = await gh.get_repo(owner, repo, token=token)
        branches = await gh.list_branches(owner, repo, token=token)
        return {"repo": repo_meta, "branches": branches}
    except GitHubIntegrationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc))


@app.get("/github/repos/{owner}/{repo}/pulls")
async def list_github_pulls(
    owner: str = ApiPath(..., pattern=r"^[A-Za-z0-9_.\-]{1,100}$"),
    repo: str = ApiPath(..., pattern=r"^[A-Za-z0-9_.\-]{1,100}$"),
    state: Literal["open", "closed", "all"] = Query(default="all"),
    deploymind_gh_sid: Optional[str] = Cookie(default=None),
):
    token = _resolve_session_token(deploymind_gh_sid)
    gh = _get_github_client()
    try:
        pulls = await gh.list_pulls(owner, repo, state=state, token=token)
        return {"pulls": pulls}
    except GitHubIntegrationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc))


@app.get("/github/repos/{owner}/{repo}/compare")
async def compare_github_branches(
    owner: str = ApiPath(..., pattern=r"^[A-Za-z0-9_.\-]{1,100}$"),
    repo: str = ApiPath(..., pattern=r"^[A-Za-z0-9_.\-]{1,100}$"),
    base: str = Query(..., min_length=1, max_length=200),
    head: str = Query(..., min_length=1, max_length=200),
    deploymind_gh_sid: Optional[str] = Cookie(default=None),
):
    token = _resolve_session_token(deploymind_gh_sid)
    gh = _get_github_client()
    try:
        bundle = await gh.compare_branches(owner, repo, base=base, head=head, token=token)
        return {
            "compare": bundle["compare"],
            "base_ref": bundle["base_ref"],
            "head_ref": bundle["head_ref"],
            "changed_filenames": bundle["changed_filenames"],
        }
    except GitHubIntegrationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc))


@app.post("/github/analyze")
async def analyze_github_change(
    req: GitHubAnalyzeRequest,
    deploymind_gh_sid: Optional[str] = Cookie(default=None),
):
    """Fetch a real PR or branch comparison diff + repo structure cleanly and run DeployMind analysis."""
    token = _resolve_session_token(deploymind_gh_sid)
    gh = _get_github_client()

    if req.pr_number is None and not (req.base_branch and req.head_branch):
        raise HTTPException(
            status_code=422,
            detail="Provide either pr_number or both base_branch and head_branch to compare.",
        )

    try:
        if req.pr_number is not None:
            bundle = await gh.get_pr_bundle(req.owner, req.repo, req.pr_number, token=token)
            source_type = "github_pr"
            github_meta = {"repo": f"{req.owner}/{req.repo}", "pr": bundle["pr"]}
        else:
            bundle = await gh.compare_branches(
                req.owner,
                req.repo,
                base=req.base_branch or "",
                head=req.head_branch or "",
                token=token,
            )
            source_type = "github_compare"
            github_meta = {
                "repo": f"{req.owner}/{req.repo}",
                "compare": bundle["compare"],
                "base_branch": req.base_branch,
                "head_branch": req.head_branch,
            }

        diff_text = (bundle.get("diff_text") or "").strip()
        if not diff_text:
            raise HTTPException(
                status_code=422,
                detail="Selected GitHub Pull Request or branch comparison has no textual diff changes between base and head.",
            )

        with tempfile.TemporaryDirectory(prefix="deploymind_gh_") as tmp:
            tmp_path = Path(tmp)
            try:
                rel_files = await gh.fetch_repo_snapshot(
                    req.owner,
                    req.repo,
                    ref=bundle["head_ref"],
                    target_dir=tmp_path,
                    token=token,
                    changed_hints=bundle.get("changed_filenames") or [],
                )
            except GitHubIntegrationError:
                # Proceed cleanly using changed filenames if tree/contents hit unauthenticated quota
                rel_files = list(bundle.get("changed_filenames") or [])

            def _run_analysis() -> dict:
                report = analyze_external_project(
                    project_root=tmp_path,
                    rel_files=rel_files,
                    source_type=source_type,
                    project_name=f"{req.owner}/{req.repo}",
                    explicit_diff_text=diff_text,
                    github_metadata=github_meta,
                )
                c_status = canary_controller.get_status()
                report["canary_execution"] = {
                    "mode": "static_external_project",
                    "canary_configured": c_status["canary_configured"],
                    "traffic_splitting_active": False,
                    "canary_state": c_status["state"],
                    "canary_weight": c_status["canary_weight"],
                    "aws_provisioning_active": False,
                    "note": (
                        f"GitHub {source_type} evaluated via static repository inspection and live PR/compare diff. "
                        "Repository code was never executed locally."
                    ),
                }
                _record_analysis_verdict(report)
                return report

            return await run_in_threadpool(_run_analysis)
    except GitHubIntegrationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc))


# ─── Canary Deployment Lifecycle Endpoints ─────────────────────────────────
@app.get("/canary/status")
async def get_canary_status():
    """Probe live stable/canary health and return active rollout state, telemetry, and history."""
    prev = canary_controller.state
    await canary_controller.probe_health()
    _sync_canary_prom_metrics(prev)
    return canary_controller.get_status()


@app.post("/canary/deploy")
async def start_canary_deploy(req: CanaryDeployRequest, request: Request):
    """Begin real weighted canary deployment across stable and canary containers."""
    principal = require_deployment_operator(request, operator_session_store, github_session_store)

    effective_decision = req.decision.upper()
    effective_risk_score = req.risk_score
    effective_risk_level = req.risk_level.upper() if req.risk_level else None
    effective_reason = req.decision_reason

    if req.analysis_id:
        with _analysis_verdicts_lock:
            recorded = _analysis_verdicts.get(req.analysis_id)
        if recorded is None:
            raise HTTPException(status_code=404, detail="Referenced analysis_id was not found or expired.")
        if recorded.get("analysis_scope") == "external_project":
            raise HTTPException(
                status_code=409,
                detail="Cannot deploy canary for an external static-only analysis; canary applies to DeployMind runtime targets.",
            )
        effective_decision = str(recorded.get("final_decision") or "BLOCKED").upper()
        effective_risk_score = recorded.get("risk_score")
        effective_risk_level = str(recorded.get("risk_level") or "HIGH").upper()
        effective_reason = str(recorded.get("reason") or effective_reason)

    if effective_decision == "BLOCKED":
        raise HTTPException(
            status_code=409,
            detail="Cannot deploy canary: DecisionEngine verdict is BLOCKED.",
        )

    steps = req.steps
    if not steps:
        steps = (
            [5, 15, 50, 100]
            if (effective_risk_level or "") == "HIGH"
            else [req.initial_weight, 25, 50, 100]
        )

    cfg = CanaryRolloutConfig(
        initial_weight=steps[0] if req.steps else req.initial_weight,
        steps=steps,
        step_interval_seconds=req.step_interval_seconds,
        max_error_rate_pct=req.max_error_rate_pct,
        max_latency_ms=req.max_latency_ms,
        auto_progress=req.auto_progress,
        risk_score=effective_risk_score,
        risk_level=effective_risk_level,
        decision=effective_decision,
        decision_reason=f"[operator:{principal.subject}] {effective_reason}".strip(),
    )
    try:
        status = await canary_controller.start_rollout(cfg)
        _sync_canary_prom_metrics()
        return status
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc))


@app.post("/canary/promote")
async def promote_canary_stage(request: Request):
    """Advance canary rollout to the next traffic stage or complete full promotion."""
    require_deployment_operator(request, operator_session_store, github_session_store)
    try:
        status = canary_controller.promote_step()
        _sync_canary_prom_metrics()
        return status
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@app.post("/canary/rollback")
async def rollback_canary(
    request: Request,
    reason: Optional[str] = Query(default="Manual rollback requested from control plane.", min_length=1, max_length=500),
):
    """Immediately revert 100% traffic to stable version and archive rollback history."""
    principal = require_deployment_operator(request, operator_session_store, github_session_store)
    prev = canary_controller.state
    clean_reason = (reason or "Manual rollback triggered.").strip()
    status = canary_controller.rollback(f"[{principal.subject}] {clean_reason}")
    _sync_canary_prom_metrics(prev)
    return status


@app.post("/canary/reset")
async def reset_canary_state(request: Request):
    """Return canary controller to IDLE (0% canary / 100% stable) while preserving history."""
    require_deployment_operator(request, operator_session_store, github_session_store)
    status = canary_controller.reset()
    _sync_canary_prom_metrics()
    return status


@app.post("/canary/probe")
async def send_canary_probe_traffic(req: CanaryProbeRequest, request: Request):
    """Send live GET /tasks requests through the weighted router to observe real stable/canary distribution."""
    require_deployment_operator(request, operator_session_store, github_session_store)
    results = []
    async with httpx.AsyncClient(timeout=5.0) as client:
        for _ in range(req.count):
            track, target_url, expected_ver = canary_controller.select_target()
            prev = canary_controller.state
            t0 = time.perf_counter()
            try:
                res = await client.get(f"{target_url}/tasks")
                lat_ms = (time.perf_counter() - t0) * 1000.0
                canary_controller.record_request(track, res.status_code, lat_ms, failed=res.status_code >= 500)
                if HAS_PROMETHEUS:
                    CANARY_ROUTED_REQUESTS.labels(track, str(res.status_code)).inc()
                _sync_canary_prom_metrics(prev)
                results.append({
                    "track": track,
                    "version": res.headers.get("X-Service-Version", expected_ver),
                    "status_code": res.status_code,
                    "latency_ms": round(lat_ms, 2),
                })
            except httpx.RequestError as exc:
                lat_ms = (time.perf_counter() - t0) * 1000.0
                canary_controller.record_request(track, 503, lat_ms, failed=True)
                if HAS_PROMETHEUS:
                    CANARY_ROUTED_REQUESTS.labels(track, "error").inc()
                _sync_canary_prom_metrics(prev)
                results.append({
                    "track": track,
                    "version": expected_ver,
                    "status_code": 503,
                    "error": str(exc),
                })

    return {
        "sent": len(results),
        "stable_routed": sum(1 for r in results if r["track"] == "stable"),
        "canary_routed": sum(1 for r in results if r["track"] == "canary"),
        "results": results,
        "status": canary_controller.get_status(),
    }


@app.post("/canary/fault")
async def toggle_canary_fault(req: CanaryFaultRequest, request: Request):
    """Proxy fault simulation toggle to local canary instance (when test controls are enabled)."""
    require_deployment_operator(request, operator_session_store, github_session_store)
    if not CANARY_TASK_SERVICE_URL:
        raise HTTPException(status_code=503, detail="Canary upstream URL not configured.")
    headers: Dict[str, str] = {}
    internal_tok = os.getenv("INTERNAL_CONTROL_TOKEN", "").strip()
    if internal_tok:
        headers["X-Internal-Token"] = internal_tok
    async with httpx.AsyncClient(timeout=5.0) as client:
        try:
            res = await client.post(
                f"{CANARY_TASK_SERVICE_URL}/canary/fault",
                json=req.model_dump(),
                headers=headers,
            )
            return Response(
                content=res.content,
                status_code=res.status_code,
                media_type=res.headers.get("content-type", "application/json"),
            )
        except httpx.RequestError as exc:
            raise HTTPException(status_code=503, detail=f"Canary instance unreachable: {str(exc)}")


# ─── Weighted Task Routing Proxy ───────────────────────────────────────────
async def _proxy_task_request(method: str, path: str, json_body: Optional[dict] = None) -> Response:
    track, target_url, expected_ver = canary_controller.select_target()
    prev = canary_controller.state
    t0 = time.perf_counter()

    async with httpx.AsyncClient() as client:
        try:
            res = await client.request(
                method,
                f"{target_url}{path}",
                json=json_body,
                timeout=10.0,
            )
            lat_ms = (time.perf_counter() - t0) * 1000.0
            canary_controller.record_request(track, res.status_code, lat_ms, failed=res.status_code >= 500)
            if HAS_PROMETHEUS:
                CANARY_ROUTED_REQUESTS.labels(track, str(res.status_code)).inc()
            _sync_canary_prom_metrics(prev)

            headers = {
                "X-Canary-Track": track,
                "X-Canary-Version": res.headers.get("X-Service-Version", expected_ver),
            }
            return Response(
                content=res.content,
                status_code=res.status_code,
                media_type=res.headers.get("content-type", "application/json"),
                headers=headers,
            )
        except httpx.RequestError as exc:
            lat_ms = (time.perf_counter() - t0) * 1000.0
            canary_controller.record_request(track, 503, lat_ms, failed=True)
            if HAS_PROMETHEUS:
                CANARY_ROUTED_REQUESTS.labels(track, "error").inc()
            _sync_canary_prom_metrics(prev)

            # If canary failed, fail back cleanly to stable after rolling back canary
            if track == "canary":
                try:
                    fallback = await client.request(
                        method,
                        f"{TASK_SERVICE_URL}{path}",
                        json=json_body,
                        timeout=10.0,
                    )
                    return Response(
                        content=fallback.content,
                        status_code=fallback.status_code,
                        media_type=fallback.headers.get("content-type", "application/json"),
                        headers={
                            "X-Canary-Track": "stable-fallback",
                            "X-Canary-Version": canary_controller.stable_version,
                        },
                    )
                except httpx.RequestError:
                    pass

            raise HTTPException(status_code=503, detail=f"Task Service unavailable: {str(exc)}")


@app.post("/tasks")
async def create_task(task: TaskRequest):
    return await _proxy_task_request("POST", "/tasks", json_body=task.model_dump())


@app.get("/tasks")
async def list_tasks():
    return await _proxy_task_request("GET", "/tasks")


@app.post("/tasks/{task_id}/process")
async def process_task(task_id: str = ApiPath(..., pattern=r"^[A-Za-z0-9_-]{1,64}$")):
    return await _proxy_task_request("POST", f"/tasks/{task_id}/process")
