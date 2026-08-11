# Research Archive

Accessed: 2026-03-14

This folder records which external references influenced the palletizing engine redesign, so we can trace where each concept came from before deployment decisions.

## Current engine mapping

- `legacy-heuristic`
  - Source: internal Condor prototype logic already present in the app
  - Purpose: stable baseline and comparison engine
- `research-layered`
  - Source: literature and reference tools around layer-first pallet loading, mixed-case palletization, and practical constraints
  - Purpose: experimental engine for more structured row/layer recipes and future gripper-aware synthesis

## Archive files

- `sources.md`
  - human-readable reference list with why each source matters
- `engine-traceability.md`
  - maps engine ideas to the sources we borrowed inspiration from
- `sources.json`
  - machine-friendly version of the same archive for future tooling
