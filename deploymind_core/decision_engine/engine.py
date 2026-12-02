import json
import sys
from typing import Dict, List, Any, Optional, Union

try:
    from .models import DecisionResult
except ImportError:
    from models import DecisionResult


class DecisionEngine:
    """Evaluates risk metrics and mandatory validation results to issue deployment decisions (SAFE, CANARY, BLOCKED).

    Policy:
    - BLOCKED: Any required validation failed, NO validation results were provided, or any explicitly
      required validation (including load_tests for HIGH risk) was missing/not executed.
    - SAFE: LOW risk (< 35) AND all required validations passed.
    - CANARY: MEDIUM risk (35..69) OR HIGH risk (70..100) AND all required validations (including
      load_tests for HIGH risk) passed. HIGH risk enforces a stricter initial canary profile (5% start,
      1% max error rate vs 10% start, 5% max error rate for MEDIUM).
    """

    DECISION_SAFE = "SAFE"
    DECISION_CANARY = "CANARY"
    DECISION_BLOCKED = "BLOCKED"

    ROLLOUT_POLICIES: Dict[str, Dict[str, Any]] = {
        "LOW": {
            "strategy": "direct",
            "initial_canary_weight": 100,
            "steps": [100],
            "step_interval_seconds": 0,
            "max_error_rate_pct": 5.0,
            "max_latency_ms": 2000,
            "requires_monitoring": False,
        },
        "MEDIUM": {
            "strategy": "canary",
            "initial_canary_weight": 10,
            "steps": [10, 25, 50, 100],
            "step_interval_seconds": 3,
            "max_error_rate_pct": 5.0,
            "max_latency_ms": 1500,
            "requires_monitoring": True,
        },
        "HIGH": {
            "strategy": "strict_canary",
            "initial_canary_weight": 5,
            "steps": [5, 15, 50, 100],
            "step_interval_seconds": 3,
            "max_error_rate_pct": 1.0,
            "max_latency_ms": 1000,
            "requires_monitoring": True,
            "mandatory_load_tests": True,
        },
        "BLOCKED": {
            "strategy": "blocked",
            "initial_canary_weight": 0,
            "steps": [],
            "step_interval_seconds": 0,
            "max_error_rate_pct": 0.0,
            "max_latency_ms": 0,
            "requires_monitoring": False,
        },
    }

    @staticmethod
    def _is_passing_status(status: Any) -> bool:
        return status is True or (
            isinstance(status, str) and status.upper() in ("PASSED", "PASS", "SUCCESS", "TRUE", "OK")
        )

    def make_decision(
        self,
        risk_score: float = 0.0,
        risk_level: str = "LOW",
        validation_results: Optional[Union[Dict[str, Any], List[Any]]] = None,
        risk_assessment: Optional[Dict[str, Any]] = None,
        required_validations: Optional[List[str]] = None,
        allow_static_only: bool = False,
    ) -> DecisionResult:
        if risk_assessment:
            risk_level = risk_assessment.get("risk_level", risk_level)
            risk_score = risk_assessment.get("risk_score", risk_score)

        risk_level_upper = (risk_level or "LOW").upper()

        passed_validations: List[str] = []
        failed_validations: List[str] = []
        missing_validations: List[str] = []

        if validation_results:
            if isinstance(validation_results, dict):
                for name, status in validation_results.items():
                    if self._is_passing_status(status):
                        passed_validations.append(name)
                    else:
                        failed_validations.append(name)
            elif isinstance(validation_results, list):
                for item in validation_results:
                    if isinstance(item, dict):
                        name = item.get("name") or item.get("validation") or "unknown"
                        status = item.get("status") if "status" in item else item.get("passed", True)
                        if self._is_passing_status(status):
                            passed_validations.append(str(name))
                        else:
                            failed_validations.append(str(name))
                    elif isinstance(item, str):
                        passed_validations.append(item)

        executed_set = set(passed_validations) | set(failed_validations)

        # Enforce mandatory validations:
        # 1) Explicit list from ValidationAgent (or static inspection suite)
        # 2) In live runtime mode, require health_checks baseline and load_tests for HIGH risk
        baseline_required: List[str] = list(required_validations) if required_validations else ["health_checks"]
        if not allow_static_only and risk_level_upper == "HIGH" and "load_tests" not in baseline_required:
            baseline_required.append("load_tests")

        for req_name in baseline_required:
            if req_name not in executed_set:
                missing_validations.append(req_name)

        if failed_validations:
            decision = self.DECISION_BLOCKED
            failed_str = ", ".join(failed_validations)
            reason = (
                f"Deployment BLOCKED: {len(failed_validations)} required validation(s) failed ({failed_str})."
            )
            rollout_policy = dict(self.ROLLOUT_POLICIES["BLOCKED"])
        elif not passed_validations or missing_validations:
            decision = self.DECISION_BLOCKED
            if missing_validations:
                missing_str = ", ".join(missing_validations)
                reason = (
                    f"Deployment BLOCKED: mandatory validation(s) were not executed ({missing_str})."
                )
            else:
                reason = "Deployment BLOCKED: no validation results were executed or provided."
            rollout_policy = dict(self.ROLLOUT_POLICIES["BLOCKED"])
        elif risk_level_upper == "LOW":
            decision = self.DECISION_SAFE
            reason = (
                f"Deployment marked SAFE: LOW risk level (score: {risk_score}) "
                f"and all {len(passed_validations)} required validation(s) passed successfully."
            )
            rollout_policy = dict(self.ROLLOUT_POLICIES["LOW"])
        else:
            decision = self.DECISION_CANARY
            rollout_policy = dict(
                self.ROLLOUT_POLICIES["HIGH"] if risk_level_upper == "HIGH" else self.ROLLOUT_POLICIES["MEDIUM"]
            )
            init_w = rollout_policy["initial_canary_weight"]
            if risk_level_upper == "HIGH":
                if allow_static_only:
                    reason = (
                        f"Deployment routed to STRICT CANARY ({init_w}% initial traffic): HIGH risk level "
                        f"(score: {risk_score}) passed all {len(passed_validations)} static inspection check(s). "
                        f"Note: runtime load_tests were not executed statically and should run in staging prior to full promotion."
                    )
                else:
                    reason = (
                        f"Deployment routed to STRICT CANARY ({init_w}% initial traffic): HIGH risk level "
                        f"(score: {risk_score}) passed all {len(passed_validations)} required validation(s) including load_tests. "
                        f"Gradual progression with strict monitoring and automatic rollback is enforced."
                    )
            else:
                reason = (
                    f"Deployment routed to CANARY ({init_w}% initial traffic): MEDIUM risk level (score: {risk_score}) "
                    f"with all {len(passed_validations)} required validation(s) passed."
                )

        summary = {
            "passed_validations_count": len(passed_validations),
            "failed_validations_count": len(failed_validations),
            "missing_validations_count": len(missing_validations),
            "passed_validations": passed_validations,
            "failed_validations": failed_validations,
            "missing_validations": missing_validations,
        }

        return DecisionResult(
            decision=decision,
            reason=reason,
            risk_level=risk_level_upper,
            risk_score=risk_score,
            rollout_policy=rollout_policy,
            summary=summary,
        )


def evaluate_decision(
    risk_score: float = 0.0,
    risk_level: str = "LOW",
    validation_results: Optional[Union[Dict[str, Any], List[Any]]] = None,
    risk_assessment: Optional[Dict[str, Any]] = None,
    required_validations: Optional[List[str]] = None,
) -> Dict[str, Any]:
    engine = DecisionEngine()
    return engine.make_decision(
        risk_score=risk_score,
        risk_level=risk_level,
        validation_results=validation_results,
        risk_assessment=risk_assessment,
        required_validations=required_validations,
    ).to_dict()


def evaluate_decision_to_json(
    risk_score: float = 0.0,
    risk_level: str = "LOW",
    validation_results: Optional[Union[Dict[str, Any], List[Any]]] = None,
    risk_assessment: Optional[Dict[str, Any]] = None,
    required_validations: Optional[List[str]] = None,
    indent: int = 2,
) -> str:
    engine = DecisionEngine()
    result = engine.make_decision(
        risk_score=risk_score,
        risk_level=risk_level,
        validation_results=validation_results,
        risk_assessment=risk_assessment,
        required_validations=required_validations,
    )
    return json.dumps(result.to_dict(), indent=indent)


if __name__ == "__main__":
    engine = DecisionEngine()
    sample_val = {"health_checks": "PASSED", "api_tests": "PASSED"}
    print(json.dumps(engine.make_decision(55.0, "MEDIUM", sample_val).to_dict(), indent=2))
