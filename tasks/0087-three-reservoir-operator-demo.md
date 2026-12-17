# 0087 · Open and operate the three-reservoir example

**Status** Open

**Dependencies** [0078](0078-model-time-playback.md), [0079](0079-server-simulation-speed.md), [0080](0080-checkpoint-branches.md), [0084](0084-mimic-operator-controls.md), [0085](0085-mimic-custom-symbols.md), and [0086](0086-three-reservoir-model.md).

## Description

The capstone should open directly onto a useful process overview and support the same experiment from the computational diagram, a read-only observer and Python.

## Goal

Ship a polished authored Mimic, a direct editor preset and a complete operator and replay walkthrough for the three-reservoir experiment.

## Proposed approach

Compose one fitted overview around the physical left-to-right path from source to receiving and service reservoirs, with parallel P-101/P-102 branches, two clearly tagged regulating valves and the sink. Use consistent tank graphics, visible fill, unit-labelled readings, pipe direction and measured transfer and discharge, with equipment tags and state cues readable without relying on color. Give the operator a receiver level gauge, source and service levels, primary/standby/fault/interlock cues, Enable and valve position controls, and a clear way to inspect chart and journal at the selected time. Organize the status, equipment and commands in visually distinct areas with a readable scale at desktop Fit. On a narrow display, keep controls and mode labels easy to reach and allow labelled item navigation or artboard pan. Use the 0085 format for one authored instrument or equipment symbol with a useful additional state cue.

Add a direct editor example entry that intentionally loads the exact saved model and its separate fault plan through the existing guarded pair loader. Set event-aware RK4 at 1/64 s with enough accepted-step budget to reach 4 s. Open the Mimic preview with a visible attached plan and explicit Create and Start actions. Link the example and its operating guide from the README. [Pumping station demonstration design](../docs/design.md#pumping-station-demonstration) Use the public Python example builder or replay entry point to produce or preserve identical metadata and verify the same advertised measurements and events. Reuse the 0086 numerical oracle.

Walk through ×1 simulation speed, Go Live, Playback seek across fault handover and trip, one Live valve adjustment, and a checkpoint alternative. A useful branch starts from a paused checkpoint at 1 s. Keep the original full-open baseline and set transfer opening to 0.5 on the branch before continuing. The branch shows the recorded 1 s transfer flow and the confirmed half-open flow separately. A new accepted sample updates the recorded flow. Identify run and time in all comparisons.

## Acceptance criteria

- [ ] From the direct browser preset at desktop Fit, identify all equipment tags, flow directions, units, states and alarm cues, and use Run until to stop exactly at 4 s. In Chrome at 320 px and desktop verify pointer and keyboard access, no inaccessible overlay or clipped command, and consistent labels in Live, Playback and the standalone observer.
- [ ] Seek on both sides of the 0.5, 1 and 2.5 s schedule or timer transitions and the localized trip near 3.5001005034 s. Use the journal's actual recorded trip index to seek to the post-trip frame. Compare the Mimic, chart, journal and diagram readings with one accepted index per time. An independent observer can stay at the standby transition while the owner returns to Live and continues. Verify that Playback shows the receiver trip when Live has advanced or changed.
- [ ] Save a checkpoint at 1 s and continue the original. Restore a separate branch and set XV-201 to half-open. At the shared recorded frame the transfer flow stays near 0.5048986288 m³/s, while the branch's confirmed Live transfer flow reads about 0.2524493144 m³/s. At the first new accepted step, 1.015625 s, the transfer flow is about 0.2530894677 m³/s. In the half-open branch the interlock trips near 2.6641669049 s within 2e-7 s and B at 4 s is about 1.6023246519 m within 2e-7 m. Confirm the original B level of about 1.6303464002 m at 4 s and retry one branch creation with the same attempt ID to recover its existing run.
- [ ] Reopen the model and plan from browser downloads and public Python saves. Rerun the analytical and journal checks in installed Python and confirm the authored symbols, controls, labels and exact bindings survive real pointer and key edits and Save/Open. Verify that an incomplete or stale example fetch leaves the current draft coherent.
