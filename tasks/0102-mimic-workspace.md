# 0102 · Fit the station Mimic and open its tools on demand

**Status** Open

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

- [ ] In Chrome at 1280 × 720, 1366 × 768 and 1920 × 1080 open `/editor?example=three-reservoir-station`. With tools closed in Draft and Live, the visible editor viewport for Mimic occupies at least 95% of window width and 80% of height. All four corners of the 1280 × 461 artboard and all three complete command cards fit without page scrolling. Opposite margins match within 4 CSS px. Check legible tags, units, state and receipts. Repeat Fit after opening and closing a pane.
- [ ] At 780–850 CSS px of available width check that each toolbar keeps related controls together on one row with no awkward gaps, even with long labels or an open pane. At 800 px width, 320 × 568 and 844 × 390 use keyboard, touch and pointer to add, find, center, nudge, move, resize, reorder and remove items. Check snap, waypoint editing, custom symbol import, rule preview, diagnostics and creating or attaching a switch. Cancel a drag, Undo and Redo a finished edit, and Save/Open. Tool toggles and view changes leave saved geometry, diagram selection, attachments and history intact.
- [ ] Run the [station tour](../docs/three-reservoir-station.md#operate-and-compare-two-runs) with the preset plan. Reach all seven equipment cards by direct selection and by the picker. Verify focus return, trend switching, the distinct P-102 stop and interlock seeks, and View source at the selected frame. Compare the [standalone observer](../docs/browser-observer.md#view-a-mimic) at its own frame. A delayed card response cannot restore a closed card or another run's readings.
- [ ] On the branch paused at 1 s, operate XV-201 once using Half open. Live opening reads 0.5 and the initial accepted frame still reads 1. Confirm one write and the same acknowledgement in Operator panel. Exercise Zoom to control, Pan, cancelled presses, Escape, pending writes during a workspace switch, Playback and observer inspection. Verify no unintended command. Update the station and editor workflows and run `node --test tests/editor_model.mjs` and the [browser observer checks](../docs/browser-observer.md#verify-in-a-browser).
