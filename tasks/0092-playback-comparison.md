# 0092 · Keep the Comparison operator visible in Playback

**Status** Done

**Dependencies** [0063](0063-subsystem-parameters.md), [0069](0069-logic-switch-blocks.md), [0078](0078-model-time-playback.md), and [0087](0087-three-reservoir-operator-demo.md).

## Description

At `6c0573f`, seeking to the paused 1 s frame in the [station example](../docs/three-reservoir-station.md#operate-and-compare-two-runs) changes the **Standby pump / Flow positive** card from `Comparison · a > b` to `? Comparison · invalid relation`. The recorded inputs and output are correct. **Go Live** restores the operator.

## Goal

Show the effective [run-fixed relation](../docs/design.md#starter-block-declarations) of each active Comparison in both diagram presentations and the read-only inspector. Keep [Playback readings](../docs/graphical-editor.md#play-back-accepted-frames) tied to the selected frame.

## Proposed approach

In [the editor](../src/bin/server/editor/app.js), let `comparisonReading` resolve active placements in Playback as in Live. Use the current run's exact path and `relation` member in `parameterReadings`, with the existing `draftParameterReading` fallback for values omitted from snapshots. A definition default alone misses overrides and forwarded bindings. Recording parameters per frame adds storage for a value the compiler fixes for the run.

Reuse this lookup for card creation, refresh and the read-only `comparisonFields` output before the historical return in `renderInspector`. Keep mutable settings and freeze controls hidden. Withhold the relation during an unconfirmed restart and in Playback for disabled blocks or descendants, whose owners can change. Distinguish unavailable readings from genuinely invalid codes. Leave signal projections, server requests and trace storage unchanged.

## Acceptance criteria

- [x] In Chrome, open `/editor?example=three-reservoir-station` with the preset plan and step. **Run until** 1 s, select **Standby pump / Flow positive**, then seek to 1 s (index 64). Full shows `Comparison · a > b`, Compact shows `>`, and the inspector shows the read-only greater-than relation. The recorded values are `a ≈ 1.6347200253`, `b = 0`, `y = 1`.
- [x] At 4 s, seek via the **Standby pump running** raised journal entry. Index 64 shows the same values. At index 63 and after **Go Live** at 4 s, `a = b = y = 0` and the operator remains `>`. Playback offers no setting edits.
- [x] Cover all six codes, including zero, a literal override and distinct shared occurrences with exposed and project bindings. Check that an inactive owner change or pending restart cannot supply a historical operator. Invalid draft codes still report an invalid relation. Run `node --test tests/editor_model.mjs`.

## Verification

Chrome reproduced the station workflow through a direct seek and a journal jump. Full, Compact and the inspector showed the correct relation at indices 63 and 64 and after returning to Live. The check covered all six operators, distinct bindings, an inactive owner change, invalid draft data and a delayed Restart. Independent review also verified disabled placements at 320 px.

The locked builds, 261 Rust tests including native C and WebAssembly, 162 JavaScript tests, 93 Python tests, three benchmark validation tests and nine matched CPU and Metal traces passed.
