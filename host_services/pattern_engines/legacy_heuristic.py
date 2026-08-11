from .common import (
    pattern_make_brick,
    pattern_make_grid,
    pattern_make_hybrid,
    pattern_make_interlocked,
    pattern_make_max_density,
    pattern_make_pocket_fill,
    pattern_make_woven,
    pattern_score,
)


def build_pattern_candidates(config):
    candidates = [
        pattern_make_max_density(config),
        pattern_make_pocket_fill(config),
        pattern_make_interlocked(config),
        pattern_make_grid(config, "columns", 0),
        pattern_make_grid(config, "rotated-columns", 90),
        pattern_make_brick(config),
        pattern_make_woven(config),
        pattern_make_hybrid(config),
    ]
    patterns = [pattern_score(item, config) for item in candidates if item]
    patterns.sort(key=lambda item: item.get("score", 0), reverse=True)
    return [
        {**item, "id": f"{item.get('type', 'pattern')}-{index}", "engineId": "legacy-heuristic", "engineName": "Legacy Heuristic"}
        for index, item in enumerate(patterns[:6])
    ]
