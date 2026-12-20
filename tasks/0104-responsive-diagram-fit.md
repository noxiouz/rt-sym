# 0104 · Keep a fitted diagram centered when its viewport changes

**Status** Done

**Dependencies** [0100](0100-diagram-workspace.md) and [0101](0101-run-workspace.md).

## Description

At 800 × 630, place a Constant in the [diagram editor](../docs/graphical-editor.md), choose Compact and Fit, start a run and inspect its first recorded frame. Narrow the window to 390 × 670. The center of the block stays near x = 400 and part of it disappears. Choosing Fit on the narrow screen and expanding the window leaves the block near the left edge.

## Goal

Keep the whole graph centered as the available space changes after the initial fit or an explicit Fit. Preserve deliberate navigation, manual zoom and panning. Keep the change local to the viewer.

## Proposed approach

In the [editor](../src/bin/server/editor/app.js), remember a successful whole-graph fit for the current graph and presentation. Keep this separate from a pending first fit while hidden. A window resize listener alone misses a docked Inspector or a taller run strip. Fitting on every render would fight navigation and rerun on simulation updates. Reuse the viewport ResizeObserver. Compare the last fitted client width and height to the current usable size, ignoring hidden or zero-sized observations. On a real change, reuse `fitDiagram` with fresh card bounds, routing margins, overlay checks, the scrollbar correction and the existing [zoom and centering math](../src/bin/server/editor/viewport.js). Record the final dimensions and actual scroll offsets after alignment to avoid feedback.

For Fit, reserve the horizontal allowance already used by `sizeSurface` beyond the last card (36 diagram px). The [router](../src/bin/server/editor/wiring.js) can use a track 4 px inside that edge, beyond the usual 30 px layout margin. Keep the vertical margin and saved layout unchanged. In the fitted view adjust only the width passed to `routeNets` to account for left focus padding. Allow at least the rightmost card plus its routing margin, up to the native surface width. Using the entire padded width can put the outer track beyond the viewport. Shrinking the scrolling surface instead can clamp the scroll position after alignment and disable the next fit. Keep the existing surface dimensions, router and manual view behavior.

Keep fit across a same-root Create run or Return to draft, playback, and temporary workspace switches. Both `setScope` and `switchWorkspace` can call `setView` to restore an origin. Preserve the distinction between that restoration and a deliberate view change. On returning to Diagram, fit once only if its available size changed while fitted. Keep the current first-reveal behavior for hidden presets. Leave an empty graph at 100%. Avoid moving a diagram during a gesture or committing an armed placement on resize.

Manual zoom (including reset), actual scroll or committed pan, Focus selection, a target jump, Back and a different graph take precedence over the previous fit. [0105](0105-fit-presentation-switch.md) supersedes the original rule that switching between Full and Compact ended the fit. Explicit Fit re-enables it. Account for delayed scroll events from alignment, clamping and selection reveal during Inspector docking. Compare actual offsets with the last applied position while the size is stable. Avoid treating every scroll event as manual input. Respect cancelled pans and existing [Back behavior](../docs/graphical-editor.md#navigate-a-large-diagram). Diagram edits must keep the existing pointer position, layout and Undo behavior. Store no fit data in the model, history or run.

## Acceptance criteria

- [x] Reproduce the Constant case in a browser. After Fit, check Draft, Live and Playback at 800 × 630, 390 × 670 and back without pressing Fit again. Where the graph fits, its measured midpoint stays within 4 CSS px of the usable viewport center on both axes. The selected frame and server state do not change on resize.
- [x] Open the [motor example](../examples/dc_motor.json), narrow and widen the window, dock and close Inspector, and check the first Diagram reveal from the [station](../docs/three-reservoir-station.md). Verify scale changes within 25–100%, visible cards clear the controls when possible, an oversized graph remains scrollable at 25%, and stable sizes cause no repeated fit or observer loop.
- [x] With the motor in Full and tools closed, measure the rendered SVG return wires after resizing to 780 × 690 and 320 × 555. The rightmost path and its stroke stay inside the usable viewport while the card bounds remain centered. Check the fitted scale stays close to the original 65% and 26% respectively and returns to 100% at 1366 × 768. Verify margin placement and manual scrolling still work.
- [x] After manual zoom, reset, Space-drag and native scroll, resize and switch workspaces. Preserve the chosen scale and native scroll where feasible. Verify Find or a diagnostic jump, Focus selection and Back keep their intended targets. Explicit Fit resumes centering. Check resize during a gesture, cancellation, placement and Undo/Redo. View changes create no edits, lost wires or run commands.
- [x] Cover the fit decision in [editor model tests](../tests/editor_model.mjs), run `node --test tests/editor_model.mjs` and record the browser measurements. Update the [design](../docs/design.md#simulation-server-and-clients) and editor guide.

## Verification

In Chrome 159 the original 800 × 630 to 390 × 670 resize left the center of a Constant 205 CSS px to the right of the viewport center, clipping 58 px. With the fix, the left and right margins both measured 147 px in the narrow window and 352 px on return. Draft, Live and Playback retained the same model and resize issued no commands. The recorded cursor stayed at index 0 while the server held index 1000.

The motor and pump diagrams followed docked Inspector changes, hidden workspace resizes and rapid size changes. On the motor at 125% browser zoom, 38 window sizes put the midpoint of the card bounds within 0.5 CSS px of the available center. At 780 × 690 the motor fit at 64% and the rightmost stroke had 3.0 CSS px to spare. At 320 × 555 it fit at 26% with 1.8 px. At 1366 × 768 it returned to 100%. The native scrolling surface stayed unchanged. The station first opened centered at 800 × 630 after a project variable edit, Undo, Redo, run creation and return to draft in Mimic.

A diagram larger than the viewport at 25% retained native scroll and Space-drag offsets. Cancelling a pan, placement, wire or selection across a temporary expansion to 2100 × 1350 restored the previous fit. A fresh placement landed within 1 px. Undo reproduced the saved document and Redo restored the block. Find, Focus, Back and manual zoom survived subsequent size changes without an unwanted fit. Review found two cases involving a delayed first reveal and a temporary scroll clamp. Both reproductions passed after fixes. A first attempt to reserve space for outer wires changed the native scroll area and cancelled subsequent fits. Limiting the adjustment to the routing width preserved repeated resizing.

Locked debug and release builds, 292 Rust tests including opt-in Wasm checks, the standalone host, 190 Node tests, 116 Python client tests and three benchmark validation tests passed. All nine scalar, SIMD and Metal benchmark outputs passed verification.
