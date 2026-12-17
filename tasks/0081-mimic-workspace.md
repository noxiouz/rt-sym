# 0081 · Author and save a separate Mimic workspace

**Status** Open

**Dependencies** [0021](0021-save-diagram-layout.md), [0022](0022-draft-undo-redo.md), [0064](0064-operator-panel.md), and [0078](0078-model-time-playback.md).

## Description

The computational diagram routes signals between executable blocks. The ordered operator panel shows instruments. An operator overview needs an independent artboard with room to arrange equipment, labels and process areas.

## Goal

Create, edit, save and reopen one freeform Mimic artboard with the browser or public Python builder. Render the same authored scene in the editor and a server observer.

## Proposed approach

Store optional versioned `mimic` metadata in the saved model beside the diagram layout and operator panel. Use one finite rectangular artboard, an explicit background, and an ordered array of items with stable IDs. Store geometry in artboard units so changes to viewport size, pan and zoom preserve authored coordinates. Start with plain text, background rectangles and separators, with constrained typography and paint values. Reserve typed item kinds for equipment, instruments and controls in their owning tickets. Add an explicit payload and item cap, initially 256 KiB of consistently encoded UTF-8 Mimic metadata and 256 placed items per model, with a documented dimension range and consistent browser and Python validation. Report unsupported versions and invalid geometry. A valid saved item should round-trip through either client without field loss. The Rust compiler and standalone export continue to use executable model fields and feature flags. Serve the same saved metadata with the existing read-only model route.

Add a distinct **Mimic** workspace and draft authoring mode. Let the user place, select, drag, resize, align to a visible optional grid, edit exact geometry, duplicate, reorder and delete items using real pointer and keyboard events. Provide a labelled item list and inspector, plus Fit artwork and pan or zoom so a large artboard can be inspected on a small screen. Commit one undo unit per gesture or inspector action. A presentation edit must preserve computational layout, topology, running model and retained Scope associations. Use a restrained instrument-panel design with readable typography, meaningful hierarchy and editing handles only in the authoring view. Keep the opened viewport separate from the saved item geometry. Reuse existing draft file/history mechanisms and one shared viewer for preview, editor run and standalone observer. The latter two render the saved run model as supplied at creation.

Add public Python helpers to read a detached mimic document and replace or build it with validated artboard and item data. Keep old diagram files readable and omit empty Mimic metadata when the user removes the workspace. [Authoring a model](../docs/design.md#authoring-a-model)

## Acceptance criteria

- [ ] In Chrome, use the mouse to place overlapping backgrounds and labels, move and resize them, then use the keyboard to change geometry, layer order, duplicate and delete. Undo and redo each action, including one long pointer drag. Verify the same position and stacking after Fit, pan, zoom and Save/Open. On 320 px width navigate to a named item and inspect it without document-wide horizontal overflow.
- [ ] Open the browser-authored file from public Python, update a label and add an item, then save and reopen in the browser. Compare artboard dimensions, order, geometry, text, color and exact identifiers. Exercise old files and rejected malformed, oversized and unsupported metadata without partial scene replacement.
- [ ] Create a run from the same diagram with and without the mimic metadata and compare the accepted traces. Observe the saved scene under read-only credentials without editing affordances. Verify that a mimic-only draft edit preserves computational placement, signal pins and retained Scope baselines. If only Mimic has content, New or Open uses the normal unsaved-draft prompt before discarding it.
