import unittest

from host_services.recipe_planning.registry import build_recipe_plan_host
from host_services.robot_postprocessors.kawasaki_as import build_package


class PalletFrameCoordinateTests(unittest.TestCase):
    def test_recipe_planner_keeps_place_pose_local_to_pallet_frame(self):
        result = build_recipe_plan_host(
            {
                "config": {
                    "maxLayers": 1,
                    "palletHeight": 0,
                    "boxHeight": 0,
                    "boxLength": 100,
                    "boxWidth": 100,
                    "boxesPerPick": 1,
                    "offsetX": 0,
                    "offsetY": 0,
                    "pickPose": {"x": 0, "y": 0, "z": 0, "rx": 180, "ry": 0, "rz": 0},
                    "overviewPalletFrame": "PALLET_1",
                },
                "pattern": {
                    "name": "Coordinate contract",
                    "placements": [{"x": 235, "y": 600, "rotation": 0, "rowId": 1}],
                },
            }
        )
        self.assertEqual(result["coordinateContract"]["placePoseSpace"], "pallet-frame-local")
        self.assertEqual(result["cycleTargets"][0]["placePose"]["x"], 235)
        self.assertEqual(result["cycleTargets"][0]["placePose"]["y"], 600)
        self.assertEqual(result["cycleTargets"][0]["placePose"]["z"], 0)

    def test_kawasaki_composes_robot_base_frame_with_local_place_pose_once(self):
        cycle_target = {
            "layer": 1,
            "pickCycle": 1,
            "placePose": {"x": 235, "y": 600, "z": 0, "rx": 180, "ry": 0, "rz": 0, "grip": 0},
            "pickPose": {"x": 10, "y": 20, "z": 30, "rx": 180, "ry": 0, "rz": 0, "grip": 0},
        }
        context = {
            "recipe": {"id": "frame-test", "name": "Frame test"},
            "pattern": {},
            "cycleTargets": [cycle_target],
            "config": {
                "overviewPickSource": "PICK_1",
                "overviewPalletFrame": "PALLET_1",
                "systemPickSourceResources": [{"name": "PICK_1", "x": 0, "y": 0, "z": 0}],
                "systemPalletFrameResources": [
                    {"name": "PALLET_1", "x": 1000, "y": 800, "z": -500, "rx": 0, "ry": 0, "rz": 0}
                ],
            },
        }

        package = build_package(context)
        content = package["content"]

        self.assertIn("POINT FRAME_PALLET_1 = TRANS(1000,800,-500,0,0,0,0)", content)
        self.assertIn(
            "POINT PALLET_1_PLACE[1,1] = FRAME_PALLET_1 + TRANS(235,600,0,180,0,0,0)",
            content,
        )
        self.assertNotIn("TRANS(1235,1400,-500", content)
        self.assertEqual(package["coordinateContract"]["placePoseSpace"], "pallet-frame-local")

    def test_same_recipe_keeps_identical_local_points_for_another_pallet(self):
        target = {
            "layer": 1,
            "pickCycle": 1,
            "placePose": {"x": 235, "y": 600, "z": 0, "rx": 180, "ry": 0, "rz": 0, "grip": 0},
            "pickPose": {},
        }
        local_place_expression = " + TRANS(235,600,0,180,0,0,0)"
        contents = []
        for name, x, y, z in (("PALLET_1", 1000, 800, -500), ("PALLET_2", -700, 1200, 250)):
            package = build_package(
                {
                    "recipe": {"id": "same-recipe"},
                    "cycleTargets": [target],
                    "config": {
                        "overviewPickSource": "PICK_1",
                        "overviewPalletFrame": name,
                        "systemPickSourceResources": [{"name": "PICK_1"}],
                        "systemPalletFrameResources": [{"name": name, "x": x, "y": y, "z": z}],
                    },
                }
            )
            contents.append(package["content"])

        self.assertTrue(all(local_place_expression in content for content in contents))


if __name__ == "__main__":
    unittest.main()
