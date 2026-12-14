# 0067 · Plot phase portraits in Scope

**Status** Done

**Dependencies** [0016](0016-oscilloscope.md), [0025](0025-compare-scope-runs.md), [0026](0026-zoom-scope-plot.md), [0027](0027-scope-measurement-cursors.md), [0034](0034-mux-demux-vector-wires.md), and [0066](0066-adaptive-integration.md).

## Description

For two signals such as position and speed, the trajectory in signal space can expose behavior that is hard to see in two time series.

## Goal

Add an XY view to an existing Scope tab using two of its assigned channels, with accurate inspection, zoom and a comparable pinned baseline.

## Proposed approach

Keep Time as the default. Add an **XY** choice in the wired Scope tab with keyboard-accessible X and Y pickers among the selected channels. Identify each axis by its receiving channel and lane plus the exact qualified source. Two different channels can use the same source. Initially choose the first two selected channels in display order. If a chosen channel is deselected or disappears, report the missing choice and keep the remaining choice. Keep the mode and pair local to this Scope. Use the existing selected trace. Switching view, axes or zoom does not change signal selection or request additional data.

Plot only finite X and Y from the same accepted row, in acceptance order. Break the line at a missing index or incomplete pair. Uneven model-time spacing alone does not create a gap. Sorting by X would lose direction and link unrelated portions of the path. Show channel names on or beside the axes, preserving units included in the names. Use a clear directional marker on a visible segment and distinguish the current path from the pinned path by line pattern and legend. Draw a compatible baseline from its own rows, checking both exact channel identities and sources. Explain when either selected channel was not captured while keeping the pin intact.

Reuse Scope fit, clipping, drag zoom and numeric range controls with XY labels. Fit both axes to the full paired extent. Keep Time and XY windows separate and clear only the XY range on an axis change. The sample slider keeps its index and displays actual accepted time and pair, with a point marker in XY. Use the existing nearest accepted baseline sample within its time extent, showing its own index, time and pair. Hide Time A/B controls in XY and restore them on return. Cancel an active plot gesture on mode change. Restart isolates new rows and keeps the compatible pin. Leave ordinary Observer and monitor views unchanged.

Bound drawing geometry to 8,192 retained points per trace. Cache the paired extent and stable drawing where possible. Above the limit, simplify in acceptance order, retaining extrema and breaking at gaps. Show that drawing is simplified and keep original rows available to the slider. Fit always uses the full paired extent. Short trajectories retain every point. [Simulation server and clients](../docs/design.md#simulation-server-and-clients)

Link `/editor?example=phase-portrait` using the existing guarded example loader. Supply a saved damped oscillator with `q' = v`, `v' = -q - 0.25*v`, `q(0)=1` and `v(0)=0`. Wire position in m and velocity in m/s to one Scope. Pre-fill RK4, `h = 1/32 s` and 512 steps. The guide shows how to create and start the run, select XY and inspect the inward clockwise trajectory.

## Acceptance criteria

- [x] Plot two 1 Hz Sine signals in quadrature at quarter-second steps. Inspect `(0,1), (1,0), (0,-1), (-1,0), (0,1)` within absolute tolerance 1e-12 in that order. Test two channels sharing one source, punctuation-bearing names and a vector lane. Deselection, reselection and swapping axes preserve exact identities and request only existing projection changes.
- [x] Pin a run and compare an adaptive run with different time spacing and extent. Each path uses its own rows. Inspection shows actual current and nearest baseline rows and an unavailable status outside overlap or for an uncaptured channel. Held replies after Restart cannot add old rows to the new path. Mode, axes, inspection and zoom changes add no trace requests.
- [x] Test XY clipping for backward and vertical segments, gaps, one point, flat ranges and extrema far from the first and last samples. On a 100,000-row fixture, count the bounded render geometry, check no gaps are bridged, and inspect exact rows missed by simplification. Fit, drag zoom and keyboard range controls work with overlaid runs. Time range, cursor anchors and inspected index survive the mode switch.
- [x] Open the phase-portrait example and run it in real Chrome at desktop and 320 px. Use the keyboard to select and inspect the pair. At index 32, time 1 s, compare against `(0.5757089567, -0.7446736186)` within 5e-8. Confirm clockwise motion and contraction through index 512 at 16 s. Keep the saved file usable through ordinary Open JSON and the existing editor and observer workflows.

## Verification

Quarter-second quadrature matched to 1e-12 for Euler, RK4 and Dormand–Prince. Chrome at 320 and 1280 CSS px verified repeated taps, vector lanes, independent adaptive and pinned rows, delayed Restart replies, keyboard zoom and preservation of Time cursors and ranges. The oscillator example reopened from its Chrome download and produced 513 accepted rows with maximum absolute RK4 error of 2.359e-8 against the analytic trajectory.

Independent clipping checks covered 83,521 directed segments. Chrome inspected omitted values exactly with 100,000 current and 50,000 pinned rows. The 1,000,003-row fixture retained 8,164 drawing points. All 160 reference Time renderings matched `9c1551b`. Passed 193 Rust tests including native C and Wasm, 122 JavaScript tests, 58 Python tests, three benchmark validation tests and nine matched CPU/Metal cases.
