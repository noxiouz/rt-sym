# 0053 · Make one subsystem placement independent

**Status** Open

**Dependencies** [0022](0022-draft-undo-redo.md), [0024](0024-copy-paste-blocks.md), [0042](0042-compact-diagram.md), [0043](0043-find-diagram-instances.md), [0045](0045-equipment-symbols.md), [0046](0046-live-symbol-states.md), and [0047](0047-library-sections.md).

## Description

Stations that reuse a subsystem already run with separate state. Editing the shared graph or interface changes every station that uses it. [Reusable subsystem definitions](../docs/design.md#authoring-a-model)

## Goal

Give one placed subsystem its own editable graph and interface while keeping its parent connections.

## Proposed approach

Add **Make independent** for one selected subsystem in a draft. Ask for a fresh definition ID. Clone its graph, ports, bindings, appearance, section and both internal layout maps. Preserve child IDs, overrides and tags. Change only the selected placement's definition reference. Keep its ID, parent wires, bindings and positions. A deep copy would duplicate reusable definitions. Explain in the confirmation that children still share their definitions and edits to those definitions affect other uses.

Resolve the exact selected path. Check all ancestor definitions for references in the root and every saved graph, including unplaced library definitions. Refuse if an ancestor has multiple references and identify the first shared occurrence along the path to fork. Revalidate the target and new ID before one undoable commit. Cancel, stale selection and conflicts leave the draft intact. Copy and paste use the definition referenced when copied.

## Acceptance criteria

- [ ] In the 256-axis diagram, fork `pi128` and verify Undo/Redo restores exact references and layouts. Compare wiring, qualified outputs and accepted values before changing its `proportional` override. Verify `pi127` keeps its definition and child definition IDs remain shared. Save and reopen to confirm. [Benchmark fixture](../examples/large_model/benchmark.py)
- [ ] In Chrome, reject a nested fork when its parent has a second placed use or a reference in an unplaced library graph. Fork the required ancestor and retry. Check preserved parent bindings, both layouts, equipment appearance, status binding and section. Check Cancel, name conflict and copy/paste before and after the fork.
