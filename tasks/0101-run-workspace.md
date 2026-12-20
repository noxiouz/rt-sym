# 0101 · Keep the diagram in view while running and replaying

**Status** Done

**Dependencies** [0100](0100-diagram-workspace.md), [0072](0072-run-until.md), [0075](0075-event-alarm-journal.md), [0078](0078-model-time-playback.md), [0080](0080-checkpoint-branches.md), [0093](0093-live-speed-and-step-delay.md) and [0095](0095-scenario-editor.md).

## Description

Creating a run adds the full Playback transport, simulation settings, run details, checkpoints and an embedded trace viewer to the page. The diagram shrinks. Playback speed and simulation speed sit beside each other even when only one is relevant.

## Goal

Use the same large workspace through Draft, Live and Playback. Keep the server state, model time and the action that stops the current activity visible. Make [server control and local replay](../docs/design.md#running-an-experiment) unambiguous across Diagram, Operator panel, Mimic and Event journal.

## Proposed approach

### Run and history

Reuse the 0100 app bar, tool surfaces and responsive grouping. Keep one compact run strip outside the scrolling workspace. In Live show the active run, running or paused status, model time, confirmed simulation pace and direct Start / continue or **Pause run** as applicable. Give Steps and Run until obvious access. Place the budget, exact output search, condition and crossing options together. Retain the shared 1–10,000 accepted-step budget and make completion, interruption, errors and the final pacing wait visible with tools closed. Keep solver, generation, adaptive counters, experiment progress, scenario evidence, project variables, Restart and Return to draft available in context.

Use the existing [simulation speed controls](../src/bin/server/editor/simulation-speed.js) in a Live tool. Keep immediate presets, exact custom ×0.01–10, integer 1–60,000 ms/step and Apply, Cancel and validation. Preserve typed input through polling. Distinguish confirmed pace from pending or uncertain changes. A single speed selector that changes meaning on seek risks changing a running server during inspection.

Open **History** on demand. Opening or closing a tool alone never changes mode or issues a command. Reuse [the shared transport](../src/bin/server/playback/transport.js) and the editor's existing cursor, with editor-specific presentation isolated from the observer. Keep the recorded extent, scrubber, exact seek, beginning, end, step keys, Play and **Playback speed** together. In Playback identify the accepted index and exact time separately from current server status and time. Keep **Go Live** and **Pause playback** when playing directly reachable even if History closes. Distinguish pending seeks and failures from committed frames. Preserve existing command guards in [app.js](../src/bin/server/editor/app.js) and input handlers.

### Secondary views

Group run family, origin, save, restore, retry, deletion and current-generation markers in a bounded [Checkpoints](../src/bin/server/editor/checkpoints.js) tool. Preserve the selected run, label in progress and restore attempt across ordinary redraws. Keep Event journal as an explicit workspace with local scrolling and distinct Seek to event, Jump to and Back actions. Surface scenario evidence and its exact jumps without a permanent list above the drawing.

Open **Run traces** from Diagram in a bounded panel. Keep one monitor iframe mounted so closing the tool preserves channel choices for the same run. As before, a different run ID, including a checkpoint branch, starts with an empty selection. Never show a previous run's trace while loading the next one. Extend `monitorSession()` suspension to closed traces and send the current session and cursor when reopened. Hiding with CSS alone would continue background trace reads. Preserve the existing observer-only handoff, independent observer, following Scope and visibility checks for the journal and instruments. Leave room for the Mimic changes in 0102 and the observer layout in 0103. Update the [run guide](../docs/graphical-editor.md#run-from-a-draft).

## Acceptance criteria

- [x] In Chrome at 1366 × 768 and 1920 × 1080 the default Live diagram with tools closed occupies at least 95% of window width and 80% of height, without page scroll. Inspect paused, running, final wait and Playback. At 780–850 CSS px of available width check that each toolbar keeps related controls together on one row with no awkward gaps, even with long labels or an open pane. At 800 px width, 320 × 568 and 844 × 390 use touch and keyboard to reach all tools, dismiss them and switch workspaces. Status, model time and the applicable pause action remain in view. Long IDs, errors and checkpoint labels stay readable.
- [x] Set an exact custom rate of ×2.3456 and a 500 ms interval. Check preview across polls, Escape, invalid settings, delayed and rejected requests. Run a single step at a long interval. During the final wait the last row is readable, status is running and Pause run retains that row. Vary local Playback speed, seek and Go Live without a server setting change. Confirm no run writes from Playback transport or blocked editing shortcuts.
- [x] Follow the [station procedure](../docs/three-reservoir-station.md#operate-and-compare-two-runs). Run until 1 s, save a paused checkpoint, continue the original, seek its marker and restore a branch. The branch starts at local index zero and 1 s. Check family switching, branch origin, Restart, marker expiry, retained checkpoints and acknowledged Return to draft. A failed command or delayed response cannot show stale success in another generation.
- [x] Exercise a signal stop and an inspected scenario. Seek an alarm, jump to its owner and return with Back at the same frame. Check the inspector, Operator panel, Mimic, Run traces and following Scope against the selected row. A separate observer can stay elsewhere. Closed traces and a hidden journal stop their respective backfill. Reopening traces for the same run restores the selected channels without duplicate requests. Switch to a checkpoint branch while closed and confirm the reopened traces show that branch with no selected signals. Run `node --test tests/editor_model.mjs` and the [observer browser checks](../docs/browser-observer.md#verify-in-a-browser) for shared changes.

## Verification

In Chrome 159 the Live and Playback diagram occupied 1366 × 619 at 1366 × 768, 1920 × 931 at 1920 × 1080 and 1280 × 579 at 1280 × 720. The tools kept one row each at 780–850 px. Keyboard and emulated touch checks included 800 × 630, 320 × 568 and 844 × 390, long checkpoint labels, focus return, a delayed seek and a failed seek.

Checked ×2.3456, 500 ms/step, invalid inputs, delayed and rejected changes, a long final wait, Pause run, local replay and Go Live. The signal stop reached 1.25 at 0.625 s. A delayed batch receipt released after Restart left the new generation clear. Scenario evidence selected the first failure at index 65. The journal followed the alarm through Jump and Back.

The station reached the 1 s checkpoint at index 64. The restored branch started there at index zero. The half-open branch tripped at 2.66417 s and the original at 3.5001 s. Scope followed the editor and the independent observer held the original 1 s frame. Switching runs, a lost restore response, retry, Restart, marker expiry, deletion and Return to draft passed. Closed traces and the hidden journal stopped reads. Reopening traces resumed once per missing page on the same run and cleared the selection on the branch.

Independent review found an interruption notice covering the drawing controls on narrow screens and a stale details panel after a delayed Return to draft. Both reproductions passed after the fixes. Observer readings matched Python at indices 0, 255, 256 and 257. An observer write returned HTTP 403.

Locked debug and release builds, 292 Rust tests including the opt-in Wasm checks, the standalone C host, 186 Node tests, 116 Python client tests and three benchmark validation tests passed. All nine scalar, SIMD and Metal benchmark outputs passed verification.
