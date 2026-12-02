import base64
import json
import os
import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

import app.gateway.main as gateway_main
from deploymind_core.github_client import GitHubClient, GITHUB_SESSION_COOKIE, GitHubSessionStore


FAKE_DIFF = """diff --git a/services/worker/processor.py b/services/worker/processor.py
index 1111111..2222222 100644
--- a/services/worker/processor.py
+++ b/services/worker/processor.py
@@ -1,3 +1,12 @@
 def handle(job):
+    # high impact change
+    return {"ok": True}
diff --git a/docker-compose.yml b/docker-compose.yml
index 3333333..4444444 100644
--- a/docker-compose.yml
+++ b/docker-compose.yml
@@ -1,3 +1,4 @@
 services:
+  # bump image config
"""


def _b64(text: str) -> str:
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


def _build_mock_transport() -> httpx.MockTransport:
    compose_yml = """services:
  gateway:
    build: ./services/gateway
    depends_on:
      - worker
  worker:
    build: ./services/worker
"""
    reqs = "fastapi==0.110.0\nredis==5.0.0\n"
    worker_py = "def handle(job):\n    return {'ok': True}\n"

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        accept = request.headers.get("accept", "")

        if request.url.host == "github.com" and path == "/login/oauth/access_token":
            return httpx.Response(200, json={"access_token": "gho_super_secret_token_value"})

        if path == "/user":
            if request.headers.get("authorization") != "Bearer gho_super_secret_token_value" and request.headers.get("authorization") != "Bearer pat_valid_secret_123":
                return httpx.Response(401, json={"message": "Bad credentials"})
            return httpx.Response(
                200,
                json={"login": "octo-dev", "name": "Octo Developer", "avatar_url": "https://avatars.githubusercontent.com/u/1", "html_url": "https://github.com/octo-dev"},
            )

        if path == "/user/repos":
            return httpx.Response(
                200,
                json=[{"full_name": "octo-dev/microservice-demo", "name": "microservice-demo", "owner": {"login": "octo-dev"}, "private": True, "default_branch": "main", "language": "Python", "html_url": "https://github.com/octo-dev/microservice-demo"}],
            )

        if path == "/repos/octo-dev/microservice-demo":
            return httpx.Response(200, json={"full_name": "octo-dev/microservice-demo", "name": "microservice-demo", "owner": {"login": "octo-dev"}, "private": True, "default_branch": "main", "language": "Python"})

        if path == "/repos/octo-dev/microservice-demo/branches":
            return httpx.Response(200, json=[{"name": "main", "commit": {"sha": "abc111"}, "protected": True}, {"name": "feat/worker-v2", "commit": {"sha": "def222"}, "protected": False}])

        if path == "/repos/octo-dev/microservice-demo/pulls":
            return httpx.Response(
                200,
                json=[{"number": 7, "title": "Update billing worker", "state": "open", "user": {"login": "octo-dev"}, "head": {"ref": "feat/worker-v2", "sha": "def222"}, "base": {"ref": "main", "sha": "abc111"}, "html_url": "https://github.com/octo-dev/microservice-demo/pull/7"}],
            )

        if path == "/repos/octo-dev/microservice-demo/pulls/7":
            if "vnd.github.v3.diff" in accept:
                return httpx.Response(200, text=FAKE_DIFF)
            return httpx.Response(
                200,
                json={"number": 7, "title": "Update billing worker", "state": "open", "user": {"login": "octo-dev"}, "head": {"ref": "feat/worker-v2", "sha": "def222"}, "base": {"ref": "main", "sha": "abc111"}},
            )

        if path == "/repos/octo-dev/microservice-demo/pulls/7/files":
            return httpx.Response(
                200,
                json=[{"filename": "services/worker/processor.py", "status": "modified"}, {"filename": "docker-compose.yml", "status": "modified"}],
            )

        if path == "/repos/octo-dev/microservice-demo/compare/main...feat/worker-v2":
            if "vnd.github.v3.diff" in accept:
                return httpx.Response(200, text=FAKE_DIFF)
            return httpx.Response(
                200,
                json={"status": "ahead", "ahead_by": 1, "behind_by": 0, "total_commits": 1, "files": [{"filename": "services/worker/processor.py", "status": "modified"}]},
            )

        if path == "/repos/octo-dev/microservice-demo/git/trees/def222" or path == "/repos/octo-dev/microservice-demo/git/trees/feat/worker-v2":
            return httpx.Response(
                200,
                json={
                    "tree": [
                        {"path": "docker-compose.yml", "type": "blob", "size": len(compose_yml)},
                        {"path": "services/worker/requirements.txt", "type": "blob", "size": len(reqs)},
                        {"path": "services/worker/processor.py", "type": "blob", "size": len(worker_py)},
                    ]
                },
            )

        if path == "/repos/octo-dev/microservice-demo/contents/docker-compose.yml":
            return httpx.Response(200, json={"encoding": "base64", "content": _b64(compose_yml)})
        if path == "/repos/octo-dev/microservice-demo/contents/services/worker/requirements.txt":
            return httpx.Response(200, json={"encoding": "base64", "content": _b64(reqs)})
        if path == "/repos/octo-dev/microservice-demo/contents/services/worker/processor.py":
            return httpx.Response(200, json={"encoding": "base64", "content": _b64(worker_py)})

        return httpx.Response(404, json={"message": f"Unhandled mock path: {path}"})

    return httpx.MockTransport(handler)


class TestGitHubBackendIntegration(unittest.TestCase):
    def setUp(self):
        gateway_main.github_session_store = GitHubSessionStore()
        self.transport = _build_mock_transport()
        self.gh_client = GitHubClient(
            api_base="https://api.github.com",
            oauth_base="https://github.com",
            client_factory=lambda: httpx.AsyncClient(transport=self.transport),
        )
        self.client = TestClient(gateway_main.app)

    def test_oauth_state_exchange_sets_httponly_cookie_and_never_leaks_token(self):
        env_patch = {
            "GITHUB_CLIENT_ID": "test_cid",
            "GITHUB_CLIENT_SECRET": "test_csecret",
            "GITHUB_REDIRECT_URI": "http://localhost:5173/api/gateway/github/oauth/callback",
            "FRONTEND_URL": "http://localhost:5173",
        }
        with patch.dict(os.environ, env_patch, clear=False):
            with patch.object(gateway_main, "_get_github_client", return_value=self.gh_client):
                login_res = self.client.get("/github/oauth/login?mode=json")
                self.assertEqual(login_res.status_code, 200)
                auth_url = login_res.json()["authorize_url"]
                self.assertIn("state=", auth_url)
                state = auth_url.split("state=")[1].split("&")[0]

                # Forged state must be rejected cleanly
                bad_cb = self.client.get("/github/oauth/callback?code=abc&state=forged_state", follow_redirects=False)
                self.assertEqual(bad_cb.status_code, 400)

                # Valid callback sets HttpOnly session cookie cleanly and redirects without secret
                cb = self.client.get(f"/github/oauth/callback?code=oauth_code_1&state={state}", follow_redirects=False)
                self.assertEqual(cb.status_code, 302)
                set_cookie = cb.headers.get("set-cookie", "")
                self.assertIn(GITHUB_SESSION_COOKIE, set_cookie)
                self.assertIn("HttpOnly", set_cookie)
                self.assertNotIn("gho_super_secret_token_value", cb.headers.get("location", ""))

                # Replay of used state must fail
                replay_cb = self.client.get(f"/github/oauth/callback?code=oauth_code_1&state={state}", follow_redirects=False)
                self.assertEqual(replay_cb.status_code, 400)

                # /github/status must reflect user WITHOUT leaking access token
                status_res = self.client.get("/github/status")
                self.assertEqual(status_res.status_code, 200)
                status_json = status_res.json()
                self.assertTrue(status_json["authenticated"])
                self.assertEqual(status_json["user"]["login"], "octo-dev")
                self.assertNotIn("gho_super_secret_token_value", json.dumps(status_json))

    def test_pat_session_connect_repos_pr_analysis_and_disconnect(self):
        with patch.object(gateway_main, "_get_github_client", return_value=self.gh_client):
            conn = self.client.post("/github/session/connect", json={"token": "pat_valid_secret_123"})
            self.assertEqual(conn.status_code, 200, conn.text)
            self.assertTrue(conn.json()["authenticated"])
            self.assertNotIn("pat_valid_secret_123", conn.text)

            repos = self.client.get("/github/repos")
            self.assertEqual(repos.status_code, 200)
            self.assertEqual(repos.json()["repos"][0]["full_name"], "octo-dev/microservice-demo")

            pulls = self.client.get("/github/repos/octo-dev/microservice-demo/pulls")
            self.assertEqual(pulls.status_code, 200)
            self.assertEqual(pulls.json()["pulls"][0]["number"], 7)

            analyze = self.client.post(
                "/github/analyze",
                json={"owner": "octo-dev", "repo": "microservice-demo", "pr_number": 7},
            )
            self.assertEqual(analyze.status_code, 200, analyze.text)
            body = analyze.json()
            self.assertEqual(body["analysis_scope"], "external_project")
            self.assertEqual(body["validation_mode"], "static_inspection")
            self.assertEqual(body["project_overview"]["project_name"], "octo-dev/microservice-demo")
            self.assertEqual(body["project_overview"]["baseline_mode"], "github_pr_diff")
            self.assertIn("gateway", body["blast_radius"]["directly_affected_services"])
            self.assertIn(body["final_decision"], ("SAFE", "CANARY"))

            # Branch compare endpoint & analysis
            cmp_res = self.client.get(
                "/github/repos/octo-dev/microservice-demo/compare",
                params={"base": "main", "head": "feat/worker-v2"},
            )
            self.assertEqual(cmp_res.status_code, 200)
            self.assertEqual(cmp_res.json()["compare"]["ahead_by"], 1)

            cmp_analyze = self.client.post(
                "/github/analyze",
                json={
                    "owner": "octo-dev",
                    "repo": "microservice-demo",
                    "base_branch": "main",
                    "head_branch": "feat/worker-v2",
                },
            )
            self.assertEqual(cmp_analyze.status_code, 200, cmp_analyze.text)

            # Disconnect clears cookie & revokes server session
            disc = self.client.post("/github/session/disconnect")
            self.assertEqual(disc.status_code, 200)
            self.assertFalse(disc.json()["authenticated"])
            post_disc = self.client.get("/github/status")
            self.assertFalse(post_disc.json()["authenticated"])

    def test_github_session_rbac_and_token_redaction(self):
        store = GitHubSessionStore()
        sess = store.create_session("gho_secret_abc_123456", "oauth", {"login": "octo-dev"})
        self.assertNotIn("gho_secret_abc_123456", repr(sess))
        self.assertNotIn("gho_secret_abc_123456", json.dumps(sess.to_public_dict()))

        with patch.object(gateway_main, "_get_github_client", return_value=self.gh_client):
            conn = self.client.post("/github/session/connect", json={"token": "pat_valid_secret_123"})
            self.assertEqual(conn.status_code, 200)

            # Without DEPLOYMIND_ALLOWED_GITHUB_USERS allowlist, GitHub user is viewer (403 on deploy)
            with patch.dict(os.environ, {"DEPLOYMIND_ALLOWED_GITHUB_USERS": ""}, clear=False):
                auth_res = self.client.get("/auth/status")
                self.assertTrue(auth_res.json()["authenticated"])
                self.assertEqual(auth_res.json()["role"], "viewer")
                self.assertFalse(auth_res.json()["can_deploy"])
                deny_res = self.client.post("/canary/reset")
                self.assertEqual(deny_res.status_code, 403)

            # With octo-dev in allowlist, operator role is granted
            with patch.dict(os.environ, {"DEPLOYMIND_ALLOWED_GITHUB_USERS": "octo-dev"}, clear=False):
                auth_res = self.client.get("/auth/status")
                self.assertEqual(auth_res.json()["role"], "operator")
                self.assertTrue(auth_res.json()["can_deploy"])
                ok_res = self.client.post("/canary/reset")
                self.assertEqual(ok_res.status_code, 200)

    def test_unauthenticated_caller_cannot_access_private_repo_via_server_token(self):
        with patch.dict(os.environ, {"GITHUB_TOKEN": "gho_super_secret_token_value"}, clear=False):
            with patch.object(gateway_main, "_get_github_client", return_value=self.gh_client):
                res = self.client.get("/github/repos/octo-dev/microservice-demo/pulls")
                self.assertEqual(res.status_code, 401)


if __name__ == "__main__":
    unittest.main()
