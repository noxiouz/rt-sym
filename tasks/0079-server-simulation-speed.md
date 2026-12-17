# 0079 · Pace server simulation in model seconds

**Status** Open

**Dependencies** [0072](0072-run-until.md), [0074](0074-experiment-schedule.md), and [0078](0078-model-time-playback.md).

## Description

The hosted server advances each submitted batch as fast as it can. Operators need to watch or accelerate live execution while keeping the same model and integration policy.

## Goal

Offer ×0.1, ×1, ×10 and Max for live server execution, with the same confirmed setting in the editor and public Python client.

## Proposed approach

Add a controller-only generation-fenced speed command with a closed set of settings. Include the confirmed setting in current observations for either role. Preserve Max as the default and keep the current Max batch loop and bounded cooperative turns. Preserve the configured speed across pauses, continuation and successful Restart. A new batch establishes a monotonic wall-clock anchor at the current accepted model time. A speed change computes the current wall-paced target under the old rate and applies the new rate to any outstanding model-time interval. Max releases a pacing wait. An idempotent request for the same setting keeps the anchor.

In a paced batch, gate admission of the next integration step using elapsed model time from the most recent anchor divided by speed. An accepted endpoint can be seen up to one admitted interval ahead of the wall target, including the first row. Keep normal batch completion pending until the wall deadline for its last accepted endpoint. Charge that interval even for a one-step batch, so repeating short batches at a large width cannot repeatedly advance on fresh anchors at full speed. This permits the solver to choose adaptive and event fragments without trial state or delayed commit. Immediate targets that accept no step and terminal failures finish promptly. Explicit Pause interrupts a pending batch. Rebase to the current accepted boundary after lateness exceeds the greater of 50 ms or one most recent accepted interval at the current rate. Bound work per turn to avoid long catch-up bursts. Cover timer jitter, rate changes with outstanding model time and different accepted widths with a synthetic monotonic clock. Small fractional intervals may share a timer wake but keep the existing bound on work per turn. Handle clock arithmetic safely for very large finite model widths with cancellable bounded waits.

Release the execution lock before sleeping. Wake and recheck the active batch identity, generation and pacing settings promptly on a speed change, Pause, Restart or superseding batch. Keep active or pace-pending batches mutually exclusive, including when remaining accepted budget is zero. Run until retains its stop reason and immutable endpoint, captured with the speed setting at that endpoint. A later pace-setting change must respect pacing already charged and leave captured receipts unchanged. Keep solver width, adaptive error control, schedule ordering and accepted budget wholly owned by the existing step functions. Use a toolbar control labelled **Simulation speed** in Live, with confirmed value and pending or rejected state separate from viewer Playback speed. Expose a Python setter and observer readback. Document explicit Python wait timeouts for intentionally slow batches, including the existing default timeout. [Read and control a run](../docs/http-api.md#read-and-control-a-run)

## Acceptance criteria

- [ ] With a controllable monotonic clock, confirm step admission at ×0.1, ×1 and ×10, including an anchor reset after pause/resume or a confirmed speed change, and safe behavior when work is late. Check first row visibility separately from completion, repeated one-step batches with a large width, prompt cancellation of a long wait and Max proceeding through its usual bounded turns.
- [ ] Run identical fixed and adaptive event-aware models at each speed. Compare every accepted timestamp and value, journal event order and Run until stop reason. Use the same schedule with no wall-clock-dependent live writes. Check that trace and step budget are identical and that batch elapsed wall time differs as expected on a short real integration smoke test. During a final wait at zero remaining steps, a second Start conflicts and paused-only writes remain unavailable. A speed change after normal completion leaves the receipt unchanged.
- [ ] Change speed during a batch from Python and observe the confirmed value in the editor or browser. Test unauthorized and stale generation commands, repeated same-speed requests, immediate targets, Restart during a wait and a second run proceeding while the first is paced. Check the browser labels and that Playback transport has no effect on server pacing.
