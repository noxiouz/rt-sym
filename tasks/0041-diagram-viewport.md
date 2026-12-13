# 0041 · Navigate large diagrams with pan and zoom

**Status** Done

**Dependencies** [0012](0012-graphical-editor.md), [0021](0021-save-diagram-layout.md), [0023](0023-multiple-block-selection.md), [0024](0024-copy-paste-blocks.md), [0039](0039-readable-orthogonal-wiring.md), and [0040](0040-feedback-aware-auto-layout.md).

## Description

The diagram has native scrolling and reveals a single inspected block. A long cascade still takes several scrolls to survey, and there is no way to switch between an overview and the selected area. [Current diagram editor](../docs/design.md#simulation-server-and-clients)

## Goal

Pan and zoom within the current graph, fit the diagram to the panel, and return to a useful working view without changing the layout.

## Proposed approach

Add keyboard-accessible zoom controls with a visible scale, **100%**, **Fit diagram** and **Focus selection**. Use a bounded range of 25% through 200%. Preserve the viewport center when stepping the zoom or restoring 100%. Fit the diagram from its card bounds and routing margin, with a maximum of 100%. If a very large graph exceeds the available space at the minimum zoom, use that zoom and keep the rest reachable by scrolling. Disable **Focus selection** when nothing is selected. It centers the selection at the current scale, including when its bounds exceed the viewport. Native scrolling keeps the rest of an oversized selection reachable. Allow panning with Space and a mouse drag from blank canvas when the diagram has focus. A normal blank drag still starts marquee selection.

Keep the viewport scale and offsets in the editor. CSS browser zoom changes the page controls as well as the diagram, and changing block coordinates to fit would overwrite the layout. Use a scaled diagram inside the existing scroll panel and size the scrollable area to the scaled extents. Convert pointer coordinates and scroll offsets back to diagram coordinates through the same transform. Base Fit, selection reveal, Auto layout and routing on the current rendered card and port geometry in diagram coordinates. Continue accepting text editing, keyboard placement, wiring, block drag and marquee. Keep the viewport available in draft and run views and independent of the model, history and Scope.

## Acceptance criteria

- [x] In Chrome at laptop width, fit a chain of at least 16 connected cards and verify the whole chain is visible when the zoom bounds permit it. Focus a far-right selection, pan the canvas in both directions and restore 100% without moving a card. Check that Focus selection is disabled with no selection and centers oversized selection bounds at the current zoom with scrolling available. Zooming keeps the working area in view. An empty graph and a graph larger than the minimum-scale view remain navigable. Check keyboard access and native page, canvas and text field behavior.
- [x] At two non-unit zoom levels and with both scroll offsets positive, place, wire, drag and marquee using the actual port and card positions. Paste a connected selection at non-unit zoom after scrolling in both axes. Verify its relative coordinates and connections survive and its new cards are revealed in the canvas. Test keyboard placement and normal Scope activation. Check pan cancellation and a narrow viewport around 390 CSS px, including native touch scroll. Opening the inspector keeps the selected card visible.
- [x] Auto layout at a non-unit zoom yields the same diagram coordinates as at 100% and keeps its existing one-action Undo/Redo behavior. Fit, pan, zoom and focus create no history entries. Save/Open preserves the original coordinates through viewport changes. In an active run and after Return to draft, verify that the wired Scope keeps its run and accepted samples while navigating. Run the editor model tests and the affected real-browser workflows.

## Verification

- Chrome fit the 16-card chain at 32% on a 1280 × 720 viewport and kept a 36-card chain scrollable at the 25% floor. Far and oversized selections centered, panning cancelled cleanly, and native text, keyboard, page and 390 CSS px touch scrolling remained usable.
- Pointer and keyboard authoring, port connections, dragging, marquee and wired paste passed at 50% and 150% with both scroll offsets positive. Placement from the Focus margins saved valid coordinates and left the existing cards in place. The inspector kept selected cards visible.
- Auto layout yielded identical coordinates at the tested scales from 33% to 200%, with one Undo and Redo. View navigation created no history and Save/Open preserved positions. The active and retained motor Scope kept all 3,073 samples. All 56 JavaScript, 145 Rust, 39 Python and three benchmark validation tests passed, along with the locked build, formatting and strict Clippy. [Viewport workflow](../docs/graphical-editor.md#navigate-a-large-diagram)
