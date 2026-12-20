# 0105 · Keep Fit active when switching between Full and Compact

**Status** Done

**Dependencies** [0042](0042-compact-diagram.md) and [0104](0104-responsive-diagram-fit.md).

## Description

At 677 × 630, open `/editor?example=dc-motor`. Full fits all nine blocks at 55%. Switching to Compact keeps 55% and puts the graph in the upper left. The names disappear below 75% even with **Names** checked. Pressing **Fit** centers Compact at 94%. Selecting DC Motor and returning to Full keeps 94% and leaves only three whole cards in view.

## Goal

When the whole graph is fitted, switching presentation should show the entire target layout at its own fitted scale and keep it centered through subsequent resizes. Preserve selection and manual navigation. This revises the presentation-switch rule in [0104](0104-responsive-diagram-fit.md). Inspector placement is a separate concern.

## Proposed approach

Change only the Full and Compact button path in [app.js](../src/bin/server/editor/app.js). Before changing the DOM, capture whether the current view is fitted. Use the existing fitted state and [fitChange](../src/bin/server/editor/viewport.js) to respect a real scroll that has yet to deliver its event. Keep the pending first fit for an unmeasurable diagram. A scale of 100% alone cannot distinguish a manual reset from a fitted small graph.

Keep the existing gesture guard, insertion cancellation, padding reset and render. Rendering measures the target cards and fills missing positions in that presentation. If fitted, call `fitDiagram` after render and return before scrolling to the origin or centering the selection. This reuses the routing allowance, overlay and scrollbar checks, 25–100% limits and resize tracking. A presentation change can leave the viewport dimensions identical, so ResizeObserver alone misses it. Unconditionally fitting would override a deliberate manual view.

For a manual view keep the existing switch behavior at the chosen scale, including centering a selection. Keep Find, Focus selection and Back on their existing navigation paths. Preserve **Names** and its zoom threshold. Avoid new saved state or changes to layout, routing, history and run controls. Update the [design](../docs/design.md#simulation-server-and-clients) and [navigation guide](../docs/graphical-editor.md#navigate-a-large-diagram) to reflect when fitting continues.

## Acceptance criteria

- [x] In a browser at 677 × 630 repeat the [motor example](../examples/dc_motor.json) without pressing Fit between switches. Compact shows all nine blocks and their short names with **Names** on. Select DC Motor and switch back. Full shows all nine cards with DC Motor still selected. Compare each scale and center with explicit Fit at the same usable size. The observed scales of 55% and 94% are reference measurements. Card bounds center within 4 CSS px on each axis and the return wires remain visible.
- [x] After both an initial and an explicit fit, switch presentation, resize narrower and wider, and open and close a docked Inspector. The graph still fits the available space. Check repeated switches with a multiple selection, **Names** off and an empty draft. At the 25% floor an oversized graph stays scrollable.
- [x] Manually zoom, reset, pan or scroll before switching. Switching keeps the manual scale and resizing does not resume fitting. Verify Focus selection, Find and Back preserve their navigation targets. Explicit Fit resumes fitting across switches.
- [x] Exercise Draft, Live and Playback. Preserve the run, inspected index, Scope samples and both layouts. After initial layout generation, repeated switches leave saved positions and Undo/Redo unchanged. Run `node --test tests/editor_model.mjs` and record the browser results.

## Verification

In the in-app browser at 677 × 630 the initial Full view fit at 55%. Switching to Compact fit at 94% and displayed the short names. With DC Motor selected, switching back restored 55%. Both results matched explicit Fit. All nine cards and eight wire paths were in view. The card bounds were centered within 0.2 CSS px per axis. Compact followed resizes to 570 and 800 px. On a 1366 × 768 desktop Full fit at 87% with the Inspector and returned to 100% on close.

A two-block selection and the Names preference survived presentation changes. Manual zoom at 125%, reset at 100%, native scrolling and Focus selection kept their chosen scale. Find jumped to Command and Back restored the previous pair of blocks and viewport. At the 25% floor a 275 px viewport had 302 px of scrollable width. An empty diagram stayed at 100%. Switching left Undo and Redo disabled on the clean model.

Live and Playback retained the same run. With Playback at index 0 and the server at 3 s, switching views left Position Scope at index 0 with all 3,073 accepted samples. Block positions in both layouts matched their draft coordinates. Independent review checked the handler and its pending and manual paths.

Locked debug and release builds, 292 Rust tests including opt-in Wasm checks, the standalone C host, 190 Node tests, 116 Python client tests and three benchmark validation tests passed. All nine scalar, SIMD and Metal benchmark outputs passed verification.
