# 0015 · Show the block library above the editor workspace

**Status** Done

**Dependencies** [0012](0012-graphical-editor.md).

## Description

The [graphical editor](../docs/graphical-editor.md) currently exposes the block library through a selector in the diagram toolbar. Put the library in a visible panel above the diagram and inspector.

## Goal

Let users see the available blocks and select one directly before placing it on the diagram.

## Proposed approach

Place one full-width library panel beneath the document toolbar and above the workspace. Show six labeled starter buttons with the existing schematic marks and a separate group of buttons for usable document definitions, including imported equations and saved subsystems. Use the existing mark for saved built-in definitions and the definition name as the button label. Compact buttons can wrap at narrow widths while remaining readable and focusable.

Selecting a library button arms the existing placement interaction. Indicate the selected block, then place it with a canvas click or with Enter on the focused canvas. Allow cancellation with Escape. Keep grouping and deletion in the diagram toolbar. Reuse the existing draft guard and recursion filter. A starter still creates a standard definition with a fresh ID when placed. A saved definition still creates an instance of that definition. Refresh the panel on document and graph changes and after returning from a run.

## Acceptance criteria

- [x] A new empty draft shows six directly selectable starter blocks above the diagram and inspector, with readable names and the corresponding schematic marks. Mouse placement and keyboard selection and placement work. Cancelling placement leaves the draft unchanged.
- [x] Opening a populated diagram and creating a subsystem updates the same panel with eligible definitions. Placing a saved definition reuses its ID, while placing a starter creates a fresh definition. In a nested graph the panel excludes definitions that would create recursive nesting.
- [x] At desktop and narrow widths, the panel remains above the workspace and every eligible choice is reachable. Placement is unavailable during a run. After an acknowledged return to the draft, the panel reflects the current document and accepts placement again.

## Verification

In Chrome, follow the [editor workflow](../docs/graphical-editor.md) with a new draft, then open a Python-produced model. The panel appeared above the diagram and inspector at desktop and 320 px widths. All six starter buttons showed their schematic marks. Click and keyboard activation each placed one block, and Escape cancelled placement without changing the document.

Imported and grouped definitions appeared in the panel, and opening a nested graph excluded recursive choices. In a narrow viewport all 97 eligible choices remained reachable. Definitions with different whitespace stayed distinguishable, and Python verified that the downloaded model retained the exact definition IDs and distinguished fresh starters from reused definitions. The panel was unavailable during a run and returned after the draft was reopened. The locked server build and all four editor model tests passed.
