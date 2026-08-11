from ..label_engines.basic_pallet_metadata import normalize_string, to_bounded_int


def robot_profile_for_vendor(vendor):
    vendor = str(vendor or "kawasaki").strip().lower()
    profiles = {
        "abb": {"postProcessor": "abb-rapid", "fileExtension": ".mod"},
        "fanuc": {"postProcessor": "fanuc-tp", "fileExtension": ".ls"},
        "kawasaki": {"postProcessor": "kawasaki-as", "fileExtension": ".pg"},
        "kuka": {"postProcessor": "kuka-krl", "fileExtension": ".src"},
        "yaskawa": {"postProcessor": "yaskawa-inform", "fileExtension": ".jbi"},
        "universal": {"postProcessor": "urscript", "fileExtension": ".script"},
    }
    return profiles.get(vendor, {"postProcessor": "json-generic", "fileExtension": ".json"})


def to_program_safe_name(value, fallback="CPALRECIPE", limit=15):
    safe = "".join(char if char.isalnum() or char == "_" else "_" for char in str(value or fallback).strip().upper())
    while "__" in safe:
        safe = safe.replace("__", "_")
    safe = safe.strip("_") or fallback
    return safe[:limit]


def to_frame_symbol(value, fallback_prefix):
    safe = to_program_safe_name(value, fallback_prefix).replace("FRAME_", "")
    return f"FRAME_{safe}"[:15]


def to_existtrans_name(frame_symbol):
    return str(frame_symbol or "").lower()


def truncate_identifier(value, limit=15):
    return str(value or "")[:limit]


def format_number(value):
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        numeric = 0
    if abs(numeric - int(numeric)) < 1e-9:
        return str(int(numeric))
    text = f"{numeric:.3f}".rstrip("0").rstrip(".")
    return text or "0"


def format_pose(pose):
    pose = pose or {}
    return ",".join(format_number(pose.get(key)) for key in ("x", "y", "z", "rx", "ry", "rz", "grip"))


def format_frame_pose(resource):
    resource = resource or {}
    values = [resource.get(key) for key in ("x", "y", "z", "rx", "ry", "rz")]
    values.append(0)
    return ",".join(format_number(value) for value in values)


def get_resource_by_name(resources, name):
    if not isinstance(resources, list):
        return None
    for resource in resources:
        if isinstance(resource, dict) and resource.get("name") == name:
            return resource
    return None


def build_layer_cycle_index(cycle_targets):
    sorted_targets = sorted(
        cycle_targets or [],
        key=lambda target: (to_bounded_int(target.get("layer"), 1), to_bounded_int(target.get("pickCycle"), 1)),
    )
    per_layer = {}
    result = {}
    for target in sorted_targets:
        layer = to_bounded_int(target.get("layer"), 1)
        pick_cycle = to_bounded_int(target.get("pickCycle"), 1)
        next_index = per_layer.get(layer, 0) + 1
        per_layer[layer] = next_index
        result[pick_cycle] = next_index
    return result
