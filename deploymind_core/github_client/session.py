"""
Backend-only GitHub credential & OAuth session management.

Security guarantees:
- OAuth client secrets and GitHub access tokens NEVER leave the backend.
- Browser receives only an opaque, high-entropy `HttpOnly` session ID cookie.
- CSRF `state` parameters for OAuth authorization expire quickly and are single-use.
"""

from __future__ import annotations

import secrets
import threading
import time
from dataclasses import dataclass
from typing import Any, Dict, Optional


GITHUB_SESSION_COOKIE = "deploymind_gh_sid"
DEFAULT_SESSION_TTL_SECONDS = 3600 * 4  # 4 hours
DEFAULT_STATE_TTL_SECONDS = 600  # 10 minutes
MAX_SESSIONS = 1000
MAX_OAUTH_STATES = 1000


@dataclass
class GitHubSession:
    session_id: str
    access_token: str
    auth_method: str  # "oauth" | "pat"
    user: Dict[str, Any]
    created_at: float
    expires_at: float

    def __repr__(self) -> str:
        login = (self.user or {}).get("login")
        return (
            f"GitHubSession(auth_method={self.auth_method!r}, "
            f"user_login={login!r}, access_token='***', expires_at={self.expires_at})"
        )

    def to_public_dict(self) -> Dict[str, Any]:
        """Serialize session metadata ONLY (never emits access_token)."""
        return {
            "authenticated": True,
            "auth_method": self.auth_method,
            "user": {
                "login": self.user.get("login"),
                "name": self.user.get("name"),
                "avatar_url": self.user.get("avatar_url"),
                "html_url": self.user.get("html_url"),
            },
            "expires_at": self.expires_at,
        }


class GitHubSessionStore:
    """Thread-safe, bounded in-memory backend-only store for GitHub OAuth states and sessions."""

    def __init__(
        self,
        ttl_seconds: int = DEFAULT_SESSION_TTL_SECONDS,
        max_sessions: int = MAX_SESSIONS,
        max_states: int = MAX_OAUTH_STATES,
    ):
        self.ttl_seconds = ttl_seconds
        self.max_sessions = max_sessions
        self.max_states = max_states
        self._sessions: Dict[str, GitHubSession] = {}
        self._oauth_states: Dict[str, float] = {}
        self._lock = threading.Lock()

    def issue_oauth_state(self) -> str:
        now = time.time()
        state = secrets.token_urlsafe(24)
        with self._lock:
            self._prune_expired_locked(now)
            while len(self._oauth_states) >= self.max_states:
                oldest = min(self._oauth_states.keys(), key=lambda k: self._oauth_states[k])
                self._oauth_states.pop(oldest, None)
            self._oauth_states[state] = now + DEFAULT_STATE_TTL_SECONDS
        return state

    def consume_oauth_state(self, state: Optional[str]) -> bool:
        if not state or not isinstance(state, str):
            return False
        now = time.time()
        with self._lock:
            self._prune_expired_locked(now)
            exp = self._oauth_states.pop(state, None)
        return exp is not None and exp >= now

    def create_session(
        self,
        access_token: str,
        auth_method: str,
        user: Dict[str, Any],
    ) -> GitHubSession:
        now = time.time()
        sid = secrets.token_urlsafe(32)
        sess = GitHubSession(
            session_id=sid,
            access_token=access_token,
            auth_method=auth_method,
            user=user,
            created_at=now,
            expires_at=now + self.ttl_seconds,
        )
        with self._lock:
            self._prune_expired_locked(now)
            while len(self._sessions) >= self.max_sessions:
                oldest = min(self._sessions.keys(), key=lambda k: self._sessions[k].created_at)
                self._sessions.pop(oldest, None)
            self._sessions[sid] = sess
        return sess

    def get_session(self, sid: Optional[str]) -> Optional[GitHubSession]:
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
        for sid in [k for k, v in self._sessions.items() if v.expires_at < now]:
            self._sessions.pop(sid, None)
        for st in [k for k, exp in self._oauth_states.items() if exp < now]:
            self._oauth_states.pop(st, None)
