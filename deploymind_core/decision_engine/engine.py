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
            isinstance(status, str) and status.strip().upper() in ("PASSED", "PASS", "SUCCESS", "OK")
        )

    @staticmethod
    def _is_not_executed_status(status: Any) -> bool:
        return status is None or (
            isinstance(status, str)
            and status.strip().upper() in ("NOT_EXECUTED", "SKIPPED", "PENDING", "DRY_RUN", "UNEXECUTED")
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

        # Enforce consistency between numeric risk_score and risk_level so high-score
        # changes can never be downgraded to LOW/SAFE.
        risk_level_upper = (risk_level or "LOW").strip().upper()
        if risk_level_upper not in ("LOW", "MEDIUM", "HIGH"):
            risk_level_upper = "HIGH"
        if risk_score >= 70:
            risk_level_upper = "HIGH"
        elif risk_score >= 35 and risk_level_upper == "LOW":
            risk_level_upper = "MEDIUM"

        passed_validations: List[str] = []
        failed_validations: List[str] = []
        not_executed_validations: List[str] = []
        missing_validations: List[str] = []

        if validation_results:
            if isinstance(validation_results, dict):
                for name, status in validation_results.items():
                    if self._is_passing_status(status):
                        passed_validations.append(name)
                    elif self._is_not_executed_status(status):
                        not_executed_validations.append(name)
                    else:
                        failed_validations.append(name)
            elif isinstance(validation_results, list):
                for item in validation_results:
                    if isinstance(item, dict):
                        name = str(item.get("name") or item.get("validation") or "unknown")
                        if "status" in item:
                            status = item["status"]
                        elif "passed" in item:
                            status = item["passed"]
                        else:
                            status = "NOT_EXECUTED"
                        if self._is_passing_status(status):
                            passed_validations.append(name)
                        elif self._is_not_executed_status(status):
                            not_executed_validations.append(name)
                        else:
                            failed_validations.append(name)
                    elif isinstance(item, str):
                        # A bare name without an explicit execution result cannot be assumed PASS.
                        not_executed_validations.append(item)

        executed_passed_or_failed = set(passed_validations) | set(failed_validations)

        # Enforce mandatory validations:
        # 1) Explicit list from ValidationAgent (or static inspection suite)
        # 2) In live runtime mode, require baseline checks per risk level and load_tests for HIGH risk
        if required_validations:
            baseline_required: List[str] = list(required_validations)
        elif allow_static_only:
            baseline_required = ["static_security_scan"]
        elif risk_level_upper == "HIGH":
            baseline_required = ["health_checks", "api_tests", "load_tests"]
        elif risk_level_upper == "MEDIUM":
            baseline_required = ["health_checks", "api_tests"]
        else:
            baseline_required = ["health_checks"]

        if not allow_static_only and risk_level_upper == "HIGH" and "load_tests" not in baseline_required:
            baseline_required.append("load_tests")

        not_exec_set = set(not_executed_validations)
        for req_name in baseline_required:
            if req_name not in executed_passed_or_failed and req_name not in not_exec_set:
                missing_validations.append(req_name)

        validation_mode = "static_only" if allow_static_only else "runtime"

        if failed_validations:
            decision = self.DECISION_BLOCKED
            failed_str = ", ".join(failed_validations)
            reason = (
                f"Deployment BLOCKED: {len(failed_validations)} required validation(s) failed ({failed_str})."
            )
            rollout_policy = dict(self.ROLLOUT_POLICIES["BLOCKED"])
        elif not_executed_validations or missing_validations or not passed_validations:
            decision = self.DECISION_BLOCKED
            unexecuted = list(dict.fromkeys(not_executed_validations + missing_validations))
            if unexecuted:
                unexec_str = ", ".join(unexecuted)
                reason = (
                    f"Deployment BLOCKED: mandatory validation(s) were not executed ({unexec_str})."
                )
            else:
                reason = "Deployment BLOCKED: no validation results were executed or provided."
            rollout_policy = dict(self.ROLLOUT_POLICIES["BLOCKED"])
        elif risk_level_upper == "LOW":
            decision = self.DECISION_SAFE
            if allow_static_only:
                reason = (
                    f"Static inspection passed (LOW risk score: {risk_score}): all {len(passed_validations)} "
                    f"static check(s) passed. Note: runtime health, API, and load tests were NOT executed (static-only mode)."
                )
            else:
                reason = (
                    f"Deployment marked SAFE: LOW risk level (score: {risk_score}) "
                    f"and all {len(passed_validations)} required runtime validation(s) passed successfully."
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
                        f"Note: runtime load_tests and health checks were NOT executed statically and must run in staging prior to promotion."
                    )
                else:
                    reason = (
                        f"Deployment routed to STRICT CANARY ({init_w}% initial traffic): HIGH risk level "
                        f"(score: {risk_score}) passed all {len(passed_validations)} required runtime validation(s) including load_tests. "
                        f"Gradual progression with strict monitoring and automatic rollback is enforced."
                    )
            else:
                if allow_static_only:
                    reason = (
                        f"Deployment routed to CANARY ({init_w}% initial traffic): MEDIUM risk level (score: {risk_score}) "
                        f"passed all {len(passed_validations)} static inspection check(s); runtime validations were NOT executed."
                    )
                else:
                    reason = (
                        f"Deployment routed to CANARY ({init_w}% initial traffic): MEDIUM risk level (score: {risk_score}) "
                        f"with all {len(passed_validations)} required runtime validation(s) passed."
                    )

        summary = {
            "passed_validations_count": len(passed_validations),
            "failed_validations_count": len(failed_validations),
            "not_executed_validations_count": len(not_executed_validations),
            "missing_validations_count": len(missing_validations),
            "passed_validations": passed_validations,
            "failed_validations": failed_validations,
            "not_executed_validations": not_executed_validations,
            "missing_validations": missing_validations,
            "validation_mode": validation_mode,
            "runtime_checks_executed": not allow_static_only,
        }

        return DecisionResult(
            decision=decision,
            reason=reason,
            risk_level=risk_level_upper,
            risk_score=risk_score,
            rollout_policy=rollout_policy,
            validation_mode=validation_mode,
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
