from ..pattern_engines.common import pattern_build_placements_from_rows, pattern_make_grid
from ..grippers.registry import evaluate_gripper_transfer

def countInterlayersBeforeLayer(config, layer_index):
    selections = config.get("interlayerSelections") if isinstance(config.get("interlayerSelections"), list) else []
    return sum(1 for item in selections[: layer_index + 1] if bool(item))



def getCompressedLayerHeight(config, layer_index, total_layers=None):
    total_layers = total_layers if total_layers is not None else max(1, int(float(config.get("maxLayers") or 1)))
    ratio = max(0.0, float(config.get("layerCompressionRatio") or 0)) / 100.0
    layers_above = max(0, total_layers - layer_index - 1)
    factor = max(0.6, 1 - ratio * layers_above)
    return float(config.get("boxHeight") or 0) * factor



def getCompressedStackHeight(config, layer_count, total_layers=None):
    total_layers = total_layers if total_layers is not None else max(1, int(float(config.get("maxLayers") or 1)))
    return sum(getCompressedLayerHeight(config, layer, total_layers) for layer in range(max(0, int(layer_count))))



def getInterlayerOffsetBelowLayer(config, layer_index):
    interlayer_thickness = float(config.get("interlayerThickness") or 0) if bool(config.get("interlayerEnabled")) else 0.0
    return countInterlayersBeforeLayer(config, layer_index) * interlayer_thickness



def getLayerBaseZ(config, layer_index, total_layers=None):
    total_layers = total_layers if total_layers is not None else max(1, int(float(config.get("maxLayers") or 1)))
    return float(config.get("palletHeight") or 0) + getCompressedStackHeight(config, layer_index, total_layers) + getInterlayerOffsetBelowLayer(config, layer_index)



def getLayerCenterZ(config, layer_index, total_layers=None):
    total_layers = total_layers if total_layers is not None else max(1, int(float(config.get("maxLayers") or 1)))
    return getLayerBaseZ(config, layer_index, total_layers) + getCompressedLayerHeight(config, layer_index, total_layers) / 2



def plan_round(value):
    return int(round(float(value or 0)))



def plan_average_pose(poses):
    if not poses:
        return {"x": 0, "y": 0, "z": 0, "rx": 0, "ry": 0, "rz": 0, "grip": 0}
    return {
        "x": plan_round(sum(float(pose.get("x") or 0) for pose in poses) / len(poses)),
        "y": plan_round(sum(float(pose.get("y") or 0) for pose in poses) / len(poses)),
        "z": plan_round(sum(float(pose.get("z") or 0) for pose in poses) / len(poses)),
        "rx": poses[0].get("rx", 0),
        "ry": poses[0].get("ry", 0),
        "rz": poses[0].get("rz", 0),
        "grip": poses[0].get("grip", 0),
    }



def plan_release_pose(place_pose, config):
    return {
        "x": place_pose.get("x", 0),
        "y": place_pose.get("y", 0),
        "z": place_pose.get("z", 0),
        "rx": place_pose.get("rx", 0),
        "ry": place_pose.get("ry", 0),
        "rz": place_pose.get("rz", 0),
        "grip": plan_round(config.get("gripOpen")),
    }



def plan_rotate_rows(rows):
    return [{**row, "rotation": 0 if row.get("rotation") == 90 else 90} for row in (rows or [])]



def plan_make_grid_alternate(config):
    return pattern_make_grid(config, "alternate", 90)



def plan_layer_placements(pattern, config, layer_index):
    pattern = pattern or {}
    if isinstance(pattern.get("primaryLayerRows"), list) and isinstance(pattern.get("secondaryLayerRows"), list) and pattern.get("primaryLayerRows") and pattern.get("secondaryLayerRows"):
        rows = pattern.get("secondaryLayerRows") if layer_index % 2 == 1 else pattern.get("primaryLayerRows")
        return pattern_build_placements_from_rows(rows, config)
    if isinstance(pattern.get("primaryPlacements"), list) and isinstance(pattern.get("secondaryPlacements"), list) and pattern.get("primaryPlacements") and pattern.get("secondaryPlacements"):
        placements = pattern.get("secondaryPlacements") if layer_index % 2 == 1 else pattern.get("primaryPlacements")
        return [{**placement} for placement in placements]
    if isinstance(pattern.get("layerRows"), list) and pattern.get("layerRows"):
        rows = plan_rotate_rows(pattern.get("layerRows")) if pattern.get("alternateByLayer") and layer_index % 2 == 1 else pattern.get("layerRows")
        return pattern_build_placements_from_rows(rows, config)
    use_rotated_layer = bool(pattern.get("alternateByLayer")) and layer_index % 2 == 1
    if use_rotated_layer and pattern.get("type") == "hybrid":
        alternate = plan_make_grid_alternate(config)
        return alternate.get("placements") if alternate else pattern.get("placements") or []
    if not use_rotated_layer:
        return pattern.get("placements") or []
    return [{**placement, "rotation": ((placement.get("rotation") or 0) + 90) % 180} for placement in (pattern.get("placements") or [])]



def plan_assign_pick_cycles(layer_placements, config, cycle_base):
    boxes_per_pick = max(1, int(float(config.get("boxesPerPick") or 1)))
    grouped = {}
    for placement in layer_placements:
        row_id = placement.get("manualRowId") or 1
        grouped.setdefault(str(row_id), []).append(placement)
    cycle = cycle_base
    for row_key in sorted(grouped.keys(), key=lambda value: float(value)):
        row_items = grouped[row_key]
        index = 0
        while index < len(row_items):
            cycle += 1
            for item in row_items[index:index + boxes_per_pick]:
                item["pickCycle"] = cycle
                item["gripMode"] = config.get("gripMode") or "vacuum"
            index += boxes_per_pick
    return cycle



def build_recipe_plan_host(payload):
    if not isinstance(payload, dict):
        raise ValueError("Invalid recipe plan payload.")
    config = payload.get("config") if isinstance(payload.get("config"), dict) else {}
    pattern = payload.get("pattern") if isinstance(payload.get("pattern"), dict) else {}
    gripper_asset = payload.get("gripperAsset") if isinstance(payload.get("gripperAsset"), dict) else {}
    gripper_transfer = evaluate_gripper_transfer({"config": config, "asset": gripper_asset}) if gripper_asset else None
    placements = []
    cycle_base = 0
    total_layers = max(1, int(float(config.get("maxLayers") or 1)))
    for layer in range(total_layers):
        compressed_height = getCompressedLayerHeight(config, layer, total_layers)
        z_center = getLayerCenterZ(config, layer, total_layers)
        source_placements = plan_layer_placements(pattern, config, layer)
        layer_items = []
        for index, placement in enumerate(source_placements):
            rotation = 90 if placement.get("rotation") == 90 else 0
            place_pose = {
                "x": plan_round(float(placement.get("x") or 0) + float(config.get("offsetX") or 0)),
                "y": plan_round(float(placement.get("y") or 0) + float(config.get("offsetY") or 0)),
                "z": plan_round(z_center),
                "rx": (config.get("pickPose") or {}).get("rx", 180),
                "ry": (config.get("pickPose") or {}).get("ry", 0),
                "rz": plan_round(float((config.get("pickPose") or {}).get("rz") or 0) + rotation),
            }
            pick_pose = {
                **(config.get("pickPose") or {}),
                "rz": plan_round((gripper_transfer.get("orientation") or {}).get("pickRzDeg") if gripper_transfer and isinstance(gripper_transfer.get("orientation"), dict) else float((config.get("pickPose") or {}).get("rz") or 0)),
                "grip": plan_round(config.get("gripClose")),
            }
            place_pose_with_grip = {**place_pose, "grip": plan_round(config.get("gripClose"))}
            if gripper_transfer and isinstance(gripper_transfer.get("orientation"), dict):
                place_pose_with_grip["rz"] = plan_round(gripper_transfer["orientation"].get("placeRzDeg"))
            layer_items.append(
                {
                    "id": len(placements) + index + 1,
                    "layer": layer + 1,
                    "sequenceInLayer": index + 1,
                    "pattern": pattern.get("name") or "",
                    "pickCycle": 0,
                    "gripMode": config.get("gripMode") or "vacuum",
                    "manualRowId": placement.get("rowId") or placement.get("manualRowId") or 1,
                    "box": {
                        "x": float(placement.get("x") or 0) + float(config.get("offsetX") or 0),
                        "y": float(placement.get("y") or 0) + float(config.get("offsetY") or 0),
                        "z": z_center,
                        "length": float(config.get("boxLength") or 0),
                        "width": float(config.get("boxWidth") or 0),
                        "height": compressed_height,
                        "rotation": rotation,
                    },
                    "pickPose": pick_pose,
                    "placePose": place_pose_with_grip,
                    "releasePose": plan_release_pose(place_pose_with_grip, config),
                    "approachPose": {**place_pose_with_grip, "z": plan_round(place_pose.get("z", 0) + float(config.get("approachHeight") or 0))},
                    "gripperTransfer": gripper_transfer,
                }
            )
        cycle_base = plan_assign_pick_cycles(layer_items, config, cycle_base)
        for index, placement in enumerate(layer_items):
            placement["id"] = len(placements) + index + 1
        placements.extend(layer_items)
    groups = {}
    for placement in placements:
        groups.setdefault(int(placement.get("pickCycle") or 0), []).append(placement)
    cycle_targets = []
    for index, cycle in enumerate(sorted(groups.keys())):
        members = groups[cycle]
        cycle_targets.append(
            {
                "id": index + 1,
                "pickCycle": cycle,
                "qty": len(members),
                "gripMode": members[0].get("gripMode") or "vacuum",
                "layer": members[0].get("layer"),
                "pattern": members[0].get("pattern"),
                "assignedRobot": config.get("overviewRobotAssignment") or "",
                "pickSource": config.get("overviewPickSource") or "",
                "palletFrame": config.get("overviewPalletFrame") or "",
                "members": members,
                "placePose": plan_average_pose([member.get("placePose") or {} for member in members]),
                "releasePose": plan_average_pose([member.get("releasePose") or {} for member in members]),
                "approachPose": plan_average_pose([member.get("approachPose") or {} for member in members]),
                "pickPose": members[0].get("pickPose") or {},
                "gripperTransfer": gripper_transfer,
            }
        )
    return {
        "ok": True,
        "coordinateContract": {
            "pickPoseSpace": "pick-frame-local",
            "placePoseSpace": "pallet-frame-local",
        },
        "placements": placements,
        "cycleTargets": cycle_targets,
        "gripperTransfer": gripper_transfer,
    }
