def _normalize_direction(value):
    direction = str(value or "").strip().lower()
    return direction if direction in {"+x", "-x", "+y", "-y", "+z", "-z"} else ""


def _normalize_orientation_mode(value, fallback):
    mode = str(value or "").strip() or fallback
    return mode


def _pick_face_from_grip_mode(grip_mode):
    mode = str(grip_mode or "").strip().lower()
    if mode == "clamp-length":
        return "width-faces"
    if mode == "clamp-width":
        return "length-faces"
    return "top"


def _infer_retention_mode(contact_mode, support_reference):
    mode = str(contact_mode or "").strip().lower()
    if "vacuum" in mode or "suction" in mode:
        return "vacuum"
    if "clamp" in mode or "jaw" in mode or "side" in mode:
        return "clamp"
    if "fork" in mode or "support" in mode or "bottom" in mode or support_reference == "forks":
        return "bottom-support"
    return "unclassified"


def _infer_pick_rotation_deg(base_rz, transfer):
    mode = _normalize_orientation_mode(transfer.get("pickOrientationMode"), "align-ingress")
    if mode == "inherit-pick":
        return int(round(float(base_rz or 0)))
    return int(round(float(base_rz or 0)))


def _infer_place_rotation_deg(pick_rz, transfer):
    mode = _normalize_orientation_mode(transfer.get("placeOrientationMode"), "inherit-pick")
    if mode == "inherit-pick":
        return int(round(float(pick_rz or 0)))
    if mode == "align-ingress":
        return int(round(float(pick_rz or 0)))
    return int(round(float(pick_rz or 0)))


def evaluate_gripper_transfer(payload):
    if not isinstance(payload, dict):
        raise ValueError("Invalid gripper transfer payload.")

    config = payload.get("config") if isinstance(payload.get("config"), dict) else {}
    asset = payload.get("asset") if isinstance(payload.get("asset"), dict) else {}
    semantics = asset.get("semantics") if isinstance(asset.get("semantics"), dict) else {}
    transfer = semantics.get("transfer") if isinstance(semantics.get("transfer"), dict) else {}
    geometry = asset.get("geometry") if isinstance(asset.get("geometry"), dict) else {}

    usable_width = max(0.0, float(transfer.get("usableWidthMm") or geometry.get("overallWidthMm") or config.get("toolWidth") or 0))
    usable_depth = max(0.0, float(transfer.get("usableDepthMm") or geometry.get("overallDepthMm") or config.get("toolDepth") or 0))
    usable_height = max(0.0, float(transfer.get("usableHeightMm") or geometry.get("overallHeightMm") or config.get("boxHeight") or 0))
    payload_offset_z = float(transfer.get("payloadOffsetZMm") or 0)

    box_length = max(0.0, float(config.get("boxLength") or 0))
    box_width = max(0.0, float(config.get("boxWidth") or 0))
    box_height = max(0.0, float(config.get("boxHeight") or 0))
    boxes_per_pick = max(1, int(float(config.get("boxesPerPick") or 1)))
    pick_pose = config.get("pickPose") if isinstance(config.get("pickPose"), dict) else {}
    base_pick_rz = float(pick_pose.get("rz") or 0)

    support_reference = str(transfer.get("supportReference") or ("forks" if semantics.get("forkNodes") else "bottom-plane")).strip() or "bottom-plane"
    stop_reference = str(transfer.get("stopReference") or ("backrest" if semantics.get("supportNodes") else "none")).strip() or "none"
    pick_ingress_direction = _normalize_direction(transfer.get("pickIngressDirection")) or _normalize_direction(semantics.get("attachDirection")) or "+x"
    place_egress_direction = _normalize_direction(transfer.get("placeEgressDirection")) or pick_ingress_direction
    place_motion_mode = str(transfer.get("placeMotionMode") or "translate-place-withdraw").strip() or "translate-place-withdraw"
    contact_mode = str(semantics.get("contactMode") or asset.get("engine") or asset.get("family") or "").strip()
    retention_mode = _infer_retention_mode(contact_mode, support_reference)

    estimated_pick_span_width = box_width * boxes_per_pick
    estimated_pick_span_depth = box_length
    if support_reference == "forks":
        estimated_pick_span_width = box_width * boxes_per_pick
        estimated_pick_span_depth = box_length

    fits_width = usable_width <= 0 or estimated_pick_span_width <= usable_width
    fits_depth = usable_depth <= 0 or estimated_pick_span_depth <= usable_depth
    fits_height = usable_height <= 0 or box_height <= usable_height

    pick_rz = _infer_pick_rotation_deg(base_pick_rz, transfer)
    place_rz = _infer_place_rotation_deg(pick_rz, transfer)

    return {
        "ok": True,
        "usableEnvelope": {
            "widthMm": round(usable_width, 2),
            "depthMm": round(usable_depth, 2),
            "heightMm": round(usable_height, 2),
            "payloadOffsetZMm": round(payload_offset_z, 2),
        },
        "fit": {
            "fitsWidth": fits_width,
            "fitsDepth": fits_depth,
            "fitsHeight": fits_height,
            "fits": fits_width and fits_depth and fits_height,
            "estimatedPickSpanWidthMm": round(estimated_pick_span_width, 2),
            "estimatedPickSpanDepthMm": round(estimated_pick_span_depth, 2),
        },
        "contact": {
            "mode": contact_mode,
            "supportReference": support_reference,
            "stopReference": stop_reference,
            "pickFace": _pick_face_from_grip_mode(config.get("gripMode")),
        },
        "physics": {
            "model": "rigid-payload-aabb-v1",
            "gravityAxis": "-z",
            "gravityMmS2": 9810,
            "retentionMode": retention_mode,
            "releaseAction": "withdraw-support" if retention_mode == "bottom-support" else "release-grip",
            "payloadBoundary": {
                "reference": "contact-support",
                "widthMm": round(usable_width, 2),
                "depthMm": round(usable_depth, 2),
                "heightMm": round(usable_height, 2),
                "offsetZMm": round(payload_offset_z, 2),
            },
        },
        "motion": {
            "pickIngressDirection": pick_ingress_direction,
            "placeEgressDirection": place_egress_direction,
            "placeMotionMode": place_motion_mode,
        },
        "orientation": {
            "pickOrientationMode": _normalize_orientation_mode(transfer.get("pickOrientationMode"), "align-ingress"),
            "placeOrientationMode": _normalize_orientation_mode(transfer.get("placeOrientationMode"), "inherit-pick"),
            "pickRzDeg": pick_rz,
            "placeRzDeg": place_rz,
        },
        "summary": {
            "boxesPerPick": boxes_per_pick,
            "boxLengthMm": round(box_length, 2),
            "boxWidthMm": round(box_width, 2),
            "boxHeightMm": round(box_height, 2),
        },
    }
