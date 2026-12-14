# 0066 · Add optional adaptive integration

**Status** Open

**Dependencies** [0006](0006-solver-interface.md), [0019](0019-fixed-step-rk4.md), [0030](0030-transport-delay-block.md), and [0031](0031-unit-delay-block.md).

## Description

A single fixed step can be too coarse for short transients and unnecessarily expensive through slowly changing intervals.

## Goal

Expose one adaptive method with configurable step bounds and error tolerances in the server, browser and Python. Preserve the existing fixed methods and accepted sample interface.

## Proposed approach

Use an embedded Dormand–Prince RK5(4) pair through the existing trial and commit boundary. Two estimates from shared stages give an error estimate from the same accepted state and history. Comparing two committed half steps would change sampled block behavior. Check the difference componentwise against absolute tolerance plus relative tolerance times the larger magnitude of the old and proposed state. Require finite positive `min_step ≤ initial_step ≤ max_step`, positive absolute tolerance and nonnegative relative tolerance. Specify the deterministic controller and the zero-state behavior before coding. Bound retry work and report exhaustion at the last accepted time, including when no representable step fits the bounds.

Rejected trials consume no accepted step budget and publish no state, time or sample. Commit one row at the actual endpoint of each successful step. Cap every proposal by the smallest active Transport Delay and validate minimum step compatibility. Sampled blocks update once per accepted step and use actual accepted intervals where required. Tolerance governs continuous state estimates. Timed discontinuities keep their existing trial-time semantics and sampled cadence follows the accepted steps.

Keep the method in run settings and reset its proposal on Restart. Continue offering fixed native and Wasm export of the same diagram. Report adaptive as unsupported in those host interfaces until they can return the chosen accepted interval. [Numerical execution](../docs/design.md#numerical-execution) and [standalone execution](../docs/design.md#standalone-execution)

## Acceptance criteria

- [ ] For `x' = -x`, `x(0) = 1`, check error against `exp(-t)` at actual accepted times over the same model-time horizon. Verify changing step sizes, improved accuracy with tighter tolerances, bounded steps and deterministic Restart through browser and Python.
- [ ] With the same equation, absolute tolerance `1e-6` and relative tolerance zero, set every step bound to 1 s. The trial error is 0.001175 and the run must remain at index zero. Set the minimum to 0.25 s and confirm recovery by a shorter step. Also test Transport Delay lookbacks, one sampled-history update per accepted row, timestamp rounding exhaustion and existing fixed run/standalone behavior.
