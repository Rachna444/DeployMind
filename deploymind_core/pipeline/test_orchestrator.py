import unittest
from unittest.mock import patch
from . import orchestrator as orchestrator_mod
from .orchestrator import DeployMindPipeline, run_pipeline, run_pipeline_to_json


class TestDeployMindPipeline(unittest.TestCase):
    def test_pipeline_dry_run_with_diff_marks_not_executed_and_blocks(self):
        diff_text = """diff --git a/app/worker_service/main.py b/app/worker_service/main.py
--- a/app/worker_service/main.py
+++ b/app/worker_service/main.py
+added line
"""
        pipeline = DeployMindPipeline(root_dir=".")
        report = pipeline.run_pipeline(diff_text=diff_text, execute_validations=False).to_dict()

        self.assertIn("changed_files", report)
        self.assertIn("affected_services", report)
        self.assertIn("blast_radius", report)
        self.assertIn("risk_score", report)
        self.assertIn("risk_level", report)
        self.assertIn("recommended_validations", report)
        self.assertIn("validation_results", report)
        self.assertIn("final_decision", report)
        self.assertIn("reason", report)

        self.assertEqual(report["risk_level"], "MEDIUM")
        self.assertEqual(report["validation_mode"], "dry_run")
        self.assertIn("worker_service", report["affected_services"])
        self.assertTrue(all(v == "NOT_EXECUTED" for v in report["validation_results"].values()))
        self.assertEqual(report["final_decision"], "BLOCKED")

    @patch.object(orchestrator_mod, "run_api_tests")
    @patch.object(orchestrator_mod, "run_health_checks")
    def test_pipeline_live_validations_pass_returns_canary(self, mock_health, mock_api):
        mock_health.return_value = {"status": "PASS", "results": []}
        mock_api.return_value = {"status": "PASS", "tests": []}
        diff_text = """diff --git a/app/worker_service/main.py b/app/worker_service/main.py
--- a/app/worker_service/main.py
+++ b/app/worker_service/main.py
+added line
"""
        pipeline = DeployMindPipeline(root_dir=".")
        report = pipeline.run_pipeline(diff_text=diff_text, execute_validations=True).to_dict()
        self.assertEqual(report["validation_mode"], "live_runtime")
        self.assertEqual(report["final_decision"], "CANARY")

    def test_pipeline_to_json(self):
        diff_text = """diff --git a/app/gateway/main.py b/app/gateway/main.py
--- a/app/gateway/main.py
+++ b/app/gateway/main.py
+added line
"""
        json_output = run_pipeline_to_json(diff_text=diff_text, execute_validations=False)
        self.assertIn('"final_decision"', json_output)
        self.assertIn('"risk_level"', json_output)
        self.assertIn('"blast_radius"', json_output)


if __name__ == "__main__":
    unittest.main()
