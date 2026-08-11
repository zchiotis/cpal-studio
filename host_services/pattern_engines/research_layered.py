from .common import (
    pattern_build_research_pattern,
    pattern_research_brick_rows,
    pattern_research_interlocked,
    pattern_research_max_density_rows,
    pattern_research_split_zone_rows,
    pattern_research_uniform_rows,
    pattern_research_woven_rows,
    pattern_unique_top,
)


def build_pattern_candidates(config):
    patterns = pattern_unique_top([
        pattern_build_research_pattern("uniform-length", "Uniform Length Rows", "Uniform rows with carton length aligned on pallet X.", pattern_research_uniform_rows(0, config), config, 0.9),
        pattern_build_research_pattern("uniform-width", "Uniform Width Rows", "Uniform rows with carton width aligned on pallet X.", pattern_research_uniform_rows(90, config), config, 0.87),
        pattern_build_research_pattern("brick-offset", "Brick Offset", "Offset rows improve interlock while keeping a regular layer recipe.", pattern_research_brick_rows(config), config, 0.95),
        pattern_build_research_pattern("woven-rows", "Woven Rows", "Alternates row orientation for a more interlocked layer.", pattern_research_woven_rows(config), config, 0.94),
        pattern_build_research_pattern("max-density", "Max Density", "Builds the densest row mix while tracking estimated robot picks.", pattern_research_max_density_rows(config), config, 0.93),
        pattern_build_research_pattern("split-zone", "Split Zone", "Builds front and rear row zones with different carton orientations.", pattern_research_split_zone_rows(config), config, 0.97),
        pattern_research_interlocked(config),
    ])
    return [{**pattern, "engineId": "research-layered", "engineName": "Research Layered"} for pattern in patterns]
