# 0099 · Demonstrate pump drive acceleration and failed starts

**Status** Done

**Dependencies** [0052](0052-import-saved-block.md), [0069](0069-logic-switch-blocks.md), [0070](0070-discrete-control-blocks.md) and [0086](0086-three-reservoir-model.md).

## Description

The [three-reservoir station](../docs/three-reservoir-station.md) uses positive flow as its running indication. Its ideal pump responds immediately. An engineer also needs an example where a command precedes confirmed operation and can remain on after a failed start.

## Goal

Show acceleration, delayed confirmation and a failed start side by side using one reusable drive subsystem. Keep the original station, plans and reference results intact.

## Proposed approach

Ship a separate `examples/pump_drive.json` and a short browser and Python walkthrough. Use an ordinary [equation block](../docs/design.md#equation-block-source), Comparison, logic and [sampled timers](../docs/design.md#sampled-control-blocks). A fixed command delay alone would confirm a stationary drive. Measuring speed lets the example distinguish a slow start from absence of motion.

Give **Pump drive** binary inputs `cmd` and `available` and outputs `speed`, `running` and `start_failed`. Model speed in turns/s with `n' = (rated * cmd * available - n) / tau`, `n(0) = 0`, `rated = 20` turns/s and `tau = 0.25` s. Publish `speed = n`. Confirm running after speed stays at or above 10 turns/s for 0.125 s. Feed `cmd AND NOT running` to a separate 0.5 s on-delay timer for the nonlatched failed-start indication. All thresholds and durations are illustrative. The simplified lag does not establish motor protection settings or hydraulic performance.

Drive two placements from one command held at 1 from startup. Set availability to 1 on the first and 0 on the second. Show both speeds in one Scope and dimensionless command, confirmation and failure signals separately. Document the expected startup sequence and how to import the subsystem. No new block type or station preset is needed.

## Acceptance criteria

- [x] With ordinary RK4 at 1/64 s for 64 steps, the available drive tracks `20 * (1 - exp(-t / 0.25))` within 2e-6 turns/s. Speed first meets the threshold at index 12. Running changes from 0 to 1 at index 20 (0.3125 s). Failure stays 0. Use the accepted threshold sample to start the timer.
- [x] With the same command, the unavailable drive keeps zero speed and confirmation. Failure first rises at index 32 (0.5 s). In a separate run withdraw the command before the deadline and verify cancellation. Restart reproduces the original trace with original inputs.
- [x] Open the saved example in Chrome, inspect both transitions in Scope and Playback, and reproduce the rows from installed Python. Import **Pump drive** into a blank diagram and verify independent state across two placements. Rerun the original station checks unchanged.

## Open question

Measured drive data, applicable speed thresholds and any fault latch or reset policy would be needed for a particular installation. They do not block this illustrative example.

## Verification

At 1/64 s the RK4 residual factor for the available shaft is 492523/524288 per step. The largest absolute difference from 20 × (1 − exp(−4t)) over the 65 accepted rows was about 9.86e-7 turns/s at 0.25 s. The continuous crossing is near 0.173287 s. The sampled comparison first read high at index 12. Drive A confirmed at index 20 and Drive B failed at index 32.

Chrome opened the saved diagram, preserved both levels of Full and Compact positions through a round trip and ran the example with a 50 ms step interval. Both Scope tabs followed Playback across indices 11–12, 19–20 and 31–32. In a blank editor, two imported placements wired to three Constants reproduced the six outputs at every sample. A separate Python test gave the two available drives different start times.

Changing Command to 0 after index 31 retained the previous accepted command and cancelled the pending failure at index 32. Drive A lost confirmation at index 40. Restart kept the edited command. Restoring 1 and restarting reproduced all 65 original rows. The installed client reproduced both browser traces on fresh servers over TCP and a Unix socket. Max, ×0.1, ×1, ×2.5, ×10 and fixed wall intervals preserved the results.

Independent review added a check for exact equality. With both initial speeds at 10 turns/s, the available drive confirmed at index 8. The unavailable drive slowed below the threshold and never confirmed. Substituting strict greater-than in memory made this regression fail as expected.

The original station replay passed for both plans, both solvers and the half-open transfer branch. Locked builds, 292 Rust tests including both opt-in Wasm tests, 181 JavaScript tests, 116 installed Python client tests, three benchmark validation tests and nine matched CPU and Metal comparisons passed.
