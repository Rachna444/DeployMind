import asyncio
import json
import os
import random
import secrets
import sqlite3
import threading
import time
import uuid
from typing import Dict, List, Optional

from fastapi import Body, FastAPI, Header, HTTPException, Path as ApiPath, Response
from fastapi.middleware.cors import CORSMiddleware
import httpx
from pydantic import BaseModel, Field, field_validator
from starlette.requests import Request

try:
    from prometheus_client import CONTENT_TYPE_LATEST, Counter, Histogram, generate_latest
    HAS_PROMETHEUS = True
except ImportError:
    HAS_PROMETHEUS = False

SERVICE_VERSION = os.getenv("SERVICE_VERSION", "v1.0.0-stable")
DEPLOYMENT_TRACK = os.getenv("DEPLOYMENT_TRACK", "stable")
ENABLE_CANARY_TEST_CONTROLS = os.getenv("ENABLE_CANARY_TEST_CONTROLS", "false").lower() == "true"
TASKS_DB_PATH = os.getenv("TASKS_DB_PATH", "").strip()

app = FastAPI(title="Task Service", description="FastAPI Task Service")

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

# Storage: SQLite when TASKS_DB_PATH is set (shared across stable/canary containers),
# fallback to in-memory dict for standalone runs/tests.
tasks_db: Dict[str, dict] = {}
_db_lock = threading.Lock()

# Local test fault state (only active when ENABLE_CANARY_TEST_CONTROLS=true)
_fault_state = {
    "unhealthy": False,
    "error_rate": 0.0,
    "latency_ms": 0,
}


def _init_sqlite() -> None:
    if not TASKS_DB_PATH:
        return
    os.makedirs(os.path.dirname(TASKS_DB_PATH) or ".", exist_ok=True)
    with sqlite3.connect(TASKS_DB_PATH, timeout=5.0) as conn:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS tasks (
                id TEXT PRIMARY KEY,
                task_id TEXT NOT NULL,
                title TEXT NOT NULL,
                status TEXT NOT NULL,
                payload_json TEXT NOT NULL
            )
            """
        )
        conn.commit()


_init_sqlite()


def _save_task(task_data: dict) -> None:
    if not TASKS_DB_PATH:
        tasks_db[task_data["id"]] = task_data
        return
    with _db_lock:
        with sqlite3.connect(TASKS_DB_PATH, timeout=5.0) as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO tasks (id, task_id, title, status, payload_json)
                VALUES (?, ?, ?, ?, ?)
                """,
                (
                    task_data["id"],
                    task_data["task_id"],
                    task_data["title"],
                    task_data["status"],
                    json.dumps(task_data.get("payload", {})),
                ),
            )
            conn.commit()


def _list_all_tasks() -> List[dict]:
    if not TASKS_DB_PATH:
        return list(tasks_db.values())
    with _db_lock:
        with sqlite3.connect(TASKS_DB_PATH, timeout=5.0) as conn:
            rows = conn.execute("SELECT id, task_id, title, status, payload_json FROM tasks").fetchall()
            return [
                {
                    "id": r[0],
                    "task_id": r[1],
                    "title": r[2],
                    "status": r[3],
                    "payload": json.loads(r[4]),
                }
                for r in rows
            ]


def _get_task(task_id: str) -> Optional[dict]:
    if not TASKS_DB_PATH:
        return tasks_db.get(task_id)
    with _db_lock:
        with sqlite3.connect(TASKS_DB_PATH, timeout=5.0) as conn:
            row = conn.execute(
                "SELECT id, task_id, title, status, payload_json FROM tasks WHERE id = ?",
                (task_id,),
            ).fetchone()
            if not row:
                return None
            return {
                "id": row[0],
                "task_id": row[1],
                "title": row[2],
                "status": row[3],
                "payload": json.loads(row[4]),
            }


@app.middleware("http")
async def version_and_fault_middleware(request: Request, call_next):
    if ENABLE_CANARY_TEST_CONTROLS and not request.url.path.startswith("/canary/fault") and request.url.path != "/metrics":
        if _fault_state["latency_ms"] > 0:
            await asyncio.sleep(_fault_state["latency_ms"] / 1000.0)
        inject_err = _fault_state["unhealthy"] or (
            _fault_state["error_rate"] > 0 and random.random() < _fault_state["error_rate"]
        )
        if inject_err and request.url.path != "/health":
            return Response(
                content=json.dumps({"detail": "Injected canary service fault (HTTP 503)"}),
                status_code=503,
                media_type="application/json",
                headers={"X-Service-Version": SERVICE_VERSION, "X-Deployment-Track": DEPLOYMENT_TRACK},
            )
    response = await call_next(request)
    response.headers["X-Service-Version"] = SERVICE_VERSION
    response.headers["X-Deployment-Track"] = DEPLOYMENT_TRACK
    return response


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

WORKER_SERVICE_URL = os.getenv("WORKER_SERVICE_URL", "http://worker_service:8002").rstrip("/")


class TaskCreate(BaseModel):
    title: Optional[str] = Field(default="Untitled Task", max_length=200)
    payload: Optional[dict] = Field(default_factory=dict)

    @field_validator("title")
    @classmethod
    def _validate_title(cls, v: Optional[str]) -> str:
        if v is None:
            return "Untitled Task"
        cleaned = v.strip()
        return cleaned or "Untitled Task"

    @field_validator("payload")
    @classmethod
    def _validate_payload(cls, v: Optional[dict]) -> dict:
        if v is None:
            return {}
        if len(json.dumps(v)) > 65536:
            raise ValueError("Task payload exceeds 64 KB size limit.")
        return v


class FaultConfig(BaseModel):
    unhealthy: bool = False
    error_rate: float = Field(default=0.0, ge=0.0, le=1.0)
    latency_ms: int = Field(default=0, ge=0, le=30000)


@app.get("/")
def read_root():
    return {
        "message": "Task Service is running",
        "version": SERVICE_VERSION,
        "track": DEPLOYMENT_TRACK,
    }


@app.get("/health")
def health_check():
    if ENABLE_CANARY_TEST_CONTROLS and _fault_state["unhealthy"]:
        raise HTTPException(
            status_code=503,
            detail={"status": "unhealthy", "version": SERVICE_VERSION, "track": DEPLOYMENT_TRACK},
        )
    return {"status": "healthy", "version": SERVICE_VERSION, "track": DEPLOYMENT_TRACK}


@app.post("/canary/fault")
def configure_fault(cfg: FaultConfig, x_internal_token: Optional[str] = Header(default=None)):
    if not ENABLE_CANARY_TEST_CONTROLS:
        raise HTTPException(status_code=403, detail="Canary fault controls are disabled on this instance.")
    expected_tok = os.getenv("INTERNAL_CONTROL_TOKEN", "").strip()
    if expected_tok and (not x_internal_token or not secrets.compare_digest(x_internal_token, expected_tok)):
        raise HTTPException(status_code=401, detail="Unauthorized internal control request.")
    _fault_state["unhealthy"] = cfg.unhealthy
    _fault_state["error_rate"] = max(0.0, min(1.0, cfg.error_rate))
    _fault_state["latency_ms"] = max(0, min(30000, cfg.latency_ms))
    return {"service": "task_service", "version": SERVICE_VERSION, "fault_state": _fault_state}


@app.get("/canary/fault")
def get_fault():
    return {"enabled": ENABLE_CANARY_TEST_CONTROLS, "version": SERVICE_VERSION, "fault_state": _fault_state}


@app.post("/tasks", status_code=201)
def create_task(task_input: Optional[TaskCreate] = Body(default=None)):
    task_id = str(uuid.uuid4())
    title = task_input.title if task_input and task_input.title else "Untitled Task"
    payload = task_input.payload if task_input and task_input.payload else {}

    task_data = {
        "id": task_id,
        "task_id": task_id,
        "title": title,
        "status": "pending",
        "payload": payload,
    }
    _save_task(task_data)
    return task_data


@app.get("/tasks")
def list_tasks():
    return _list_all_tasks()


@app.post("/tasks/{task_id}/process")
async def process_task(task_id: str = ApiPath(..., pattern=r"^[A-Za-z0-9_-]{1,64}$")):
    task = _get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")

    worker_url = f"{WORKER_SERVICE_URL}/process"

    async with httpx.AsyncClient() as client:
        try:
            response = await client.post(worker_url, json=task, timeout=10.0)
            if response.is_success:
                task["status"] = "completed"
                _save_task(task)

            try:
                worker_response = response.json()
            except Exception:
                worker_response = response.text

            return {
                "message": "Task sent for processing",
                "task": task,
                "handled_by_version": SERVICE_VERSION,
                "handled_by_track": DEPLOYMENT_TRACK,
                "worker_status_code": response.status_code,
                "worker_response": worker_response,
            }
        except httpx.RequestError as exc:
            return {
                "message": f"Failed to connect to worker service at {worker_url}",
                "task": task,
                "error": str(exc),
            }
