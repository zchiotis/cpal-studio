# Sources

Accessed: 2026-03-14

## Research / primary references

1. The pallet loading problem: Three-dimensional bin packing with practical constraints
   - Link: https://www.sciencedirect.com/science/article/abs/pii/S0377221720304069
   - Why we kept it: strong reference for practical-constraint pallet loading and layer-based reasoning.

2. Three-Dimensional Bin Packing and Mixed-Case Palletization
   - Link: https://uwaterloo.ca/analytics-optimization-lab/references/three-dimensional-bin-packing-and-mixed-case-palletization
   - Why we kept it: useful reference point for mixed-case palletization concepts and layout families.

3. Mathematical models and heuristic algorithms for pallet building problems with practical constraints
   - Link: https://link.springer.com/article/10.1007/s10479-021-04349-w
   - Why we kept it: practical-constraint view that aligns with real industrial stack building, not just pure geometry.

## Reference tools / benchmark influences

4. Quick Pallet Maker API
   - Link: https://www.koona.com/en/api/index.html
   - Why we kept it: commercial benchmark for workflow and pallet-calculation product shape, not as a direct engine dependency.

5. Stack Solver
   - Link: https://github.com/VladM7/Stack-Solver
   - Why we kept it: open-source reference for visualization and packing-tool structure.

6. PackingSolver
   - Link: https://github.com/fontanf/packingsolver
   - Why we kept it: general packing-solver reference for solver architecture and benchmark thinking.

## What we are not doing

- We are not embedding a third-party pallet generator directly into the app.
- We are using the literature and reference tools as design input for our own pluggable engine architecture.
