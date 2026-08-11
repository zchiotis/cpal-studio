from .common import robot_profile_for_vendor
from .kawasaki_as import build_package as build_kawasaki_as_package

ROBOT_POST_PROCESSOR_PROFILES = {
    "abb": {"postProcessor": "abb-rapid", "fileExtension": ".mod"},
    "fanuc": {"postProcessor": "fanuc-tp", "fileExtension": ".ls"},
    "kawasaki": {"postProcessor": "kawasaki-as", "fileExtension": ".pg"},
    "kuka": {"postProcessor": "kuka-krl", "fileExtension": ".src"},
    "yaskawa": {"postProcessor": "yaskawa-inform", "fileExtension": ".jbi"},
    "universal": {"postProcessor": "urscript", "fileExtension": ".script"},
}


def build_robot_postprocessor_package(context):
    context = context or {}
    config = context.get("config") if isinstance(context.get("config"), dict) else {}
    vendor = config.get("systemRobotVendor") or "kawasaki"
    profile = robot_profile_for_vendor(vendor)
    post = config.get("systemRobotPostProcessor") or "auto"
    resolved = profile["postProcessor"] if post == "auto" else post
    if resolved == "kawasaki-as":
        return build_kawasaki_as_package(context)
    return {
        "postProcessor": resolved,
        "fileExtension": ".json",
        "fileName": "cpal-runtime-recipe.json",
        "programName": "CPAL_RUNTIME_RECIPE",
        "content": "{}",
        "transport": {
            "protocol": config.get("systemProtocol") or "tcp",
            "host": config.get("systemRobotHost") or "",
            "port": int(config.get("systemRobotPort") or 0),
        },
    }
