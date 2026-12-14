# 0071 · Locate threshold crossings between accepted steps

**Status** Done

**Dependencies** [0030](0030-transport-delay-block.md), [0060](0060-freeze-run-block.md), [0066](0066-adaptive-integration.md), and [0070](0070-discrete-control-blocks.md).

## Description

A coarse trial can cross a relay threshold or timer deadline before the next accepted sample. The time error matters when that change alters the rates.

## Goal

Offer event-aware server runs that split at a localized or known switching boundary, using the selected CPU solver and one coherent accepted sample per boundary.

## Proposed approach

Add optional `events: true` to named `POST /v1/runs` options, Python `create_run(..., events=True)` and a **Locate events** editor checkbox. Omission or `false` keeps the existing execution path and response shapes. Reject explicit null, a non-Boolean value or a positional event option. Use the existing batch and trace API. No new CLI mode, model field, event journal or plotting mode is needed. Event handling is a server CPU run option, with ordinary fixed C and Wasm export still available for the same diagram. [Numerical execution](../docs/design.md#numerical-execution)

Separate proposal, endpoint preparation and commit on the opt-in path. Cap the proposal at the next armed timer deadline or any Step or Hold-table jump on an active local clock. Carry the exact endpoint and elapsed width separately. With shifted clocks, locate the first advancing global boundary reaching the local deadline. Preserve the exact local endpoint for the source when possible and fail clearly if clocks cannot reach the event consistently. Equal represented times share a row. Distinct represented event times stay separate, including adjacent binary64 timestamps.

Integrate with the accepted control outputs and sampled histories. At a known jump use the left value for any trial stage whose local stamp rounds to the closing time. Detect a relay's eligible directional crossing using trial-phase fan-in and the proposed continuous state. Unit Delay stays held during this probe. Bisect bracketed guards from the same accepted start without dense output, choosing the earliest satisfying upper endpoint to within `1e-9 s` or adjacent representable times. Never switch a relay at a reading on the unsatisfied side. Scanning only the endpoints can miss an excursion that leaves no bracket. Comparisons and arbitrary signal discontinuities do not register events in this slice. [Feedback semantics](../docs/design.md#feedback-semantics)

At startup and each endpoint, apply right-side inputs before deciding due timer transitions. Unit Delay now uses its ordinary endpoint preview. Settle all active controls in synchronous rounds from the same prior memory and the latest provisional inputs. Stop when memory stabilizes, including timer arming and deadlines. An intermediate pulse cannot leave a latched value or recorded transition. False at a deadline cancels the timer. Exclude held clocks and controls. On thaw or a controller setting change, settle within the live transaction using the current clocks and existing samples, without appending or rewriting the accepted row. Invalid inputs or chatter reject the whole operation. Restart seeds memory and once-only sampled history from the new time zero.

Commit continuous state, sampled histories, control memory and clocks once after the entire candidate succeeds. Keep 16 ordinary adaptive attempts and cap combined integration and localization solves at 64 per step and settling at 32 rounds per boundary. Probes do not count as batch steps or adaptive rejections. Forced event fragments may fall below the usual adaptive minimum but must advance the required clocks, stay within maximum and active Transport Delay bounds, and pass error control. Chatter or an exhausted budget terminates the batch through the existing failure receipt. Each positive accepted advance consumes one batch step. The next fixed proposal uses the nominal width from that boundary.

## Acceptance criteria

- [x] Set `x'=1`, `z'=relay(x)`, initial states zero and relay thresholds −1 and 3/8. With nominal 1 s steps first accept near 0.375 s within 1e-9 s with relay 1 and `z=0`. The next fixed step reaches 1.375 s with `z=1`. Use all three methods, include a descending guard, a 0.5 threshold whose Dormand–Prince reading at 0.5 s rounds just below it, competing guards at 0.375 and 0.625, and equal guards. Check ordinary boundary-only behavior and an excursion with no endpoint bracket. Unit Delay of `x` and Differentiator of `x²` read `(0,0.375)` and `(0.375,1.75)` at the two fixed event-aware boundaries.
- [x] Integrate a Step `0→2` at 0.375 s and verify `(x,u)=(0,2)` there and `(2,2)` at 1.375 s. Put two Hold jumps at `.37500000000000006` and `.3750000000000001`, with a `2^54` pulse between them, and verify two distinct accepted times with an integral increase near 1. Drive a timer with the negated output of a relay that turns on at the timer's 0.5 s deadline. The settled timer and downstream set latch stay off with one boundary row. With a constant true timer due at local 0.5 s, freeze at startup and advance to global 1 s. After thaw it expires at global 1.5 s.
- [x] With `x'=-x`, `x(0)=1`, a known jump at 0.25 s and all adaptive widths 1 s, check that `rel_tol=0` and `abs_tol=1e-6` allow the shortened endpoint `x=1913981/2457600` within 1e-12. Tighten `abs_tol` to 1e-7 and verify no acceptance. Force a chatter cycle, localization budget exhaustion and an invalid live update. Each failure keeps the last accepted time, state, histories and trace unchanged.
- [x] In real Chrome and Python read the same event-aware timestamps and post-transition rows, including on Restart. Show that a crossing outside the saved trace generation cannot appear in the new run and that ordinary fixed fixtures preserve their accepted readings and times.

## Verification

All three solvers located ascending, descending and competing relay guards, with the first 0.375 s boundary retaining zero area and the next fixed boundary at 1.375 s reporting area 1. Checks covered independent sampled histories, a one-ULP Hold pulse, due-timer cancellation, adaptive fragments below the minimum and rollback after chatter, exhausted probes or invalid edits.

Shifted clocks shared exact global rows at 1.2 and 0.6 s without integrating the closing jump. The Transport Delay case retained its causal boundary at 0.375 s and then accepted a distinct jump at the next representable time. Independent review verified 29 coincident events and 45 causality cases.

Chrome at 320 and 1280 px matched Python's accepted rows after Save/Open and rejected stale rows after Restart. All 114 ordinary model and solver cases matched `5ad1eb8` with the event option omitted or false, and 14 allocation profiles matched. Passed 233 Rust checks including native C and Wasm, 122 JavaScript checks, 59 Python checks, three benchmark validation tests and nine matched CPU/Metal comparisons.
