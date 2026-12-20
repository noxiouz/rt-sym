# 0098 · Preview a standalone export against a planned run

**Status** Done

**Dependencies** [0013](0013-standalone-export.md), [0056](0056-webassembly-export.md), [0071](0071-localize-threshold-events.md), [0074](0074-experiment-schedule.md) and [0086](0086-three-reservoir-model.md).

## Description

The [native](../docs/standalone-export.md#c-abi-version-1) and [Wasm](../docs/wasm-export.md#javascript-abi-version-1) hosts advance the saved diagram with host-supplied intervals. The station demonstration also locates events and runs a separate fault plan. A comparison of only those two runs conflates both differences.

## Goal

Before creating an artifact, show what the target can execute and let the engineer compare a proposed host loop with event-aware execution, with and without the plan.

## Proposed approach

Add an optional, local preview to [the exporter](../src/bin/rt-sym-export.rs). For example, use `rt-sym-export --target wasm --preview --solver rk4 --step 0.015625 --steps 256 --experiment PLAN.json MODEL.json`. Accept native or Wasm, Euler or RK4, a positive finite interval and 1–10,000 steps. Print the target, saved initial settings, host method and requested interval. Distinguish embedded model logic from external writes, alarm monitoring, event location, adaptive stepping and Live edits. Require an explicit plan path to compare a plan. Keep ordinary export unchanged.

Reuse [CompactRun](../src/run.rs) for three fresh runs of the same saved model. First advance the proposed host loop for the requested count with ordinary fixed stepping. Then run with event handling alone, then with event handling and the supplied plan if present. Advance these comparisons to the first run's exact final time using `step_to_time`. Bound each run to 10,000 advances. Report any incomplete run or invalid input explicitly. Preview writes no bundle and makes no claim that an artifact was tested or that other host intervals will match.

Report each accepted extent and the first difference in accepted time or named output between adjacent configurations. Compare values only at equal timestamps and identify extra boundaries separately. For each declared alarm, inspect its exact output across all runs and report the first accepted 0-to-1 transition, index and time. Distinguish initial high, missing evidence and no rise. These readings are comparison probes. The artifacts gain no alarm engine, plan or solver options.

## Acceptance criteria

- [x] For the [station](../docs/three-reservoir-station.md#expected-handovers-and-levels) and baseline plan, RK4 at 1/64 s for 256 host steps reaches 4 s. The first receiver high readings occur at 2.65625 s, about 2.6513015 s and about 3.5001005 s respectively (within 2e-7 s). Only the planned run shows standby running at 1 s. Identify both omitted writes.
- [x] In automated tests, compare every row of the preview's internal fixed-step trace against separately built native C and Wasm hosts at identical intervals for Euler and RK4. Match accepted times exactly and the station's named outputs within 1e-12 absolute. Verify a no-plan preview, a time-zero write, an extra event boundary, an unresolved alarm, step exhaustion and explicit rejection of an adaptive target. No preview invokes a compiler or creates an output directory.

## Open question

Acceptable differences in timing and values depend on the application. An automated export gate would require project tolerances. This preview only reports evidence.

## Verification

For 256 RK4 steps at 1/64 s the station preview ended at 4 s with 257 fixed rows and 258 rows in each event-aware run. Receiver high first rose at 2.65625 s, 2.6513015255331993 s and 3.5001005036756396 s. Only the plan started the standby pump at 1 s. The report identified both omitted writes and the first shared-time flow difference at 0.5 s.

The C and Node.js host tests exercise both solvers. A separate Python ctypes host and Chrome running the Wasm module offline each reproduced 257 accepted times and 56 named outputs per solver from a fixed-step server reference. The largest absolute difference across 57,568 output comparisons was zero on this machine. This check only covers the tested host intervals and initial conditions.

In 32 CLI comparisons against a separate server, both targets agreed on accepted extents, extra boundaries, shared-time differences and rises. Invalid options, missing signals, non-Boolean values, a time-zero write, step exhaustion and the 64 MiB output limit were exercised with no compiler available.

Independent review identified two evidence losses. A failing event initialization now leaves the host evidence intact and still tries the plan. An incomplete host reports its accepted readings and skips the comparisons. Both cases have regression tests. Review also checked ordinary export paths and 144 combinations of solver, target and schedule boundaries.

Locked builds, 292 Rust tests including both opt-in Wasm checks, 181 JavaScript tests, 112 Python tests, three benchmark validation tests and nine matched CPU and Metal comparisons passed. Formatting and focused Clippy checks passed.
