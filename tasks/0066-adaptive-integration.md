# 0066 · Add optional adaptive integration

**Status** Done

**Dependencies** [0006](0006-solver-interface.md), [0019](0019-fixed-step-rk4.md), [0030](0030-transport-delay-block.md), [0031](0031-unit-delay-block.md), [0056](0056-webassembly-export.md), [0060](0060-freeze-run-block.md), and [0061](0061-disable-block.md).

## Description

A single fixed step can be too coarse for short transients and unnecessarily expensive through slowly changing intervals.

## Goal

Expose one adaptive method with configurable step bounds and error tolerances in the server, browser and Python. Preserve the existing fixed methods and accepted sample interface.

## Proposed approach

Add `solver: "dopri5"` at run creation. Use the existing `step_size` as the requested initial step. An optional `adaptive` object accepts partial settings `min_step`, `max_step`, `abs_tol` and `rel_tol`, defaulting to `1e-6`, `0.1`, `1e-6` and `1e-3` respectively. Require finite positive `min_step ≤ step_size ≤ max_step`, positive absolute tolerance and nonnegative relative tolerance. Reject adaptive settings for fixed solvers and unknown or malformed fields. Expose the same optional keyword arguments on Python `create_run`. In the editor show the fields only for the adaptive solver and label the first width **Initial step**.

Keep the adaptive proposal in the run and add a separate advance path alongside both fixed methods. The embedded Dormand–Prince 5(4) pair shares stages from one accepted state and history. Two committed half steps would advance sampled blocks twice. For each active state divide the absolute embedded error by `abs_tol + rel_tol * max(abs(old), abs(candidate))`. Accept the fifth-order state when the maximum ratio is at most 1. Prevent overflow in the scale from silently passing a bad estimate. Multiply the requested width by `clamp(0.9 * error^(-1/5), 0.2, 5)` for the next proposal. Use factor 5 for zero error and cap growth at 1 after a retry. With no active continuous states, use zero error and check the candidate graph once at the accepted endpoint.

Bounds apply to requested widths. Record the actual floating-point endpoint and integrate using its realized width. Shorten each proposal to the smallest active Transport Delay, ignoring disabled and frozen delays. Reject creation when the minimum exceeds an enabled delay. Thaw restores the cap. If rounding stalls an advancing clock, raise the request only within its cap to the first width that advances all active clocks. Stop a rejected retry if this repair cannot make a smaller represented trial. At each stage use the same method fraction of the global or local realized interval, with exact start and endpoint times. Preserve frozen and dormant state and histories.

Allow up to 16 attempts for one accepted step. On a failed noninitial numerical trial or endpoint evaluation, halve the proposal. Try the configured minimum once when reached. A failed start derivative, broken history invariant, storage failure or exhausted retry fails the step at the prior boundary. Unit Delay holds the same value during every trial, including both endpoint stages. Refresh derivatives on every step and commit sampled history only after the complete endpoint succeeds. Step and sampled sources keep their existing right-continuous time semantics. Tolerance estimates local continuous-state error. The method does not insert event steps or enforce a fixed sample cadence.

Keep existing accepted-step batch budgets and trace shapes. Add optional `adaptive` readback on snapshots and batch endpoints, with `initial_step`, the four settings, `last_step` (actual accepted width or null) and cumulative `rejected_steps` in the generation. Keep the next proposal internal because the active delay cap can change. Show the solver, last accepted step and rejection count in the editor and observer. Restart resets the proposal and counters only on success. Document a first run using the existing DC motor model, selecting adaptive and inspecting the recorded time and step size. Leave the fixed solver API, CPU and Metal comparison and standalone ABI unchanged. Native and Wasm hosts continue to offer the fixed methods. [Numerical execution](../docs/design.md#numerical-execution) and [standalone execution](../docs/design.md#standalone-execution)

## Acceptance criteria

- [x] For `x' = -x`, `x(0) = 1`, start with 0.5 s and bounds 1e-6 to 1 s. With tolerance pairs `(1e-6, 1e-3)` and `(1e-9, 1e-6)`, compare each accepted value to `exp(-t)` at its own time through 4 s. The tighter run has maximum error below 1e-6 and lower error than the looser run. Verify varying steps, no-state growth, defaults and partial validation, deterministic Restart, and readback in Python, real Chrome and Scope.
- [x] With the same equation, absolute tolerance 1e-6 and relative tolerance zero, force 1 s for every bound. Embedded error 0.001175 leaves the run at index zero. With minimum 0.25 s, the first retry accepts 0.25 s and state `1913981/2457600`. Test a failed later trial and endpoint, clean minimum and retry-limit exhaustion, and rollback of all histories, state and counters other than the rejection count. Test clock floor recovery where possible and failure when no width fits.
- [x] Feed a Step 0 → 1 at 1 s into a Unit Delay initialized to −1 and integrate their sum from zero. At fixed adaptive widths of 1 s with `abs_tol = 0.02` and `rel_tol = 0`, the accepted delay and state pairs at 1 and 2 s are `(0, -73/84)` and `(1, 11/84)`. Verify fractional-lag Transport Delay and Differentiator use accepted histories, distinguish disabled and held delay caps, reject a minimum above an active delay, and restore the cap after thaw.
- [x] Reproduce the documented editor run with the existing motor and observe variable accepted timestamps, held local clocks, failed-batch readback and generation changes. Compare locked fixed runs, including native C and Wasm, against `d323007` and retain the 256-axis CPU/Metal accuracy checks. The new mode does not add steady-state allocations on the fixed path.

## Verification

The decay test's maximum absolute error through 4 s fell from 1.47e-4 to 9.48e-8 at tighter tolerances. The forced 1 s step failed at index zero and the 0.25 s retry matched the reference state. Tests covered later-stage and endpoint failures, retry exhaustion, large-clock recovery with distinct local endpoints, active delay caps, and accepted Unit Delay, Transport Delay and Differentiator histories.

Chrome at 320 and 1280 px completed the DC motor walkthrough at 2.130300507 s after 120 accepted steps and 39 rejections. The editor, Python observer and Scope showed actual accepted times, last width, and generation changes. A 780-step adaptive 256-axis batch matched paused replay of the same control writes at the acknowledged boundaries.

Against locked `d323007`, 23 fixed profiles, ten allocation profiles and 3,988 server, C and Wasm readings matched. Passed 192 Rust checks, 114 JavaScript checks, 58 Python checks, three benchmark validation tests, the 256-axis comparison and nine matched CPU/Metal cases.
