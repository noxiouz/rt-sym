# 0103 · Put the plot first in Scope and the connected observer

**Status** Done

**Dependencies** [0102](0102-mimic-workspace.md), [0010](0010-browser-observer.md), [0016](0016-oscilloscope.md), [0025](0025-compare-scope-runs.md), [0026](0026-zoom-scope-plot.md), [0027](0027-scope-measurement-cursors.md), [0067](0067-scope-phase-plot.md) and [0078](0078-model-time-playback.md).

## Description

The [shared observation page](../src/bin/server/observer/index.html) stacks headings, metrics, transport, trace details and tools above a capped plot. At 1366 × 768 a Scope can show only the first 80 CSS px of its 360 px chart before scrolling.

## Goal

See the complete graph, current position and selected channels on opening a wired Scope or plotting signals in a connected observer. Bring up comparison, inspection and measurement tools as needed. Preserve the [distinct viewer roles](../docs/design.md#simulation-server-and-clients).

## Proposed approach

### Shared page

Use the compact visual hierarchy and disclosure behavior from 0100–0101. Give the active workspace the remaining window area and let the canvas fill its plot region. Remove the width and height caps for the hosted page. Taller fixed charts alone push the axes farther below the fold. Reuse one [observer app](../src/bin/server/observer/app.js), transport and chart, with the existing route-specific capabilities.

- In **Scope**, keep the exact channel identity available, a compact color legend with access to Signals, sample count, Time/XY, Fit, Follow editor and current mode and position. Keep current and pinned curves distinguishable even with tools closed. Show the full source and lane for each channel on demand. Keep duplicate taps individually selectable.
- In **Observer**, keep manual Run ID, Observer credential and Connect visible when disconnected or attachment fails. After connection condense the form behind a reachable connection action. Keep the run identity, connection health, server status and time distinct from local Playback. Reuse the existing handoff, input clearing and manual replacement behavior. Keep Signals easy to find on an empty plot. Preserve Trace, Operator panel, Event journal and the fitted 0102 Mimic with local scrolling where needed.
- In **Run traces**, use the available iframe dimensions. Keep following the editor with no independent attachment or duplicate transport. Preserve the 0101 suspension behavior.

Present full run metadata, frozen and disabled paths, project variables, signal selection, Live and accepted tables and available state readings in bounded tools. Keep pending, disconnected, failed, inactive, incomplete history and out-of-range conditions apparent. Preserve signal selections and the existing data projection when a tool opens. Isolate new styles with a class on the hosted page. The [native viewer](../src/bin/observe_native/index.html) imports the same base stylesheet and chart code, and Mimic equipment trends share the renderer.

### Plot tools

Keep baseline management, exact range forms, axis settings and measurement readouts near the plot on demand. Use a nonmodal panel for [Measurements](../src/bin/server/observer/measurements.js) that stays open through chart clicks and drags. An auto-dismiss popover would close on the first A/B click. Keep the chart usable beside or above the controls, including on narrow screens. Preserve exact-time entry, signed differences, guide visibility and independent Time and XY limits. Use the existing canvas ResizeObserver, CSS-pixel transform and device-pixel backing size. Cancel an in-progress rectangle on geometry changes. Keep the accepted rows, baseline, anchors and cursor independent of resize and tool visibility. Update the [Scope](../docs/graphical-editor.md#plot-signals-with-scope) and [observer](../docs/browser-observer.md) workflows.

## Acceptance criteria

- [x] In Chrome at 1366 × 768 and 1920 × 1080, capture a wired Scope and a connected observer with two selected signals. With secondary tools closed the entire Time canvas, including both axes, is visible without scrolling, at least 90% of window width and 75% of height. XY uses the available height with readable axes. At 780–850 CSS px of available width check that each toolbar keeps related controls together on one row with no awkward gaps, even with long labels or an open pane. At 800 px width, 320 × 568 and 844 × 390 reach all relevant tools, values and long channel labels by keyboard and touch without horizontal page scroll. Check Escape, visible focus, resize and browser zoom.
- [x] Follow the [pilot comparison](../docs/graphical-editor.md#compare-the-pilot-with-a-pinned-run). Pin a baseline, Restart, open Measurements, place A and B with two clicks, zoom by drag, edit an exact anchor, close and reopen, and Fit. Guides and signed differences agree with the recorded samples. Check a cancelled drag, fixed limits, out-of-window selection, duplicate sources, retained Scope after Return to draft and invalidation on rewiring.
- [x] Use the [phase example](../examples/phase_portrait.json) with RK4 at 1/32 s for 512 steps. Turn off Follow editor and seek to 1 s. Index 32 reads 0.575709 m and −0.744674 m/s within 0.000001 in each unit. Swap XY axes, inspect both coordinates, then return to Time with its limits and anchors preserved. Resume Follow editor and verify the current editor frame, with a separate observer still independent.
- [x] Run the [observer checks](../docs/browser-observer.md#verify-in-a-browser) including manual attachment, failed handoff recovery, reconnect, no signals selected, suspended traces and Restart. Verify the three-reservoir Mimic fit, equipment inspection, panel and journal. An embedded monitor follows the editor after reopening. Viewer gestures issue no run commands.
- [x] Run `node --test tests/editor_model.mjs tests/native_observer.mjs`. Check that the [native viewer](../docs/browser-observer.md#native-host-feed) retains its connection form, plot, gap and sample controls and separate optional host controls. Exercise a native feed in a browser if the changes affect its shared styles or chart code.

## Verification

Chrome 159 showed both axes in a 1358 × 613 CSS px canvas at 1366 × 768 and 1912 × 925 at 1920 × 1080 in both Scope and the two-signal observer. Checks covered 320 × 568 through 1920 × 1080, 844 × 390, intermediate toolbar widths, 125% browser zoom, high pixel densities, keyboard, mouse and emulated touch.

The pilot showed 0.4482728311 m in the pinned run and 0.5936894238 m after changing the gain and restarting. At indices 901 and 125 the current and pinned differences matched the accepted rows, including reversed anchors. Drag cancellation, Fit, exact bounds, duplicate taps, Return to draft and invalidation after disconnecting a wire passed. The phase portrait at index 32 read 0.575708964 m and −0.744673619 m/s. Switching axes and views preserved the separate limits. The following Scope reached index 96 while a separate observer remained at 64.

With Python in control, keyboard inspection matched recorded rows at 0, 255, 256 and 257. Manual connection, failed handoff, replacement, retry, Restart, recorded states and held responses passed. Closing Run traces stopped snapshot and sample reads. When the editor advanced from 1300 to 1823, reopening resumed at 1301. Station checks covered all seven equipment cards, the Operator panel, journal and checkpoint branch. Viewer gestures issued no run commands. Review caught stale run details during refresh, hidden inactive labels, cramped legends, split numbers and lost keyboard focus. The reproductions passed after fixes.

A C host supplied a read-only native feed and a second feed with control enabled. Both retained indices 2177–2688 with the preceding gap. Pause, single step and lease revocation passed in the opted-in session. Locked debug and release builds, 292 Rust tests including opt-in Wasm tests, the standalone host, 188 Node tests, 116 Python client tests and three benchmark validation tests passed. All nine scalar, SIMD and Metal benchmark outputs passed verification.
