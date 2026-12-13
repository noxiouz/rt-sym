# 0043 · Find diagram instances and ports

**Status** Done

**Dependencies** [0012](0012-graphical-editor.md), [0039](0039-readable-orthogonal-wiring.md), [0041](0041-diagram-viewport.md), and [0042](0042-compact-diagram.md).

## Description

Opening a subsystem and going Up works for a nearby block. Finding one of many identical inner blocks today requires knowing its parent and repeating that navigation by hand. [Current editor](../docs/design.md#simulation-server-and-clients)

## Goal

Find and jump to an exact instance or port in a draft or run, then return to the previous view.

## Proposed approach

Add a keyboard-accessible **Find** over placed instances and their ports. Show the qualified occurrence and port direction in each result. Use original path segments and the separate port name as the target. Punctuation in an ID belongs to that segment. A list of definitions cannot distinguish shared occurrences. Walk actual instances iteratively with cycle guards and finite work and result limits. Indicate truncation and allow narrowing to the current subtree.

Use one target resolver and jump action for Find, ancestor breadcrumbs and future signal links. Open the containing graph, reveal and select the exact instance, and identify the port when specified. Focus the port where available. A jump to a Scope selects its card. Its usual activation still opens the plot.

Keep a bounded diagram Back stack of the previous occurrence, selection, focus, presentation, zoom and scroll offsets. Restore that view in the existing canvas, with offsets clamped where needed. Breadcrumb jumps use the same navigation. Undo and browser history keep their existing behavior. Revalidate targets against the current graph and skip stale entries after edits. Document replacement clears navigation state. Search and navigation are view operations.

## Acceptance criteria

- [x] In the 256-axis benchmark diagram find and jump to `pi128 / integral` and its output, then `pi127 / integral`. The live inspector uses the exact occurrence. Include IDs that contain slashes, dots or spaces and two instances of one shared definition, with no ambiguity between a literal ID and nested segments. [Benchmark fixture](../examples/large_model/benchmark.py)
- [x] In Chrome navigate by keyboard on desktop and a narrow canvas at two zoom levels. Click a breadcrumb and use Back to restore selection or port focus, presentation, zoom and both scroll offsets. Find a Scope without opening its tab. Confirm the same run and accepted trace remain available after jumps.
- [x] Check bounded, deterministic search on a large repeated hierarchy and safe handling of a stale target after edits, Undo or document replacement. Verify navigation does not change saved positions or create draft history.

## Verification

- Chrome matched the live `pi128` and `pi127` integral values in the 256-axis benchmark to their exact snapshot paths. A literal ID containing slashes stayed distinct from nested segments. Subtree search, port punctuation and bounded traversal of repeated and cyclic graphs passed.
- Keyboard Find, breadcrumbs and Back restored presentation, selected port, zoom and both canvas offsets at desktop and 390 CSS px. Back revealed the restored port when needed and preserved deliberately off-canvas focus and scroll. Find selected Scope without a popup. The motor Scope retained all 3,073 samples, including after Return to draft.
- The 40-view Back limit, unchanged saved positions and draft history, no-op jumps, stale IDs after reuse and Undo, and clearing on document replacement passed. The locked build, formatting, strict Clippy, 59 JavaScript, 145 Rust, 39 Python and three benchmark validation tests passed. [Find and Back workflow](../docs/graphical-editor.md#navigate-a-large-diagram)
