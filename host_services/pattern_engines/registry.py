from .legacy_heuristic import build_pattern_candidates as build_legacy_heuristic
from .custom_manual import build_pattern_candidates as build_custom_manual
from .research_layered import build_pattern_candidates as build_research_layered
from .research_geometric import build_pattern_candidates as build_research_geometric

PATTERN_ENGINE_BUILDERS = {
    "legacy-heuristic": build_legacy_heuristic,
    "custom-manual": build_custom_manual,
    "research-layered": build_research_layered,
    "research-geometric": build_research_geometric,
}


def build_pattern_candidates_host(payload):
    if not isinstance(payload, dict):
        raise ValueError("Invalid pattern build payload.")
    engine_id = str(payload.get("engineId") or "legacy-heuristic").strip() or "legacy-heuristic"
    config = payload.get("config") if isinstance(payload.get("config"), dict) else {}
    builder = PATTERN_ENGINE_BUILDERS.get(engine_id)
    if builder is None:
        raise ValueError(f"Pattern engine '{engine_id}' is not host-enabled yet.")
    return {"ok": True, "patterns": builder(config), "engineId": engine_id}
