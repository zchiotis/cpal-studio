import unittest
import time

import server
from host_services.pattern_engines.registry import build_pattern_candidates_host
from host_services.grippers.registry import get_gripper_catalog
from host_services.grippers.transfer import evaluate_gripper_transfer
from server import is_allowed_static_path


class StaticBoundaryTests(unittest.TestCase):
    def test_public_assets_are_allowed(self):
        self.assertTrue(is_allowed_static_path("/app.js"))
        self.assertTrue(is_allowed_static_path("/grippers/registry.js"))
        self.assertTrue(is_allowed_static_path("/grippers/example.glb"))
        self.assertTrue(is_allowed_static_path("/product-types/carton.js"))

    def test_host_and_runtime_data_are_not_public(self):
        self.assertFalse(is_allowed_static_path("/server.py"))
        self.assertFalse(is_allowed_static_path("/settings.json"))
        self.assertFalse(is_allowed_static_path("/recipes/example.json"))
        self.assertFalse(is_allowed_static_path("/host_services/pattern_engines/registry.py"))
        self.assertFalse(is_allowed_static_path("/grippers/Part140.ipt"))

    def test_encoded_path_traversal_is_blocked(self):
        self.assertFalse(is_allowed_static_path("/grippers/%2e%2e/settings.json"))
        self.assertFalse(is_allowed_static_path("/grippers/%2e%2e/server.py"))


class PatternRegistryTests(unittest.TestCase):
    def test_legacy_engine_is_available_through_registry(self):
        result = build_pattern_candidates_host(
            {
                "engineId": "legacy-heuristic",
                "config": {
                    "palletLength": 1200,
                    "palletWidth": 800,
                    "boxLength": 400,
                    "boxWidth": 300,
                    "boxHeight": 250,
                    "boxMargin": 5,
                    "palletOverhang": 0,
                },
            }
        )
        self.assertTrue(result["ok"])
        self.assertEqual(result["engineId"], "legacy-heuristic")
        self.assertGreater(len(result["patterns"]), 0)


class GripperRegistryTests(unittest.TestCase):
    def test_catalog_loads_modular_families_and_asset_files(self):
        catalog = get_gripper_catalog()
        family_ids = {family["id"] for family in catalog["families"]}
        asset_ids = {asset["id"] for asset in catalog["assets"]}
        self.assertIn("forks-bottom", family_ids)
        self.assertIn("condor-gripper", family_ids)
        self.assertIn("dmvd-fork-gripper", asset_ids)
        self.assertIn("dv-gr-24-1", asset_ids)

    def test_transfer_exposes_host_physics_contract(self):
        result = evaluate_gripper_transfer(
            {
                "config": {"boxLength": 400, "boxWidth": 250, "boxHeight": 220, "boxesPerPick": 2},
                "asset": {
                    "family": "forks-bottom",
                    "semantics": {
                        "contactMode": "fork-support",
                        "forkNodes": ["fork1"],
                        "transfer": {"usableWidthMm": 600, "usableDepthMm": 500, "usableHeightMm": 400},
                    },
                },
            }
        )
        self.assertEqual(result["physics"]["model"], "rigid-payload-aabb-v1")
        self.assertEqual(result["physics"]["retentionMode"], "bottom-support")
        self.assertEqual(result["physics"]["payloadBoundary"]["widthMm"], 600)


class RobotSessionTests(unittest.TestCase):
    def tearDown(self):
        with server.ROBOT_SEND_SESSIONS_LOCK:
            server.ROBOT_SEND_SESSIONS.clear()

    def test_session_store_is_bounded_and_expired_sessions_are_removed(self):
        now = time.time()
        with server.ROBOT_SEND_SESSIONS_LOCK:
            for index in range(server.ROBOT_SEND_SESSION_LIMIT + 5):
                session_id = f"session-{index}"
                server.ROBOT_SEND_SESSIONS[session_id] = {
                    "id": session_id,
                    "created_at": now,
                    "updated_at": now + index,
                }
            server.ROBOT_SEND_SESSIONS["expired"] = {
                "id": "expired",
                "created_at": now - server.ROBOT_SEND_SESSION_TTL_SECONDS - 1,
                "updated_at": now - server.ROBOT_SEND_SESSION_TTL_SECONDS - 1,
            }
            server.prune_robot_send_sessions_locked()
            self.assertLessEqual(len(server.ROBOT_SEND_SESSIONS), server.ROBOT_SEND_SESSION_LIMIT)
            self.assertNotIn("expired", server.ROBOT_SEND_SESSIONS)


if __name__ == "__main__":
    unittest.main()
