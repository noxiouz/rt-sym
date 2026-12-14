# 0074 · Schedule experimental settings and modeled faults

**Status** Open

**Dependencies** [0062](0062-project-variables.md), [0063](0063-subsystem-parameters.md), [0065](0065-operator-controls.md), [0071](0071-localize-threshold-events.md), and [0072](0072-run-until.md).

## Description

Manual edits make it hard to repeat a disturbance at the same model time, especially on an adaptive run or when comparing two controllers.

## Goal

Author, save and replay a finite schedule of settings, such as taking a pump's modeled availability from 1 to 0 and restoring it later.

## Proposed approach

Use a small separate JSON experiment plan for editor Open/Save and Python run creation. Each row has an absolute finite nonnegative time, an exact writable owner (project variable or qualified leaf/subsystem parameter), a finite value and an optional label. Sort by time, reject duplicate owner/time pairs, and bound the row count. Validate owner identity and writability when creating the run. Model availability or another fault effect through an ordinary parameter. This avoids hidden topology mutations, clocks tied to the browser, and a script language. Keep the schedule separate from the executable diagram and reject it as a standalone export input. [Exposed subsystem parameters](../docs/http-api.md#exposed-subsystem-parameters)

Attach a plan explicitly to the current draft with a visible target preview. New or Open diagram detaches it. Structural edits that can change a bound target's identity invalidate the attachment until the owner reviews and reattaches it. Deleting a placement and reusing its name must not rearm a fault. A saved plan can be explicitly attached again when its saved model is reopened.

Use event-aware server runs and cap the next proposal at the exact serialized time, keeping distinct scheduled times separate. Integrate using the old settings, then stage every write at that time together and validate the combined values and owners under the existing freeze and dormant rules. Supply the new inputs to the existing event settlement before deciding due timers. Commit one right-side sample. Zero-time rows apply before initial acceptance. A rejected group preserves all previous settings, histories, accepted time and schedule cursor, and reports its time and owner. Allow retry after the blocker is cleared. A timed stop at that boundary sees the completed scheduled changes. [Read and control a run](../docs/http-api.md#read-and-control-a-run)

The schedule is immutable for the run. Owner edits at the same timestamp happen after the scheduled boundary, affect the live settings only, and remain in effect until any later scheduled write to that owner. Successful scheduled changes invalidate stale operator-setting revisions. On Restart, restore the uploaded settings of scheduled owners and replay their schedule from zero. Unscheduled owners retain their confirmed runtime settings as usual. Make this distinction visible in the editor and Python guide.

## Acceptance criteria

- [ ] Integrate `x'=rate`, `x(0)=0`, rate 2, with writes 0 at 0.375 s and 2 at 0.75 s. For coarse Euler, RK4 and adaptive runs read exact event times, right-side rates and `x=(0.75,0.75,1.25)` at 0.375, 0.75 and 1 s within 1e-12. Replay from a saved plan in Chrome and Python. Check that Restart restores the baseline at time zero despite a later operator edit.
- [ ] Set both Saturation limits from `(−1,1)` to `(2,3)` at binary64 `0.11` following an accepted boundary at `0.04`, and read 2 for input zero at the exact planned time. Restore availability at a fallback timer's deadline and verify the timer and standby command remain off. Reject the entire group if a recipient is frozen, an owner is invalid, or a staged expression fails. Check successful thaw/retry, no duplicate rows, old panel receipts, time-zero changes, stale or unauthorized requests, and legacy run creation without a plan.
- [ ] New/Open, or deleting and replacing a planned target with the same path, never arms the previous fault. Reopening the original saved model and deliberately attaching its plan restores the verified replay.
