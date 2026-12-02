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

    def test_canary_deploy_rejects_blocked_verdict(self):
        res = self.client.post("/canary/deploy", json={"decision": "BLOCKED", "risk_level": "HIGH"})
        self.assertEqual(res.status_code, 409)

    def test_canary_status_endpoint(self):
        res = self.client.get("/canary/status")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("state", data)
        self.assertIn("canary_weight", data)
        self.assertIn("rollout_history", data)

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


if __name__ == "__main__":
    unittest.main()
