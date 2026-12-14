# 0065 · Adjust a running model from the operator panel

**Status** Done

**Dependencies** [0007](0007-run-lifecycle.md), [0062](0062-project-variables.md), [0063](0063-subsystem-parameters.md), and [0064](0064-operator-panel.md).

## Description

An operator wants to adjust a command or gain while watching the model respond on the same panel.

## Goal

Add an adjustable knob and a two-position switch to the saved panel. A browser run owner can apply their settings at accepted boundaries while the run continues.

## Proposed approach

Add rotary knobs and two-position switches to the ordered panel cards. Each control targets one exact parameter owner. Use an instance path and member for an ordinary leaf or exposed subsystem owner, or an exact project variable name. Use the panel's structural remap rules and persist an unbound control if its target disappears or changes owner. Create controls in the draft and operate them from the existing nonmodal run panel. Keep their definitions as optional presentation metadata in the saved file. Older clients can preserve the cards as opaque data and still execute the diagram.

Set a knob's finite minimum, positive increment and 1–1,000 increments. Show both limits and the value in the card's units. The server validates the finite increasing grid `minimum + increment * tick`. A switch has two distinct finite absolute values and visible position labels. Drag or use keyboard arrows to preview the rotary setting, and commit on release or keyboard confirmation. Keep one pending write per owner view. Clearly distinguish pending, failed and confirmed settings from the panel's accepted measurements and timestamps. Off-grid values or values between switch positions remain visible as confirmed custom settings.

Add `GET` and `POST /v1/runs/{id}/panel/controls`. Readback returns `generation`, `revision`, and `controls` with confirmed `value` and any `blocker` by `card_id`. Admit only valid, uniquely identified controls from the uploaded panel. Unsupported or malformed optional metadata cannot block run creation. POST requires controller authority and `card_id`, `generation`, `expected_revision`, a bounded `request_id` and a `setting`. Send a knob `{"tick": n}` or a switch `{"position": "off"}` or `{"position": "on"}`. These settings are absolute. Use the existing transaction inside the accepted-step lock. Recheck ownership, active compile-fixed rules and frozen ancestry, including dormant descendants. Interrupting with Pause would discard the remaining batch budget. Keep existing parameter commands paused-only.

Keep one immutable terminal `receipt` per run for replay of the exact latest request. Include `card_id`, `request_id`, `generation`, `expected_revision`, resulting `revision`, `setting`, `index`, `time`, confirmed `value` when available, and `error` for a rejection. Return the receipt with HTTP 200 or 422 and include it in controller GET readback. Consume the expected revision for an admitted attempt even if its setting is rejected. Advance the revision for successful ordinary parameter edits and changes to frozen paths. A matching retry returns the same receipt. Older or conflicting requests fail without mutation. Successful Restart starts a new generation and clears the old receipt. Fence readback and replies by active run, generation and revision. After a lost response, read the receipt or current setting without claiming an unconfirmed write succeeded. Preserve past samples, sampled history and batch budget. Browser observers of Python-owned runs have readback only. [Running an experiment](../docs/design.md#running-an-experiment)

Provide a linked example at `/editor?example=operator-panel`, using a saved model served by the existing example mechanism. Open directly on the panel with controls ready to create a run. Use a project-owned 0/2 command, a subsystem Gain with settings from 1 through 3, a gauge and a lamp threshold of 3. Wire one ordinary Scope to the command and output for history. Keep the existing startup guard against replacing edits and wait for the operator to create and start the run.

## Acceptance criteria

- [x] Open the example URL and observe output 0 → 2 → 6 on the gauge, lamp and Scope at successive accepted samples. Verify rotary pointer and keyboard interaction, switch positions, no writes during a preview, confirmed values separate from accepted readings on pause, and usable controls at 320 px. Save/Open and Python round trips preserve the cards. A prior reader preserves or ignores the control cards and executes the same saved diagram.
- [x] During an active batch verify the acknowledged boundary, unchanged budget and earlier rows, and the first new row using the changed setting. Lose success and failure replies and retry the exact requests. A zero-input Gain demonstrates recovery from owner readback regardless of measured output. A conflicting request at the same revision, an older retry after supersession, and a delayed request after Restart cannot mutate settings. Rejection advances the attempt revision but preserves run values and history.
- [x] Exercise a shared project owner, an exposed subsystem owner with an unaffected sibling override, and an ordinary leaf owner. Reject invalid ticks, switch positions, ambiguous card IDs, changed ownership and compile-fixed or frozen targets, including a dormant child under a frozen parent. Confirm no partial writes on a failed evaluation. Check ordinary paused setters, actual custom values outside the widget grid, sticky target invalidation after structural edits, and read-only Python observer and HTTP roles.

## Verification

The direct example opened without a running simulation. Chrome at 320 and 1280 px recorded 0 → 2 → 6 in the gauge and Scope and switched the lamp. Keyboard and pointer previews sent no writes before confirmation, and Escape cancelled a held gesture. Confirmed settings stayed separate from accepted readings. Save/Open, Python and prior-reader round trips preserved execution, and an invalidated control stayed unbound through ID reuse.

Both solvers matched three acknowledged edits during a 1,200-step 256-axis batch to ordinary paused edits at the same indices. The budget, earlier rows, 10,809 projected readings, all 2,048 final signals and 768 final states agreed. Lost success and rejection responses reconciled through receipts even with an unchanged measured output. Concurrent, stale and restarted requests were fenced. The same transaction enforced qualified ownership, compile-fixed and frozen ancestry checks, and rollback. A Python-owned observer showed confirmed custom settings with read-only controls.

Passed 184 Rust checks including native and Wasm, 114 JavaScript checks, 57 Python checks, three benchmark validation tests, the 256-axis comparison and nine matched CPU/Metal cases.
