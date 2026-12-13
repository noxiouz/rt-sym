# 0048 · Place several instances of a reusable block

**Status** Open

**Dependencies** [0022](0022-draft-undo-redo.md), [0024](0024-copy-paste-blocks.md), [0041](0041-diagram-viewport.md), [0042](0042-compact-diagram.md), [0045](0045-equipment-symbols.md), and [0047](0047-library-sections.md).

## Description

Placing a row of identical pumps requires selecting the same definition for every placement. Copy and paste repeats existing overrides and layout. [Reusable definitions](../docs/design.md#authoring-a-model)

## Goal

Choose a document definition once and place fresh instances at individually chosen positions.

## Proposed approach

Add a keyboard-accessible **Place repeatedly** action for eligible document definitions in the library. Ordinary placement still places one block. An explicit mode makes repeated placement visible and avoids relying on a modifier key. Show the armed definition and a **Done** control. Each blank-canvas click or deliberate Enter on the focused canvas places one block. Use the active presentation's geometry and diagram coordinates. Reveal each keyboard placement at a free position.

Reuse the exact definition ID and allocate a fresh local instance ID with empty overrides and no tag. Keep the recursion filter and revalidate before placing. Escape, Done, navigation or another editing command ends the mode. Pan and scroll keep it armed. Drags, ports, form keys and held Enter cannot add blocks. Each placement records one Undo action and invalidates the retained Scope as usual. Arming and cancellation create no history. Copy and paste keep their existing behavior.

## Acceptance criteria

- [ ] In Chrome place 12 pumps from one reusable definition, using pointer and keyboard in a scrolled Compact canvas at non-unit zoom. Verify distinct IDs and positions, independent tags and overrides, and exact shared reference after Save/Open. Check ordinary one-shot placement and Escape/Done.
- [ ] Verify no placement on a pan, drag, port interaction or held Enter. Check recursive candidates, graph switches, active runs, Undo/Redo per placement and unchanged copy/paste. Cancelling before placement preserves history and retained Scope.
