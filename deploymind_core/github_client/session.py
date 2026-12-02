"""
Backend-only GitHub credential & OAuth session management.

Security guarantees:
- OAuth client secrets and GitHub access tokens NEVER leave the backend.
- Browser receives only an opaque, high-entropy `HttpOnly` session ID cookie.
- CSRF `state` parameters for OAuth authorization expire quickly and are single-use.
"""

from __future__ import annotations

import secrets
import time
from dataclasses import dataclass
from typing import Any, Dict, Optional


GITHUB_SESSION_COOKIE = "deploymind_gh_sid"
DEFAULT_SESSION_TTL_SECONDS = 3600 * 4  # 4 hours
DEFAULT_STATE_TTL_SECONDS = 600  # 10 minutes


@dataclass
class GitHubSession:
    session_id: str
    access_token: str
    auth_method: str  # "oauth" | "pat"
    user: Dict[str, Any]
    created_at: float
    expires_at: float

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
    """In-memory backend-only store for GitHub OAuth states and authenticated sessions."""

    def __init__(self, ttl_seconds: int = DEFAULT_SESSION_TTL_SECONDS):
        self.ttl_seconds = ttl_seconds
        self._sessions: Dict[str, GitHubSession] = {}
        self._oauth_states: Dict[str, float] = {}

    def issue_oauth_state(self) -> str:
        self._prune_expired()
        state = secrets.token_urlsafe(24)
        self._oauth_states[state] = time.time() + DEFAULT_STATE_TTL_SECONDS
        return state

    def consume_oauth_state(self, state: Optional[str]) -> bool:
        self._prune_expired()
        if not state:
            return False
        exp = self._oauth_states.pop(state, None)
        return exp is not None and exp >= time.time()

    def create_session(
        self,
        access_token: str,
        auth_method: str,
        user: Dict[str, Any],
    ) -> GitHubSession:
        self._prune_expired()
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
        self._sessions[sid] = sess
        return sess

    def get_session(self, sid: Optional[str]) -> Optional[GitHubSession]:
        self._prune_expired()
        if not sid:
            return None
        sess = self._sessions.get(sid)
        if not sess or sess.expires_at < time.time():
            self._sessions.pop(sid, None)
            return None
        return sess

    def revoke_session(self, sid: Optional[str]) -> None:
        if sid:
            self._sessions.pop(sid, None)

    def _prune_expired(self) -> None:
        now = time.time()
        for sid in [k for k, v in self._sessions.items() if v.expires_at < now]:
            self._sessions.pop(sid, None)
        for st in [k for k, exp in self._oauth_states.items() if exp < now]:
            self._oauth_states.pop(st, None)
