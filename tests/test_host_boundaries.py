import unittest

from host_services.pattern_engines.registry import build_pattern_candidates_host
from host_services.grippers.registry import get_gripper_catalog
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


if __name__ == "__main__":
    unittest.main()
