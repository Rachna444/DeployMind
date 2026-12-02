"""
GitHub REST & OAuth backend client for DeployMind.

Reads repository metadata, branches, pull requests, real PR/compare diffs,
and structural project files cleanly via GitHub API without executing untrusted repo code.
"""

from __future__ import annotations

import asyncio
import base64
import os
import posixpath
import re
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple
from urllib.parse import quote, urlencode

import httpx

from deploymind_core.project_analyzer.archive import (
    _is_ignored_path,
    _validate_and_normalize_member_path,
)


SAFE_NAME_RE = re.compile(r"^[A-Za-z0-9_.\-]+$")
SAFE_REF_RE = re.compile(r"^[A-Za-z0-9_.\-/]+$")

PRIORITY_FILE_NAMES = {
    "docker-compose.yml",
    "docker-compose.yaml",
    "compose.yml",
    "compose.yaml",
    "dockerfile",
    "package.json",
    "requirements.txt",
    "pyproject.toml",
    "pipfile",
    "go.mod",
    "cargo.toml",
    "pom.xml",
    "tsconfig.json",
}


class GitHubIntegrationError(RuntimeError):
    """Structured error raised when GitHub OAuth or API operations fail."""

    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.status_code = status_code


def _validate_owner_repo(owner: str, repo: str) -> Tuple[str, str]:
    o = (owner or "").strip()
    r = (repo or "").strip()
    if not SAFE_NAME_RE.match(o) or not SAFE_NAME_RE.match(r):
        raise GitHubIntegrationError("Invalid GitHub owner or repository name.", status_code=400)
    return o, r


def _validate_ref(ref: str) -> str:
    cleaned = (ref or "").strip()
    if not cleaned or ".." in cleaned or not SAFE_REF_RE.match(cleaned):
        raise GitHubIntegrationError(f"Invalid Git repository branch/ref: {ref!r}", status_code=400)
    return cleaned


def _files_payload_to_fallback_diff(files: List[Dict[str, Any]]) -> str:
    """Construct unified git diff blocks from GitHub `/files` patch payloads if raw diff is unavailable."""
    chunks: List[str] = []
    for f in files:
        filename = f.get("filename")
        patch = f.get("patch")
        if not filename:
            continue
        status = f.get("status", "modified")
        chunks.append(f"diff --git a/{filename} b/{filename}")
        if status == "added":
            chunks.append("new file mode 100644")
            chunks.append("--- /dev/null")
            chunks.append(f"+++ b/{filename}")
        elif status == "removed":
            chunks.append("deleted file mode 100644")
            chunks.append(f"--- a/{filename}")
            chunks.append("+++ /dev/null")
        else:
            chunks.append(f"--- a/{filename}")
            chunks.append(f"+++ b/{filename}")
        if patch:
            chunks.append(patch)
        else:
            chunks.append("@@ -1,1 +1,1 @@")
            chunks.append("+changed")
    return "\n".join(chunks)


class GitHubClient:
    """Async GitHub API & OAuth client running strictly on the DeployMind backend."""

    def __init__(
        self,
        api_base: Optional[str] = None,
        oauth_base: Optional[str] = None,
        client_factory: Optional[Callable[[], httpx.AsyncClient]] = None,
    ):
        self.api_base = (api_base or os.getenv("GITHUB_API_BASE", "https://api.github.com")).rstrip("/")
        self.oauth_base = (oauth_base or os.getenv("GITHUB_OAUTH_BASE", "https://github.com")).rstrip("/")
        self._client_factory = client_factory or (lambda: httpx.AsyncClient(timeout=15.0))

    @staticmethod
    def get_oauth_config() -> Tuple[str, str, str]:
        client_id = os.getenv("GITHUB_CLIENT_ID", "").strip()
        client_secret = os.getenv("GITHUB_CLIENT_SECRET", "").strip()
        redirect_uri = os.getenv(
            "GITHUB_REDIRECT_URI",
            "http://localhost:5173/api/gateway/github/oauth/callback",
        ).strip()
        return client_id, client_secret, redirect_uri

    @classmethod
    def oauth_configured(cls) -> bool:
        cid, csec, _ = cls.get_oauth_config()
        return bool(cid and csec)

    def build_oauth_authorize_url(self, state: str, scope: str = "read:user repo") -> str:
        cid, csec, redirect_uri = self.get_oauth_config()
        if not cid or not csec:
            raise GitHubIntegrationError(
                "GitHub OAuth App credentials (GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET) are not configured on the backend.",
                status_code=501,
            )
        query = urlencode(
            {
                "client_id": cid,
                "redirect_uri": redirect_uri,
                "scope": scope,
                "state": state,
            }
        )
        return f"{self.oauth_base}/login/oauth/authorize?{query}"

    async def exchange_oauth_code(self, code: str) -> str:
        cleaned_code = (code or "").strip()
        if not cleaned_code:
            raise GitHubIntegrationError("Missing GitHub OAuth authorization code.", status_code=400)
        cid, csec, redirect_uri = self.get_oauth_config()
        if not cid or not csec:
            raise GitHubIntegrationError(
                "GitHub OAuth App credentials are missing on the backend.",
                status_code=501,
            )
        try:
            async with self._client_factory() as client:
                res = await client.post(
                    f"{self.oauth_base}/login/oauth/access_token",
                    headers={"Accept": "application/json"},
                    data={
                        "client_id": cid,
                        "client_secret": csec,
                        "code": cleaned_code,
                        "redirect_uri": redirect_uri,
                    },
                )
        except httpx.RequestError as exc:
            raise GitHubIntegrationError(f"Failed to contact GitHub OAuth endpoint: {type(exc).__name__}", status_code=502) from exc
        if res.status_code >= 400:
            raise GitHubIntegrationError(
                f"GitHub OAuth token exchange failed (HTTP {res.status_code}).",
                status_code=502,
            )
        data = res.json()
        token = data.get("access_token")
        if not token:
            err_desc = data.get("error_description") or data.get("error") or "No access_token returned"
            raise GitHubIntegrationError(f"GitHub OAuth rejected authorization code: {err_desc}", status_code=401)
        return str(token)

    def _headers(self, token: Optional[str] = None, accept: str = "application/vnd.github+json") -> Dict[str, str]:
        hdrs = {
            "Accept": accept,
            "User-Agent": "DeployMind-Analyzer/1.0",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        effective = (token or os.getenv("GITHUB_TOKEN", "")).strip() or None
        if effective:
            if any(ch.isspace() for ch in effective):
                raise GitHubIntegrationError("Invalid GitHub token format.", status_code=400)
            hdrs["Authorization"] = f"Bearer {effective}"
        return hdrs

    async def _ensure_public_if_unauthenticated(
        self, owner: str, repo: str, token: Optional[str]
    ) -> None:
        """Prevent unauthenticated callers from reading private repos via server GITHUB_TOKEN."""
        if token is not None:
            return
        if not os.getenv("GITHUB_TOKEN", "").strip():
            return
        o, r = _validate_owner_repo(owner, repo)
        res = await self._request("GET", f"/repos/{o}/{r}", token=None)
        data = res.json()
        if isinstance(data, dict) and data.get("private"):
            raise GitHubIntegrationError(
                "Authentication required to access private GitHub repositories.",
                status_code=401,
            )

    async def _request(
        self,
        method: str,
        path: str,
        token: Optional[str] = None,
        accept: str = "application/vnd.github+json",
    ) -> httpx.Response:
        url = f"{self.api_base}{path}"
        try:
            async with self._client_factory() as client:
                res = await client.request(method, url, headers=self._headers(token=token, accept=accept))
        except httpx.RequestError as exc:
            raise GitHubIntegrationError(f"Failed to contact GitHub API: {exc}", status_code=502) from exc

        if res.status_code == 401:
            raise GitHubIntegrationError("GitHub authentication failed or token expired (HTTP 401).", status_code=401)
        if res.status_code == 403:
            remaining = res.headers.get("X-RateLimit-Remaining", "")
            msg = "GitHub API rate limit exceeded; connect with GitHub OAuth or PAT for higher quota." if remaining == "0" else "Access forbidden by GitHub API (HTTP 403)."
            raise GitHubIntegrationError(msg, status_code=403)
        if res.status_code == 404:
            raise GitHubIntegrationError("GitHub repository, branch, or pull request was not found (HTTP 404).", status_code=404)
        if res.status_code >= 400:
            raise GitHubIntegrationError(f"GitHub API error (HTTP {res.status_code}).", status_code=502)
        return res

    async def get_user(self, token: str) -> Dict[str, Any]:
        res = await self._request("GET", "/user", token=token)
        return res.json()

    async def list_repos(self, token: Optional[str] = None, owner: Optional[str] = None) -> List[Dict[str, Any]]:
        if token and not owner:
            res = await self._request("GET", "/user/repos?sort=updated&per_page=30&affiliation=owner,collaborator,organization_member", token=token)
        elif owner:
            if not SAFE_NAME_RE.match(owner.strip()):
                raise GitHubIntegrationError("Invalid GitHub owner/username.", status_code=400)
            res = await self._request("GET", f"/users/{quote(owner.strip())}/repos?sort=updated&per_page=30", token=token)
        else:
            raise GitHubIntegrationError(
                "Provide a GitHub owner/org to browse public repos or authenticate first.",
                status_code=400,
            )

        items = res.json()
        if not isinstance(items, list):
            return []
        return [
            {
                "full_name": r.get("full_name"),
                "name": r.get("name"),
                "owner": (r.get("owner") or {}).get("login"),
                "private": bool(r.get("private")),
                "default_branch": r.get("default_branch", "main"),
                "language": r.get("language"),
                "html_url": r.get("html_url"),
                "updated_at": r.get("updated_at"),
            }
            for r in items
        ]

    async def get_repo(self, owner: str, repo: str, token: Optional[str] = None) -> Dict[str, Any]:
        o, r = _validate_owner_repo(owner, repo)
        res = await self._request("GET", f"/repos/{o}/{r}", token=token)
        data = res.json()
        if token is None and os.getenv("GITHUB_TOKEN", "").strip() and isinstance(data, dict) and data.get("private"):
            raise GitHubIntegrationError(
                "Authentication required to access private GitHub repositories.",
                status_code=401,
            )
        return {
            "full_name": data.get("full_name"),
            "name": data.get("name"),
            "owner": (data.get("owner") or {}).get("login"),
            "private": bool(data.get("private")),
            "default_branch": data.get("default_branch", "main"),
            "language": data.get("language"),
            "html_url": data.get("html_url"),
        }

    async def list_branches(self, owner: str, repo: str, token: Optional[str] = None) -> List[Dict[str, Any]]:
        o, r = _validate_owner_repo(owner, repo)
        await self._ensure_public_if_unauthenticated(o, r, token)
        res = await self._request("GET", f"/repos/{o}/{r}/branches?per_page=50", token=token)
        branches = res.json()
        return [
            {
                "name": b.get("name"),
                "sha": (b.get("commit") or {}).get("sha"),
                "protected": bool(b.get("protected", False)),
            }
            for b in branches
            if isinstance(b, dict)
        ]

    async def list_pulls(
        self,
        owner: str,
        repo: str,
        state: str = "all",
        token: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        o, r = _validate_owner_repo(owner, repo)
        await self._ensure_public_if_unauthenticated(o, r, token)
        st = state if state in ("open", "closed", "all") else "all"
        res = await self._request("GET", f"/repos/{o}/{r}/pulls?state={st}&sort=updated&direction=desc&per_page=25", token=token)
        pulls = res.json()
        return [
            {
                "number": pr.get("number"),
                "title": pr.get("title"),
                "state": pr.get("state"),
                "author": (pr.get("user") or {}).get("login"),
                "head_ref": (pr.get("head") or {}).get("ref"),
                "head_sha": (pr.get("head") or {}).get("sha"),
                "base_ref": (pr.get("base") or {}).get("ref"),
                "base_sha": (pr.get("base") or {}).get("sha"),
                "html_url": pr.get("html_url"),
                "updated_at": pr.get("updated_at"),
            }
            for pr in pulls
            if isinstance(pr, dict)
        ]

    async def get_pr_bundle(
        self,
        owner: str,
        repo: str,
        pr_number: int,
        token: Optional[str] = None,
    ) -> Dict[str, Any]:
        o, r = _validate_owner_repo(owner, repo)
        await self._ensure_public_if_unauthenticated(o, r, token)
        pr_res = await self._request("GET", f"/repos/{o}/{r}/pulls/{pr_number}", token=token)
        pr_data = pr_res.json()

        files_res = await self._request("GET", f"/repos/{o}/{r}/pulls/{pr_number}/files?per_page=100", token=token)
        files_data = files_res.json() if isinstance(files_res.json(), list) else []

        diff_text = ""
        try:
            diff_res = await self._request(
                "GET",
                f"/repos/{o}/{r}/pulls/{pr_number}",
                token=token,
                accept="application/vnd.github.v3.diff",
            )
            diff_text = diff_res.text or ""
        except GitHubIntegrationError:
            diff_text = ""

        if "diff --git" not in diff_text and files_data:
            diff_text = _files_payload_to_fallback_diff(files_data)

        return {
            "pr": {
                "number": pr_data.get("number"),
                "title": pr_data.get("title"),
                "state": pr_data.get("state"),
                "author": (pr_data.get("user") or {}).get("login"),
                "head_ref": (pr_data.get("head") or {}).get("ref"),
                "head_sha": (pr_data.get("head") or {}).get("sha"),
                "base_ref": (pr_data.get("base") or {}).get("ref"),
                "base_sha": (pr_data.get("base") or {}).get("sha"),
                "html_url": pr_data.get("html_url"),
            },
            "base_ref": (pr_data.get("base") or {}).get("ref") or "main",
            "head_ref": (pr_data.get("head") or {}).get("sha") or (pr_data.get("head") or {}).get("ref") or "HEAD",
            "diff_text": diff_text,
            "changed_filenames": [f.get("filename") for f in files_data if f.get("filename")],
        }

    async def compare_branches(
        self,
        owner: str,
        repo: str,
        base: str,
        head: str,
        token: Optional[str] = None,
    ) -> Dict[str, Any]:
        o, r = _validate_owner_repo(owner, repo)
        await self._ensure_public_if_unauthenticated(o, r, token)
        b_clean = quote(_validate_ref(base), safe="/")
        h_clean = quote(_validate_ref(head), safe="/")

        cmp_res = await self._request("GET", f"/repos/{o}/{r}/compare/{b_clean}...{h_clean}", token=token)
        cmp_data = cmp_res.json()
        files_data = cmp_data.get("files") or []

        diff_text = ""
        try:
            diff_res = await self._request(
                "GET",
                f"/repos/{o}/{r}/compare/{b_clean}...{h_clean}",
                token=token,
                accept="application/vnd.github.v3.diff",
            )
            diff_text = diff_res.text or ""
        except GitHubIntegrationError:
            diff_text = ""

        if "diff --git" not in diff_text and files_data:
            diff_text = _files_payload_to_fallback_diff(files_data)

        return {
            "compare": {
                "status": cmp_data.get("status"),
                "ahead_by": cmp_data.get("ahead_by", 0),
                "behind_by": cmp_data.get("behind_by", 0),
                "total_commits": cmp_data.get("total_commits", 0),
                "html_url": cmp_data.get("html_url"),
            },
            "base_ref": base,
            "head_ref": head,
            "diff_text": diff_text,
            "changed_filenames": [f.get("filename") for f in files_data if f.get("filename")],
        }

    async def fetch_repo_snapshot(
        self,
        owner: str,
        repo: str,
        ref: str,
        target_dir: Path,
        token: Optional[str] = None,
        changed_hints: Optional[Iterable[str]] = None,
        max_files: int = 14,
    ) -> List[str]:
        """Download key repository structure/config/changed files statically into `target_dir`."""
        o, r = _validate_owner_repo(owner, repo)
        ref_clean = quote(_validate_ref(ref), safe="/")

        tree_res = await self._request("GET", f"/repos/{o}/{r}/git/trees/{ref_clean}?recursive=1", token=token)
        tree_items = tree_res.json().get("tree") or []

        hints = set(changed_hints or [])
        compose_or_docker: List[str] = []
        manifests: List[str] = []
        changed_matched: List[str] = []
        secondary: List[str] = []

        for item in tree_items:
            if not isinstance(item, dict) or item.get("type") != "blob":
                continue
            size = int(item.get("size") or 0)
            if size > 512 * 1024:
                continue
            try:
                rel = _validate_and_normalize_member_path(str(item.get("path", "")))
            except Exception:
                continue
            if not rel or _is_ignored_path(rel):
                continue

            base_lower = posixpath.basename(rel).lower()
            if base_lower in ("docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml") or base_lower.startswith("dockerfile"):
                compose_or_docker.append(rel)
            elif base_lower in PRIORITY_FILE_NAMES or ".github/workflows/" in rel.lower():
                manifests.append(rel)
            elif rel in hints:
                changed_matched.append(rel)
            else:
                _, ext = posixpath.splitext(base_lower)
                if ext in (".py", ".js", ".ts", ".jsx", ".tsx", ".go", ".yml", ".yaml"):
                    secondary.append(rel)

        to_fetch: List[str] = []
        for candidate in compose_or_docker + manifests + changed_matched + secondary:
            if candidate not in to_fetch:
                to_fetch.append(candidate)
            if len(to_fetch) >= max_files:
                break

        fetched_paths: List[str] = []
        hdrs = self._headers(token=token)
        resolved_target = target_dir.resolve()
        sem = asyncio.Semaphore(6)

        async def _download_one(client: httpx.AsyncClient, rel: str) -> Optional[str]:
            async with sem:
                try:
                    c_res = await client.get(
                        f"{self.api_base}/repos/{o}/{r}/contents/{quote(rel, safe='/')}?ref={ref_clean}",
                        headers=hdrs,
                    )
                    if c_res.status_code >= 400:
                        return None
                    c_data = c_res.json()
                except Exception:
                    return None
            if not isinstance(c_data, dict):
                return None
            raw_content = None
            if c_data.get("encoding") == "base64" and c_data.get("content"):
                try:
                    raw_content = base64.b64decode(c_data["content"])
                except Exception:
                    return None
            elif isinstance(c_data.get("content"), str):
                raw_content = c_data["content"].encode("utf-8")
            if raw_content is None:
                return None
            dest = (resolved_target / Path(*rel.split("/"))).resolve()
            dest.relative_to(resolved_target)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(raw_content)
            return rel

        async with self._client_factory() as client:
            results = await asyncio.gather(*(_download_one(client, rel) for rel in to_fetch))
        fetched_paths = [r for r in results if r is not None]
        return sorted(fetched_paths)
