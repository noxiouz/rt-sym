# 0047 · Organize and search the block library

**Status** Open

**Dependencies** [0015](0015-block-library-panel.md), [0020](0020-browser-equation-blocks.md), [0022](0022-draft-undo-redo.md), [0034](0034-mux-demux-vector-wires.md), [0045](0045-equipment-symbols.md), and [0046](0046-live-symbol-states.md).

## Description

The top Block library lists starters and eligible document definitions. Its lists get harder to scan as reusable definitions accumulate. [Current editor workflow](../docs/graphical-editor.md#build-and-save-a-diagram)

## Goal

Browse the same library by section or search across sections to find a definition to place or edit. [Reusable definitions](../docs/design.md#authoring-a-model)

## Proposed approach

Keep one section picker in the top library. **Basic** contains the current starters. **Electrical**, **Hydraulics** and **Servers** start empty. Unassigned blocks appear under **Document definitions**. Sections organize existing blocks and carry no solver behavior. A picker takes less vertical space than stacked lists. A labeled search filters names across sections case-insensitively, showing the section and whether each match is a starter or a document definition. Keep this distinct from diagram Find.

Add **Library section** to each document definition's library controls. Select an existing section or enter a custom single-line name up to 48 characters. Trim whitespace and match section names case-insensitively. Clearing the field returns the definition to **Document definitions**. Save the optional `library_section` on the version-1 definition through the ordinary JSON and Python round trip. Assignment is visual-only and undoable. Search and the active section are view choices.

Keep existing **New equation block**, **Transfer Function** and **Sampled Signal** actions and keyboard placement. Preserve section and appearance metadata, including bindings, when those editors replace a definition. Keep Scope count and Mux/Demux width reachable in search. Reuse the recursion guard. Return focus to the edited entry or the search control if it is filtered out.

## Acceptance criteria

- [ ] In Chrome at desktop and narrow widths, search and place by keyboard across sections in a 12-pair Sine → Gain draft with reusable definitions. Include duplicate-looking starter and saved labels, an empty section, a recursive subsystem candidate, a three-channel Scope and 12-lane Mux/Demux. Verify fresh starter definitions, exact reuse, and Escape cancellation.
- [ ] Create, edit and reassign imported and unused definitions. Check custom sections, clearing an assignment, Undo/Redo, Python round trip and invalid metadata. Edit an equation, a Transfer Function and a Sampled Signal and verify section, appearance and binding survive. Section changes preserve wiring and retained Scope. Executable edits use existing Scope invalidation.
