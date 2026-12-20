# 0100 · Give the diagram the full editor window

**Status** Done

**Dependencies** [0015](0015-block-library-panel.md), [0041](0041-diagram-viewport.md), [0042](0042-compact-diagram.md), [0047](0047-library-sections.md), [0048](0048-repeat-placement.md), [0055](0055-check-diagram.md) and [0095](0095-scenario-editor.md).

## Description

The [editor](../src/bin/server/editor/index.html) stacks a title, document controls, solver settings, workspace selector and library above a height-limited diagram. Around 800 CSS px the drawing controls wrap after Names, crowd the left edge and show 100% twice. Fit can leave a small graph against the top left.

## Goal

Open directly into a large working diagram. Show tools when requested, preserve the [top library](../docs/graphical-editor.md#build-and-save-a-diagram) and make the current graph, mode and next action easy to find.

## Proposed approach

### Window and tools

Use the full browser content area in [editor CSS](../src/bin/server/editor/style.css). Give a slim app bar and contextual drawing controls their natural height and the active workspace the remaining space with zero minimum grid sizes. Remove the page margins, max width and diagram height caps. Scroll the viewport and long tool contents locally. A separate fullscreen mode would leave the default clutter intact. Shrinking every control would still wrap on laptops.

Keep workspace switching, Draft identity and **Create run** easy to reach. Group New, Open and Save under File, checks, variables, experiment, scenarios and the observer under Tools, and the existing solver form under Run settings. Keep attachment state and actionable errors evident when closed. Preserve native form submission and reveal and focus invalid fields, including adaptive settings. Keep small controls legible with a light neutral surface, fine separators, consistent line icons with accessible names, clear focus and a distinct primary action. Refine the grid, card headings, ports and wire contrast in Full and Compact while retaining the [routing and selection cues](../docs/design.md#simulation-server-and-clients).

Use one nonmodal disclosure pattern throughout the editor. Prefer native auto popovers with ordinary buttons, labels, Tab order, outside dismissal and Escape. Share any focus or positioning code needed across tools. Keep a single instance of each existing control and its state. Separate availability in [updateRunControls and switchWorkspace](../src/bin/server/editor/app.js) from whether a tool is open. Close obsolete surfaces when switching contexts. Escape dismisses the top surface once, without reaching canvas shortcuts. Restore focus to the trigger or the intended new target, including after a nested dialog. Keep existing modal editors and port actions working. A new asset needs a route in [editor.rs](../src/bin/server/editor.rs).

**Blocks** opens a bounded, scrollable panel across the top of the diagram with search, sections, starter settings, reusable definitions, authoring and import. This replaces the always-open default of 0015. Offer a direct way to add a block or open JSON on the empty canvas. Clear those prompts when armed. After a valid choice close the library, focus the canvas and identify the armed action, including Repeat and Done. An invalid choice leaves the relevant field visible. Preserve keyboard placement, cancellation, search state and recursion checks.

### Diagram

Arrange path and navigation at the start of a single row and presentation and edit actions at the other end. Respond to the actual drawing width. Move secondary actions and long ancestor lists behind labeled controls before a group wraps. Keep Undo, Redo, Find, Back, Up, Names, Auto layout and selection actions reachable. Give insertion, diagnostics and pinned paths concise indicators with access to full details. Allow a single-selection inspector to close and reopen without deselecting. Use a scrollable side pane where space permits. [0106](0106-narrow-inspector.md) replaces the narrow overlay with a pane that leaves the diagram controls visible. Avoid stealing focus or changing geometry mid-gesture.

Anchor zoom and Fit together, for example in a lower corner outside the scaled surface. Make the single current percentage reset to 100%. Keep Focus selection. For Fit, measure the usable canvas after any docked inspector, allow routing margins and use [centered scroll and focus padding](../src/bin/server/editor/viewport.js) on both axes. The current unpadded Fit clamps negative scroll at the origin. Keep 25–100% Fit, 25–200% manual zoom and scroll at the floor. Measure real card bounds. View changes leave both saved layouts and Undo intact.

Frame a populated saved model once when Diagram first becomes visible, including a preset that starts in Mimic or Operator panel. Wait for a measurable viewport. Do not repeat this on polls, workspace returns or Back, or override an explicit navigation target. A new empty graph starts at 100%.

Make newly visible space left of or above the layout origin usable for ordinary library placement. Clamping a negative click to the origin would put the block elsewhere. Convert the actual click through the viewport transform. When needed, translate the active graph's positions and the new point together by the minimum offset on each affected axis to keep coordinates valid. Compensate the view so existing blocks stay put on screen and the new block lands at the click. Preflight the [layout bounds](../src/bin/server/editor/model.js) before any mutation. If translation would exceed `maxLayoutCoordinate`, report the limit and preserve the draft. Capture translation and placement in one [history entry](../src/bin/server/editor/history.js). Leave other presentations and graphs alone. Framing, panning and cancelling never translate a saved position.

Use the same shell for every workspace. Until 0101 and 0102 replace their tool layouts, allow existing run controls, monitor, panel, journal and Mimic to scroll into reach. Update the [editor guide](../docs/graphical-editor.md) with the new paths.

## Acceptance criteria

- [x] In real Chrome at 1366 × 768 and 1920 × 1080, measure the visible Draft diagram with tools closed on an empty draft and the motor example. The viewport occupies at least 95% of window width and 80% of height without page scrolling. Check screenshots at effective drawing widths of 780, 800 and 850 CSS px, including Compact with Names. Navigation and actions balance across one row, there is one zoom percentage, and no clipped or stranded controls.
- [x] At 320 × 568 and 844 × 390, switch views, browse long paths, scroll a large library, edit a selected block and reach the last item in each tool with keyboard and touch. Check visible focus, Escape, outside dismissal, nested dialog return and resize with a tool open. No unintended placement, lost selection or horizontal page scroll.
- [x] From empty, place and wire Constant and Integrator by keyboard and pointer. Try invalid Scope count, Repeat, import, cancellation, branch insertion, grouping, Copy/Paste, Undo/Redo and Save/Open. Check an unwired input, follow its diagnostic and go Back. Verify project variables, plan and scenarios dialogs, failed solver validation with settings closed, and successful Create run and Return to draft.
- [x] Fit a small graph near the origin and a wider connected graph at desktop width with the inspector open and closed. When the bounds fit, their midpoint lies within 4 CSS px of the usable canvas center on both axes. Check oversized scrolling, pan, drag, marquee, wiring and placement after zoom. Focus selection, signal pin, both layouts and retained Scope survive view changes. Run `node --test tests/editor_model.mjs` and cover changed viewport math.
- [x] Check first framing after Open JSON and first Diagram reveal from the station preset. A manual zoom and pan survive switching away and back. At non-unit zoom place an ordinary item in left, top and corner padding. Repeat the test using **Repeat**. The new block starts at the click within 2 CSS px. Prior blocks stay within 2 CSS px of their original screen positions when there is no change to the viewport size. One Undo restores the exact old positions and removes the item, Redo restores the placement, and Save/Open retains it. Check the inactive layout and a second graph remain unchanged. An overflowing translation or cancelled placement changes no definition, position or history.
- [x] Exercise the existing Live, Playback, monitor, observer, Operator panel, journal and three-reservoir Mimic paths before handing off. Record viewport measurements and browser results.

## Verification

Chrome 159 showed the same Draft canvas on an empty graph and the DC motor. At 1366 × 768 the visible area grew from 1328 × 139 to 1366 × 666 CSS px. At 1920 × 1080 it reached 1920 × 978. At 800 × 630 it grew from zero visible height on opening to 800 × 528. The document stayed within the window. Full and Compact with Names kept a single drawing row at widths 780, 800 and 850 and with the inspector docked at 788, 808 and 858 px.

Keyboard, pointer and emulated touch checks covered 320 × 568 and 844 × 390, seven nested subsystems, 70 library definitions, tool resizing and dismissal, nested dialogs, inspector editing, invalid settings, diagnostic links and Back. Other checks covered import, Repeat, group and clipboard actions, insertion, zoomed marquee and dragging, wiring, pinning, Save/Open and retained Scope. Python ran the downloaded pilot with a gain on the disturbance input. Editor and Python readings matched at the original, resumed and restarted samples.

Fit centered seven fixture shapes within 0.5 px with the inspector open and closed. All six non-unit margin placements and their Undo, Redo and Save/Open checks passed. The other layout and subsystem survived. Overflow and cancellation left history intact. The station preserved manual pan and zoom after workspace changes. Live, Playback, the monitor, independent observer, panel, journal and Mimic worked with a four-second trace.

Independent review found hidden navigation targets behind a narrow inspector, incorrect scrolling from the last journal row and ports covered by the zoom controls. The fixes passed focused browser checks. Fit now considers the actual overlap between block rectangles and tools, and scrolling exposes the lower ports at the zoom floor.

Locked debug and release builds, 292 Rust tests including the opt-in Wasm checks, the standalone C host, 185 Node tests, 116 Python client tests and three benchmark validation tests passed. All nine scalar, SIMD and Metal benchmark outputs passed verification.
