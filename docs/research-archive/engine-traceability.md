# Engine Traceability

## `legacy-heuristic`

File:
- `C:\Users\Zis\Documents\Projects\Codex\engines\legacy-engine.js`

Derived from:
- existing in-app Condor prototype logic

Characteristics:
- grid / rotated grid
- brick offset
- woven rows
- pocket fill
- interlocked mixed layers
- simple heuristic scoring

Use:
- stable baseline
- regression comparison when testing new engines

## `research-layered`

File:
- `C:\Users\Zis\Documents\Projects\Codex\engines\research-layer-engine.js`
- backed by `C:\Users\Zis\Documents\Projects\Codex\pattern-engine.js`

Inspired by:
- The pallet loading problem: Three-dimensional bin packing with practical constraints
- Three-Dimensional Bin Packing and Mixed-Case Palletization
- Mathematical models and heuristic algorithms for pallet building problems with practical constraints

Key imported ideas:
- layer-first generation
- row recipe generation
- split-zone thinking inside a layer
- practical constraints as part of evaluation, not only geometric fill
- scoring with boxes/pallet and estimated picks/pallet together

Reference-only influences:
- Quick Pallet Maker API
- Stack Solver
- PackingSolver

These references inform architecture and benchmarking only. They are not runtime dependencies.
