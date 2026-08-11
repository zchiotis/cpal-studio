def is_generic_gripper_node_name(name):
    candidate = str(name or "").strip()
    if not candidate:
        return True
    import re

    return re.match(r"^solid\d*(?:[_:.-].*)?$", candidate, re.IGNORECASE) is not None


def normalize_moving_group_id(value, fallback_node_name=""):
    candidate = str(value or "").strip()
    if candidate:
        return candidate
    fallback = str(fallback_node_name or "").strip()
    return f"group:{fallback}" if fallback else ""


def sanitize_gripper_moving_groups(moving_groups):
    if not isinstance(moving_groups, list):
        return []
    seen = set()
    result = []
    for entry in moving_groups:
        if not isinstance(entry, dict):
            continue
        node = str(entry.get("node") or "").strip()
        if not node or is_generic_gripper_node_name(node) or node in seen:
            continue
        seen.add(node)
        normalized = dict(entry)
        normalized["node"] = node
        normalized["groupId"] = normalize_moving_group_id(entry.get("groupId"), node)
        result.append(normalized)
    return result


def sanitize_transfer_semantics(transfer):
    if not isinstance(transfer, dict):
        return {}

    def numeric(value, fallback=0):
        try:
            next_value = float(value)
            if next_value != next_value:
                return fallback
            return next_value
        except Exception:
            return fallback

    return {
        "usableWidthMm": max(0, numeric(transfer.get("usableWidthMm"), 0)),
        "usableDepthMm": max(0, numeric(transfer.get("usableDepthMm"), 0)),
        "usableHeightMm": max(0, numeric(transfer.get("usableHeightMm"), 0)),
        "payloadOffsetZMm": numeric(transfer.get("payloadOffsetZMm"), 0),
        "pickIngressDirection": str(transfer.get("pickIngressDirection") or "").strip(),
        "placeEgressDirection": str(transfer.get("placeEgressDirection") or "").strip(),
        "supportReference": str(transfer.get("supportReference") or "forks").strip() or "forks",
        "stopReference": str(transfer.get("stopReference") or "backrest").strip() or "backrest",
        "pickOrientationMode": str(transfer.get("pickOrientationMode") or "align-ingress").strip() or "align-ingress",
        "placeOrientationMode": str(transfer.get("placeOrientationMode") or "inherit-pick").strip() or "inherit-pick",
        "placeMotionMode": str(transfer.get("placeMotionMode") or "translate-place-withdraw").strip() or "translate-place-withdraw",
    }


def sanitize_gripper_semantics(semantics):
    if not isinstance(semantics, dict):
        return {}
    sanitized = dict(semantics)
    if is_generic_gripper_node_name(sanitized.get("frameNode")):
        sanitized.pop("frameNode", None)
    if is_generic_gripper_node_name(sanitized.get("tcpNode")):
        sanitized.pop("tcpNode", None)
    sanitized["forkNodes"] = [node for node in (sanitized.get("forkNodes") or []) if not is_generic_gripper_node_name(node)]
    sanitized["supportNodes"] = [node for node in (sanitized.get("supportNodes") or []) if not is_generic_gripper_node_name(node)]
    sanitized["suctionNodes"] = [node for node in (sanitized.get("suctionNodes") or []) if not is_generic_gripper_node_name(node)]
    if "contactNodes" in sanitized:
        sanitized["contactNodes"] = [node for node in (sanitized.get("contactNodes") or []) if not is_generic_gripper_node_name(node)]
    sanitized["movingGroups"] = sanitize_gripper_moving_groups(sanitized.get("movingGroups"))
    sanitized["transfer"] = sanitize_transfer_semantics(sanitized.get("transfer"))
    return sanitized


def sanitize_gripper_asset_semantic_overrides(overrides):
    if not isinstance(overrides, dict):
        return {}
    result = {}
    for asset_id, override in overrides.items():
        result[str(asset_id)] = {
            **(override or {}),
            "semantics": sanitize_gripper_semantics((override or {}).get("semantics")),
        }
    return result


def get_effective_moving_groups(moving_groups):
    normalized_entries = sanitize_gripper_moving_groups(moving_groups)
    groups = {}
    for entry in normalized_entries:
        group_id = normalize_moving_group_id(entry.get("groupId"), entry.get("node"))
        if not group_id:
            continue
        group = groups.setdefault(
            group_id,
            {
                "id": group_id,
                "role": entry.get("role") or "carriage-axis",
                "axis": entry.get("axis") or "y",
                "actuationMode": entry.get("actuationMode") or "pneumatic-cylinder",
                "direction": int(entry.get("direction", 1) or 1),
                "closedPosition": float(entry.get("closedPosition", entry.get("homePosition", 0)) or 0),
                "openPosition": float(entry.get("openPosition", entry.get("travelMax", 220)) or 0),
                "servoMin": float(entry.get("servoMin", entry.get("travelMin", 0)) or 0),
                "servoMax": float(entry.get("servoMax", entry.get("travelMax", 220)) or 0),
                "servoHome": float(entry.get("servoHome", entry.get("homePosition", 0)) or 0),
                "servoAttach": float(entry.get("servoAttach", entry.get("attachPosition", 180)) or 0),
                "nodes": [],
            },
        )
        if entry["node"] not in group["nodes"]:
            group["nodes"].append(entry["node"])
    return list(groups.values())


def merge_gripper_asset(asset, override=None):
    if not isinstance(asset, dict):
        return None
    sanitized_override_semantics = sanitize_gripper_semantics((override or {}).get("semantics"))
    semantics = {
        **(asset.get("semantics") if isinstance(asset.get("semantics"), dict) else {}),
        **sanitized_override_semantics,
        "movingGroups": sanitized_override_semantics.get("movingGroups")
        if isinstance(sanitized_override_semantics.get("movingGroups"), list)
        else ((asset.get("semantics") or {}).get("movingGroups") or []),
        "forkNodes": sanitized_override_semantics.get("forkNodes")
        if isinstance(sanitized_override_semantics.get("forkNodes"), list)
        else ((asset.get("semantics") or {}).get("forkNodes") or []),
        "supportNodes": sanitized_override_semantics.get("supportNodes")
        if isinstance(sanitized_override_semantics.get("supportNodes"), list)
        else ((asset.get("semantics") or {}).get("supportNodes") or []),
        "suctionNodes": sanitized_override_semantics.get("suctionNodes")
        if isinstance(sanitized_override_semantics.get("suctionNodes"), list)
        else ((asset.get("semantics") or {}).get("suctionNodes") or []),
    }
    return {
        **asset,
        "semantics": semantics,
    }


def resolve_gripper_asset(payload):
    if not isinstance(payload, dict):
        raise ValueError("Invalid gripper resolve payload.")
    asset = payload.get("asset") if isinstance(payload.get("asset"), dict) else {}
    override = payload.get("override") if isinstance(payload.get("override"), dict) else {}
    merged_asset = merge_gripper_asset(asset, override)
    if not merged_asset:
        raise ValueError("Missing asset payload.")
    return {
        "ok": True,
        "asset": merged_asset,
        "overrideSemantics": sanitize_gripper_semantics(override.get("semantics")),
        "effectiveMovingGroups": get_effective_moving_groups((merged_asset.get("semantics") or {}).get("movingGroups")),
    }
