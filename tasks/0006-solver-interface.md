# 0006 · Advance model state with a replaceable solver

**Status** Done

**Dependencies** [0005](0005-compile-diagrams.md).

## Description

The same compiled diagram should run with different numerical integration methods. The pilot needs one working method.

## Goal

Advance all continuous states consistently and select the stepping algorithm outside the diagram.

## Proposed approach

Use [fixed-step forward Euler](../docs/design.md#numerical-execution) as the first method. Compute every derivative from one state snapshot, then update the vector together. Keep integration settings in the run configuration.

The requested step size sets the floating-point endpoint. Pass each step algorithm a read-only derivative evaluator, the current time and state, and the elapsed time represented by that endpoint. The solver validates the clock and state, obtains a candidate state from the algorithm, and returns the accepted time, state, and diagram snapshot only after the compiled diagram accepts the endpoint. Initialize sampled history at the starting point before taking the first step. Intermediate evaluations and failed steps preserve accepted history.

## Acceptance criteria

- [x] For `x' = y`, `y' = x` with initial state (1, 2), one Euler step of 0.1 s gives (1.2, 2.1) within floating-point tolerance.
- [x] Integrating the constant 2 from zero with a 0.001 s step produces 6 at 3 s within 0.000001. A zero or negative step is rejected before advancement.
- [x] A test stepper can replace Euler and evaluate the same compiled diagram without changing its saved model or block definitions.
- [x] Reject non-finite step data, a step that cannot advance the floating-point clock, and an invalid candidate state or endpoint. Failed steps preserve the accepted state and sampled history. A successful step commits differentiator history at the accepted endpoint only.
