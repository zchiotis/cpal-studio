from .common import (
    pattern_build_geometric_pattern,
    pattern_geometric_alternating,
    pattern_geometric_density_rows,
    pattern_geometric_split_zone_rows,
    pattern_research_uniform_rows,
    pattern_research_woven_rows,
    pattern_unique_top,
)


def build_pattern_candidates(config):
    patterns = pattern_unique_top([
        pattern_build_geometric_pattern("geometric-uniform-length", "Geometric Uniform Length", "Boundary-aware uniform lengthwise rows.", pattern_research_uniform_rows(0, config), config, 0.9, {"id": "geometric-uniform-length"}),
        pattern_build_geometric_pattern("geometric-uniform-width", "Geometric Uniform Width", "Boundary-aware uniform widthwise rows.", pattern_research_uniform_rows(90, config), config, 0.87, {"id": "geometric-uniform-width"}),
        pattern_build_geometric_pattern("geometric-woven", "Geometric Woven", "Boundary-aware woven rows with mixed adjacency support.", pattern_research_woven_rows(config), config, 0.95, {"id": "geometric-woven"}),
        pattern_build_geometric_pattern("geometric-density", "Geometric Max Density", "Hybrid grid/contact placement for denser mixed-orientation layers.", pattern_geometric_density_rows(config), config, 0.96, {"id": "geometric-density"}),
        pattern_build_geometric_pattern("geometric-split-zone", "Geometric Split Zone", "Boundary-aware split-zone rows for more customer-like pallet layouts.", pattern_geometric_split_zone_rows(config), config, 0.97, {"id": "geometric-split-zone"}),
        pattern_geometric_alternating(config),
    ])
    return [
        {
            **pattern,
            "id": pattern.get("id") or pattern.get("type") or f"research-geometric-{pattern.get('name', 'pattern')}",
            "estimatedPicksPerLayer": int(pattern.get("estimatedPicksPerLayer") or 0),
            "estimatedPicksPerPallet": int(pattern.get("estimatedPicksPerPallet") or 0),
            "engineId": "research-geometric",
            "engineName": "Research Geometric",
        }
        for pattern in patterns
    ]
