# 0109 · Choose a block symbol from a visual gallery

**Status** Done

**Dependencies** [0045](0045-equipment-symbols.md), [0046](0046-live-symbol-states.md), [0088](0088-tank-level-icons.md), [0106](0106-narrow-inspector.md) and [0108](0108-hydraulic-equipment.md).

## Description

The [Equipment symbol](../docs/graphical-editor.md#equipment-symbols-and-tags) dropdown lists names. Authors have to change the diagram to see the artwork. Ordinary blocks and subsystems also need recognizable symbols beyond the hydraulic set.

## Goal

Preview symbols side by side, see the current choice and change or restore the symbol with one deliberate action. Keep the Inspector compact and the [shared definition](../docs/design.md#simulation-server-and-clients) clear.

## Proposed approach

Replace the draft dropdown with a button showing the current glyph and name, with an accessible **Equipment symbol** label and `aria-haspopup="dialog"`. Retain the existing Inspector row and `#equipment-symbol` hook. A permanent grid would crowd the bottom Inspector. A native modal `<dialog>` gives the gallery room and keeps the drawing inert during selection.

Use a **Choose symbol** heading, a visible Close control and a short notice that the choice applies to every placement of the named definition. Render its exact ID as text and wrap long IDs. Lay out ten labeled buttons in two rows of five on desktop and two columns at 320 CSS px. Allow internal vertical scrolling in short windows. Give the current tile a visible check, contrasting border and `aria-pressed`. Keep keyboard focus visually distinct.

- **Default** comes first. Preview the selected block's Compact glyph with only the symbol override omitted, including its effective comparison relation or generic equation or subsystem mark. Choosing Default removes only `appearance.symbol`. A hydraulic equation can regain its starter artwork by choosing that symbol again.
- Keep **Pump**, **Gate valve**, **Tank** and **Linear resistance**. Add **Motor** (shaft and M), **Fan** (blades), **Sensor** (dial and needle), **Filter** (screen) and **Heat exchanger** (crossing paths). Use stable IDs `motor`, `fan`, `sensor`, `filter` and `heat_exchanger`. Extend the existing [symbol map](../src/bin/server/editor/model.js) and [block renderer](../src/bin/server/editor/app.js). Use simple strokes in the existing 24 × 22 view box so the gallery, saved entries and small diagram marks agree. Keep previews neutral.

Focus the current tile on open. Tab moves focus without changing the diagram. Click, Enter or Space selects and closes without a second confirmation. Close, Escape and picking the same tile leave history unchanged. Return focus to the preview button with Inspector, selection and view intact. Include the gallery in `editorDialogOpen`, reuse repeated key and double-click protection and check the target is still the editable selection before applying. Keep Live and Playback read-only for appearance.

Reuse the existing visual edit path for one Undo entry. Update the button, shared placements, saved library entry and relevant state controls together. Preserve tags, captions, starter hints, bindings and tank scales. Only Tank, Pump and Gate valve use [state sources](../docs/graphical-editor.md#live-equipment-states). Default and static choices leave those settings dormant. An icon adds no simulation behavior. Uploaded artwork and Mimic editing are outside this task.

## Acceptance criteria

- [x] At desktop, 677 × 630 and 320 CSS px, inspect a long definition ID and all ten choices. Check wrapping, scrolling, visible selection and focus, and pointer access without horizontal overflow. Escape closes only the gallery. Tab, Shift+Tab, Enter and Space work without triggering canvas shortcuts or a second edit. Reopen on the chosen tile. Resize across the 850 px Inspector breakpoint while the gallery is open. Keep the focused tile in view and return to a visible preview button after selection or Escape.
- [x] Pick a Motor on one of two placements of a shared built-in. Both change immediately, another definition stays unchanged and the saved entry reflects the choice. Try a subsystem, a hydraulic starter and all five new symbols in Full and Compact at 100% and 75%, including Names off. Verify recognizable marks, intact ports and no displaced wires. Restore Default on a Gain, an overridden Comparison and an equation. Each matches its preview in Compact. Change the symbol of a fitted diagram, switch presentation, then resize. Compare against an explicit Fit. Preserve manual zoom when the view was set by hand.
- [x] Change a bound Tank to a static symbol and back. Verify its source, scale, physical hints, caption and tag survive. Static symbols add no state controls or Playback selectors. In Live and Playback verify restored tank fill and read-only appearance. Check Undo/Redo, retained Scope and pinned signal. Cancel and reselect the current tile without consuming an Undo step.
- [x] Extend [editor tests](../tests/editor_model.mjs) for the new IDs, static behavior, unknown symbol fallback and dormant metadata. Save and reopen through the browser and Python. Verify symbol and tag round trips, unchanged calculations and unchanged starter defaults.

## Verification

The in-app browser showed the actual Gain triangle, Comparison override (≤) and equation fallback under Default. Changing Flow to Motor updated both placements and its saved entry. The S-1 and S-2 tags, card bounds, port coordinates and separate gain values stayed intact. Escape, Close and the current tile took no Undo step. One Undo restored both gains and Redo restored Motor. Verified all five static glyphs in Full and Compact at 100% and 75%, including Compact without names.

A browser save with five new symbols on a constant, a shared gain, a comparison, a custom equation and a subsystem matched the Python model exactly on reload. Two RK4 steps gave identical readings on all six measured outputs before and after symbol changes. A Tank → Sensor → Tank change preserved the level binding, 0–3 m range, area, initial level and tag. Live showed 1.375 m and Playback showed 1 m with the corresponding fills. Both views kept appearance read-only. The pinned signal and both Scope samples survived another symbol change, Undo and Redo.

Independent review and browser checks caught two issues. Narrowing a desktop window with the gallery open hid the Inspector. After the fix the active tile stayed visible and focus returned to the trigger after Escape or Space even with a 206-character definition ID. A symbol change also used to clear Fit. On a 1380 px window the corrected diagram went from 87% in Full to 100% in Compact, matching an explicit Fit. Manual 75% zoom stayed at 75%.

At 320 × 568 and 568 × 320 the same ten choices fit with the definition notice and Close control visible. Checked 529, 530, 639, 640, 677, 850 and 851 px widths including short windows with internal scrolling. At 677 × 630 all ten choices were visible in two rows. On five static symbols with retained bindings, Live and Playback showed the correct scalar outputs without state labels or appearance controls. Independent review found no remaining blockers.

Locked debug and release builds, 292 Rust tests including opt-in Wasm checks, the standalone C host, 195 Node tests, 116 Python client tests and three benchmark validation tests passed. All nine scalar, SIMD and Metal benchmark outputs passed verification.
