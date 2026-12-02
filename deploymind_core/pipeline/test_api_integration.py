import os
import unittest
from unittest.mock import patch
from fastapi.testclient import TestClient

from app.gateway.main import app


SAFE_DIFF = """diff --git a/monitoring/prometheus/prometheus.yml b/monitoring/prometheus/prometheus.yml
index 1111111..2222222 100644
--- a/monitoring/prometheus/prometheus.yml
+++ b/monitoring/prometheus/prometheus.yml
@@ -1,4 +1,5 @@
 global:
   scrape_interval: 15s
   evaluation_interval: 15s
+  # test safe change
"""

CANARY_WORKER_DIFF = """diff --git a/app/worker_service/main.py b/app/worker_service/main.py
index 1111111..2222222 100644
--- a/app/worker_service/main.py
+++ b/app/worker_service/main.py
@@ -1,3 +1,5 @@
+# canary test comment
+# trace worker
"""

HIGH_RISK_DIFF = (
    "diff --git a/app/worker_service/main.py b/app/worker_service/main.py\n"
    "--- a/app/worker_service/main.py\n"
    "+++ b/app/worker_service/main.py\n"
    + "\n".join([f"+line_{i}" for i in range(25)])
    + "\ndiff --git a/docker-compose.yml b/docker-compose.yml\n"
    "deleted file mode 100644\n"
    "--- a/docker-compose.yml\n"
    "+++ /dev/null\n"
    "-version: '3.8'\n"
)


class TestGatewayAnalyzeIntegration(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)

    def test_health_endpoint(self):
        res = self.client.get("/health")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json(), {"status": "healthy"})

    def test_architecture_endpoint(self):
        res = self.client.get("/analyze/architecture")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("gateway", data["services"])
        self.assertIn("task_service", data["services"])
        self.assertIn("worker_service", data["services"])
        self.assertIn("task_service", data["graph"]["gateway"])
        self.assertIn("worker_service", data["graph"]["task_service"])

    def test_cors_allows_frontend_origin(self):
        res = self.client.options(
            "/analyze",
            headers={
                "Origin": "http://localhost:5173",
                "Access-Control-Request-Method": "POST",
            },
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.headers.get("access-control-allow-origin"), "http://localhost:5173")

    @patch("deploymind_core.pipeline.orchestrator.run_api_tests")
    @patch("deploymind_core.pipeline.orchestrator.run_health_checks")
    def test_safe_scenario(self, mock_health, mock_api):
        mock_health.return_value = {"status": "PASS", "results": []}
        mock_api.return_value = {"status": "PASS", "tests": []}

        res = self.client.post("/analyze", json={"diff_text": SAFE_DIFF, "execute_validations": True})
        self.assertEqual(res.status_code, 200)
        data = res.json()

        self.assertEqual(data["risk_level"], "LOW")
        self.assertLess(data["risk_score"], 35)
        self.assertEqual(data["final_decision"], "SAFE")
        self.assertTrue(len(data["risk_factors"]) > 0)
        self.assertIn("SAFE", data["reason"])

    @patch("deploymind_core.pipeline.orchestrator.run_api_tests")
    @patch("deploymind_core.pipeline.orchestrator.run_health_checks")
    def test_canary_scenario(self, mock_health, mock_api):
        mock_health.return_value = {"status": "PASS", "results": []}
        mock_api.return_value = {"status": "PASS", "tests": []}

        res = self.client.post("/analyze", json={"diff_text": CANARY_WORKER_DIFF, "execute_validations": True})
        self.assertEqual(res.status_code, 200)
        data = res.json()

        self.assertEqual(data["risk_level"], "MEDIUM")
        self.assertEqual(data["risk_score"], 60)
        self.assertEqual(data["final_decision"], "CANARY")
        self.assertIn("CANARY", data["reason"])
        self.assertIn("task_service", data["blast_radius"]["directly_affected_services"])
        self.assertIn("gateway", data["blast_radius"]["indirectly_affected_services"])
        self.assertFalse(data["canary_execution"]["traffic_splitting_active"])

    @patch("deploymind_core.pipeline.orchestrator.run_load_test")
    @patch("deploymind_core.pipeline.orchestrator.run_api_tests")
    @patch("deploymind_core.pipeline.orchestrator.run_health_checks")
    def test_high_risk_canary_triggers_load_tests(self, mock_health, mock_api, mock_load):
        mock_health.return_value = {"status": "PASS", "results": []}
        mock_api.return_value = {"status": "PASS", "tests": []}
        mock_load.return_value = {"status": "PASS", "success_rate": 100.0}

        res = self.client.post("/analyze", json={"diff_text": HIGH_RISK_DIFF, "execute_validations": True})
        self.assertEqual(res.status_code, 200)
        data = res.json()

        self.assertEqual(data["risk_level"], "HIGH")
        self.assertGreaterEqual(data["risk_score"], 70)
        self.assertIn("load_tests", data["recommended_validations"])
        self.assertEqual(data["final_decision"], "CANARY")
        self.assertEqual(data["rollout_policy"]["strategy"], "strict_canary")
        self.assertEqual(data["rollout_policy"]["initial_canary_weight"], 5)

    def test_canary_endpoints_require_auth_and_operator_role(self):
        for method_path in [
            ("POST", "/canary/deploy", {"decision": "CANARY", "risk_level": "MEDIUM"}),
            ("POST", "/canary/promote", None),
            ("POST", "/canary/rollback", None),
            ("POST", "/canary/reset", None),
            ("POST", "/canary/probe", {"count": 2}),
            ("POST", "/canary/fault", {"unhealthy": True}),
        ]:
            _, path, body = method_path
            res = self.client.post(path, json=body)
            self.assertEqual(res.status_code, 401, f"Expected 401 for unauthenticated {path}, got {res.status_code}")

        with patch.dict(
            os.environ,
            {"DEPLOYMIND_OPERATOR_TOKEN": "op-secret-token-xyz", "DEPLOYMIND_VIEWER_TOKEN": "view-token-xyz"},
            clear=False,
        ):
            # Viewer token is authenticated but forbidden (403) on deployment actions
            for path, body in [
                ("/canary/deploy", {"decision": "CANARY", "risk_level": "MEDIUM"}),
                ("/canary/promote", None),
                ("/canary/rollback", None),
                ("/canary/reset", None),
            ]:
                res = self.client.post(path, json=body, headers={"Authorization": "Bearer view-token-xyz"})
                self.assertEqual(res.status_code, 403, f"Expected 403 for viewer on {path}, got {res.status_code}")

            # Operator token can authenticate and reach business logic (BLOCKED -> 409)
            res = self.client.post(
                "/canary/deploy",
                json={"decision": "BLOCKED", "risk_level": "HIGH"},
                headers={"Authorization": "Bearer op-secret-token-xyz"},
            )
            self.assertEqual(res.status_code, 409)

            # Operator cookie session login/logout flow
            login_res = self.client.post("/auth/login", json={"token": "op-secret-token-xyz"})
            self.assertEqual(login_res.status_code, 200)
            self.assertTrue(login_res.json()["can_deploy"])
            self.assertNotIn("op-secret-token-xyz", login_res.text)

            reset_res = self.client.post("/canary/reset")
            self.assertEqual(reset_res.status_code, 200)

            logout_res = self.client.post("/auth/logout")
            self.assertEqual(logout_res.status_code, 200)
            self.assertEqual(self.client.post("/canary/reset").status_code, 401)

    def test_canary_status_endpoint(self):
        res = self.client.get("/canary/status")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("state", data)
        self.assertIn("canary_weight", data)
        self.assertIn("rollout_history", data)

    def test_metrics_endpoint_direct_200(self):
        res = self.client.get("/metrics", follow_redirects=False)
        self.assertEqual(res.status_code, 200)
        self.assertIn("http_requests_total", res.text)

    @patch("deploymind_core.pipeline.orchestrator.run_api_tests")
    @patch("deploymind_core.pipeline.orchestrator.run_health_checks")
    def test_blocked_scenario_when_validation_fails(self, mock_health, mock_api):
        mock_health.return_value = {"status": "FAIL", "failed_count": 1, "results": []}
        mock_api.return_value = {"status": "FAIL", "failed_count": 2, "tests": []}

        res = self.client.post("/analyze", json={"diff_text": SAFE_DIFF, "execute_validations": True})
        self.assertEqual(res.status_code, 200)
        data = res.json()

        self.assertEqual(data["final_decision"], "BLOCKED")
        self.assertIn("BLOCKED", data["reason"])

        # Tampering with client decision while referencing server analysis_id still blocks
        with patch.dict(os.environ, {"DEPLOYMIND_OPERATOR_TOKEN": "op-secret-token-xyz"}, clear=False):
            deploy_res = self.client.post(
                "/canary/deploy",
                json={"decision": "CANARY", "risk_level": "LOW", "analysis_id": data["analysis_id"]},
                headers={"Authorization": "Bearer op-secret-token-xyz"},
            )
            self.assertEqual(deploy_res.status_code, 409)

    def test_invalid_inputs_return_422(self):
        for payload in [
            {"diff_text": ""},
            {"diff_text": "   \n  "},
            {"diff_text": "random text not a git diff"},
            {},
            {"diff_text": 123},
        ]:
            res = self.client.post("/analyze", json=payload)
            self.assertEqual(res.status_code, 422, f"Expected 422 for payload {payload}, got {res.status_code}")

        with patch.dict(os.environ, {"DEPLOYMIND_OPERATOR_TOKEN": "op-secret-token-xyz"}, clear=False):
            hdr = {"Authorization": "Bearer op-secret-token-xyz"}
            for bad_canary in [
                {"steps": [50, 10]},
                {"risk_score": 150},
                {"decision": "BOGUS"},
                {"risk_level": "EXTREME"},
            ]:
                r = self.client.post("/canary/deploy", json=bad_canary, headers=hdr)
                self.assertEqual(r.status_code, 422, f"Expected 422 for canary payload {bad_canary}, got {r.status_code}")

            bad_fault = self.client.post("/canary/fault", json={"latency_ms": 999999}, headers=hdr)
            self.assertEqual(bad_fault.status_code, 422)

        bad_task = self.client.post("/tasks/..%2Fcanary%2Ffault/process")
        self.assertIn(bad_task.status_code, (404, 422))


if __name__ == "__main__":
    unittest.main()
