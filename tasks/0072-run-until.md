# 0072 · Run until a model time or signal condition

**Status** Done

**Dependencies** [0007](0007-run-lifecycle.md), [0009](0009-python-client.md), [0066](0066-adaptive-integration.md), and [0071](0071-localize-threshold-events.md).

## Description

For an experiment the useful endpoint is often a particular time or the first observed threshold, especially when the step size varies.

## Goal

Let the owner advance to one time or one selected scalar output condition and inspect the reason and exact boundary where the run paused.

## Proposed approach

Extend controller-only `POST /start` with a named request and the existing `steps` budget of 1 to 10,000. Accept exactly one stop target with the current `generation`. Use `until: {"time": 0.625}` or `until: {"condition": {"signal": {"instance": ["integrator"], "member": "y"}, "relation": "ge", "threshold": 0.75, "locate": false}}`. Relations are `ge` and `le`. `locate` defaults to false and requires event mode when true. Reject malformed or ambiguous shapes, nonfinite values and backwards time. A stale generation or active batch returns HTTP 409 without changing the current batch. Bounded server-side execution can stop at the chosen boundary independently of client polling. [Track a batch](../docs/http-api.md#track-a-batch)

Resolve the exact output selector, including a vector lane, to a compiled slot at admission. Reject unknown names and inactive internal placeholders. An effective zero or bypass at a disabled placement's boundary remains a signal, as does a held output. Check the current live value when admitting a condition. If it is already true, or the requested time equals the current time, complete at once without integrating or adding a sample. After admission use the settled accepted row, even when a controller edit has changed the live value between steps.

A time cap carries the exact timestamp separately from its requested width and yields to earlier model events or causal step bounds. An ordinary run keeps its sampled behavior and right-sided jump values in all rate trials. Keep the nominal fixed width and adaptive options for continuation. A forced final adaptive fragment can fall below the nominal minimum, with the same clock, causal and error checks as 0071. If it cannot pass those checks, fail without accepting that fragment.

In event-aware condition mode, add the selected output to bracket search using trial values with held sampled outputs and left limits. Only a satisfying settled row completes the batch. If a condition-only proposal prepares successfully but settles false, discard it and use the ordinary or registered-event endpoint within the same work limits. A registered event still accepts its own row. A numerical error while preparing the speculative candidate follows the usual failure or adaptive retry policy. Chatter remains terminal.

Keep HTTP 202 batch acknowledgements and immutable completed receipts. For a completed bounded batch add `stop_reason` with `kind` equal to `time_reached`, `condition_met` or `step_limit`, and `basis` equal to `live` for immediate completion or `accepted` for a new row. The endpoint supplies the readings from that basis. A matched target wins over budget exhaustion. Pause interrupts a still-active batch, failure retains the latest accepted row, and Restart supersedes the receipt. Keep legacy `start(steps)` unchanged. [Read and control a run](../docs/http-api.md#read-and-control-a-run)

Use a compact **Run until** choice in the owner run toolbar, accessible from Diagram and Operator panel. Keep the default Start / continue workflow. Use existing exact output labels and a searchable picker, show the stop reason and the endpoint from the current batch receipt, and ignore late replies after a new run, batch or generation. Add `Controller.run_until` with keyword options `time` or `signal=(path, member)` plus `threshold`, `relation="ge"` and `locate=False`. It takes `max_steps=10000`, optional `generation` and existing wait settings, returning `endpoint` and `stop_reason`. If generation is omitted, use the current snapshot and still send its generation in the request. Existing Python methods retain their return types. The observer can inspect the result with its existing credential. [Running an experiment](../docs/design.md#running-an-experiment)

## Acceptance criteria

- [x] For `x'=2`, `x(0)=0` and nominal width 0.25 s, stop at 0.625 s with `x=1.25` and times `(0,0.25,0.5,0.625)` under either fixed method. The next fixed step is at 0.875 s. Check the same target and state with adaptive stepping. From exact `0.04`, stop at binary64 `0.11` under both fixed and adaptive methods even though reconstructing it as `0.04+(0.11−0.04)` rounds above. Check below-minimum acceptance and rejection on `x'=-x` with target 0.25 s and nominal adaptive width 1 s, using the error tolerances in [0071](0071-localize-threshold-events.md). With an integrator driven by a Step `0→2` at 0.25 s, a shortened RK4 step to that time gives `x=1/12` in an ordinary run and `x=0` in event mode.
- [x] With threshold `x>=0.75`, the accepted-row mode stops at 0.5 s. Localized mode stops within 1e-9 s of 0.375 s with a satisfying reading. Check `le`, exact qualifiers and vector lanes, frozen outputs, effective disabled boundary outputs and rejected dormant internal targets. With an event-aware Step at 0.5 s driving a timer of 0.5 s, a time target at 1 s and a condition `timer>=1` both stop once at 1 s with timer 1. A canceled timer and provisional pulses cannot satisfy the condition.
- [x] Check immediate completion from a paused parameter edit whose live value differs from the recorded row, target priority at the step limit, exclusive options, active cancellation, numerical failure, stale generation, Restart and read-only write rejection. Confirm a newer edit cannot change a completed receipt. Reproduce continuation in real Chrome at desktop and 320 px, including while viewing the operator panel, and through public Python. Plain `start(steps)` remains compatible.

## Verification

Fixed and adaptive runs reached exact targets including 0.625 s and the 0.04→0.11 s continuation. The next nominal fixed step after 0.625 s reached 0.875 s. Time caps preserved the ordinary and event-aware RK4 jump conventions and checked error on fragments below the adaptive minimum.

Independent review covered 78 joint localizations, 24 excursion cases and 36 bounded fallback cases. The timer condition completed only after settlement. Exact lanes, nested and disabled boundaries, frozen values and immutable live receipts passed. Invalid, stale and unauthorized requests preserved the active run or completed receipt.

Real Chrome at 320 and 1280 px verified the Scope rows, Operator panel workflow, output picker and stale-receipt fencing. Python matched over TCP and Unix sockets. The frozen candidate passed 239 Rust checks including native C and Wasm, 122 JavaScript checks, 60 Python checks, three benchmark validation tests and nine matched CPU/Metal comparisons. All 228 ordinary comparisons and 14 allocation profiles matched the baseline.
