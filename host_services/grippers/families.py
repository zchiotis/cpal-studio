import json
from pathlib import Path

from .family_definitions import GRIPPER_COMMON_DEFAULTS, get_builtin_families

CUSTOM_FAMILY_DIRECTORY = Path(__file__).resolve().parents[2] / "grippers" / "families"


def normalize_family(source):
    family = source if isinstance(source, dict) else {}
    family_id = str(family.get("id") or "").strip()
    base_family = str(family.get("baseFamily") or family_id).strip()
    return {
        "id": family_id,
        "baseFamily": base_family,
        "label": str(family.get("label") or family_id).strip(),
        "description": str(family.get("description") or "").strip(),
        "panelId": str(family.get("panelId") or f"gripper-{family_id}-panel").strip(),
        "panelTitle": str(family.get("panelTitle") or "Gripper geometry").strip(),
        "fields": [dict(field) for field in family.get("fields", []) if isinstance(field, dict) and field.get("id")],
    }


def load_custom_families():
    families = []
    if not CUSTOM_FAMILY_DIRECTORY.exists():
        return families
    for path in sorted(CUSTOM_FAMILY_DIRECTORY.glob("*.family.json")):
        try:
            family = normalize_family(json.loads(path.read_text(encoding="utf-8")))
        except (OSError, json.JSONDecodeError):
            continue
        if family["id"]:
            families.append(family)
    return families


def get_all_gripper_families():
    merged = {family["id"]: normalize_family(family) for family in get_builtin_families()}
    for family in load_custom_families():
        merged[family["id"]] = family
    return list(merged.values())


def get_gripper_family(family_id):
    families = get_all_gripper_families()
    return next((family for family in families if family["id"] == family_id), families[0])


def get_gripper_defaults(family_id):
    family = get_gripper_family(family_id)
    family_defaults = {field["id"]: field.get("value") for field in family.get("fields", [])}
    return {**GRIPPER_COMMON_DEFAULTS, **family_defaults}
