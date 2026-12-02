"""
Authentication and role-based authorization (RBAC) for DeployMind control-plane endpoints.

Security properties:
- Fail-closed by default: unauthenticated callers receive HTTP 401; callers without
  an authorized deployment role (`operator` or `admin`) receive HTTP 403.
- Tokens are verified in constant time via `secrets.compare_digest` and never logged.
- Browser operator sessions use opaque, high-entropy `HttpOnly` cookies.
- GitHub sessions only receive `operator` privileges when explicitly allowlisted via
  `DEPLOYMIND_ALLOWED_GITHUB_USERS` (comma-separated logins) or `DEPLOYMIND_GITHUB_OAUTH_OPERATOR=true`;
  otherwise authenticated GitHub users are restricted to `viewer`.
"""

from __future__ import annotations

import os
import secrets
import threading
import time
from dataclasses import dataclass
from typing import Any, Dict, Optional, Set, Tuple

from fastapi import HTTPException, Request

from deploymind_core.github_client import GitHubSessionStore


OPERATOR_SESSION_COOKIE = "deploymind_op_sid"
DEFAULT_OPERATOR_SESSION_TTL = 3600 * 4  # 4 hours
MAX_OPERATOR_SESSIONS = 1000
ALLOWED_ROLES = {"viewer", "operator", "admin"}
DEPLOYMENT_ROLES = {"operator", "admin"}


@dataclass
class AuthPrincipal:
    subject: str
    role: str  # "viewer" | "operator" | "admin"
    auth_method: str  # "bearer_token" | "operator_session" | "github_session"

    def __repr__(self) -> str:
        return f"AuthPrincipal(subject={self.subject!r}, role={self.role!r}, auth_method={self.auth_method!r})"

    def to_public_dict(self) -> Dict[str, Any]:
        return {
            "authenticated": True,
            "subject": self.subject,
            "role": self.role,
            "can_deploy": self.role in DEPLOYMENT_ROLES,
            "auth_method": self.auth_method,
        }


@dataclass
class OperatorSession:
    session_id: str
    subject: str
    role: str
    created_at: float
    expires_at: float

    def __repr__(self) -> str:
        return f"OperatorSession(subject={self.subject!r}, role={self.role!r}, expires_at={self.expires_at})"


class OperatorSessionStore:
    """Thread-safe, bounded in-memory store for operator HttpOnly sessions."""

    def __init__(self, ttl_seconds: int = DEFAULT_OPERATOR_SESSION_TTL, max_sessions: int = MAX_OPERATOR_SESSIONS):
        self.ttl_seconds = ttl_seconds
        self.max_sessions = max_sessions
        self._sessions: Dict[str, OperatorSession] = {}
        self._lock = threading.Lock()

    def create_session(self, subject: str, role: str) -> OperatorSession:
        if role not in ALLOWED_ROLES:
            raise ValueError(f"Unsupported role: {role}")
        now = time.time()
        sid = secrets.token_urlsafe(32)
        sess = OperatorSession(
            session_id=sid,
            subject=subject,
            role=role,
            created_at=now,
            expires_at=now + self.ttl_seconds,
        )
        with self._lock:
            self._prune_expired_locked(now)
            while len(self._sessions) >= self.max_sessions:
                oldest_sid = min(self._sessions.keys(), key=lambda k: self._sessions[k].created_at)
                self._sessions.pop(oldest_sid, None)
            self._sessions[sid] = sess
        return sess

    def get_session(self, sid: Optional[str]) -> Optional[OperatorSession]:
        if not sid:
            return None
        now = time.time()
        with self._lock:
            self._prune_expired_locked(now)
            sess = self._sessions.get(sid)
            if not sess or sess.expires_at < now:
                self._sessions.pop(sid, None)
                return None
            return sess

    def revoke_session(self, sid: Optional[str]) -> None:
        if not sid:
            return
        with self._lock:
            self._sessions.pop(sid, None)

    def _prune_expired_locked(self, now: float) -> None:
        expired = [k for k, v in self._sessions.items() if v.expires_at < now]
        for k in expired:
            self._sessions.pop(k, None)


def is_secure_cookie_request(request: Request) -> bool:
    """Determine whether cookies should carry the `Secure` attribute."""
    explicit = os.getenv("COOKIE_SECURE", "").strip().lower()
    if explicit in ("true", "1", "yes"):
        return True
    if explicit in ("false", "0", "no"):
        return False
    forwarded_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    if forwarded_proto == "https" or request.url.scheme == "https":
        return True
    frontend_url = os.getenv("FRONTEND_URL", "").strip().lower()
    return frontend_url.startswith("https://")


def _configured_tokens() -> Tuple[Optional[str], Optional[str], Optional[str]]:
    admin_tok = os.getenv("DEPLOYMIND_ADMIN_TOKEN", "").strip() or None
    op_tok = os.getenv("DEPLOYMIND_OPERATOR_TOKEN", "").strip() or None
    viewer_tok = os.getenv("DEPLOYMIND_VIEWER_TOKEN", "").strip() or None
    return admin_tok, op_tok, viewer_tok


def _allowed_github_operators() -> Set[str]:
    raw = os.getenv("DEPLOYMIND_ALLOWED_GITHUB_USERS", "")
    return {item.strip().lower() for item in raw.split(",") if item.strip()}


def token_auth_configured() -> bool:
    admin_tok, op_tok, viewer_tok = _configured_tokens()
    return bool(admin_tok or op_tok or viewer_tok)


def verify_api_token(candidate: Optional[str]) -> Optional[Tuple[str, str]]:
    """Verify an API/operator token in constant time and return (subject, role) if valid."""
    if not candidate:
        return None
    cleaned = candidate.strip()
    if not cleaned:
        return None

    admin_tok, op_tok, viewer_tok = _configured_tokens()
    if admin_tok and secrets.compare_digest(cleaned, admin_tok):
        return ("admin-token", "admin")
    if op_tok and secrets.compare_digest(cleaned, op_tok):
        return ("operator-token", "operator")
    if viewer_tok and secrets.compare_digest(cleaned, viewer_tok):
        return ("viewer-token", "viewer")
    return None


def _extract_request_token(request: Request) -> Optional[str]:
    auth_header = (request.headers.get("authorization") or "").strip()
    if auth_header.lower().startswith("bearer "):
        tok = auth_header[7:].strip()
        if tok:
            return tok
    alt = (request.headers.get("x-deploymind-token") or "").strip()
    return alt or None


def resolve_principal(
    request: Request,
    operator_sessions: OperatorSessionStore,
    github_sessions: GitHubSessionStore,
) -> Optional[AuthPrincipal]:
    """Resolve authenticated principal from bearer token, operator cookie, or GitHub session cookie."""
    # 1. Explicit header token takes precedence for programmatic/CLI calls
    req_token = _extract_request_token(request)
    if req_token is not None:
        verified = verify_api_token(req_token)
        if not verified:
            raise HTTPException(
                status_code=401,
                detail="Invalid API token.",
                headers={"WWW-Authenticate": "Bearer"},
            )
        subj, role = verified
        return AuthPrincipal(subject=subj, role=role, auth_method="bearer_token")

    # 2. HttpOnly operator session cookie
    op_sid = request.cookies.get(OPERATOR_SESSION_COOKIE)
    op_sess = operator_sessions.get_session(op_sid)
    if op_sess is not None:
        return AuthPrincipal(
            subject=op_sess.subject,
            role=op_sess.role,
            auth_method="operator_session",
        )

    # 3. Authenticated GitHub session cookie (restricted to viewer unless allowlisted)
    gh_sid = request.cookies.get("deploymind_gh_sid")
    gh_sess = github_sessions.get_session(gh_sid)
    if gh_sess is not None:
        login = str((gh_sess.user or {}).get("login") or "github-user")
        allowed_logins = _allowed_github_operators()
        gh_op_opt_in = os.getenv("DEPLOYMIND_GITHUB_OAUTH_OPERATOR", "false").strip().lower() == "true"
        if login.lower() in allowed_logins or (not allowed_logins and gh_op_opt_in):
            role = "operator"
        else:
            role = "viewer"
        return AuthPrincipal(
            subject=f"github:{login}",
            role=role,
            auth_method="github_session",
        )

    return None


def require_deployment_operator(
    request: Request,
    operator_sessions: OperatorSessionStore,
    github_sessions: GitHubSessionStore,
) -> AuthPrincipal:
    """Enforce authentication (401) and operator/admin role authorization (403)."""
    principal = resolve_principal(request, operator_sessions, github_sessions)
    if principal is None:
        raise HTTPException(
            status_code=401,
            detail="Authentication required to perform deployment actions. Sign in with an operator token or authorized GitHub account.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if principal.role not in DEPLOYMENT_ROLES:
        raise HTTPException(
            status_code=403,
            detail=(
                f"Forbidden: account '{principal.subject}' has role '{principal.role}', "
                "which is not authorized for deployment mutations (requires 'operator' or 'admin')."
            ),
        )
    return principal
