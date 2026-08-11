from .assets import load_gripper_asset_descriptors
from .families import GRIPPER_COMMON_DEFAULTS, get_all_gripper_families
from .semantics import resolve_gripper_asset, sanitize_gripper_asset_semantic_overrides
from .transfer import evaluate_gripper_transfer


def normalize_gripper_asset_descriptor(source):
    descriptor = source if isinstance(source, dict) else {}
    model_file = str(descriptor.get("modelFile") or "").strip()
    asset_revision = str(descriptor.get("assetRevision") or "").strip()
    model_url = f"/grippers/{model_file}" if model_file else ""
    if model_url and asset_revision:
        model_url = f"{model_url}?rev={asset_revision}"
    return {
        "kind": "cpal-gripper-asset",
        "version": 1,
        "id": str(descriptor.get("id") or "").strip(),
        "label": str(descriptor.get("label") or descriptor.get("name") or "").strip(),
        "family": str(descriptor.get("family") or "").strip(),
        "engine": str(descriptor.get("engine") or descriptor.get("family") or "").strip(),
        "description": str(descriptor.get("description") or "").strip(),
        "modelFile": model_file,
        "assetRevision": asset_revision,
        "modelUrl": model_url,
        "toolCenterPoint": descriptor.get("toolCenterPoint") if isinstance(descriptor.get("toolCenterPoint"), list) else [0, 0, 0],
        "geometry": descriptor.get("geometry") if isinstance(descriptor.get("geometry"), dict) else {},
        "semantics": descriptor.get("semantics") if isinstance(descriptor.get("semantics"), dict) else {},
        "constraints": descriptor.get("constraints") if isinstance(descriptor.get("constraints"), dict) else {},
        "analysis": descriptor.get("analysis") if isinstance(descriptor.get("analysis"), dict) else {},
        "source": str(descriptor.get("source") or "asset-file"),
    }


def get_all_builtin_gripper_assets():
    return [normalize_gripper_asset_descriptor(item) for item in load_gripper_asset_descriptors()]


def get_gripper_catalog():
    return {
        "ok": True,
        "commonDefaults": dict(GRIPPER_COMMON_DEFAULTS),
        "families": get_all_gripper_families(),
        "assets": get_all_builtin_gripper_assets(),
    }


__all__ = [
    "get_gripper_catalog",
    "get_all_builtin_gripper_assets",
    "normalize_gripper_asset_descriptor",
    "resolve_gripper_asset",
    "sanitize_gripper_asset_semantic_overrides",
    "evaluate_gripper_transfer",
]
