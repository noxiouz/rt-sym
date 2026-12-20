# 0096 · Preview and import a revised definition side by side

**Status** Open

**Dependencies** [0052](0052-import-saved-block.md), [0053](0053-independent-subsystem.md) and [0063](0063-subsystem-parameters.md).

## Description

Importing a revision of the [station](../examples/three_reservoir_station.json) **Pump assembly** can report a conflict in **Pump** even when the assembly itself looks identical. **Make independent** copies the wrapper but leaves **Pump curve** pointing to the shared equation.

## Goal

Show what changed and where the existing definition is used. Let authors keep both revisions in the library without changing existing placements.

## Proposed approach

Extend the [editor import preview](../src/bin/server/editor/model.js) and [Python importer](../python/rt_sym/definition_import.py). Compare the selected dependency closure using existing normalization. Show exact old and incoming IDs and changed fields with both values, including equation lines, ports, defaults, bindings, references and both layouts. List existing uses by exact path, including children of independent wrappers. Identify references in unplaced graphs separately. Reuse the occurrence list when editing a shared equation in the draft.

Offer **Import alongside** with explicit destination IDs. Process dependencies before parents. Rewrite only incoming child definition references and the matching layout keys. A renamed child can make a formerly identical parent conflict, so require a new ID there too. Reuse identical dependencies once. Show the resulting mapping and confirm that zero existing placements will change. Replacing an existing ID could alter every caller. Copying the whole library would lose useful sharing.

Add nonmutating `Diagram.preview_definition_import(source, id, *, rename=None)` and the same optional old-to-new ID map on [`import_definition`](../docs/python-client.md#import-a-definition-from-another-diagram). Keep strict behavior by default. Reject unknown keys, duplicate targets, unresolved conflicts and mismatched project variables. Revalidate before applying, refresh a stale preview, and commit one atomic addition. Preserve instance IDs, wiring, settings and presentation. Placement remains a separate action.

## Acceptance criteria

- [ ] Import **Pump assembly**, place two copies, make one wrapper independent and change only the incoming **Pump** equation. Both nested **Pump curve** paths appear in the preview. Mapping only **Pump** leaves a visible parent conflict. Mapping both adds two definitions and reuses the three unchanged dependencies. Both original placements still use their original curve.
- [ ] In Chrome and installed Python, save and reopen both revisions. Place the new assembly and verify its child reference and both layouts. Repeat the mapped import as a no-op. Test a layout-only difference, punctuation in IDs, unplaced references, stale confirmation, invalid mappings and Cancel. Undo and Redo affect the import in one step.

## Open question

Whether to migrate selected existing placements requires a separate compatibility and wiring policy. Import alongside needs no migration decision.
