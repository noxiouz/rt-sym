# 0095 · Author scenarios and inspect violations in Playback

**Status** Open

**Dependencies** [0074](0074-experiment-schedule.md), [0078](0078-model-time-playback.md), [0087](0087-three-reservoir-operator-demo.md) and [0094](0094-scenario-checks.md).

## Description

An engineer can edit one experiment plan and explore a run in Playback. Sharing that work still requires describing the solver settings, the checks and which samples to inspect.

## Goal

Author, run and save a multi-case test from the draft. Open a failed case at the exact recorded output and row. Hand the saved file to another engineer who can replay it from Python after the server restarts.

## Proposed approach

### Author and save

Add a **Scenarios** dialog in the draft alongside [Experiment plan](../docs/experiments.md#attach-a-plan-in-the-editor). Use the current diagram and solver fields, show the required event mode, and edit the shared end time and accepted-step budget. Make the saved settings visible before execution. Keep the existing standalone diagram, plan, Create run and manual operator workflows available.

Support naming, copying, editing and removing cases. Start with a copy of the attached plan or an empty plan. Reuse the [plan editor](../src/bin/server/editor/experiment.js) to import or edit a selected case's writes and alarms without changing its siblings or the ordinary attachment. Use explicit save and cancel for case edits. Reuse output search, the one-based lane picker and exact alarm selector conversion for the shared range, minimum high and response checks. Label trigger and response separately. Show exact paths and seconds, allow a one-sided range and distinguish blank fields from zero.

Save a detached [0094 scenario](0094-scenario-checks.md#file-and-execution) with the full model and both saved layouts. Keep live edits, run credentials and results out of this file. Use a separate **Save report** for the server's plain-text results in case order. A report is evidence of one evaluation and cannot open as a scenario.

Validate the complete file before confirming replacement. Reuse `readDocument`, `setDocument` and the plan and settings validators. On success restore the model, solver, cases and checks together. Opening a scenario neither starts a run nor attaches a case to an ordinary run. A cancelled, failed or superseded Open leaves the draft intact. New or Open diagram clears scenario state. Flag changed or unresolved plan owners, aliases and check sources for review using the existing attachment rules. Never silently bind a replacement by display label.

### Run and inspect

Snapshot the draft and all settings once. Submit cases serially to [the server](0094-scenario-checks.md#file-and-execution). Show progress and ordered named results, including incomplete coverage, unexercised checks, actual values, limits, counts and the first violation's evidence. Keep execution errors distinct from check failures. A failed or cancelled request cannot look like a completed suite. Invalidate old results and actions on any change to the tested inputs, including Undo or Redo. Guard asynchronous file reads and replies by request and draft identity.

Offer **Inspect case** as an explicit replay that creates one retained paused run. Explain retention before starting it. Reuse the same frozen request with inspection enabled. Compare the returned case, extent, outcome and evidence with the selected result before navigating. A mismatch or lost response requires a visible warning. Never automatically retry publication. Normal evaluation, report download and switching between evidence rows create no hosted runs.

Reuse [editor run setup](../src/bin/server/editor/app.js) with the inspected case's actual plan and snapshot. Keep its evidence available in the run view. For each recorded origin and failure, use [Playback](../docs/graphical-editor.md#play-back-accepted-frames) to seek by generation and index and Diagram navigation to focus the exact placed output. Resolve vector members through the model and retain the lane in the evidence. Use trigger and response outputs respectively for deadline evidence. Preserve the cursor when moving to the journal or Mimic. A retained alarm edge may corroborate a row, but an evicted journal entry must never block a jump.

Scope links to that run and generation. Follow normal Playback read-only rules. Once the user leaves for interactive work, keep the saved report separate and invalidate links on run replacement or Restart. Returning to the unchanged draft preserves the scenario and its results. This uses the existing recording and navigation instead of adding a second trace viewer.

## Acceptance criteria

- [ ] In real Chrome, open the [station preset](../docs/three-reservoir-station.md#operate-and-compare-two-runs). Using only the editor, copy the baseline and author the three recovery times and minimum-high check from [0094](0094-scenario-checks.md#acceptance-criteria). Verify independent writes and retained alarms. Run all cases, read the two unexercised results and the one short pulse, and download the scenario and a separate readable report.
- [ ] Inspect the failed case. Jump between rows 64 and 65 for RK4, see `Station control / standby_run` change from 1 to 0, and compare times with the standby alarm edges. Repeat with Dopri5 at rows 8 and 9. Seeking, switching views and saving results issue no control requests or further run creations. Restart or switching to a branch cannot reuse an old jump.
- [ ] Author the one-sided level bound and response deadline from 0094 on the original plan. Open the negative reading at row 6045, step back to the positive row and navigate to both the fault trigger and missed response. Verify the recorded times and selectors even before chart history loads.
- [ ] Save three scenario and text report pairs for RK4 at 4 s, Dopri5 at 4 s and RK4 at 120 s. For each pair, start a fresh server and run installed Python outside the checkout with only that scenario and the new address. Compare the ordered reports, outcomes, counts and values. Use `Client.inspect_case` to verify each check's exact selector, index, time and value in fresh frames. Verify trigger and response separately. Compare the pulse indices and times with the standby alarm edges. Open each Python round trip in a new editor and repeat the jumps. Check both layouts, Mimic, alarms and adaptive options. Document the handoff in the experiment guide.
- [ ] Exercise cancelled and invalid imports, duplicate names, a changed alias or missing lane, step exhaustion, a late reply after an edit, inspection mismatch and connection loss. No stale success or jump survives. Test a normal manual run after a scenario and confirm operator edits do not enter a subsequent replay. Run `node --test tests/editor_model.mjs` and verify authoring, keyboard access, results and navigation in Chrome at desktop and 320 CSS px.
