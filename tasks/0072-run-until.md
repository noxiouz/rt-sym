# 0072 · Run until a model time or signal condition

**Status** Open

**Dependencies** [0007](0007-run-lifecycle.md), [0009](0009-python-client.md), [0066](0066-adaptive-integration.md), and [0071](0071-localize-threshold-events.md).

## Description

For an experiment the useful endpoint is often a particular time or the first observed threshold, especially when the step size varies.

## Goal

Let the owner advance to one time or one selected scalar output condition and inspect the reason and exact boundary where the run paused.

## Proposed approach

Extend the existing controller batch request with an optional generation-checked `until` value while retaining its accepted-step budget. Choose an absolute finite model time or one finite `>=` or `<=` threshold on an exact qualified output. Include scalar lanes through the existing signal selector and reject unknown or inactive internal outputs. A time cap shortens the last proposal without changing the nominal fixed width or the adaptive options. A signal threshold checks the current boundary and each later accepted row by default. Event-aware runs also offer an explicit localized crossing using the same directional guard as 0071. Bounded server-side execution avoids overstepping while a browser or Python client polls. [Track a batch](../docs/http-api.md#track-a-batch)

Use a completed batch receipt with an immutable endpoint and an optional stop reason for time reached, condition met or step budget exhausted. If time equals the current time, or the condition is already true, complete at that boundary without adding a row. Reject a backwards time or stale generation before changing the active batch. A matching time or condition wins over budget exhaustion at the same boundary. Existing interrupted and failed statuses remain available. Show the selected endpoint values and actual time, and distinguish a live setting at the initial boundary from an earlier recorded sample.

Add a compact editor owner choice and public Python `run_until` convenience built on the existing batch lifecycle. The browser observer follows the resulting run without control. This is a server batch policy. Standalone hosts retain their own stepping loop. [Running an experiment](../docs/design.md#running-an-experiment)

## Acceptance criteria

- [ ] For `x'=2`, `x(0)=0` and nominal width 0.25 s, stop at 0.625 s with `x=1.25` and times `(0,0.25,0.5,0.625)` under either fixed method. With adaptive stepping, stop at that same model time and compare the state and the actual recorded endpoint. Also stop at binary64 `0.11` exactly when starting from `0.04` with a cap below the next nominal endpoint. The prior nominal or adaptive configuration remains available for continuation.
- [ ] With threshold `x>=0.75`, the accepted-row mode stops at 0.5 s. Localized mode stops within 1e-9 s of 0.375 s with a satisfying reading. Check the initially true case, unreachable threshold at budget exhaustion, exclusive stop options, cancellation, numerical failure, stale restart and read-only rejection.
- [ ] Reproduce a run and continuation in real Chrome and Python. The selected signal, reason and immutable endpoint agree with the trace and batch receipt, with no duplicate row or additional integration after stopping. Plain `start(steps)` remains compatible.
