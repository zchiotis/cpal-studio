import json
from pathlib import Path

GRIPPER_ASSET_DIRECTORY = Path(__file__).resolve().parents[2] / "grippers"


def load_gripper_asset_descriptors():
    descriptors = []
    for path in sorted(GRIPPER_ASSET_DIRECTORY.glob("*.asset.json")):
        try:
            descriptor = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if isinstance(descriptor, dict) and descriptor.get("id"):
            descriptors.append(descriptor)
    return descriptors
