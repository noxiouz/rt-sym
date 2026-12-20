# 0110 · Open the pump and tank example directly in the editor

**Status** Done

**Dependencies** [0016](0016-oscilloscope.md), [0037](0037-cascaded-dc-motor-demo.md), [0105](0105-fit-presentation-switch.md) and [0108](0108-hydraulic-equipment.md).

## Description

Trying the [fill and drain loop](../docs/hydraulics.md#fill-and-drain-a-tank) currently requires wiring the blocks or building and importing a file.

## Goal

Open `/editor?example=pump-tank` on the current server, inspect the [hydraulic blocks](../docs/design.md#hydraulic-equation-templates), then run the model and follow the water level.

## Proposed approach

Check in the tested version-1 diagram as `examples/pump_tank.json`. A saved diagram preserves both layouts, port sides and tags without a second builder or a Python dependency at startup. Keep the five [catalog](../python/rt_sym/block_library.json) definitions intact. Set area 2 m² and initial level 1 m on the Tank placement. Enable drives Pump and Drain at 1. Tank level feeds both heads and the one-channel **Level (m)** Scope. Pump and Drain supply the two tank flows.

Embed this file at `/editor/examples/pump-tank.json` through the [existing JSON routes](../src/bin/server/editor.rs). Extend the [guarded startup loader](../src/bin/server/editor/app.js) with this single example, its name, a short run hint and suggested fixed RK4 settings of 0.00390625 s and 1,024 steps. Reuse the catalog wait, cancellation and edited-control checks. Start fitted in Compact by passing the initial mode into document setup before its first render. Honor a presentation button clicked while loading. Keep the usual Full default elsewhere. Leave run creation and advancement to the user. Document the URL and settings alongside the walkthrough. No new toolbar, experiment plan or solver changes.

## Acceptance criteria

- [x] Open the URL at desktop and 677 × 630. Both fitted layouts show five blocks and seven connections. Check Compact tags P-101, T-101 and XV-101, editable Tank overrides and saved starter defaults. The draft has no active run.
- [x] Choose **Create run** and **Start / continue**. Inspect **Level (m)** and tank fill. The trace has 1,025 samples including the initial 1 m reading. At 4 s the level is approximately 1.95021293 m on the 0–3 m display.
- [x] With a delayed response, change the step size and select Full. Both choices survive. Exercise the step count guard in a loader test because the draft does not expose that field. In a separate attempt start another draft or open another file. The late example leaves it intact. Check the plain editor and DC motor preset still open as before.
- [x] Add a focused [Python client test](../tests/test_python_client.py) using the existing server fixture. Compare the JSON response to the checked-in file and its definitions to catalog copies with Scope set to one channel. Check the Tank overrides, sample count, times and final `Tank.h` against `2 - exp(-0.75 * t)` within 1e-10 m.

## Verification

At 1180 × 760 the in-app browser opened the example as a draft in Compact at 100%. At 677 × 630 the editor fitted all five blocks and seven connections at 91% in Compact and 63% in Full. The tags, state binding and initial overrides were visible. At ×1 the first run reached 4 s after 1024 fixed RK4 steps. Scope showed 1025 samples for `Tank.h`. The tank showed 1.9502129316320445 m and 65.007% fill. Editing the surface area to 4 m² in the Inspector and repeating at Max gave 1.7768698398515579 m.

The server test compared the served file byte for byte, checked all five catalog copies and verified the original level within 1e-10 m of the analytic curve at every whole second from zero through four. The plain editor opened empty with Euler and a 0.001 s step. The DC motor remained in Full with nine blocks, RK4 and a 1/1024 s step.

An offline Node harness exercised the startup function with separately delayed JSON and catalog responses. It preserved manual presentation, solver, step size and step count values. New, Open, a changed draft and other interrupted loads could not install the late document. The harness also checked the existing presets. Independent review found no blockers.

Locked debug and release builds, 292 Rust tests including opt-in Wasm checks, the standalone C host, 195 Node tests, 117 Python client tests and three benchmark validation tests passed. All nine scalar, SIMD and Metal benchmark outputs passed verification.
