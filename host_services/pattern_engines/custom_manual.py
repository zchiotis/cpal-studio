from .common import pattern_build_alternate_manual, pattern_compute_utilization, pattern_normalize_manual_placement, pattern_clamp


def build_pattern_candidates(config):
    placements = [pattern_normalize_manual_placement(item, config) for item in (config.get("customLayerLayout") or [])]
    alternate_input = [pattern_normalize_manual_placement(item, config) for item in (config.get("customAlternateLayerLayout") or [])]
    alternate_by_layer = config.get("customAlternateLayers") is not False
    uses_custom_odd = config.get("customOddLayer") is True
    alternate = placements
    if alternate_by_layer:
        alternate = alternate_input if uses_custom_odd and alternate_input else pattern_build_alternate_manual(placements, config)
    utilization = pattern_compute_utilization(placements, config)
    boxes_per_layer = len(placements)
    return [{
        "id": "custom-manual-0",
        "type": "custom-manual",
        "name": "Manual First Layer",
        "description": "Uses the boxes you place in the editor as the first-layer template and repeats that recipe through the stack.",
        "placements": placements,
        "primaryPlacements": placements,
        "secondaryPlacements": alternate,
        "layerRows": None,
        "boxesPerLayer": boxes_per_layer,
        "footprintUtilization": utilization,
        "stability": pattern_clamp(0.82 + min(0.16, boxes_per_layer * 0.01), 0.82, 0.98),
        "score": boxes_per_layer * 1000 + utilization * 100,
        "engineId": "custom-manual",
        "engineName": "Custom Manual",
        "customEditable": True,
        "alternateByLayer": alternate_by_layer,
        "usesCustomOddLayer": uses_custom_odd,
    }]
