from ..plc_postprocessors.registry import build_plc_postprocessor_package
from ..robot_postprocessors.registry import build_robot_postprocessor_package


def build_runtime_packages(payload):
    if not isinstance(payload, dict):
        raise ValueError("Invalid runtime build payload.")
    robot_context = payload.get("robotContext") if isinstance(payload.get("robotContext"), dict) else {}
    plc_context = payload.get("plcContext") if isinstance(payload.get("plcContext"), dict) else {}
    return {
        "ok": True,
        "robotPackage": build_robot_postprocessor_package(robot_context),
        "plcPackage": build_plc_postprocessor_package(plc_context),
    }
