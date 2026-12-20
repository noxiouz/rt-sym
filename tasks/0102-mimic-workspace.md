# 0102 · Fit the station Mimic and open its tools on demand

**Status** Done

**Dependencies** [0101](0101-run-workspace.md), [0081](0081-mimic-workspace.md), [0084](0084-mimic-operator-controls.md), [0087](0087-three-reservoir-operator-demo.md), [0089](0089-mimic-equipment-cards.md), [0090](0090-mimic-equipment-motion.md) and [0097](0097-pump-stop-evidence.md).

## Description

The [three-reservoir preset](../docs/three-reservoir-station.md#operate-and-compare-two-runs) opens on a wide process drawing. A permanent authoring column, wrapping tool rows and a capped viewport reduce the space available for the plant. Equipment details can extend below it.

## Goal

See the complete station and its three operating controls on opening the preset. Keep the artboard large during editing, Live and Playback. Give the editor and independent observer the same [equipment inspection](../docs/graphical-editor.md#inspect-equipment-cards) and navigation.

## Proposed approach

### Artboard and authoring

Give [the shared Mimic view](../src/bin/server/mimic/view.js) the shell's remaining width and height. Scope [styles](../src/bin/server/mimic/style.css) to the component so it can also fill the observer's available space in 0103. Remove the fixed viewport cap and unused inspector column. Keep Fit, zoom, Pan and selection navigation close together outside the transformed artboard. Keep the time basis, data quality and fallback notices accessible. Use the existing Fit flag and ResizeObserver after reveal, resize and pane changes. Measure the actual visible area and center the scaled board on both axes. Retain 28 CSS px total padding per axis, Fit scale 0.01–4 and manual zoom 0.125–4. Preserve manual zoom when readings change. Reflowing the saved artwork to match the screen could move command targets and misalign pipes.

Reuse the editor's disclosure pattern in [Mimic authoring](../src/bin/server/mimic/editor.js). Start with tools closed. Offer Add for artwork, process equipment, controls and saved or imported symbols. Expose searchable Layers, Grid and snap, artboard settings and the selected item's properties on demand. Keep all existing editors reachable, including waypoints, presentation preview, exact sources, equipment readings, motion, diagnostics and switch assignment. Use one scrollable tool area, with a dismissible sheet on narrow screens. Preserve selection, layer order, staged edits and list keyboard navigation. Restore focus to a visible target after add, delete, import or dialog exit. Defer geometry changes during a gesture. Keep the create action for a missing artboard and an empty saved board editable.

### Operation and inspection

Keep the station's authored controls in the scene. Retain **Zoom to control**, **Equipment** and **Inspect** for small targets. Give the [equipment card](../src/bin/server/mimic/equipment-card.js) its own scrollable pane beside the fitted drawing or a dismissible sheet when narrow. Keep run status, Pause and replay controls reachable. Preserve the active card while seeking. Close it on workspace or run change. Return focus on dismissal and cancel obsolete history reads.

Keep [operator writes](../src/bin/server/mimic/control-view.js) on the existing shared Operator panel client. Only deliberate activation by the Live owner may command a switch. Inspection, pan, drawer dismissal and resizing must never count as activation. Preserve the confirmed position, pending attempt and retry receipt across workspace changes. Keep [the observer](../src/bin/server/observer/app.js) independent and read-only. It receives the common view without authoring, owner commands or Diagram jumps. This change concerns layout and interaction only. Keep the [saved scene](../examples/three_reservoir_station.json), timing, motion and model unchanged.

## Acceptance criteria

- [x] In Chrome at 1280 × 720, 1366 × 768 and 1920 × 1080 open `/editor?example=three-reservoir-station`. With tools closed in Draft and Live, the visible editor viewport for Mimic occupies at least 95% of window width and 80% of height. All four corners of the 1280 × 461 artboard and all three complete command cards fit without page scrolling. Opposite margins match within 4 CSS px. Check legible tags, units, state and receipts. Repeat Fit after opening and closing a pane.
- [x] At 780–850 CSS px of available width check that each toolbar keeps related controls together on one row with no awkward gaps, even with long labels or an open pane. At 800 px width, 320 × 568 and 844 × 390 use keyboard, touch and pointer to add, find, center, nudge, move, resize, reorder and remove items. Check snap, waypoint editing, custom symbol import, rule preview, diagnostics and creating or attaching a switch. Cancel a drag, Undo and Redo a finished edit, and Save/Open. Tool toggles and view changes leave saved geometry, diagram selection, attachments and history intact.
- [x] Run the [station tour](../docs/three-reservoir-station.md#operate-and-compare-two-runs) with the preset plan. Reach all seven equipment cards by direct selection and by the picker. Verify focus return, trend switching, the distinct P-102 stop and interlock seeks, and View source at the selected frame. Compare the [standalone observer](../docs/browser-observer.md#view-a-mimic) at its own frame. A delayed card response cannot restore a closed card or another run's readings.
- [x] On the branch paused at 1 s, operate XV-201 once using Half open. Live opening reads 0.5 and the initial accepted frame still reads 1. Confirm one write and the same acknowledgement in Operator panel. Exercise Zoom to control, Pan, cancelled presses, Escape, pending writes during a workspace switch, Playback and observer inspection. Verify no unintended command. Update the station and editor workflows and run `node --test tests/editor_model.mjs` and the [browser observer checks](../docs/browser-observer.md#verify-in-a-browser).

## Verification

Chrome 159 showed the complete preset and the three command cards in Draft, Live and Playback. The Live viewport measured 1280 × 579, 1366 × 621 and 1920 × 933 at the three desktop sizes. At 1366 × 768 the margins measured 14 px left and right and 70 px top and bottom. Opposite margins stayed within 1 px in the width sweep. Fit responded to pane changes. Manual zoom and pan survived workspace and cursor changes.

Checks with keyboard, mouse and emulated touch covered 320 × 568, 800 px wide and 844 × 390. These included empty boards, layer search, selection and order, snap, drag, resize, waypoints, rules and preview, source binding, diagnostics, motion, SVG import, creating and attaching switches, cancellation, Undo, Redo and Save/Open. Tool and workspace changes left the saved station unchanged. A nudge changed only the selected pump's X coordinate. The installed Python client replayed the saved model and plan on a fresh server.

All seven equipment cards opened directly and through Equipment in the editor and independent observer. At 4 s the receiver's three trends each had 258 rows. The observer held its own 1 s position with 65 rows. Seek to stop selected 160, the receiver transition selected 225 and View source kept 225. Delayed responses were discarded on close, replacement, backward seek, branch switch and Restart. One Half open command produced one request and a shared receipt at branch index zero. Live showed 0.5 and the recorded opening remained 1.

Review and browser checks found lost touch drags, clicks reaching the artwork through a dismissed menu, a press surviving resize, stale Fit after a pan, obscured targets and lost or offscreen focus. The corrected interactions passed the original reproductions. Locked debug and release builds, 292 Rust tests including the opt-in Wasm checks, the standalone C host, 186 Node tests, 116 Python client tests and three benchmark validation tests passed. All nine scalar, SIMD and Metal benchmark outputs passed verification.
