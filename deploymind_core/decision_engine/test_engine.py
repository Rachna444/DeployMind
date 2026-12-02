import unittest
from .engine import DecisionEngine, evaluate_decision, evaluate_decision_to_json


class TestDecisionEngine(unittest.TestCase):
    def setUp(self):
        self.engine = DecisionEngine()

    def test_low_risk_all_pass_returns_safe(self):
        validations = {"health_checks": "PASSED"}
        result = self.engine.make_decision(15.0, "LOW", validations).to_dict()

        self.assertEqual(result["decision"], "SAFE")
        self.assertEqual(result["risk_level"], "LOW")
        self.assertIn("SAFE", result["reason"])
        self.assertEqual(result["rollout_policy"]["strategy"], "direct")
        self.assertEqual(result["rollout_policy"]["initial_canary_weight"], 100)

    def test_medium_risk_all_pass_returns_canary(self):
        validations = {"health_checks": "PASSED", "api_tests": "PASSED"}
        result = self.engine.make_decision(55.0, "MEDIUM", validations).to_dict()

        self.assertEqual(result["decision"], "CANARY")
        self.assertEqual(result["risk_level"], "MEDIUM")
        self.assertIn("CANARY", result["reason"])
        self.assertEqual(result["rollout_policy"]["strategy"], "canary")
        self.assertEqual(result["rollout_policy"]["initial_canary_weight"], 10)

    def test_high_risk_all_pass_returns_canary(self):
        validations = {"health_checks": "PASSED", "api_tests": "PASSED", "load_tests": "PASSED"}
        result = self.engine.make_decision(100.0, "HIGH", validations).to_dict()

        self.assertEqual(result["decision"], "CANARY")
        self.assertEqual(result["risk_level"], "HIGH")
        self.assertIn("STRICT CANARY", result["reason"])
        self.assertEqual(result["rollout_policy"]["strategy"], "strict_canary")
        self.assertEqual(result["rollout_policy"]["initial_canary_weight"], 5)
        self.assertTrue(result["rollout_policy"]["mandatory_load_tests"])

    def test_high_risk_missing_mandatory_load_tests_returns_blocked(self):
        validations = {"health_checks": "PASSED", "api_tests": "PASSED"}
        result = self.engine.make_decision(95.0, "HIGH", validations).to_dict()

        self.assertEqual(result["decision"], "BLOCKED")
        self.assertIn("load_tests", result["summary"]["missing_validations"])
        self.assertIn("BLOCKED", result["reason"])

    def test_empty_validations_returns_blocked(self):
        result = self.engine.make_decision(10.0, "LOW", {}).to_dict()
        self.assertEqual(result["decision"], "BLOCKED")
        self.assertIn("BLOCKED", result["reason"])

    def test_missing_explicit_required_validation_returns_blocked(self):
        result = self.engine.make_decision(
            45.0,
            "MEDIUM",
            {"health_checks": "PASS"},
            required_validations=["health_checks", "api_tests", "dependency_validation"],
        ).to_dict()
        self.assertEqual(result["decision"], "BLOCKED")
        self.assertIn("api_tests", result["summary"]["missing_validations"])

    def test_any_failed_validation_returns_blocked(self):
        validations = {"health_checks": "PASSED", "api_tests": "FAILED"}

        result_low = self.engine.make_decision(10.0, "LOW", validations).to_dict()
        self.assertEqual(result_low["decision"], "BLOCKED")
        self.assertIn("BLOCKED", result_low["reason"])

        result_med = self.engine.make_decision(50.0, "MEDIUM", validations).to_dict()
        self.assertEqual(result_med["decision"], "BLOCKED")

        result_high = self.engine.make_decision(80.0, "HIGH", validations).to_dict()
        self.assertEqual(result_high["decision"], "BLOCKED")

    def test_convenience_function(self):
        json_output = evaluate_decision_to_json(20.0, "LOW", {"health_checks": "PASSED"})
        self.assertIn('"decision": "SAFE"', json_output)
        self.assertIn('"reason"', json_output)


if __name__ == "__main__":
    unittest.main()
