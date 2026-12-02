from dataclasses import dataclass, field
from typing import Dict, Any


@dataclass
class DecisionResult:
    decision: str  # "SAFE", "CANARY", "BLOCKED"
    reason: str
    risk_level: str
    risk_score: float
    summary: Dict[str, Any]
    rollout_policy: Dict[str, Any] = field(default_factory=dict)
    validation_mode: str = "runtime"

    def to_dict(self) -> Dict[str, Any]:
        return {
            "decision": self.decision,
            "reason": self.reason,
            "risk_level": self.risk_level,
            "risk_score": self.risk_score,
            "rollout_policy": self.rollout_policy,
            "validation_mode": self.validation_mode,
            "summary": self.summary,
        }
