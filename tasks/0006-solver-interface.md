# 0006 · Advance model state with a replaceable solver

**Status** Open

**Dependencies** [0005](0005-compile-diagrams.md).

## Description

The same compiled diagram should run with different numerical integration methods. The pilot needs one working method.

## Goal

Advance all continuous states consistently and select the stepping algorithm outside the diagram.

## Proposed approach

Give the solver an evaluator for the derivative vector at a supplied time and state. Fixed-step forward Euler is the proposed first method. Compute every derivative from one state snapshot, then update the vector together. Commit sampled block history after an accepted step. Keep integration settings in the run configuration.

## Acceptance criteria

- [ ] For `x' = y`, `y' = x` with initial state (1, 2), one Euler step of 0.1 s gives (1.2, 2.1) within floating-point tolerance.
- [ ] Integrating the constant 2 from zero with a 0.001 s step produces 6 at 3 s within 0.000001. A zero or negative step is rejected before advancement.
- [ ] A test stepper can replace Euler and evaluate the same compiled diagram without changing its saved model or block definitions.
