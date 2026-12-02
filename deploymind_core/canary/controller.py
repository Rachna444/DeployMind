import asyncio
import json
import os
import random
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import httpx


class CanaryState(str, Enum):
    IDLE = "IDLE"
    IN_PROGRESS = "IN_PROGRESS"
    PROMOTED = "PROMOTED"
    ROLLED_BACK = "ROLLED_BACK"


@dataclass
class CanaryRolloutConfig:
    initial_weight: int = 10
    steps: List[int] = field(default_factory=lambda: [10, 25, 50, 100])
    step_interval_seconds: float = 2.5
    max_error_rate_pct: float = 5.0
    max_latency_ms: float = 1500.0
    auto_progress: bool = True
    risk_score: Optional[float] = None
    risk_level: Optional[str] = None
    decision: str = "CANARY"
    decision_reason: str = ""
    run_traffic_probe: bool = True


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _build_weighted_schedule(canary_weight: int) -> List[str]:
    w = max(0, min(100, int(canary_weight)))
    slots = ["canary"] * w + ["stable"] * (100 - w)
    rng = random.Random(42 + w)
    rng.shuffle(slots)
    return slots


class CanaryController:
    """Real weighted HTTP canary traffic controller with continuous telemetry, staged promotion, and auto-rollback.

    Locally routes Gateway traffic between a live stable upstream and a live canary upstream container.
    In AWS, the same weighted target-group contract maps to ALB Listener Rule ForwardConfig + ECS/CodeDeploy.
    """

    def __init__(
        self,
        stable_url: str,
        canary_url: Optional[str] = None,
        history_path: Optional[str] = None,
        client_factory: Optional[Callable[[], httpx.AsyncClient]] = None,
    ):
        self.stable_url = stable_url.rstrip("/")
        self.canary_url = canary_url.rstrip("/") if canary_url else None
        self.history_path = Path(history_path) if history_path else None
        self._client_factory = client_factory or (lambda: httpx.AsyncClient(timeout=5.0))

        self.state: CanaryState = CanaryState.IDLE
        self.canary_weight: int = 0
        self.stable_weight: int = 100
        self._schedule: List[str] = _build_weighted_schedule(0)
        self._route_cursor: int = 0

        self.stable_version: str = os.getenv("STABLE_SERVICE_VERSION", "v1.0.0-stable")
        self.canary_version: Optional[str] = None
        self.stable_healthy: Optional[bool] = None
        self.canary_healthy: Optional[bool] = None
        self.stable_health_latency_ms: Optional[float] = None
        self.canary_health_latency_ms: Optional[float] = None

        self.active_rollout: Optional[Dict[str, Any]] = None
        self.events: List[Dict[str, Any]] = []
        self.rollout_history: List[Dict[str, Any]] = self._load_history()

        # Live request telemetry for active/latest rollout
        self.metrics: Dict[str, Any] = self._empty_metrics()

        self._monitor_task: Optional[asyncio.Task] = None
        self._config: Optional[CanaryRolloutConfig] = None
        self._stage_index: int = 0

    @staticmethod
    def _empty_metrics() -> Dict[str, Any]:
        return {
            "stable_requests": 0,
            "stable_errors": 0,
            "stable_total_latency_ms": 0.0,
            "stable_avg_latency_ms": 0.0,
            "canary_requests": 0,
            "canary_errors": 0,
            "canary_error_rate_pct": 0.0,
            "canary_total_latency_ms": 0.0,
            "canary_avg_latency_ms": 0.0,
        }

    def _load_history(self) -> List[Dict[str, Any]]:
        if not self.history_path or not self.history_path.is_file():
            return []
        try:
            data = json.loads(self.history_path.read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except Exception:
            return []

    def _save_history(self) -> None:
        if not self.history_path:
            return
        try:
            self.history_path.parent.mkdir(parents=True, exist_ok=True)
            self.history_path.write_text(json.dumps(self.rollout_history, indent=2), encoding="utf-8")
        except Exception:
            pass

    def _add_event(self, event_type: str, detail: str) -> None:
        self.events.append({
            "timestamp": _utc_now(),
            "event": event_type,
            "canary_weight": self.canary_weight,
            "detail": detail,
        })

    def _set_weight(self, canary_pct: int) -> None:
        pct = max(0, min(100, int(canary_pct)))
        self.canary_weight = pct
        self.stable_weight = 100 - pct
        self._schedule = _build_weighted_schedule(pct)
        self._route_cursor = 0
        if self.active_rollout:
            self.active_rollout["current_canary_weight"] = pct
            self.active_rollout["peak_canary_weight"] = max(
                self.active_rollout.get("peak_canary_weight", 0), pct
            )

    def select_target(self) -> Tuple[str, str, str]:
        """Select upstream service ('stable' or 'canary') strictly respecting active weight."""
        if not self.canary_url:
            return "stable", self.stable_url, self.stable_version

        if self.state == CanaryState.PROMOTED and self.canary_weight >= 100:
            return "canary", self.canary_url, self.canary_version or "v1.1.0-canary"

        if self.state in (CanaryState.IDLE, CanaryState.ROLLED_BACK) or self.canary_weight <= 0:
            return "stable", self.stable_url, self.stable_version

        if self.canary_weight >= 100:
            return "canary", self.canary_url, self.canary_version or "v1.1.0-canary"

        slot = self._schedule[self._route_cursor % 100]
        self._route_cursor += 1
        if slot == "canary":
            return "canary", self.canary_url, self.canary_version or "v1.1.0-canary"
        return "stable", self.stable_url, self.stable_version

    def _recompute_rates(self) -> None:
        sr = self.metrics["stable_requests"]
        cr = self.metrics["canary_requests"]
        self.metrics["stable_avg_latency_ms"] = round(
            self.metrics["stable_total_latency_ms"] / sr, 2
        ) if sr > 0 else 0.0
        self.metrics["canary_avg_latency_ms"] = round(
            self.metrics["canary_total_latency_ms"] / cr, 2
        ) if cr > 0 else 0.0
        self.metrics["canary_error_rate_pct"] = round(
            (self.metrics["canary_errors"] / cr) * 100.0, 2
        ) if cr > 0 else 0.0

    def record_request(self, track: str, status_code: Optional[int], latency_ms: float, failed: bool = False) -> None:
        """Record real HTTP request outcome per track and trigger automatic rollback if canary violates SLO."""
        is_error = failed or (status_code is not None and status_code >= 500)
        if track == "canary":
            self.metrics["canary_requests"] += 1
            self.metrics["canary_total_latency_ms"] += max(0.0, latency_ms)
            if is_error:
                self.metrics["canary_errors"] += 1
        else:
            self.metrics["stable_requests"] += 1
            self.metrics["stable_total_latency_ms"] += max(0.0, latency_ms)
            if is_error:
                self.metrics["stable_errors"] += 1

        self._recompute_rates()

        if track == "canary" and self.state == CanaryState.IN_PROGRESS and self._config:
            err_rate = self.metrics["canary_error_rate_pct"]
            avg_lat = self.metrics["canary_avg_latency_ms"]
            if is_error and err_rate > self._config.max_error_rate_pct:
                self.rollback(
                    f"Auto-rollback triggered: canary error rate {err_rate}% exceeded "
                    f"threshold {self._config.max_error_rate_pct}% (HTTP {status_code or 'connection error'})."
                )
            elif avg_lat > self._config.max_latency_ms:
                self.rollback(
                    f"Auto-rollback triggered: canary avg latency {avg_lat}ms exceeded "
                    f"threshold {self._config.max_latency_ms}ms."
                )

    async def probe_health(self) -> Dict[str, Any]:
        """Probe live stable and canary /health endpoints and update real versions/health/latencies."""
        async with self._client_factory() as client:
            # Stable check
            start = asyncio.get_running_loop().time()
            try:
                resp = await client.get(f"{self.stable_url}/health")
                self.stable_health_latency_ms = round((asyncio.get_running_loop().time() - start) * 1000.0, 2)
                if resp.status_code == 200:
                    data = resp.json()
                    self.stable_healthy = data.get("status") == "healthy"
                    if data.get("version"):
                        self.stable_version = str(data["version"])
                else:
                    self.stable_healthy = False
            except Exception:
                self.stable_health_latency_ms = round((asyncio.get_running_loop().time() - start) * 1000.0, 2)
                self.stable_healthy = False

            # Canary check
            if self.canary_url:
                c_start = asyncio.get_running_loop().time()
                try:
                    resp = await client.get(f"{self.canary_url}/health")
                    self.canary_health_latency_ms = round((asyncio.get_running_loop().time() - c_start) * 1000.0, 2)
                    if resp.status_code == 200:
                        data = resp.json()
                        self.canary_healthy = data.get("status") == "healthy"
                        if data.get("version"):
                            self.canary_version = str(data["version"])
                    else:
                        self.canary_healthy = False
                except Exception:
                    self.canary_health_latency_ms = round((asyncio.get_running_loop().time() - c_start) * 1000.0, 2)
                    self.canary_healthy = False
            else:
                self.canary_healthy = False
                self.canary_version = None

        return {
            "stable_healthy": self.stable_healthy,
            "stable_version": self.stable_version,
            "stable_health_latency_ms": self.stable_health_latency_ms,
            "canary_healthy": self.canary_healthy,
            "canary_version": self.canary_version,
            "canary_health_latency_ms": self.canary_health_latency_ms,
        }

    async def start_rollout(self, config: CanaryRolloutConfig) -> Dict[str, Any]:
        """Start a staged canary deployment from stable (100%) toward canary target."""
        if (config.decision or "").upper() == "BLOCKED":
            raise ValueError("Cannot deploy canary: DecisionEngine verdict is BLOCKED.")

        if not self.canary_url:
            raise RuntimeError(
                "Canary upstream URL is not configured (CANARY_TASK_SERVICE_URL missing)."
            )

        if self.state == CanaryState.IN_PROGRESS:
            raise RuntimeError("A canary rollout is already in progress.")

        # Cancel leftover monitor task if any
        if self._monitor_task and not self._monitor_task.done():
            self._monitor_task.cancel()

        health = await self.probe_health()
        if not health["canary_healthy"]:
            raise RuntimeError(
                f"Canary instance at {self.canary_url} failed pre-rollout health check "
                f"(status unhealthy or unreachable). Refusing to shift traffic."
            )

        steps = sorted(set(max(1, min(100, int(s))) for s in (config.steps or [config.initial_weight, 100])))
        if steps[-1] != 100:
            steps.append(100)
        config.steps = steps

        self._config = config
        self._stage_index = 0
        self.metrics = self._empty_metrics()
        self.events = []

        rollout_id = str(uuid.uuid4())[:8]
        self.state = CanaryState.IN_PROGRESS
        self.active_rollout = {
            "rollout_id": rollout_id,
            "started_at": _utc_now(),
            "completed_at": None,
            "status": CanaryState.IN_PROGRESS.value,
            "stable_version": self.stable_version,
            "canary_version": self.canary_version or "v1.1.0-canary",
            "risk_score": config.risk_score,
            "risk_level": config.risk_level,
            "decision_reason": config.decision_reason,
            "initial_weight": steps[0],
            "current_canary_weight": steps[0],
            "peak_canary_weight": steps[0],
            "stages": steps,
            "current_stage_index": 0,
            "max_error_rate_pct": config.max_error_rate_pct,
            "max_latency_ms": config.max_latency_ms,
            "rollback_reason": None,
        }
        self._set_weight(steps[0])
        self._add_event(
            "CANARY_STARTED",
            f"Canary rollout #{rollout_id} started ({self.canary_version} alongside {self.stable_version}) "
            f"at {steps[0]}% canary / {100 - steps[0]}% stable.",
        )

        if config.auto_progress:
            self._monitor_task = asyncio.create_task(self._monitor_and_progress_loop())

        return self.get_status()

    async def _send_canary_probe(self) -> None:
        if not self.canary_url:
            return
        async with self._client_factory() as client:
            start = asyncio.get_running_loop().time()
            try:
                resp = await client.get(f"{self.canary_url}/tasks")
                lat_ms = (asyncio.get_running_loop().time() - start) * 1000.0
                self.record_request("canary", resp.status_code, lat_ms, failed=resp.status_code >= 500)
            except Exception:
                lat_ms = (asyncio.get_running_loop().time() - start) * 1000.0
                self.record_request("canary", None, lat_ms, failed=True)

    async def _monitor_and_progress_loop(self) -> None:
        try:
            while self.state == CanaryState.IN_PROGRESS and self._config is not None:
                await asyncio.sleep(max(0.1, float(self._config.step_interval_seconds)))
                if self.state != CanaryState.IN_PROGRESS:
                    break

                await self.evaluate_and_advance()
        except asyncio.CancelledError:
            pass

    async def evaluate_and_advance(self) -> Dict[str, Any]:
        """Single telemetry check + step promotion (or automatic rollback if degraded)."""
        if self.state != CanaryState.IN_PROGRESS or not self._config:
            return self.get_status()

        health = await self.probe_health()
        if not health["canary_healthy"]:
            return self.rollback(
                f"Auto-rollback triggered at {self.canary_weight}% weight: "
                f"canary health check failed ({self.canary_url}/health)."
            )

        if self._config.run_traffic_probe:
            await self._send_canary_probe()
            if self.state != CanaryState.IN_PROGRESS:
                return self.get_status()

        err_rate = self.metrics["canary_error_rate_pct"]
        avg_lat = self.metrics["canary_avg_latency_ms"]

        if err_rate > self._config.max_error_rate_pct:
            return self.rollback(
                f"Auto-rollback triggered at {self.canary_weight}% weight: "
                f"error rate {err_rate}% exceeded {self._config.max_error_rate_pct}%."
            )

        if self.metrics["canary_requests"] > 0 and avg_lat > self._config.max_latency_ms:
            return self.rollback(
                f"Auto-rollback triggered at {self.canary_weight}% weight: "
                f"avg latency {avg_lat}ms exceeded {self._config.max_latency_ms}ms."
            )

        return self.promote_step()

    def promote_step(self) -> Dict[str, Any]:
        """Promote to next weight stage, or finalize as PROMOTED once 100% passes."""
        if self.state != CanaryState.IN_PROGRESS or not self._config or not self.active_rollout:
            raise RuntimeError("No active canary rollout in progress to promote.")

        steps = self._config.steps
        if self._stage_index < len(steps) - 1:
            self._stage_index += 1
            next_weight = steps[self._stage_index]
            self.active_rollout["current_stage_index"] = self._stage_index
            self._set_weight(next_weight)
            if next_weight >= 100:
                self._finalize_promoted()
            else:
                self._add_event(
                    "STAGE_PROMOTED",
                    f"Health & SLO gates passed. Promoted canary traffic to {next_weight}% "
                    f"(error rate {self.metrics['canary_error_rate_pct']}%, avg latency {self.metrics['canary_avg_latency_ms']}ms).",
                )
        else:
            self._set_weight(100)
            self._finalize_promoted()

        return self.get_status()

    def _finalize_promoted(self) -> None:
        if not self.active_rollout:
            return
        self.state = CanaryState.PROMOTED
        self.active_rollout["status"] = CanaryState.PROMOTED.value
        self.active_rollout["completed_at"] = _utc_now()
        self._add_event(
            "CANARY_PROMOTED",
            f"Canary version {self.canary_version or 'canary'} reached 100% traffic and completed promotion.",
        )
        self._archive_rollout()
        if self._monitor_task and not self._monitor_task.done():
            self._monitor_task.cancel()

    def rollback(self, reason: str = "Manual rollback requested by operator.") -> Dict[str, Any]:
        """Immediately shift 100% traffic back to stable and record rollback history."""
        if self._monitor_task and not self._monitor_task.done():
            self._monitor_task.cancel()

        prev_weight = self.canary_weight
        self._set_weight(0)
        self.state = CanaryState.ROLLED_BACK
        self._add_event("CANARY_ROLLED_BACK", f"Rolled back from {prev_weight}% -> 0% canary (100% stable). {reason}")

        if self.active_rollout:
            self.active_rollout["status"] = CanaryState.ROLLED_BACK.value
            self.active_rollout["completed_at"] = _utc_now()
            self.active_rollout["current_canary_weight"] = 0
            self.active_rollout["rollback_reason"] = reason
            self._archive_rollout()

        return self.get_status()

    def _archive_rollout(self) -> None:
        if not self.active_rollout:
            return
        record = {
            **self.active_rollout,
            "metrics": dict(self.metrics),
            "events": list(self.events),
        }
        # Replace existing entry if already archived or prepend newest
        self.rollout_history = [r for r in self.rollout_history if r.get("rollout_id") != record["rollout_id"]]
        self.rollout_history.insert(0, record)
        self.rollout_history = self.rollout_history[:25]
        self._save_history()

    def reset(self) -> Dict[str, Any]:
        """Return router state to IDLE (0% canary / 100% stable) while preserving rollout_history."""
        if self._monitor_task and not self._monitor_task.done():
            self._monitor_task.cancel()
        self.state = CanaryState.IDLE
        self._config = None
        self._stage_index = 0
        self.active_rollout = None
        self.metrics = self._empty_metrics()
        self.events = []
        self._set_weight(0)
        return self.get_status()

    def get_status(self) -> Dict[str, Any]:
        return {
            "state": self.state.value,
            "canary_configured": bool(self.canary_url),
            "traffic_splitting_mode": "local_gateway_weighted_proxy" if self.canary_url else "disabled",
            "canary_weight": self.canary_weight,
            "stable_weight": self.stable_weight,
            "stable_url": self.stable_url,
            "canary_url": self.canary_url,
            "stable_version": self.stable_version,
            "canary_version": self.canary_version,
            "stable_healthy": self.stable_healthy,
            "canary_healthy": self.canary_healthy,
            "stable_health_latency_ms": self.stable_health_latency_ms,
            "canary_health_latency_ms": self.canary_health_latency_ms,
            "metrics": dict(self.metrics),
            "active_rollout": self.active_rollout,
            "events": list(self.events),
            "rollout_history": list(self.rollout_history),
            "aws_integration": {
                "aws_provisioning_active": False,
                "target_mechanism": "AWS ALB Weighted Target Groups (elbv2:ModifyRule ForwardConfig) + ECS/CodeDeploy",
                "blueprint_path": "infra/aws/CANARY_AWS_BLUEPRINT.md",
            },
        }
