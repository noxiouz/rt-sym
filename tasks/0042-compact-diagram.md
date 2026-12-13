# 0042 · Show a compact diagram with symbols

**Status** Done

**Dependencies** [0021](0021-save-diagram-layout.md), [0022](0022-draft-undo-redo.md), [0034](0034-mux-demux-vector-wires.md), [0039](0039-readable-orthogonal-wiring.md), [0040](0040-feedback-aware-auto-layout.md), and [0041](0041-diagram-viewport.md).

## Description

In a plant diagram with many repeated pieces of equipment, full cards use space for fields the operator rarely needs. Zooming the same cards out shows more of the diagram but also shrinks the text and controls. [Current editor and layout](../docs/design.md#simulation-server-and-clients)

## Goal

Show and arrange small connected symbols at ordinary zoom, with an optional short name and access to the full identity.

## Proposed approach

Offer **Full** and **Compact** presentations in draft and run views. Compact cards use the existing block symbol or a generic symbol for an unmarked definition. Show the existing instance name in a fixed space below the symbol by default, with an ellipsis when it is too long. A name toggle shows symbols alone, and names also disappear below 75% diagram zoom. Keep full instance and port names available on hover and keyboard focus. Changing label visibility does not change card or port geometry. Keep each actual input reachable on the left and output on the right, using the existing port order, scalar or vector marks and orthogonal routing. Add height for blocks with many ports so individual terminals remain usable.

Shrinking cards in the same positions leaves the old gaps, while packing smaller cards into the full layout would make larger cards overlap on return. Keep separate position maps for Full and Compact. Use the measured arranger to fill missing compact positions on first display. Use the active presentation's geometry for **Auto layout**, dragging, placement, paste and grouping. A view switch shows the selected map and creates no history action. Keep both maps in the existing draft history so a move or arrange remains one layout-only action in its own presentation. Preserve the retained Scope and run when switching modes or editing positions.

Place new, pasted and grouped blocks in the active layout. Fill missing positions in the other layout when next viewed. Remove positions of deleted blocks and blocks moved into a new group from their former graph in both maps, so reusing an ID cannot revive an old position. Preserve unaffected positions. Each shared subsystem definition has one position map per presentation, reused by its occurrences.

Keep the existing `layout.root` and `layout.subsystems` maps for Full and store compact maps under optional `layout.compact.root` and `layout.compact.subsystems`. Use the existing metadata validation and Python round trip. Open in Full and restore compact positions when selected. Mode, name visibility and zoom remain view choices. Both presentations use the same executable model and named endpoints.

## Acceptance criteria

- [x] In Chrome, arrange 12 separate identical Sine → Gain pairs in Full and Compact at 100% zoom with names visible. Measure the footprint of each simple card and the total bounding area of the arranged cards and wires without counting blank viewport space. Compact reduces both each card's footprint and the total area by at least one third, with all terminals and arrows attached. Check symbols with and without names, and cross the zoom threshold. Panning and hiding or showing names preserve coordinates and wire attachments.
- [x] In Chrome at desktop and narrow widths, open a shared subsystem through two occurrences. Inspect full names with pointer and keyboard, and wire and trace distinct scalar and vector ports on a block with many terminals. Check drag and Auto layout Undo/Redo in Compact and restore the hand-arranged Full view. Add, paste, group and delete blocks, then switch modes and reuse a deleted ID. Verify unaffected positions and correct placement of new blocks.
- [x] Save a model with arranged Full and Compact root and subsystem positions, round-trip it through Python, then reopen and switch modes. Verify existing version-1 files and malformed or missing compact metadata. Switch modes during a run and after Return to draft, and verify the wired Scope keeps its run and accepted samples. Compare the saved executable data with the same model in Full and run the editor model and browser checks.

## Verification

- At 100% in Chrome with names visible, the card footprint fell from 19,206 to 6,240 CSS px² (67.5%) and the total bounds of the 12 pairs and wires fell from 725,208 to 296,298 CSS px² (59.1%). All terminals and arrows stayed attached through pan, label toggles and the zoom threshold.
- Desktop and 390 CSS px Chrome verified full names on hover and keyboard focus, scalar and vector terminals, independent layouts in shared subsystems, and drag, Auto layout, Undo/Redo, add, paste, group, delete and ID reuse. The focus check included blur with no next target.
- Python and Chrome preserved both root and subsystem layouts, including unopened graphs, and reopened old or partially malformed layouts correctly. Executable data matched across presentations. Switching views during a run and after Return to draft preserved the same Scope and 1,025 samples. The locked build, formatting, strict Clippy, 56 JavaScript, 145 Rust, 39 Python and three benchmark validation tests passed. [Compact workflow](../docs/graphical-editor.md#navigate-a-large-diagram)
