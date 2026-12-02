import unittest
from unittest.mock import patch
import tempfile
from pathlib import Path

import httpx

from .controller import CanaryController, CanaryRolloutConfig, CanaryState


class MockTransportRouter:
    """In-memory ASGI-like httpx mock transport simulating stable and canary upstreams."""

    def __init__(self, canary_healthy=True, canary_error_status=200):
        self.canary_healthy = canary_healthy
        self.canary_error_status = canary_error_status
        self.stable_calls = 0
        self.canary_calls = 0

    def handler(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        is_canary = "canary" in request.url.host
        if is_canary:
            self.canary_calls += 1
            if request.url.path == "/health":
                if not self.canary_healthy:
                    return httpx.Response(503, json={"status": "unhealthy", "version": "v1.1.0-canary"})
                return httpx.Response(200, json={"status": "healthy", "version": "v1.1.0-canary"})
            return httpx.Response(self.canary_error_status, json=[])
        else:
            self.stable_calls += 1
            if request.url.path == "/health":
                return httpx.Response(200, json={"status": "healthy", "version": "v1.0.0-stable"})
            return httpx.Response(200, json=[])


class TestCanaryController(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.history_file = str(Path(self.tmpdir.name) / "history.json")

    def tearDown(self):
        self.tmpdir.cleanup()

    def _make_controller(self, router: MockTransportRouter) -> CanaryController:
        transport = httpx.MockTransport(router.handler)
        return CanaryController(
            stable_url="http://stable:8001",
            canary_url="http://canary:8001",
            history_path=self.history_file,
            client_factory=lambda: httpx.AsyncClient(transport=transport, timeout=2.0),
        )

    async def test_weighted_traffic_split_accuracy(self):
        router = MockTransportRouter()
        ctrl = self._make_controller(router)

        cfg = CanaryRolloutConfig(
            initial_weight=10,
            steps=[10, 50, 100],
            auto_progress=False,
            risk_score=60,
            risk_level="MEDIUM",
        )
        await ctrl.start_rollout(cfg)
        self.assertEqual(ctrl.canary_weight, 10)
        self.assertEqual(ctrl.stable_weight, 90)

        picks = [ctrl.select_target()[0] for _ in range(100)]
        self.assertEqual(picks.count("canary"), 10)
        self.assertEqual(picks.count("stable"), 90)

        ctrl.rollback("Test complete")
        after_rollback = [ctrl.select_target()[0] for _ in range(20)]
        self.assertEqual(after_rollback.count("canary"), 0)
        self.assertEqual(after_rollback.count("stable"), 20)

    async def test_rollout_blocked_decision_rejected(self):
        router = MockTransportRouter()
        ctrl = self._make_controller(router)

        with self.assertRaises(ValueError):
            await ctrl.start_rollout(CanaryRolloutConfig(decision="BLOCKED"))

    async def test_gradual_promotion_to_promoted_and_history_persisted(self):
        router = MockTransportRouter(canary_healthy=True)
        ctrl = self._make_controller(router)

        cfg = CanaryRolloutConfig(
            initial_weight=10,
            steps=[10, 25, 50, 100],
            auto_progress=False,
            risk_score=60,
            risk_level="MEDIUM",
        )
        await ctrl.start_rollout(cfg)
        self.assertEqual(ctrl.state, CanaryState.IN_PROGRESS)
        self.assertEqual(ctrl.canary_weight, 10)

        await ctrl.evaluate_and_advance()
        self.assertEqual(ctrl.canary_weight, 25)
        await ctrl.evaluate_and_advance()
        self.assertEqual(ctrl.canary_weight, 50)
        await ctrl.evaluate_and_advance()

        self.assertEqual(ctrl.state, CanaryState.PROMOTED)
        self.assertEqual(ctrl.canary_weight, 100)
        self.assertEqual(len(ctrl.rollout_history), 1)
        self.assertEqual(ctrl.rollout_history[0]["status"], "PROMOTED")

    async def test_auto_rollback_on_canary_health_failure(self):
        router = MockTransportRouter(canary_healthy=True)
        ctrl = self._make_controller(router)

        cfg = CanaryRolloutConfig(
            initial_weight=5,
            steps=[5, 15, 50, 100],
            auto_progress=False,
            risk_score=100,
            risk_level="HIGH",
        )
        await ctrl.start_rollout(cfg)
        self.assertEqual(ctrl.state, CanaryState.IN_PROGRESS)

        # Degrade canary after rollout starts
        router.canary_healthy = False
        status = await ctrl.evaluate_and_advance()

        self.assertEqual(status["state"], "ROLLED_BACK")
        self.assertEqual(status["canary_weight"], 0)
        self.assertEqual(status["stable_weight"], 100)
        self.assertIn("Auto-rollback", status["active_rollout"]["rollback_reason"])
        self.assertEqual(ctrl.rollout_history[0]["status"], "ROLLED_BACK")

    async def test_auto_rollback_on_canary_500_error_rate(self):
        router = MockTransportRouter(canary_healthy=True, canary_error_status=500)
        ctrl = self._make_controller(router)

        cfg = CanaryRolloutConfig(
            initial_weight=10,
            steps=[10, 50, 100],
            max_error_rate_pct=5.0,
            auto_progress=False,
            run_traffic_probe=True,
        )
        await ctrl.start_rollout(cfg)
        status = await ctrl.evaluate_and_advance()

        self.assertEqual(status["state"], "ROLLED_BACK")
        self.assertEqual(status["canary_weight"], 0)
        self.assertEqual(status["metrics"]["canary_errors"], 1)
        self.assertGreater(status["metrics"]["canary_error_rate_pct"], 5.0)


if __name__ == "__main__":
    unittest.main()
