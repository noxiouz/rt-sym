# 0053 · Make one subsystem placement independent

**Status** Done

**Dependencies** [0022](0022-draft-undo-redo.md), [0024](0024-copy-paste-blocks.md), [0042](0042-compact-diagram.md), [0043](0043-find-diagram-instances.md), [0045](0045-equipment-symbols.md), [0046](0046-live-symbol-states.md), and [0047](0047-library-sections.md).

## Description

Stations that reuse a subsystem already run with separate state. Editing the shared graph or interface changes every station that uses it. [Reusable subsystem definitions](../docs/design.md#authoring-a-model)

## Goal

Give one placed subsystem its own editable graph and interface while keeping its parent connections.

## Proposed approach

Add **Make independent** for one selected subsystem in a draft. Ask for a fresh definition ID. Clone its graph, ports, bindings, metadata and available positions in both internal layouts. Missing positions use the usual layout when viewed. Preserve child IDs, overrides and tags. Change only the selected placement's definition reference. Keep its ID, parent wires, bindings and positions. A deep copy would duplicate reusable definitions. Explain that the children still share their definitions and edits to those definitions affect other uses.

Resolve the exact selected path. Check each ancestor definition's references in the root and every saved graph, including unplaced library definitions. Refuse if an ancestor has multiple references and identify the first shared occurrence to fork. Revalidate the target, reference counts and new ID before one undoable commit. The placement resolves through a new definition, so use normal executable-edit invalidation for the retained Scope and pin. Cancel, stale selection and conflicts preserve both as well as history. Copy and paste use the definition referenced when copied.

## Acceptance criteria

- [x] In the 256-axis diagram, fork `pi128` and verify Undo/Redo restores exact references and layouts. Compare wiring, qualified outputs and accepted values before changing its `proportional` override. Verify `pi127` keeps its definition and child definition IDs remain shared. Save and reopen to confirm. [Benchmark fixture](../examples/large_model/benchmark.py)
- [x] In Chrome, reject a nested fork when its parent has a second placed use or a reference in an unplaced library graph. Fork the required ancestor and retry. Check preserved parent bindings, both layouts including unset positions, appearance, status binding and section. Check keyboard Cancel, name conflict, retained Scope and pin lifecycle, and copy/paste before and after the fork.

## Verification

- The 256-axis diagram retained its wiring and all 2,048 qualified values per sample across 13 accepted samples in each solver after the fork. Overriding the forked gain changed `pi128`'s startup command from 5/3 to 5/2 N. `pi127` stayed at 4/3 N at startup.
- Chrome at 320–1,500 CSS px verified the shared-ancestor guard for placed and unplaced definitions, exact parent bindings, sparse layouts, metadata, clipboard references and one-step Undo/Redo. Cancel and stale actions preserved history, the pin and retained Scope. Committing the fork cleared the pin and Scope association. [Editor workflow](../docs/graphical-editor.md#make-a-subsystem-placement-independent)
- The locked build, formatting, strict Clippy, 85 JavaScript, 145 Rust, 49 Python and three benchmark validation tests passed. The release 256-axis and nine CPU/Metal comparisons passed.
