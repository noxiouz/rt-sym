# 0074 · Schedule experimental settings and modeled faults

**Status** Done

**Dependencies** [0062](0062-project-variables.md), [0063](0063-subsystem-parameters.md), [0065](0065-operator-controls.md), [0071](0071-localize-threshold-events.md), and [0072](0072-run-until.md).

## Description

Manual edits make it hard to repeat a disturbance at the same model time, especially on an adaptive run or when comparing two controllers.

## Goal

Author, save and replay a finite schedule of settings, such as taking a pump's modeled availability from 1 to 0 and restoring it later.

## Proposed approach

Use a separate JSON file with `kind: "rt-sym-experiment"`, `version: 1` and `writes`. A row contains `time`, `target`, `value` and optional `label`. Target objects are `{"kind":"project_variable","name":"primary available"}` or `{"kind":"parameter","path":["station","primary"],"member":"available"}`. Require finite nonnegative times, finite values, strict named shapes, at most 1,024 writes and a 256 KiB plan. Labels are UTF-8 strings of at most 160 bytes. Canonicalize both signed zeros to positive zero in scheduled times and values, sort by binary64 time while retaining source order for ties, and reject duplicate owner/time pairs. Model a fault by setting an ordinary owner. A timed write avoids browser-clock dependence. [Exposed subsystem parameters](../docs/http-api.md#exposed-subsystem-parameters)

Expose offline `ExperimentPlan.from_dict`, `to_dict`, `load` and `save` in the installed Python client. Use `Client.create_run(..., events=True, experiment=plan)` and named `POST /v1/runs` with `events: true` and `experiment`. Require explicit event handling for a plan. A diagram retains its normal model format and export behavior. The plan is a run option, separate from `/model` and standalone export inputs.

In the draft, provide editable rows, Open/Save, and an explicit attachment preview with exact owner labels. Show whether a plan is absent, attached or needs review before Create run. A valid attachment selects Locate events. New/Open diagram detaches the plan and invalidates pending file reads. Structural or binding edits that can change owner identity invalidate the attachment. Undo, Redo or reusing a deleted name cannot rearm it without explicit review and reattachment. Layout edits and numeric value edits that leave ownership intact keep it attached. A running session uses its own immutable plan copy.

Resolve each uploaded target to an exact writable owner before accepting the run. A bound child is not a substitute for its owner. Apply existing blocker rules, including frozen ancestors of dormant bound recipients, active compile-fixed recipients, and inactive direct targets. Cap each proposal at the next exact group time using 0071–0072, with the same adaptive and causal checks. Integrate with old settings, stage all writes of that time together, validate their combined parameters, then settle the right side before deciding timer expiry. Commit one sample before checking the batch stop condition. On failure roll back staged settings and all candidate history, and retain the same pending group for retry after a blocker is cleared. [Read and control a run](../docs/http-api.md#read-and-control-a-run)

Apply time-zero writes before seeding the first sample. Restart restores the uploaded owner values of scheduled targets and applies their time-zero group before initialization. Unscheduled owners keep their confirmed values. An unsuccessful Restart keeps the old generation, settings and cursor. Manual writes at an accepted timestamp follow any schedule group there and affect live settings until the next scheduled write to that owner. Each successful in-run group advances the operator setting revision once. A replay of an older acknowledged request retains its receipt and cannot write again.

Record a typed application stamp after commit with generation, accepted index, exact time, group order and the resolved owner, previous value, written value and label for each row. Keep only the latest stamp and compact progress. Let the existing snapshot and completed batch endpoint expose progress for runs with a plan, including applied group count and next time. This gives later journal work a commit point without adding a history API in this task.

## Acceptance criteria

- [x] Integrate `x'=rate`, `x(0)=0`, rate 2, with writes 0 at 0.375 s and 2 at 0.75 s. For coarse Euler, RK4 and adaptive runs read exact event times and right-side rates, with `x=(0.75,0.75,1.25)` at 0.375, 0.75 and 1 s within 1e-12. Replay a saved plan in Chrome and installed Python. On Restart check time-zero settings and the uploaded baseline of a scheduled owner while an unscheduled knob keeps its confirmed value.
- [x] Set both Saturation limits from `(−1,1)` to `(2,3)` at binary64 `0.11` after `0.04`, and read 2 with input zero. Run until a time coincident with scheduled restoration at the standby timer's deadline and confirm no standby pulse. Verify exact owner aliases and duplicate rejection. Force a frozen recipient and a live numerical error, then check atomic rollback, thaw/retry, unchanged cursors on failure, one application stamp per success, and historical panel receipts after successful schedule changes. Check malformed and oversized input, missing event opt-in, and ordinary runs without a plan.
- [x] In Chrome at desktop and 320 px, verify attachment and progress, then test New/Open, Delete and reuse of the same name, binding edits, Undo/Redo and a late plan-file response. The previous plan only executes after explicit review and attachment. Layout and numeric-only changes preserve the attachment, and a saved model plus its separate plan replay together.

## Verification

Euler, RK4 and Dormand–Prince reproduced the four accepted rows, exact 0.11 s writes and cancellation at a coincident timer deadline. Mixed-owner groups applied once or rolled back together. Freeze and numerical failures left the group pending for retry. Restart replayed time-zero settings, restored scheduled baselines and preserved unscheduled settings. The panel retained its historical receipt after scheduled revision changes.

The server, Python and editor normalized scheduled signed zeros to positive zero. Prior and manual values kept their signs, and the smallest positive subnormal survived a round trip. Checks covered a 1,024-write plan and the exact 262,144-byte limit. Chrome at 320 and 1280 px verified separate downloads, attachment through value and layout edits, and review after owner changes, Undo and Redo. The installed Python wheel replayed the saved plans.

Passed 248 Rust checks including native C and Wasm, 124 JavaScript checks, 62 Python checks in the checkout and installed wheel, three benchmark validation tests and nine matched CPU/Metal comparisons. Seventy-two ordinary compatibility cases matched the baseline.
