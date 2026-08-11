import json

from .common import plc_profile_for_vendor, to_bounded_int
from .siemens_scl import build_package as build_siemens_scl_package

PLC_POST_PROCESSOR_PROFILES = {
    "siemens": {"postProcessor": "siemens-scl", "port": 4840},
    "omron": {"postProcessor": "opcua-node-map", "port": 4840},
    "beckhoff": {"postProcessor": "opcua-node-map", "port": 4840},
    "allen-bradley": {"postProcessor": "ethernetip-tag-map", "port": 44818},
    "schneider": {"postProcessor": "modbus-register-map", "port": 502},
    "generic": {"postProcessor": "json-generic", "port": 4840},
}


def build_plc_postprocessor_package(context):
    context = context or {}
    config = context.get("config") if isinstance(context.get("config"), dict) else {}
    vendor = config.get("systemPlcVendor") or "siemens"
    profile = plc_profile_for_vendor(vendor)
    post = config.get("systemPlcPostProcessor") or "auto"
    resolved = profile["postProcessor"] if post == "auto" else post
    if resolved == "siemens-scl":
        return build_siemens_scl_package(context)
    return {
        "postProcessor": resolved,
        "fileExtension": ".json",
        "fileName": "cpal-plc-payload.json",
        "programName": "CPAL_PLC_PAYLOAD",
        "content": json.dumps({
            "schema": "cpal.plc.payload.v1",
            "plcTarget": config.get("systemPlcTarget") or "",
            "assignedRobot": config.get("overviewRobotAssignment") or "",
            "pickSource": config.get("overviewPickSource") or "",
            "palletFrame": config.get("overviewPalletFrame") or "",
        }, indent=2),
        "payload": {"schema": "cpal.plc.payload.v1"},
        "transport": {
            "protocol": config.get("systemPlcProtocol") or "opcua",
            "host": config.get("systemPlcHost") or "",
            "port": to_bounded_int(config.get("systemPlcPort"), 4840) or 4840,
            "session": None,
        },
    }
