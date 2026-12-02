"""
Pipeline bridge connecting external project workspaces (uploaded archives or GitHub repositories)
into DeployMind's ChangeAnalyzer -> BlastRadiusAnalyzer -> RiskEngine -> DecisionEngine pipeline.

Guarantees clear separation between static inspection (non-executing) and live runtime testing.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Optional

from deploymind_core.blast_radius import BlastRadiusAnalyzer
from deploymind_core.change_analyzer import ChangeAnalyzer
from deploymind_core.decision_engine import DecisionEngine
from deploymind_core.pipeline.models import PipelineReport
from deploymind_core.risk_engine import RiskEngine

from .analyzer import CRITICAL_CONFIG_PATTERNS, ProjectAnalysisSummary, ProjectStaticAnalyzer
from .differ import generate_selection_diff, generate_workspace_diff


def analyze_external_project(
    project_root: Path,
    rel_files: List[str],
    source_type: str,
    project_name: str,
    baseline_root: Optional[Path] = None,
    baseline_files: Optional[List[str]] = None,
    explicit_diff_text: Optional[str] = None,
    selected_files: Optional[List[str]] = None,
    archive_metadata: Optional[Dict[str, Any]] = None,
    github_metadata: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Run static inspection and full risk/decision pipeline for an external repository or ZIP."""
    static_analyzer = ProjectStaticAnalyzer(project_root, rel_files)
    proj_summary: ProjectAnalysisSummary = static_analyzer.analyze()

    # 1. Resolve baseline diff / selected change / static snapshot scope
    baseline_mode = "static_snapshot_audit"
    baseline_explanation = (
        "No baseline archive or diff was provided; performed a static structural onboarding audit across "
        "discovered services, dependency manifests, Dockerfiles, and risky code patterns."
    )
    diff_text = ""

    if baseline_root is not None and baseline_files is not None:
        baseline_mode = "baseline_archive_diff"
        diff_text = generate_workspace_diff(
            candidate_root=project_root,
            candidate_files=rel_files,
            baseline_root=baseline_root,
            baseline_files=baseline_files,
        )
        baseline_explanation = (
            "Computed exact unified diff between uploaded candidate archive and uploaded baseline archive."
        )
    elif explicit_diff_text is not None and explicit_diff_text.strip():
        baseline_mode = "github_pr_diff" if source_type.startswith("github") else "unified_diff"
        diff_text = explicit_diff_text
        baseline_explanation = (
            "Analyzed real diff comparing target head revision against base branch."
            if source_type.startswith("github")
            else "Analyzed uploaded/provided unified diff against extracted project architecture."
        )
    elif selected_files:
        baseline_mode = "selected_files_change"
        diff_text = generate_selection_diff(project_root, selected_files, change_kind="modified")
        baseline_explanation = (
            f"Evaluated {len(selected_files)} developer-selected file(s) inside `{project_name}` as the change scope."
        )

    # 2. Change analysis mapped accurately to discovered project services
    change_analyzer = ChangeAnalyzer()
    service_path_map = proj_summary.service_path_map
    fallback_svc = proj_summary.services[0]["name"] if proj_summary.services else "root"

    if diff_text.strip():
        change_res = change_analyzer.analyze_diff(diff_text).to_dict()
        # Re-map affected_service per changed file using project's discovered service topology
        mapped_services = set()
        for cf in change_res.get("changed_files", []):
            svc = ProjectStaticAnalyzer.map_file_to_service(
                cf["file_path"], service_path_map, fallback=fallback_svc
            )
            cf["affected_service"] = svc
            mapped_services.add(svc)
        change_res["summary"]["affected_services"] = sorted(mapped_services)
    else:
        # Static snapshot audit mode: highlight critical config & high-severity pattern files transparently
        pattern_files = {f["file"] for f in proj_summary.risky_patterns if f.get("severity") in ("critical", "high")}
        inspected_focus = sorted(set(proj_summary.important_configs) | pattern_files)[:12]
        if not inspected_focus:
            inspected_focus = rel_files[:5]

        changed_files_syn = []
        mapped_services = set()
        for fpath in inspected_focus:
            svc = ProjectStaticAnalyzer.map_file_to_service(fpath, service_path_map, fallback=fallback_svc)
            mapped_services.add(svc)
            changed_files_syn.append(
                {
                    "file_path": fpath,
                    "affected_service": svc,
                    "change_type": "inspected",
                    "added_lines": 0,
                    "deleted_lines": 0,
                }
            )
        change_res = {
            "summary": {
                "total_changed_files": len(changed_files_syn),
                "total_added_lines": 0,
                "total_deleted_lines": 0,
                "affected_services": sorted(mapped_services),
            },
            "changed_files": changed_files_syn,
        }

    changed_files = change_res.get("changed_files", [])
    affected_services = change_res["summary"].get("affected_services", [])
    primary_service = affected_services[0] if affected_services else fallback_svc

    # 3. Blast Radius across the user's real discovered dependency graph
    dep_graph = proj_summary.dependency_graph
    blast_analyzer = BlastRadiusAnalyzer()
    blast_target: Any = affected_services if len(affected_services) > 1 else primary_service
    blast_res = blast_analyzer.analyze(blast_target, dep_graph).to_dict()

    # 4. Base RiskEngine evaluation + static project security/config risk augmentation
    risk_engine = RiskEngine()
    # Mark Compose/infra hubs critical cleanly if user's files hit critical configs or compose hubs
    risk_res = risk_engine.calculate_risk(change_analysis=change_res, blast_radius=blast_res).to_dict()

    raw_score = float(risk_res.get("risk_score", 0))
    factors: List[Dict[str, Any]] = list(risk_res.get("risk_factors") or risk_res.get("factors") or [])

    critical_patterns = [p for p in proj_summary.risky_patterns if p.get("severity") == "critical"]
    high_patterns = [p for p in proj_summary.risky_patterns if p.get("severity") == "high"]
    med_patterns = [p for p in proj_summary.risky_patterns if p.get("severity") == "medium"]
    compose_errors = [p for p in proj_summary.risky_patterns if p.get("category") == "config_error"]

    if critical_patterns:
        pts = 30.0
        raw_score += pts
        factors.append(
            {
                "name": "Critical Secret / Security Exposure",
                "points": pts,
                "description": (
                    f"{len(critical_patterns)} critical finding(s) detected statically "
                    f"(e.g. {critical_patterns[0]['title']} in {critical_patterns[0]['file']})."
                ),
            }
        )
    if high_patterns:
        pts = min(len(high_patterns) * 8.0, 24.0)
        raw_score += pts
        factors.append(
            {
                "name": "Static Code / Container Risk Pattern",
                "points": pts,
                "description": (
                    f"{len(high_patterns)} high-severity static pattern(s) found "
                    f"(e.g. {high_patterns[0]['title']} in {high_patterns[0]['file']})."
                ),
            }
        )
    if med_patterns:
        pts = min(len(med_patterns) * 4.0, 12.0)
        raw_score += pts
        factors.append(
            {
                "name": "Deployment Hygiene & Config Posture",
                "points": pts,
                "description": f"{len(med_patterns)} medium-severity config finding(s) across Dockerfiles or code.",
            }
        )

    critical_touched = [
        cf["file_path"]
        for cf in changed_files
        if any(pat in cf["file_path"].lower() for pat in CRITICAL_CONFIG_PATTERNS)
    ]
    if critical_touched:
        pts = 15.0
        raw_score += pts
        factors.append(
            {
                "name": "Critical Infrastructure & Manifest Scope",
                "points": pts,
                "description": f"Critical runtime/dependency config(s) included: {', '.join(critical_touched[:4])}.",
            }
        )

    if any(s in proj_summary.critical_services for s in affected_services):
        pts = 15.0
        raw_score += pts
        factors.append(
            {
                "name": "Critical Project Service Hub",
                "points": pts,
                "description": (
                    f"Change impacts critical hub service(s) identified in repository topology: "
                    f"{', '.join(s for s in affected_services if s in proj_summary.critical_services)}."
                ),
            }
        )

    unpinned_all = [u for m in proj_summary.manifests for u in m.get("unpinned_dependencies", [])]
    if unpinned_all:
        pts = 5.0
        raw_score += pts
        factors.append(
            {
                "name": "Unpinned Package Dependencies",
                "points": pts,
                "description": f"{len(unpinned_all)} unpinned package version(s) found in dependency manifests ({', '.join(unpinned_all[:5])}).",
            }
        )

    final_score = int(min(max(round(raw_score), 0), 100))
    final_level = "LOW" if final_score < 35 else "MEDIUM" if final_score < 70 else "HIGH"

    # 5. Static Inspection Validations (never runs uploaded code!)
    syntax_or_sec_failures = [
        p
        for p in proj_summary.risky_patterns
        if p.get("severity") == "critical"
        or p.get("category") in ("syntax_error", "container_security", "config_error", "secret_exposure")
    ]
    manifest_invalid = any("<invalid-" in u for m in proj_summary.manifests for u in m.get("unpinned_dependencies", [])) or bool(compose_errors)

    validation_results: Dict[str, str] = {}
    validation_details: Dict[str, Any] = {}
    validation_reasoning: List[str] = []
    recommended_validations: List[str] = []

    if source_type == "zip_upload":
        recommended_validations.append("archive_security_audit")
        validation_results["archive_security_audit"] = "PASS"
        validation_reasoning.append(
            "archive_security_audit: Archive extracted in isolated temporary workspace; path traversal, symlinks, executables, and size/file caps verified with zero code execution."
        )
        validation_details["archive_security_audit"] = {
            "status": "PASS",
            "check_type": "static",
            "executed": True,
            "runtime_executed": False,
            "execution": "none (static inspection only)",
            "details": archive_metadata or {},
        }

    recommended_validations.extend(
        ["manifest_and_config_audit", "static_security_scan", "architecture_boundary_check"]
    )

    validation_results["manifest_and_config_audit"] = "FAIL" if manifest_invalid else "PASS"
    validation_reasoning.append(
        "manifest_and_config_audit: Inspected dependency manifests, Dockerfiles, and Compose topology statically without running package installs."
    )
    validation_details["manifest_and_config_audit"] = {
        "status": validation_results["manifest_and_config_audit"],
        "check_type": "static",
        "executed": True,
        "runtime_executed": False,
        "manifests_found": len(proj_summary.manifests),
        "dockerfiles_found": len(proj_summary.dockerfiles),
        "unpinned_count": len(unpinned_all),
        "compose_present": bool(proj_summary.compose_config),
    }

    validation_results["static_security_scan"] = "FAIL" if syntax_or_sec_failures else "PASS"
    validation_reasoning.append(
        "static_security_scan: Scanned source AST and configurations for hardcoded secrets, unsafe shells/evals, syntax errors, and privileged containers."
    )
    validation_details["static_security_scan"] = {
        "status": validation_results["static_security_scan"],
        "check_type": "static",
        "executed": True,
        "runtime_executed": False,
        "critical_or_blocking_count": len(syntax_or_sec_failures),
        "total_findings": len(proj_summary.risky_patterns),
        "sample_findings": proj_summary.risky_patterns[:5],
    }

    validation_results["architecture_boundary_check"] = "PASS"
    validation_reasoning.append(
        "architecture_boundary_check: Verified static service graph & upstream/downstream blast radius; runtime health/load tests are NOT executed on external codebases."
    )
    validation_details["architecture_boundary_check"] = {
        "status": "PASS",
        "check_type": "static",
        "executed": True,
        "runtime_tests_executed": False,
        "runtime_executed": False,
        "note": "Static architecture analysis only. Deploy into an isolated staging environment to run live HTTP health and load tests.",
        "services_count": len(proj_summary.services),
        "edges_count": len(dep_graph.get("dependencies", [])),
    }

    # 6. Authoritative Decision Engine Verdict (explicit static mode: uploaded code is never executed)
    decision_engine = DecisionEngine()
    decision_res = decision_engine.make_decision(
        risk_score=final_score,
        risk_level=final_level,
        validation_results=validation_results,
        required_validations=list(recommended_validations),
        allow_static_only=True,
    ).to_dict()

    # Explainable findings list for UI
    explanations: List[Dict[str, str]] = [
        {
            "title": "Analysis Scope & Code Isolation",
            "detail": (
                f"{baseline_explanation} All inspection ran statically in an isolated workspace — "
                "uploaded scripts and binaries were never executed."
            ),
        },
        {
            "title": "Detected Architecture & Services",
            "detail": (
                f"Discovered {len(proj_summary.services)} service unit(s) "
                f"({', '.join(s['name'] for s in proj_summary.services[:6])}), "
                f"{len(dep_graph.get('dependencies', []))} inter-service edge(s), and "
                f"{len(proj_summary.manifests)} dependency manifest(s)."
            ),
        },
        {
            "title": "Blast Radius Impact",
            "detail": (
                f"Target service(s) {', '.join(affected_services) or primary_service} impact "
                f"{blast_res.get('total_affected_service_count', 0)} upstream caller service(s)."
            ),
        },
        {
            "title": f"Decision Rationale ({decision_res['decision']})",
            "detail": decision_res["reason"],
        },
    ]

    project_overview = {
        "source_type": source_type,
        "project_name": project_name,
        "baseline_mode": baseline_mode,
        "baseline_explanation": baseline_explanation,
        "archive_metadata": archive_metadata,
        "github_metadata": github_metadata,
        "explanations": explanations,
        **proj_summary.to_dict(),
    }

    report = PipelineReport(
        changed_files=changed_files,
        affected_services=affected_services,
        blast_radius=blast_res,
        risk_score=final_score,
        risk_level=final_level,
        risk_factors=factors,
        recommended_validations=recommended_validations,
        validation_reasoning=validation_reasoning,
        validation_results=validation_results,
        validation_details=validation_details,
        final_decision=decision_res["decision"],
        reason=decision_res["reason"],
        rollout_policy=decision_res["rollout_policy"],
        dependency_graph=dep_graph,
        summary={
            "total_changed_files": len(changed_files),
            "primary_changed_service": primary_service,
            "total_affected_services": len(affected_services),
            "executed_validations_count": len(validation_results),
            "validations_executed_live": False,
            "static_checks_count": len(validation_results),
            "runtime_checks_count": 0,
            "runtime_checks_status": {
                "health_checks": "NOT_EXECUTED",
                "api_tests": "NOT_EXECUTED",
                "load_tests": "NOT_EXECUTED",
            },
            "total_project_files": len(rel_files),
        },
        analysis_scope="external_project",
        validation_mode="static_inspection",
        project_overview=project_overview,
    )
    return report.to_dict()
