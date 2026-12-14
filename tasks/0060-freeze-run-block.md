# 0060 · Freeze a block during a run

**Status** Done

**Dependencies** [0007](0007-run-lifecycle.md), [0018](0018-compiled-numeric-slots.md), [0019](0019-fixed-step-rk4.md), [0030](0030-transport-delay-block.md), and [0031](0031-unit-delay-block.md).

## Description

Pause stops the entire experiment. An operator needs to hold one part of a running diagram while the remaining blocks continue. [Experiment lifecycle](../docs/design.md#running-an-experiment)

## Goal

Freeze and unfreeze one placed executable block or subsystem at an accepted boundary, including one occurrence of a shared definition.

## Proposed approach

Use a run-local overlay on the compiled plan. Resolve an exact placement path to its executable leaf and state, output and history slots. A frozen subtree holds its current live outputs and continuous states. Populate held physical output slots in the usual numeric order, so aliases and vector lanes read the same value. Keep frozen states unchanged in trials and acceptance, and skip all captures for frozen leaves. Zero derivatives alone leave timed outputs and sampled histories free to change. Rebuilding the schedule would change the compiler's validated dependencies and complicate retained histories. Keep the no-freeze evaluation path free of extra allocations, name lookups and output copies.

Stop each frozen leaf's local active clock and retain its history. A shifted clock chooses its next endpoint with the requested step size, using that endpoint for endpoint trials and acceptance. Map intermediate trials monotonically inside that local interval. Subtracting a global time offset can overshoot a causal boundary when delay equals the requested step. Use each leaf's local accepted time in its sampled-history checks, then commit the clocks and captures only after the full step succeeds. Retain each child's distinct accepted time when freezing a parent later. Thaw reevaluates live outputs at the same local accepted time without taking a sample. An invalid thaw keeps the previous live values, masks, clocks and histories.

Send an exact instance path, desired frozen state and expected generation in one controller-only request. Apply it under the run lock at an accepted boundary in either mode. Acknowledge the boundary and list frozen paths in current observations and completed batch receipts. Reject invalid targets, stale generations and overlapping frozen ancestors or descendants. A repeated request for the same directly frozen state is a no-op. Disable runtime parameter edits inside a frozen subtree with a qualified explanation. Other paused edits can change active blocks without changing a held output. Freeze and thaw preserve batch budget, trace generation and existing rows. Pause and continue preserve freezes. Successful Restart clears freezes and clocks after fresh startup acceptance. Failed Restart leaves the run intact.

Show **Freeze** or **Unfreeze** for the exact selected executable placement in the owning editor, with a visible held-state indicator and inherited status inside frozen subsystems. Reuse command and poll fencing. Observer snapshots show frozen paths without mutation controls. Freezes stay out of saved drafts, Undo, exports and standalone host control.

## Acceptance criteria

- [x] Place a reused subsystem containing a unit-rate integrator with initial state zero twice. Freeze one at 0.5 s. At 1 s it still reports state and output 0.5, and the other reports 1. Thaw and step by 0.25 s to see 0.75 and 1.25. Compare Euler and RK4, exact nested paths, owner and observer snapshots, and accepted Scope rows.
- [x] Freeze one of two unit-amplitude 1 Hz Sine sources at 0.25 s with phase and offset zero. On thaw at 0.75 s it retains its phase. At 0.875 s with a 0.125 s step its local time is 0.375 s and its output is about 0.7071067812. The uninterrupted source reports about −0.7071067812. Freeze the parent on a later boundary and verify the two local clocks stay distinct after thaw.
- [x] Drive Unit Delay, Transport Delay and Differentiator with an uninterrupted unit ramp starting at zero. At `h = 0.25 s`, use a transport delay of 0.25 s and freeze all three at 0.25 s. Thaw at 0.75 s. The held outputs `(0, 0, 1)` persist on thaw and the next accepted row gives `(0.25, 0.25, 3)`. Force a failure before that acceptance and verify the same results on retry. Repeat delay equality with a decimal step after a freeze.
- [x] Freeze during a live batch and thaw while paused. Verify owner acknowledgement, unchanged batch budget, held output aliases and vector lanes, and accepted rows that disagree with a subsequent live edit. Reject observer writes, stale generation, wrong paths, a frozen target's parameter edit and nested overlap. Make an upstream edit that fails thaw and Restart. On recovery, verify successful Restart clears all freezes. Check keyboard and narrow Chrome, observer status and retained Scope.
- [x] Against the locked 63ced64 release compare all accepted values and times of the no-freeze 256-axis workload, including both full and projected trace reads. Report warm batch timings and check no added per-evaluation or per-accepted-step allocations with trace capacity available. Exercise the existing standalone and fixed solver suites.

## Verification

Both solvers matched the reused integrator, shifted Sine and sampled ramp reference values. Trial failure, failed thaw and failed Restart preserved accepted state and history. Independent comparisons matched 20,400 qualified readings across mixed local clocks. Real Chrome at 320–1280 px confirmed inherited holds, keyboard control, freeze during a 7,000-step batch, immutable accepted rows and batch receipts, and read-only observer and retained Scope behavior.

The locked 256-axis comparison against `63ced64` matched 1,001 times, all 2,050,048 full records and all 9,009 projected records. Independent allocation counts and bytes matched across ten model and solver pairs. The chain used three allocations per trial and eight per Euler or 17 per RK4 accepted step with spare trace capacity. Median batch time across three warm runs was 128.6 ms before and 143.3 ms after. Across 24 alternating warm pairs in a separate run, the medians were 177.5 ms and 176.5 ms.

Passed 165 Rust checks including native and Wasm, 101 JavaScript checks, 50 Python checks, three benchmark validation tests and nine matched CPU/Metal cases.
