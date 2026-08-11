from .common import (
    build_layer_cycle_index,
    format_frame_pose,
    format_number,
    format_pose,
    get_resource_by_name,
    to_bounded_int,
    to_existtrans_name,
    to_frame_symbol,
    to_program_safe_name,
    truncate_identifier,
)


def build_package(context):
    context = context or {}
    recipe = context.get("recipe") if isinstance(context.get("recipe"), dict) else {}
    config = context.get("config") if isinstance(context.get("config"), dict) else {}
    cycle_targets = context.get("cycleTargets") if isinstance(context.get("cycleTargets"), list) else []
    pattern = context.get("pattern") if isinstance(context.get("pattern"), dict) else {}
    pattern_name = context.get("patternName") or "-"
    total_boxes = to_bounded_int(context.get("totalBoxes"), 0)
    total_cycles = to_bounded_int(context.get("totalCycles"), 0)
    boxes_per_pick = to_bounded_int(context.get("boxesPerPick"), 1)
    load_height = context.get("loadHeight", 0)

    recipe_name = recipe.get("name") or "recipe"
    recipe_id = recipe.get("id") or "RECIPE"
    pick_source = config.get("overviewPickSource") or "PICK_1"
    pallet_frame = config.get("overviewPalletFrame") or "PALLET_A"
    pick_resource = get_resource_by_name(config.get("systemPickSourceResources"), pick_source)
    pallet_resource = get_resource_by_name(config.get("systemPalletFrameResources"), pallet_frame)
    pick_frame_symbol = to_frame_symbol(pick_source, "PICK_1")
    pallet_frame_symbol = to_frame_symbol(pallet_frame, "PALLET_A")
    pallet_array_prefix = truncate_identifier(to_program_safe_name(pallet_frame, "PALLET_A"), 8)
    layer_cycle_index = build_layer_cycle_index(cycle_targets)
    pick_point_name = truncate_identifier(f"{pallet_array_prefix}_PICK")
    place_point_name = truncate_identifier(f"{pallet_array_prefix}_PLACE")

    frame_guard_lines = [
        f'IF NOT EXISTTRANS("{to_existtrans_name(pick_frame_symbol)}") THEN',
        f"  POINT {pick_frame_symbol} = TRANS({format_frame_pose(pick_resource)})",
        "END",
        f'IF NOT EXISTTRANS("{to_existtrans_name(pallet_frame_symbol)}") THEN',
        f"  POINT {pallet_frame_symbol} = TRANS({format_frame_pose(pallet_resource)})",
        "END",
    ]

    pick_lines = []
    place_lines = []
    for target in cycle_targets:
        layer_index = max(1, to_bounded_int(target.get("layer"), 1))
        cycle_index = layer_cycle_index.get(to_bounded_int(target.get("pickCycle"), 1), 1)
        pick_lines.append(f"POINT {pick_point_name}[{layer_index},{cycle_index}] = {pick_frame_symbol} + TRANS({format_pose(target.get('pickPose'))})")
        place_lines.append(f"POINT {place_point_name}[{layer_index},{cycle_index}] = {pallet_frame_symbol} + TRANS({format_pose(target.get('placePose'))})")

    file_id = to_program_safe_name(recipe_id, "RECIPE")
    lines = [
        ".PROGRAM cpal.recipe()",
        "",
        "; CPAL runtime recipe package for Kawasaki AS",
        f"; Recipe: {recipe_name}",
        f"; Pattern: {pattern_name}",
        f"; Robot target: {config.get('systemRobotTarget') or '-'}",
        f"; Pick source: {pick_source}",
        f"; Pallet frame: {pallet_frame}",
        f"; Boxes/layer: {pattern.get('boxesPerLayer') or '-'}",
        f"; Total boxes: {total_boxes}",
        f"; Robot cycles: {total_cycles}",
        f"; Boxes/pick(max): {boxes_per_pick}",
        f"; Load height: {format_number(load_height)} mm",
        "",
        "; --- FRAME GUARDS ---",
        "; Frame points are robot-base coordinates. Recipe poses remain frame-local offsets.",
        *frame_guard_lines,
        "",
        "; --- PICK POSITIONS ---",
        *pick_lines,
        "",
        "; --- PLACE POSITIONS ---",
        *place_lines,
        "",
        ".END",
        "",
    ]
    return {
        "postProcessor": "kawasaki-as",
        "fileExtension": ".pg",
        "fileName": f"cpal_{file_id}.pg",
        "programName": "cpal.recipe",
        "coordinateContract": {
            "frameSpace": "robot-base",
            "pickPoseSpace": "pick-frame-local",
            "placePoseSpace": "pallet-frame-local",
            "composition": "target = frame + localPose",
        },
        "content": "\n".join(lines),
        "transport": {
            "protocol": "telnet",
            "host": config.get("systemRobotHost") or "",
            "port": to_bounded_int(config.get("systemRobotPort"), 23) or 23,
            "session": {
                "loginCommand": "as",
                "readyMarker": ">",
                "uploadProtocol": "kawasaki-framed",
                "chunkSize": 2048,
                "loadCommand": f"load cpal_{file_id}.pg",
                "loadSuccessMarker": "File load completed. (0 errors)",
                "preLoadCommands": [
                    {"send": "pcab 1:", "readWindow": 0.15},
                    {"send": "pckill 1:", "readWindow": 0.15},
                    {"send": "1", "readWindow": 0.1},
                ],
                "postLoadCommands": [
                    {
                        "send": "pcex 1: cpal.recipe",
                        "readWindow": 0.15,
                        "overallTimeout": 15,
                        "extendTimeout": 2.5,
                        "successPatterns": [
                            "program completed 1001",
                            "program completed.no = 1001",
                            ">pc program completed.no = 1001",
                        ],
                        "completionPattern": "program completed",
                    }
                ],
            },
        },
    }
