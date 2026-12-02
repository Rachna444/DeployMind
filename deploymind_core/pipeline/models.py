from dataclasses import dataclass, field
from typing import List, Dict, Any


@dataclass
class PipelineReport:
    changed_files: List[Dict[str, Any]]
    affected_services: List[str]
    blast_radius: Dict[str, Any]
    risk_score: float
    risk_level: str
    recommended_validations: List[str]
    validation_results: Dict[str, Any]
    final_decision: str  # "SAFE", "CANARY", "BLOCKED"
    reason: str
    summary: Dict[str, Any]
    risk_factors: List[Dict[str, Any]] = field(default_factory=list)
    validation_reasoning: List[str] = field(default_factory=list)
    validation_details: Dict[str, Any] = field(default_factory=dict)
    dependency_graph: Dict[str, Any] = field(default_factory=dict)
    rollout_policy: Dict[str, Any] = field(default_factory=dict)
    analysis_scope: str = "deploymind_cluster"
    validation_mode: str = "live_runtime"
    project_overview: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "changed_files": self.changed_files,
            "affected_services": self.affected_services,
            "blast_radius": self.blast_radius,
            "risk_score": self.risk_score,
            "risk_level": self.risk_level,
            "risk_factors": self.risk_factors,
            "recommended_validations": self.recommended_validations,
            "validation_reasoning": self.validation_reasoning,
            "validation_results": self.validation_results,
            "validation_details": self.validation_details,
            "final_decision": self.final_decision,
            "reason": self.reason,
            "rollout_policy": self.rollout_policy,
            "dependency_graph": self.dependency_graph,
            "summary": self.summary,
            "analysis_scope": self.analysis_scope,
            "validation_mode": self.validation_mode,
            "project_overview": self.project_overview,
        }
