# 0106 · Keep the selected block in view with Inspector open

**Status** Done

**Dependencies** [0100](0100-diagram-workspace.md), [0104](0104-responsive-diagram-fit.md) and [0105](0105-fit-presentation-switch.md).

## Description

Open `/editor?example=dc-motor` at 677 × 630. Compact fits all nine blocks with names at 94%. Select DC Motor at the right and open **Inspector**. The 340 px sheet covers the entire selected block and the zoom controls. Closing it to see the target interrupts editing.

## Goal

Show the selected block, diagram controls and editable fields together on a narrow screen. Keep the [on-demand Inspector](../docs/design.md#simulation-server-and-clients), the user's view choices and the desktop workflow.

## Proposed approach

Use the existing [workspace grid](../src/bin/server/editor/style.css) and [single Inspector](../src/bin/server/editor/index.html). At up to 850 CSS px wide, replace the absolute sheet with a bounded row below the drawing. A side column at 677 px would leave only about 365 px for the diagram, pushing Compact below the 75% name threshold. An overlay that changes sides can still hide wires, tools or the next target.

Allow about 36% of the workspace height for the pane and put the view controls 8 px from the bottom of the drawing. A 42% pane would leave 286 px for the canvas at 677 × 630 in Draft. With that height the zoom controls would overlap Load Step at 75%, so the fit would shrink to about 58% and hide the block names. Allow a short form to use less space. Keep the heading and Close available above a locally scrolling body. Give long labels and form controls room to wrap within the pane. In short landscape windows such as 844 × 390, use the existing side layout when there is room for both columns. A simple width and height query is sufficient. Keep the narrow open and dismiss behavior in both arrangements. Above 850 px leave the desktop column and defaults unchanged.

In a wide bottom pane, the existing full-width rows leave about 530 px between the motor's `b` label and its input at 677 × 630. Use the width for two label and control pairs per row where they fit. Keep each short caption close to its own control and leave a clear gutter between pairs. Apply this to simple numeric fields and the equipment symbol and tag. Keep the existing labels and controls in document order so Tab follows the rows from left to right. Preserve full rows where needed for long captions, notes, binding controls and compound forms. Keep a single column on phones and in the side pane.

Let the [editor's viewport observer](../src/bin/server/editor/app.js) fit the available drawing after the grid settles. Use the same scale, routing and overlay checks as **Fit**. In a manual view keep the scale and existing scroll where possible. The current opening path calls `keepSelectionVisible()` for horizontal movement alone. Check both axes after the pane takes space. Move only as needed to reveal a clipped selection, prioritizing the title when the card is oversized. Account for the zoom tools over the bottom corner. Avoid competing with a pending fit, moving the view during gestures or repeatedly scrolling back to the selection on polls. Ignore hidden workspace measurements.

Keep the existing single-selection rules, explicit open or closed preference, focus handling and Escape order. Keep narrow dismissal on Find, Back, Focus selection and placement. Resizing must reuse the open form and preserve its edits and focused field. When the form changes size, scroll the Inspector body only as far as necessary to reveal that field. The pane's own scroll padding leaves the focus outline visible. Update the [editor guide](../docs/graphical-editor.md#navigate-a-large-diagram) with the narrow layout.

## Acceptance criteria

- [x] At 677 × 630, scroll to DC Motor's instance parameters. All six inputs fit in three visible rows without increasing the pane height. Check that `b`, `j` and `ke` sit closer to their own values than to neighboring controls. Tab follows the visible order. Check the equipment symbol and tag, a long parameter name, and a bound field with its note. No clipping, overlap or horizontal scrolling.
- [x] In a browser at 677 × 630, repeat the [motor case](../examples/dc_motor.json). With Inspector open, all nine Compact cards fit, **Names** stays legible at 75% or above, DC Motor remains selected, and its title and zoom controls pass pointer hit tests. Explicit Fit matches the automatic view. Repeat with the lowest block, Load Step. Close and Escape restore focus to the toggle, retain selection and give the space back to the diagram.
- [x] Check 320 × 568, 390 × 670, 800 × 630 and 844 × 390 with a short form and a long form. Reach the last field and Close by keyboard and pointer. Check that the controls are unobstructed at touch-sized viewports and record the input devices tested. Scroll fields independently without page overflow. After scrolling a narrow pane, select a different block and verify its heading is visible. Closing and reopening the same pane keeps the scroll position. Resize across 850 and 851 px while editing. Preserve the focused field, input and open preference. Repeat from 677 × 630 to 844 × 390 while editing the last instance parameter. Check that the active input is visible without tabbing again. Verify automatic desktop docking at 1366 × 768.
- [x] At manual zoom and nonzero scroll, open Inspector near the lower or right edge. Reveal the selected title without resetting zoom. A subsequent manual pan stays put. Exercise Find, Back, Focus selection, placement and Escape on a narrow screen. No lost navigation target, unintended placement or history entry.
- [x] Check an open pane through a workspace switch and hidden resize, Live updates and Playback inspection. Opening, resizing or closing it leaves the run, selected frame, Scope and saved positions alone. Run `node --test tests/editor_model.mjs` and record the browser sizes, scales and visibility checks.

## Verification

In the in-app browser at 677 × 630, opening Inspector in the fitted Compact motor example reduced the drawing to 677 × 321 at 77%, down from 94%. All nine blocks and their short labels fit. The return wires stayed within the canvas. The selected title and all five view buttons passed pointer hit tests for both DC Motor and Load Step. Explicit Fit matched the automatic view. Escape and Close retained the selection and returned focus. At manual 100% the view scrolled to reveal Load Step and subsequent panning held. Find, Back, Focus selection and cancelling placement kept the expected targets.

The six motor coefficients fit in three rows in Tab order. A long parameter name and a bound field with a note fit without horizontal overflow. Resizing across 579 and 580 px and 850 and 851 px preserved the active input. After rotating from 677 × 630 to 844 × 390 the pending value 1.625 remained focused and visible 8 px from the pane edge. Reopening DC Motor restored its 139.5 px scroll position. Changing to Load Step started at the top, as did changing the selection with the pane hidden.

At 320 × 568, 390 × 670, 800 × 630 and 844 × 390, Tab reached the last action in both Command and DC Motor. The final control and Close passed pointer hit tests. The form scrolled independently and the page did not overflow. At 1366 × 768 Inspector docked on the right. Checks used pointer and keyboard input at simulated viewport sizes. Physical touch and screen readers were not tested.

A hidden resize in Operator panel restored the selected motor in Live. Playback kept frame 0 with the server paused at 3 s, the same block positions and all 3,073 accepted samples in Position Scope. The fitted diagram kept all nine blocks at 44%, 56%, 100% and 63% in the open Playback pane at widths 320, 844, 1366 and 677 px respectively. Independent review checked fitting, scroll restoration and focus across form changes.

Locked debug and release builds, 292 Rust tests including opt-in Wasm checks, the standalone C host, 190 Node tests, 116 Python client tests and three benchmark validation tests passed. All nine scalar, SIMD and Metal benchmark outputs passed verification.
