import math

def pattern_clamp(value, minimum, maximum):
    return min(maximum, max(minimum, value))



def pattern_get_count_for_span(span, footprint, margin, overhang=0):
    if footprint <= 0 or span < footprint:
        return 0
    return math.floor((span + margin + overhang * 2) / (footprint + margin))



def pattern_build_placements_from_rows(rows, config):
    placements = []
    y_cursor = -float(config.get("palletOverhang") or 0)
    for row in rows:
        rotation = 90 if row.get("rotation") == 90 else 0
        box_length = float(config.get("boxLength") or 0)
        box_width = float(config.get("boxWidth") or 0)
        margin = float(config.get("boxMargin") or 0)
        pallet_overhang = float(config.get("palletOverhang") or 0)
        pallet_length = float(config.get("palletLength") or 0)
        footprint_length = box_width if rotation == 90 else box_length
        footprint_width = box_length if rotation == 90 else box_width
        pitch_x = footprint_length + margin
        offset_x = float(row.get("offsetX") or 0)
        start_x = -pallet_overhang + offset_x
        count_x = max(0, int(row.get("countX") or 0))
        for index in range(count_x):
            x = start_x + index * pitch_x + footprint_length / 2
            if x - footprint_length / 2 < -pallet_overhang or x + footprint_length / 2 > pallet_length + pallet_overhang:
                continue
            placements.append(
                {
                    "x": x,
                    "y": y_cursor + footprint_width / 2,
                    "length": box_length,
                    "width": box_width,
                    "rotation": rotation,
                }
            )
        y_cursor += footprint_width + margin
    return placements



def pattern_build_secondary_layer_rows(rows, config):
    result = []
    pallet_length = float(config.get("palletLength") or 0)
    pallet_overhang = float(config.get("palletOverhang") or 0)
    box_length = float(config.get("boxLength") or 0)
    box_width = float(config.get("boxWidth") or 0)
    margin = float(config.get("boxMargin") or 0)
    for index, row in enumerate(rows):
        rotation = 90 if row.get("rotation") == 90 else 0
        footprint_length = box_width if rotation == 90 else box_length
        pitch = footprint_length + margin
        shifted_offset = float(row.get("offsetX") or 0) + (pitch / 2 if index % 2 == 0 else 0)
        count_x = max(0, int(row.get("countX") or 0))
        max_offset = max(
            0,
            pallet_length
            + pallet_overhang * 2
            - (count_x * footprint_length + max(0, count_x - 1) * margin),
        )
        result.append(
            {
                "rotation": 0 if rotation == 90 else 90,
                "countX": count_x,
                "offsetX": pattern_clamp(shifted_offset, 0, max_offset),
            }
        )
    return result



def pattern_count_mixed_rows(rows):
    changes = 0
    for index in range(1, len(rows)):
        if rows[index].get("rotation") != rows[index - 1].get("rotation"):
            changes += 1
    return changes



def pattern_total_row_height(rows):
    return sum(float(row.get("rowHeight") or 0) for row in rows)



def pattern_total_row_fullness(rows):
    return sum(float(row.get("fullness") or 0) for row in rows)



def pattern_build_row_options(config, margin):
    pallet_length = float(config.get("palletLength") or 0)
    pallet_width = float(config.get("palletWidth") or 0)
    pallet_overhang = float(config.get("palletOverhang") or 0)
    box_length = float(config.get("boxLength") or 0)
    box_width = float(config.get("boxWidth") or 0)
    families = [
        {
            "rotation": 0,
            "rowHeight": box_width + margin,
            "footprintLength": box_length,
            "maxCount": pattern_get_count_for_span(pallet_length, box_length, margin, pallet_overhang),
        },
        {
            "rotation": 90,
            "rowHeight": box_length + margin,
            "footprintLength": box_width,
            "maxCount": pattern_get_count_for_span(pallet_length, box_width, margin, pallet_overhang),
        },
    ]
    families = [
        family
        for family in families
        if family["maxCount"] > 0 and family["rowHeight"] <= pallet_width + pallet_overhang * 2
    ]
    options = []
    for family in families:
        for count_x in range(1, family["maxCount"] + 1):
            options.append(
                {
                    **family,
                    "countX": count_x,
                    "usedLength": count_x * family["footprintLength"] + max(0, count_x - 1) * margin,
                    "fullness": count_x / family["maxCount"],
                }
            )
    return options



def pattern_make_max_density(config):
    margin = float(config.get("boxMargin") or 0)
    row_options = pattern_build_row_options(config, margin)
    if not row_options:
        return None
    width_limit = math.floor(float(config.get("palletWidth") or 0) + float(config.get("palletOverhang") or 0) * 2)
    dp = [None] * (width_limit + 1)
    dp[0] = {"boxes": 0, "rows": []}
    for used_width in range(width_limit + 1):
        current = dp[used_width]
        if not current:
            continue
        for option in row_options:
            next_width = used_width + int(math.floor(option["rowHeight"]))
            if next_width > width_limit:
                continue
            candidate = {"boxes": current["boxes"] + option["countX"], "rows": [*current["rows"], option]}
            existing = dp[next_width]
            candidate_mixed = pattern_count_mixed_rows(candidate["rows"])
            existing_mixed = pattern_count_mixed_rows(existing["rows"]) if existing else -1
            candidate_fullness = pattern_total_row_fullness(candidate["rows"])
            existing_fullness = pattern_total_row_fullness(existing["rows"]) if existing else -1
            if (
                existing is None
                or candidate["boxes"] > existing["boxes"]
                or (candidate["boxes"] == existing["boxes"] and candidate_mixed > existing_mixed)
                or (
                    candidate["boxes"] == existing["boxes"]
                    and candidate_mixed == existing_mixed
                    and candidate_fullness > existing_fullness
                )
            ):
                dp[next_width] = candidate
    best = None
    for entry in dp:
        if not entry:
            continue
        if best is None:
            best = entry
            continue
        entry_mixed = pattern_count_mixed_rows(entry["rows"])
        best_mixed = pattern_count_mixed_rows(best["rows"])
        entry_fullness = pattern_total_row_fullness(entry["rows"])
        best_fullness = pattern_total_row_fullness(best["rows"])
        if (
            entry["boxes"] > best["boxes"]
            or (entry["boxes"] == best["boxes"] and entry_mixed > best_mixed)
            or (entry["boxes"] == best["boxes"] and entry_mixed == best_mixed and entry_fullness > best_fullness)
            or (
                entry["boxes"] == best["boxes"]
                and entry_mixed == best_mixed
                and entry_fullness == best_fullness
                and pattern_total_row_height(entry["rows"]) < pattern_total_row_height(best["rows"])
            )
        ):
            best = entry
    if not best or not best.get("rows") or best.get("boxes", 0) < 1:
        return None
    placements = pattern_build_placements_from_rows(best["rows"], config)
    pallet_area = max(1.0, float(config.get("palletLength") or 0) * float(config.get("palletWidth") or 0))
    box_area = float(config.get("boxLength") or 0) * float(config.get("boxWidth") or 0)
    return {
        "type": "max-density",
        "name": "Max Density",
        "description": "Builds each layer from the row combination that fits the most boxes on the pallet.",
        "layerRows": [{"rotation": row["rotation"], "countX": row["countX"], "offsetX": 0} for row in best["rows"]],
        "placements": placements,
        "boxesPerLayer": len(placements),
        "footprintUtilization": (len(placements) * box_area) / pallet_area,
        "stability": 0.95 if pattern_count_mixed_rows(best["rows"]) > 0 else 0.9,
    }



def pattern_make_pocket_fill(config):
    margin = float(config.get("boxMargin") or 0)
    row_options = pattern_build_row_options(config, margin)
    if not row_options:
        return None
    rows = []
    used_width = 0.0
    previous_rotation = None
    pallet_width = float(config.get("palletWidth") or 0)
    pallet_length = float(config.get("palletLength") or 0)
    pallet_overhang = float(config.get("palletOverhang") or 0)
    box_width = float(config.get("boxWidth") or 0)
    box_length = float(config.get("boxLength") or 0)
    while True:
        remaining_width = pallet_width - used_width
        candidates = [option for option in row_options if option["rowHeight"] <= remaining_width]
        candidates.sort(
            key=lambda option: (
                0 if previous_rotation is None else (1 if option["rotation"] == previous_rotation else 0),
                -option["countX"],
                -option["fullness"],
            )
        )
        selected = candidates[0] if candidates else None
        if not selected:
            break
        max_used_length = selected["countX"] * selected["footprintLength"] + max(0, selected["countX"] - 1) * margin
        free_length = max(0.0, pallet_length + pallet_overhang * 2 - max_used_length)
        rows.append(
            {
                "rotation": selected["rotation"],
                "countX": selected["countX"],
                "offsetX": free_length / 2,
                "fullness": selected["fullness"],
            }
        )
        used_width += selected["rowHeight"]
        previous_rotation = selected["rotation"]
        if remaining_width - selected["rowHeight"] < min(box_width, box_length):
            break
    if not rows:
        return None
    placements = pattern_build_placements_from_rows(rows, config)
    pallet_area = max(1.0, pallet_length * pallet_width)
    box_area = box_length * box_width
    return {
        "type": "pocket-fill",
        "name": "Pocket Fill",
        "description": "Centers partial rows and alternates orientations to fill leftover pallet pockets more intelligently.",
        "layerRows": [{"rotation": row["rotation"], "countX": row["countX"], "offsetX": row["offsetX"]} for row in rows],
        "placements": placements,
        "boxesPerLayer": len(placements),
        "footprintUtilization": (len(placements) * box_area) / pallet_area,
        "stability": 0.96 if pattern_count_mixed_rows(rows) > 0 else 0.91,
    }



def pattern_make_interlocked(config):
    primary = pattern_make_pocket_fill(config)
    if not primary or not primary.get("layerRows"):
        return None
    secondary_rows = pattern_build_secondary_layer_rows(primary["layerRows"], config)
    primary_placements = pattern_build_placements_from_rows(primary["layerRows"], config)
    secondary_placements = pattern_build_placements_from_rows(secondary_rows, config)
    boxes_per_layer = min(len(primary_placements), len(secondary_placements))
    if boxes_per_layer < 1:
        return None
    pallet_area = max(1.0, float(config.get("palletLength") or 0) * float(config.get("palletWidth") or 0))
    box_area = float(config.get("boxLength") or 0) * float(config.get("boxWidth") or 0)
    return {
        "type": "interlocked-mixed-layers",
        "name": "Interlocked Mixed Layers",
        "description": "Alternates two mixed-row layer recipes with centered and shifted rows, closer to real palletizing examples.",
        "primaryLayerRows": primary["layerRows"],
        "secondaryLayerRows": secondary_rows,
        "placements": primary_placements,
        "boxesPerLayer": boxes_per_layer,
        "footprintUtilization": (boxes_per_layer * box_area) / pallet_area,
        "stability": 0.98,
        "alternateByLayer": True,
    }



def pattern_make_grid(config, pattern_type, rotation_deg):
    rotated = rotation_deg == 90
    box_length = float(config.get("boxLength") or 0)
    box_width = float(config.get("boxWidth") or 0)
    footprint_length = box_width if rotated else box_length
    footprint_width = box_length if rotated else box_width
    margin = float(config.get("boxMargin") or 0)
    overhang = float(config.get("palletOverhang") or 0)
    pallet_length = float(config.get("palletLength") or 0)
    pallet_width = float(config.get("palletWidth") or 0)
    count_x = pattern_get_count_for_span(pallet_length, footprint_length, margin, overhang)
    count_y = pattern_get_count_for_span(pallet_width, footprint_width, margin, overhang)
    if count_x < 1 or count_y < 1:
        return None
    rows = [{"rotation": rotation_deg, "countX": count_x, "offsetX": 0} for _ in range(count_y)]
    placements = pattern_build_placements_from_rows(rows, config)
    pallet_area = max(1.0, pallet_length * pallet_width)
    box_area = box_length * box_width
    return {
        "type": pattern_type,
        "name": "Rotated Columns" if rotated else "Columns",
        "description": "Uniform 90 degree rotation for denser transverse loading." if rotated else "Uniform aligned stacking for simple, robust palletizing.",
        "layerRows": rows,
        "placements": placements,
        "boxesPerLayer": len(placements),
        "footprintUtilization": (len(placements) * box_area) / pallet_area,
        "stability": 0.86 if rotated else 0.9,
    }



def pattern_make_brick(config):
    margin = float(config.get("boxMargin") or 0)
    box_length = float(config.get("boxLength") or 0)
    box_width = float(config.get("boxWidth") or 0)
    pallet_length = float(config.get("palletLength") or 0)
    pallet_width = float(config.get("palletWidth") or 0)
    overhang = float(config.get("palletOverhang") or 0)
    base_cols = pattern_get_count_for_span(pallet_length, box_length, margin, overhang)
    rows_count = pattern_get_count_for_span(pallet_width, box_width, margin, overhang)
    if base_cols < 1 or rows_count < 1:
        return None
    layer_rows = []
    placements = []
    for iy in range(rows_count):
        pitch_x = box_length + margin
        pitch_y = box_width + margin
        offset = pitch_x / 2 if iy % 2 == 1 else 0
        layer_rows.append({"rotation": 0, "countX": base_cols, "offsetX": offset})
        for ix in range(base_cols):
            center_x = -overhang + ix * pitch_x + box_length / 2 + offset
            if center_x - box_length / 2 >= -overhang and center_x + box_length / 2 <= pallet_length + overhang:
                placements.append(
                    {
                        "x": center_x,
                        "y": -overhang + iy * pitch_y + box_width / 2,
                        "length": box_length,
                        "width": box_width,
                        "rotation": 0,
                    }
                )
    if not placements:
        return None
    pallet_area = max(1.0, pallet_length * pallet_width)
    box_area = box_length * box_width
    return {
        "type": "brick",
        "name": "Brick Offset",
        "description": "Alternate row offsets improve lock-in and reduce column weakness.",
        "layerRows": layer_rows,
        "placements": placements,
        "boxesPerLayer": len(placements),
        "footprintUtilization": (len(placements) * box_area) / pallet_area,
        "stability": 0.96,
    }



def pattern_make_woven(config):
    rows = []
    y_cursor = -float(config.get("palletOverhang") or 0)
    row_index = 0
    margin = float(config.get("boxMargin") or 0)
    box_length = float(config.get("boxLength") or 0)
    box_width = float(config.get("boxWidth") or 0)
    pallet_width = float(config.get("palletWidth") or 0)
    pallet_length = float(config.get("palletLength") or 0)
    overhang = float(config.get("palletOverhang") or 0)
    while True:
        rotation = 0 if row_index % 2 == 0 else 90
        footprint_length = box_width if rotation == 90 else box_length
        footprint_width = box_length if rotation == 90 else box_width
        if y_cursor + footprint_width > pallet_width + overhang:
            break
        count_x = pattern_get_count_for_span(pallet_length, footprint_length, margin, overhang)
        if count_x < 1:
            break
        rows.append({"rotation": rotation, "countX": count_x, "offsetX": 0})
        y_cursor += footprint_width + margin
        row_index += 1
    if not rows:
        return None
    placements = pattern_build_placements_from_rows(rows, config)
    pallet_area = max(1.0, pallet_length * pallet_width)
    box_area = box_length * box_width
    return {
        "type": "woven",
        "name": "Woven Rows",
        "description": "Alternates box orientation by row to create an interlocked, grip-friendly layer.",
        "layerRows": rows,
        "placements": placements,
        "boxesPerLayer": len(placements),
        "footprintUtilization": (len(placements) * box_area) / pallet_area,
        "stability": 0.94,
    }



def pattern_make_hybrid(config):
    candidates = [
        item
        for item in [pattern_make_woven(config), pattern_make_grid(config, "hybrid-a", 0), pattern_make_grid(config, "hybrid-b", 90)]
        if item
    ]
    if not candidates:
        return None
    primary = max(candidates, key=lambda item: item.get("boxesPerLayer", 0))
    return {
        "type": "hybrid",
        "name": "Alternating Layers",
        "description": "Alternates layer orientation to improve stack stability across the height.",
        "placements": primary.get("placements") or [],
        "layerRows": primary.get("layerRows"),
        "boxesPerLayer": primary.get("boxesPerLayer") or 0,
        "footprintUtilization": primary.get("footprintUtilization") or 0,
        "stability": min(1, float(primary.get("stability") or 0) + 0.06),
        "alternateByLayer": True,
    }



def pattern_row_footprint(rotation, config):
    box_length = float(config.get("boxLength") or 0)
    box_width = float(config.get("boxWidth") or 0)
    return {
        "length": box_width if rotation == 90 else box_length,
        "width": box_length if rotation == 90 else box_width,
    }



def pattern_row_used_length(count_x, footprint_length, margin):
    return count_x * footprint_length + max(0, count_x - 1) * margin



def pattern_centered_offset(count_x, footprint_length, config):
    usable_length = float(config.get("palletLength") or 0) + float(config.get("palletOverhang") or 0) * 2
    used_length = pattern_row_used_length(count_x, footprint_length, float(config.get("boxMargin") or 0))
    return max(0, (usable_length - used_length) / 2)



def pattern_allowed_pick_modes(config):
    grip_mode = str(config.get("gripMode") or "")
    if grip_mode == "vacuum":
        return ["vacuum"]
    if str(config.get("pickOrientationMode") or "user-defined") == "user-defined":
        return [grip_mode]
    return ["clamp-length", "clamp-width"]



def pattern_pick_footprint_for_mode(mode, config):
    box_length = float(config.get("boxLength") or 0)
    box_width = float(config.get("boxWidth") or 0)
    if mode == "clamp-length":
        return {"alongBeam": box_width, "acrossGrip": box_length}
    return {"alongBeam": box_length, "acrossGrip": box_width}



def pattern_estimate_row_pick(row, config):
    user_cap = max(1, int(float(config.get("boxesPerPick") or 1)))
    best = None
    for mode in pattern_allowed_pick_modes(config):
        footprint = pattern_pick_footprint_for_mode(mode, config)
        beam_limit = float(config.get("gripperLength") or 0) * (1 + float(config.get("gripperOverhang") or 0) / 100)
        max_by_beam = max(0, math.floor((beam_limit + 16) / (footprint["alongBeam"] + 16)))
        d_grip_ok = (
            mode == "vacuum"
            or (
                footprint["acrossGrip"] >= float(config.get("gripMin") or 0)
                and footprint["acrossGrip"] <= float(config.get("gripMax") or 0)
                and float(config.get("gripClose") or 0) >= footprint["acrossGrip"]
            )
        )
        if not d_grip_ok:
            continue
        count_x = max(1, int(row.get("countX") or 1))
        boxes_per_pick = pattern_clamp(min(count_x, max_by_beam or 1), 1, user_cap)
        picks = math.ceil(count_x / boxes_per_pick)
        candidate = {"mode": mode, "boxesPerPick": boxes_per_pick, "picks": picks}
        if (
            best is None
            or candidate["boxesPerPick"] > best["boxesPerPick"]
            or (candidate["boxesPerPick"] == best["boxesPerPick"] and candidate["picks"] < best["picks"])
        ):
            best = candidate
    return best or {"mode": str(config.get("gripMode") or ""), "boxesPerPick": 1, "picks": max(1, int(row.get("countX") or 1))}



def pattern_estimate_layer_picks(rows, config):
    return sum(int(pattern_estimate_row_pick(row, config)["picks"]) for row in rows)



def pattern_compute_utilization_metrics(placements, config):
    pallet_area = float(config.get("palletLength") or 0) * float(config.get("palletWidth") or 0)
    total_carton_area = len(placements) * float(config.get("boxLength") or 0) * float(config.get("boxWidth") or 0)
    inside_area = 0.0
    min_x = float("inf")
    min_y = float("inf")
    max_x = float("-inf")
    max_y = float("-inf")
    for placement in placements:
        footprint = pattern_row_footprint(90 if placement.get("rotation") == 90 else 0, config)
        x0 = float(placement.get("x") or 0) - footprint["length"] / 2
        x1 = float(placement.get("x") or 0) + footprint["length"] / 2
        y0 = float(placement.get("y") or 0) - footprint["width"] / 2
        y1 = float(placement.get("y") or 0) + footprint["width"] / 2
        inside_width = max(0, min(x1, float(config.get("palletLength") or 0)) - max(x0, 0))
        inside_height = max(0, min(y1, float(config.get("palletWidth") or 0)) - max(y0, 0))
        inside_area += inside_width * inside_height
        min_x = min(min_x, x0)
        min_y = min(min_y, y0)
        max_x = max(max_x, x1)
        max_y = max(max_y, y1)
    envelope_area = max(0, max_x - min_x) * max(0, max_y - min_y) if placements else 0
    return {
        "nominalFillRatio": total_carton_area / pallet_area if pallet_area > 0 else 0,
        "insidePalletUtilization": inside_area / pallet_area if pallet_area > 0 else 0,
        "occupiedEnvelopeRatio": envelope_area / pallet_area if pallet_area > 0 else 0,
    }



def pattern_score_recipe(rows, placements, config, stability, pick_penalty=1000, stability_weight=100):
    boxes_per_layer = len(placements)
    picks_per_layer = pattern_estimate_layer_picks(rows, config)
    total_boxes = boxes_per_layer * max(0, int(float(config.get("maxLayers") or 0)))
    total_picks = picks_per_layer * max(0, int(float(config.get("maxLayers") or 0)))
    utilization = pattern_compute_utilization_metrics(placements, config)
    overhang_penalty = max(0, utilization["nominalFillRatio"] - utilization["insidePalletUtilization"])
    envelope_penalty = max(0, utilization["occupiedEnvelopeRatio"] - 1)
    score = total_boxes * 100000 - total_picks * pick_penalty + stability * stability_weight - overhang_penalty * 500 - envelope_penalty * 300
    return {
        "boxesPerLayer": boxes_per_layer,
        "estimatedPicksPerLayer": picks_per_layer,
        "totalBoxesPerPallet": total_boxes,
        "estimatedPicksPerPallet": total_picks,
        "footprintUtilization": utilization["insidePalletUtilization"],
        "nominalFillRatio": utilization["nominalFillRatio"],
        "occupiedEnvelopeRatio": utilization["occupiedEnvelopeRatio"],
        "score": score,
    }



def pattern_build_research(rows, config):
    placements = pattern_build_placements_from_rows(rows, config)
    return placements



def pattern_build_research_pattern(pattern_type, name, description, rows, config, stability, extra=None):
    rows = rows or []
    placements = pattern_build_research(rows, config)
    if not placements:
        return None
    pattern = {
        "type": pattern_type,
        "name": name,
        "description": description,
        "layerRows": [{"rotation": row["rotation"], "countX": row["countX"], "offsetX": row.get("offsetX", 0)} for row in rows],
        "placements": placements,
        "stability": stability,
    }
    pattern.update(pattern_score_recipe(rows, placements, config, stability))
    if extra:
        pattern.update(extra)
    return pattern



def pattern_research_uniform_rows(rotation, config):
    footprint = pattern_row_footprint(rotation, config)
    count_x = pattern_get_count_for_span(float(config.get("palletLength") or 0), footprint["length"], float(config.get("boxMargin") or 0), float(config.get("palletOverhang") or 0))
    count_y = pattern_get_count_for_span(float(config.get("palletWidth") or 0), footprint["width"], float(config.get("boxMargin") or 0), float(config.get("palletOverhang") or 0))
    if count_x < 1 or count_y < 1:
        return []
    offset_x = pattern_centered_offset(count_x, footprint["length"], config)
    return [{"rotation": rotation, "countX": count_x, "offsetX": offset_x} for _ in range(count_y)]



def pattern_research_brick_rows(config):
    footprint = pattern_row_footprint(0, config)
    count_x = pattern_get_count_for_span(float(config.get("palletLength") or 0), footprint["length"], float(config.get("boxMargin") or 0), float(config.get("palletOverhang") or 0))
    count_y = pattern_get_count_for_span(float(config.get("palletWidth") or 0), footprint["width"], float(config.get("boxMargin") or 0), float(config.get("palletOverhang") or 0))
    if count_x < 1 or count_y < 1:
        return []
    centered_offset = pattern_centered_offset(count_x, footprint["length"], config)
    pitch = footprint["length"] + float(config.get("boxMargin") or 0)
    max_shift = max(0, float(config.get("palletLength") or 0) + float(config.get("palletOverhang") or 0) * 2 - pattern_row_used_length(count_x, footprint["length"], float(config.get("boxMargin") or 0)))
    return [{"rotation": 0, "countX": count_x, "offsetX": pattern_clamp(centered_offset + (pitch / 2 if index % 2 == 1 else 0), 0, max_shift)} for index in range(count_y)]



def pattern_research_woven_rows(config):
    rows = []
    used_width = 0.0
    index = 0
    while used_width <= float(config.get("palletWidth") or 0) + float(config.get("palletOverhang") or 0) * 2:
        rotation = 0 if index % 2 == 0 else 90
        footprint = pattern_row_footprint(rotation, config)
        next_width = used_width + footprint["width"] + float(config.get("boxMargin") or 0)
        count_x = pattern_get_count_for_span(float(config.get("palletLength") or 0), footprint["length"], float(config.get("boxMargin") or 0), float(config.get("palletOverhang") or 0))
        if count_x < 1 or used_width + footprint["width"] > float(config.get("palletWidth") or 0) + float(config.get("palletOverhang") or 0) * 2:
            break
        rows.append({"rotation": rotation, "countX": count_x, "offsetX": pattern_centered_offset(count_x, footprint["length"], config)})
        used_width = next_width
        index += 1
    return rows



def pattern_research_row_options(config):
    options = []
    for rotation in [0, 90]:
        footprint = pattern_row_footprint(rotation, config)
        max_count = pattern_get_count_for_span(float(config.get("palletLength") or 0), footprint["length"], float(config.get("boxMargin") or 0), float(config.get("palletOverhang") or 0))
        if max_count < 1 or footprint["width"] > float(config.get("palletWidth") or 0) + float(config.get("palletOverhang") or 0) * 2:
            continue
        for count_x in range(1, max_count + 1):
            options.append(
                {
                    "rotation": rotation,
                    "countX": count_x,
                    "offsetX": pattern_centered_offset(count_x, footprint["length"], config),
                    "rowSpan": footprint["width"] + float(config.get("boxMargin") or 0),
                    "fullness": count_x / max_count,
                }
            )
    return options



def pattern_research_max_density_rows(config):
    options = pattern_research_row_options(config)
    width_limit = math.floor(float(config.get("palletWidth") or 0) + float(config.get("palletOverhang") or 0) * 2)
    dp = [None] * (width_limit + 1)
    dp[0] = {"boxes": 0, "rows": []}
    for used_width in range(width_limit + 1):
        current = dp[used_width]
        if not current:
            continue
        for option in options:
            next_width = used_width + round(option["rowSpan"])
            if next_width > width_limit:
                continue
            candidate = {"boxes": current["boxes"] + option["countX"], "rows": [*current["rows"], option]}
            existing = dp[next_width]
            if existing is None or candidate["boxes"] > existing["boxes"] or (candidate["boxes"] == existing["boxes"] and len(candidate["rows"]) < len(existing["rows"])):
                dp[next_width] = candidate
    best = None
    for entry in dp:
        if not entry:
            continue
        if best is None or entry["boxes"] > best["boxes"] or (entry["boxes"] == best["boxes"] and len(entry["rows"]) < len(best["rows"])):
            best = entry
    return best["rows"] if best else []



def pattern_research_split_zone_rows(config):
    primary_rotation = 0
    secondary_rotation = 90
    primary_footprint = pattern_row_footprint(primary_rotation, config)
    secondary_footprint = pattern_row_footprint(secondary_rotation, config)
    primary_count = pattern_get_count_for_span(float(config.get("palletLength") or 0), primary_footprint["length"], float(config.get("boxMargin") or 0), float(config.get("palletOverhang") or 0))
    secondary_count = pattern_get_count_for_span(float(config.get("palletLength") or 0), secondary_footprint["length"], float(config.get("boxMargin") or 0), float(config.get("palletOverhang") or 0))
    primary_rows = pattern_get_count_for_span(float(config.get("palletWidth") or 0), primary_footprint["width"], float(config.get("boxMargin") or 0), float(config.get("palletOverhang") or 0))
    secondary_rows = pattern_get_count_for_span(float(config.get("palletWidth") or 0), secondary_footprint["width"], float(config.get("boxMargin") or 0), float(config.get("palletOverhang") or 0))
    if primary_count < 1 or secondary_count < 1 or primary_rows < 1:
        return []
    best = []
    for front_rows in range(1, primary_rows + 1):
        used_front = front_rows * (primary_footprint["width"] + float(config.get("boxMargin") or 0))
        remaining_width = float(config.get("palletWidth") or 0) + float(config.get("palletOverhang") or 0) * 2 - used_front
        usable_secondary_rows = math.floor(remaining_width / (secondary_footprint["width"] + float(config.get("boxMargin") or 0)))
        if usable_secondary_rows < 1:
            continue
        rows = (
            [{"rotation": primary_rotation, "countX": primary_count, "offsetX": pattern_centered_offset(primary_count, primary_footprint["length"], config)} for _ in range(front_rows)]
            + [{"rotation": secondary_rotation, "countX": max(1, secondary_count - (index % 2)), "offsetX": pattern_centered_offset(max(1, secondary_count - (index % 2)), secondary_footprint["length"], config)} for index in range(min(secondary_rows, usable_secondary_rows))]
        )
        if sum(row["countX"] for row in rows) > sum(row["countX"] for row in best):
            best = rows
    return best



def pattern_research_interlocked(config):
    primary = pattern_research_split_zone_rows(config)
    if not primary:
        return None
    secondary = []
    for index, row in enumerate(primary):
        rotated = 0 if row["rotation"] == 90 else 90
        footprint = pattern_row_footprint(rotated, config)
        used_length = pattern_row_used_length(row["countX"], footprint["length"], float(config.get("boxMargin") or 0))
        max_offset = max(0, float(config.get("palletLength") or 0) + float(config.get("palletOverhang") or 0) * 2 - used_length)
        shifted_offset = float(row.get("offsetX") or 0) + ((footprint["length"] + float(config.get("boxMargin") or 0)) / 2) * (1 if index % 2 == 0 else 0)
        secondary.append({"rotation": rotated, "countX": row["countX"], "offsetX": pattern_clamp(shifted_offset, 0, max_offset)})
    primary_placements = pattern_build_research(primary, config)
    scored = pattern_score_recipe(primary, primary_placements, config, 0.98)
    return {
        "type": "interlocked-mixed-layers",
        "name": "Interlocked Mixed Layers",
        "description": "Alternates two mixed-row layer recipes with centered and shifted rows for pallet-dense interlocked stacking.",
        "primaryLayerRows": primary,
        "secondaryLayerRows": secondary,
        "placements": primary_placements,
        "stability": 0.98,
        **scored,
    }



def pattern_unique_top(patterns, limit=6):
    seen = set()
    result = []
    for pattern in sorted([item for item in patterns if item], key=lambda item: item.get("score", 0), reverse=True):
        rows = pattern.get("layerRows") or []
        rows_key = "|".join(f"{row.get('rotation')}-{row.get('countX')}-{round(float(row.get('offsetX') or 0))}" for row in rows) if rows else "pair"
        key = f"{pattern.get('type')}:{pattern.get('boxesPerLayer')}:{pattern.get('estimatedPicksPerLayer')}:{rows_key}"
        if key in seen:
            continue
        seen.add(key)
        result.append(pattern)
        if len(result) >= limit:
            break
    return [{**pattern, "id": f"{pattern.get('type', 'pattern')}-{index}"} for index, pattern in enumerate(result)]



def pattern_build_geometric_placements(rows, config):
    def get_footprint(rotation):
        return pattern_row_footprint(rotation, config)

    def valid(candidate, placements):
        footprint = get_footprint(candidate["rotation"])
        min_x = candidate["x"] - footprint["length"] / 2
        max_x = candidate["x"] + footprint["length"] / 2
        min_y = candidate["y"] - footprint["width"] / 2
        max_y = candidate["y"] + footprint["width"] / 2
        if (
            min_x < -float(config.get("palletOverhang") or 0)
            or max_x > float(config.get("palletLength") or 0) + float(config.get("palletOverhang") or 0)
            or min_y < -float(config.get("palletOverhang") or 0)
            or max_y > float(config.get("palletWidth") or 0) + float(config.get("palletOverhang") or 0)
        ):
            return False
        for placement in placements:
            other = get_footprint(90 if placement.get("rotation") == 90 else 0)
            dx = abs(candidate["x"] - placement["x"])
            dy = abs(candidate["y"] - placement["y"])
            if dx < (footprint["length"] + other["length"]) / 2 + float(config.get("boxMargin") or 0) and dy < (footprint["width"] + other["width"]) / 2 + float(config.get("boxMargin") or 0):
                return False
        return True

    def nearest(target, rotation, placements):
        footprint = get_footprint(rotation)
        pitch_x = footprint["length"] + float(config.get("boxMargin") or 0)
        pitch_y = footprint["width"] + float(config.get("boxMargin") or 0)
        min_x = -float(config.get("palletOverhang") or 0) + footprint["length"] / 2
        min_y = -float(config.get("palletOverhang") or 0) + footprint["width"] / 2
        max_x = float(config.get("palletLength") or 0) + float(config.get("palletOverhang") or 0) - footprint["length"] / 2
        max_y = float(config.get("palletWidth") or 0) + float(config.get("palletOverhang") or 0) - footprint["width"] / 2
        base_ix = round((target["x"] - min_x) / max(1, pitch_x))
        base_iy = round((target["y"] - min_y) / max(1, pitch_y))
        candidates = []
        seen = set()
        def add_candidate(x, y):
            candidate = {"x": pattern_clamp(x, min_x, max_x), "y": pattern_clamp(y, min_y, max_y), "rotation": rotation}
            key = f"{round(candidate['x']*100)}:{round(candidate['y']*100)}:{rotation}"
            if key in seen:
                return
            seen.add(key)
            if valid(candidate, placements):
                candidates.append({"candidate": candidate, "distance": math.hypot(candidate["x"] - target["x"], candidate["y"] - target["y"])})
        for radius in range(5):
            for dx in range(-radius, radius + 1):
                for dy in range(-radius, radius + 1):
                    if max(abs(dx), abs(dy)) != radius:
                        continue
                    add_candidate(min_x + base_ix * pitch_x + dx * pitch_x, min_y + base_iy * pitch_y + dy * pitch_y)
        for placement in placements:
            other = get_footprint(90 if placement.get("rotation") == 90 else 0)
            x_gap = (footprint["length"] + other["length"]) / 2 + float(config.get("boxMargin") or 0)
            y_gap = (footprint["width"] + other["width"]) / 2 + float(config.get("boxMargin") or 0)
            add_candidate(placement["x"] + x_gap, placement["y"])
            add_candidate(placement["x"] - x_gap, placement["y"])
            add_candidate(placement["x"], placement["y"] + y_gap)
            add_candidate(placement["x"], placement["y"] - y_gap)
        if not candidates:
            return None
        candidates.sort(key=lambda item: item["distance"])
        return candidates[0]["candidate"]

    placements = []
    y_cursor = -float(config.get("palletOverhang") or 0)
    for row in rows:
        footprint = get_footprint(90 if row.get("rotation") == 90 else 0)
        y = y_cursor + footprint["width"] / 2
        start_x = -float(config.get("palletOverhang") or 0) + float(row.get("offsetX") or 0) + footprint["length"] / 2
        pitch_x = footprint["length"] + float(config.get("boxMargin") or 0)
        for ix in range(max(0, int(row.get("countX") or 0))):
            target = {"x": start_x + ix * pitch_x, "y": y}
            placed = nearest(target, 90 if row.get("rotation") == 90 else 0, placements)
            if placed:
                placements.append({"x": placed["x"], "y": placed["y"], "length": float(config.get("boxLength") or 0), "width": float(config.get("boxWidth") or 0), "rotation": 90 if row.get("rotation") == 90 else 0})
        y_cursor += footprint["width"] + float(config.get("boxMargin") or 0)
    return placements



def pattern_build_geometric_pattern(pattern_type, name, description, rows, config, stability, extra=None):
    placements = pattern_build_geometric_placements(rows or [], config)
    if not placements:
        return None
    pattern = {
        "id": extra.get("id") if extra else pattern_type,
        "type": pattern_type,
        "name": name,
        "description": description,
        "layerRows": [{"rotation": row["rotation"], "countX": row["countX"], "offsetX": row.get("offsetX", 0)} for row in (rows or [])],
        "placements": placements,
        "stability": stability,
    }
    pattern.update(pattern_score_recipe(rows or [], placements, config, stability, pick_penalty=1200, stability_weight=600))
    if extra:
        pattern.update(extra)
    return pattern



def pattern_geometric_density_rows(config):
    return pattern_research_max_density_rows(config)



def pattern_geometric_split_zone_rows(config):
    rows = pattern_geometric_density_rows(config)
    if not rows:
        return []
    if len(rows) < 2:
        return rows
    midpoint = math.ceil(len(rows) / 2)
    return [{**row, "rotation": row["rotation"] if index < midpoint else (0 if row["rotation"] == 90 else 90)} for index, row in enumerate(rows)]



def pattern_geometric_alternating(config):
    primary = pattern_geometric_density_rows(config)
    if not primary:
        return None
    secondary = []
    for index, row in enumerate(primary):
        rotation = 0 if row["rotation"] == 90 else 90
        footprint = pattern_row_footprint(rotation, config)
        used_length = row["countX"] * footprint["length"] + max(0, row["countX"] - 1) * float(config.get("boxMargin") or 0)
        max_offset = max(0, float(config.get("palletLength") or 0) + float(config.get("palletOverhang") or 0) * 2 - used_length)
        shifted_offset = float(row.get("offsetX") or 0) + ((footprint["length"] + float(config.get("boxMargin") or 0)) / 2) * (1 if index % 2 == 0 else 0)
        secondary.append({"rotation": rotation, "countX": row["countX"], "offsetX": pattern_clamp(shifted_offset, 0, max_offset)})
    primary_placements = pattern_build_geometric_placements(primary, config)
    secondary_placements = pattern_build_geometric_placements(secondary, config)
    if not primary_placements or not secondary_placements:
        return None
    pattern = {
        "id": "geometric-alternating-layers",
        "type": "geometric-alternating-layers",
        "name": "Geometric Alternating Layers",
        "description": "Boundary-aware alternating layer pair tuned for higher density and fewer robot moves per pallet.",
        "layerRows": primary,
        "primaryLayerRows": primary,
        "secondaryLayerRows": secondary,
        "placements": primary_placements,
        "stability": 0.98,
        "alternateByLayer": True,
    }
    pattern.update(pattern_score_recipe(primary, primary_placements, config, 0.98, pick_penalty=1200, stability_weight=600))
    return pattern



def pattern_score(pattern, config):
    max_layers = max(0.0, float(config.get("maxLayers") or 0))
    pallet_length = float(config.get("palletLength") or 0)
    pallet_width = float(config.get("palletWidth") or 0)
    box_length = float(config.get("boxLength") or 0)
    box_width = float(config.get("boxWidth") or 0)
    vertical_factor = min(1, max_layers / 6) if max_layers else 0
    denominator = max(1, math.floor((pallet_length * pallet_width) / max(1, box_length * box_width)))
    density_factor = min(1, float(pattern.get("boxesPerLayer") or 0) / denominator)
    score = (
        float(pattern.get("footprintUtilization") or 0) * 0.45
        + float(pattern.get("stability") or 0) * 0.2
        + density_factor * 0.25
        + vertical_factor * 0.1
    )
    scored = dict(pattern)
    scored["score"] = score
    return scored



def pattern_normalize_manual_placement(placement, config):
    return {
        "x": float((placement or {}).get("x") or 0),
        "y": float((placement or {}).get("y") or 0),
        "length": float(config.get("boxLength") or 0),
        "width": float(config.get("boxWidth") or 0),
        "rotation": 90 if (placement or {}).get("rotation") == 90 else 0,
        "rowId": max(1, int(float((placement or {}).get("rowId") or 1))),
    }



def pattern_build_alternate_manual(placements, config):
    pallet_length = float(config.get("palletLength") or 0)
    pallet_width = float(config.get("palletWidth") or 0)
    box_length = float(config.get("boxLength") or 0)
    box_width = float(config.get("boxWidth") or 0)
    result = []
    for placement in placements:
        rotation = 90 if placement.get("rotation") == 90 else 0
        footprint_length = box_width if rotation == 90 else box_length
        footprint_width = box_length if rotation == 90 else box_width
        result.append(
            {
                **placement,
                "x": pattern_clamp(pallet_length - placement.get("x", 0), footprint_length / 2, pallet_length - footprint_length / 2),
                "y": pattern_clamp(pallet_width - placement.get("y", 0), footprint_width / 2, pallet_width - footprint_width / 2),
                "rowId": max(1, int(float(placement.get("rowId") or 1))),
            }
        )
    return result



def pattern_compute_utilization(placements, config):
    pallet_area = float(config.get("palletLength") or 0) * float(config.get("palletWidth") or 0)
    total_area = len(placements) * float(config.get("boxLength") or 0) * float(config.get("boxWidth") or 0)
    return total_area / pallet_area if pallet_area > 0 else 0
