# 0093 · Set a custom live speed or an interval between steps

**Status** Done

**Dependencies** [0079](0079-server-simulation-speed.md) and [0080](0080-checkpoint-branches.md).

## Description

The [hosted run](../docs/design.md#running-an-experiment) offers Max, ×0.1, ×1 and ×10. An operator may want to run at ×2.5 or inspect one step every half second. These differ when the solver accepts steps of unequal model duration.

## Goal

Let the controller choose unrestricted execution, a model-time multiplier or a fixed wall interval between steps. Keep the quick choices, solver results and independent viewer Playback.

## Proposed approach

### One setting per run

Extend the controller-only [speed command](../docs/http-api.md#pace-live-simulation) with the same required generation. Accept exactly one `speed` value.

- `"max"` remains the default. Continue omitting `speed` at Max in observations.
- A finite JSON number from 0.01 through 10 inclusive gives model seconds per wall second. Keep the numeric response, including for the existing presets.
- `{"step_interval_ms":500}` sets a wall interval. Require this single named field with a JSON integer from 1 through 60,000 inclusive. Return the same object as `speed`.

Use one Rust enum throughout current observations, captured batch endpoints and checkpoints. Independent speed and delay fields would need precedence rules and two writes to switch modes. In [Python](../python/rt_sym/client.py), extend `Controller.set_speed` and `Snapshot.speed` with a frozen public `rt_sym.StepInterval(milliseconds)`, for example `run.set_speed(StepInterval(500))`. Validate before any implicit generation lookup. Preserve the [existing timeout and legacy snapshot behavior](../docs/python-client.md#set-the-simulation-speed).

### Scheduling

Extend the [server pacer](../src/bin/server/pacing.rs) and [batch driver](../src/bin/rt-sym-server.rs). Keep Max's unpaced path and the existing monotonic model-time clock, late rebasing and bounded, interruptible waits. A multiplier charges the actual accepted model width divided by the rate. An interval admits the first step immediately, then charges one interval from each actual step admission to the next admission or final completion. Computation counts toward the interval. An overrun permits the next step immediately with a fresh anchor, without accumulating catch-up credit. Sleeping after computation would add solver cost on every step. Rejected trials incur no separate charge. A shortened or localized accepted step incurs one full interval.

Under the execution lock, preserve the remaining model duration between multipliers. For a change involving interval mode, carry the unpaid fraction of the last accepted step into its new charge. Clamp to [0, 1] and discard late credit. With no outstanding step, start immediately. Keep residuals separate from large absolute model times. Repeating a setting preserves its deadline. Max releases any wait and switching out of Max charges only future steps.

Keep [batch receipt semantics](../docs/http-api.md#track-a-batch). Charge the final step while its row is visible. Capture the endpoint and setting at acceptance. Already satisfied targets and failed attempts add no wait. Pause interrupts the wait and retains the row. Successful Restart supersedes the batch and failed Restart preserves it. Continuation, Restart and restored checkpoints retain their respective settings and start new batches with fresh clocks.

### Browser controls

Keep the [Live toolbar](../docs/graphical-editor.md#run-from-a-draft) **Simulation speed** selector with immediate **Max**, **×0.1**, **×1 (real time)** and **×10** choices. Add **Custom rate** and **Step interval**. Reveal only the applicable controls. Pair a **Rate (×)** slider with an exact numeric field that accepts values between slider ticks. Show **Interval (ms)** with a derived target such as **500 ms/step · 2 steps/s target**. Initialize from the confirmed setting of that type, otherwise use ×1 or 500 ms.

**Apply** or Enter sends one change. Escape cancels the preview. Polls preserve unsent edits. Show validation, pending and confirmed values separately. Lock writes during uncertainty, pending requests, Restart and Playback. Discard obsolete edits and acknowledgements across run or generation changes.

Use the [shared transport](../src/bin/server/playback/transport.js) for the confirmed server setting and final wait in the editor, observer and Scope. Leave local Playback speed unchanged. Label targets explicitly. Solver cost and scheduling can prevent real-time execution even at ×1. Defer measured throughput because snapshots can span separate batches and include network delays. Update the design, HTTP, Python, editor and observer guides with examples and these timing limits.

## Acceptance criteria

- [x] With a controlled clock, widths 0.125 and 0.375 s at ×2.5 admit steps at 0 and 50 ms and finish at 200 ms. At 500 ms/step they start at 0 and 500 ms and finish at 1,000 ms. A first step taking 700 ms moves the second start to 700 ms and completion to 1,200 ms. Verify repeated one-step batches, large model times and bounded waits.
- [x] A 0.25 s step at ×1 switched after 100 ms to 500 ms/step owes 300 ms. After another 100 ms, switching to ×2 leaves 50 ms. Test both intermediate and final waits, retries and prompt Max release. During final wait confirm `running`, zero remaining, `pace_pending`, an active receipt without endpoint and a readable row. Completion retains the acceptance setting. Exercise Pause, successful and failed Restart, checkpoint restore, unrelated runs and a Python timeout followed by a successful wait.
- [x] Match Max's accepted rows, states, stop reasons, adaptive counters and ordered journal under both modes for fixed, adaptive and event-aware runs with a rejected trial, scheduled edit, localized event and shortened target. Check immediate targets and failed steps. Smoke test real pacing without assuming timer precision.
- [x] Through HTTP and installed Python, round-trip both bounds, presets, ×2 and ×2.3456. Check implicit and explicit generations and legacy missing fields. Reject booleans, numeric strings, out-of-range values, fractional milliseconds, extra fields and mixed modes. Invalid values (422), observers (403) and stale generations (409) leave pacing unchanged.
- [x] In Chrome at desktop and 320 CSS px, use pointer and keyboard while paused, running and finishing. Check wrapping, invalid input, cancel, a delayed or rejected request and an externally chosen rate between slider ticks. Confirm the same server setting in a separate read-only observer. Seek and vary Playback speed independently, then **Go Live** without changing the server pace.

## Verification

Independent review found no blocking issues. Controlled Rust tests covered uneven model steps, overruns, final waits, retiming, large timestamps and Max. Four 0.25 s steps on a local release server took about 1.002 s at ×1, 0.404 s at ×2.5 and 2.010 s at 500 ms/step. These are host observations. The settings are targets.

An installed Python client compared 782 accepted rows across the station and motor examples with the previous release build. Max, ×7.34567 and 2 ms/step preserved timestamps, signals, endpoint states, ordered journal entries, stop reasons and adaptive counters. Live HTTP tests exercised authorization, stale generations, timeout recovery, checkpoints and invalid settings.

Chrome at 320, 1,280 and 1,440 CSS px exercised the keyboard, pointer, delayed and lost acknowledgements, external changes, Restart, observer, Scope and independent Playback. Locked builds, 265 Rust tests including the Wasm target, 164 JavaScript tests, 95 Python integration tests and three benchmark validation tests passed. All nine matched CPU and Metal comparisons passed.
