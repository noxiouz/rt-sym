# 0070 · Add hysteresis relays, latches and timers

**Status** Open

**Dependencies** [0031](0031-unit-delay-block.md), [0051](0051-python-block-library.md), [0056](0056-webassembly-export.md), [0060](0060-freeze-run-block.md), [0066](0066-adaptive-integration.md), and [0069](0069-logic-switch-blocks.md).

## Description

A controller must retain demand between two thresholds, remember a command, or wait before starting backup equipment.

## Goal

Provide three reusable blocks with transparent accepted-boundary behavior in the editor, Python and local standalone hosts.

## Proposed approach

Provide **Hysteresis relay**, **Set/reset latch** and **On-delay timer** in the shared catalog. All emit scalar `0` or `1`. The relay turns on at or above its finite upper threshold, off at or below its strictly smaller finite lower threshold, and otherwise retains its state. The latch uses Boolean set/reset inputs and reset wins if both are true. Each starts with an explicit Boolean initial value. The timer starts off. A sustained true input arms it for a positive finite duration of local model time. Reject arming if the deadline cannot be represented as a finite later time. Reaching the deadline with input true turns it on. False cancels or resets it, including at the deadline. Keep thresholds, initial settings and durations draft-only in this slice. [Running an experiment](../docs/design.md#running-an-experiment)

Use the existing sampled-history transaction and non-feedthrough pattern. Store memory per executable occurrence. At startup and each accepted endpoint, read inputs against the prior discrete outputs, compute transitions together, and publish the new outputs in the final snapshot. Startup uses configured initial values as the prior outputs, so a decisive initial input can change the first reading. Driven feedback sees that new value on the next boundary. All rate trials hold the prior outputs, even at the endpoint. Time alone would let RK4 and rejected adaptive attempts switch a latch. Counting steps would make timer duration solver dependent. [Unit Delay semantics](../docs/design.md#unit-delay)

Freeze holds discrete memory and the timer's local clock. Restart reconstructs memory and timers from the current model settings. An ordinary live parameter edit between samples does not itself sample a discrete input. Reuse the same transition code in generated Rust. Older executors must reject these operations explicitly. Precise switch times belong to [0071](0071-localize-threshold-events.md).

## Acceptance criteria

- [ ] With relay thresholds 0 and 1, initial 0 and inputs `(0.5,1,0.5,0,0.5,2)`, record `(0,1,1,0,0,1)`. Check startup threshold decisions, latch hold and reset priority, and a latch feedback loop using its previously held output. Use two occurrences of one relay definition with independent memory.
- [ ] With quarter-second accepted steps, an input true on `[0.25,1)` s and timer duration 0.5 s give outputs `(0,0,0,1,0)` through 1 s. A zero integrator driven by the timer reaches 0.25 at 1 s for Euler and RK4. Verify short-input cancellation, frozen local deadline, restart and rollback after an invalid endpoint or rejected adaptive attempt. No trial advances the latch or timer.
- [ ] Author and wire all three in Chrome and Python, check malformed inputs and parameters, and compare the accepted trace with C and Wasm at the same fixed widths.
