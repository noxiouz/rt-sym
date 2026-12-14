# 0067 · Plot phase portraits in Scope

**Status** Open

**Dependencies** [0016](0016-oscilloscope.md), [0025](0025-compare-scope-runs.md), [0026](0026-zoom-scope-plot.md), and [0027](0027-scope-measurement-cursors.md).

## Description

For two signals such as position and speed, the trajectory in signal space can expose behavior that is hard to see in two time series.

## Goal

Add an XY view to an existing Scope tab using two of its assigned channels, with accurate inspection, zoom and a comparable pinned baseline.

## Proposed approach

Add a Time/XY choice and two channel pickers keyed by exact Scope identity. Keep view state local to the tab. Build a trajectory from finite X and Y values on the same accepted trace row in acceptance order. Break the curve on a missing pair or a gap. Sorting by X would lose the direction and can falsely connect separate segments. Use the existing selected trace and apply the same projection independently to a compatible pinned baseline, with its own accepted times and descriptive label. Show a visible unavailable state for an incompatible baseline.

Fit XY over the full extent of both plotted axes. Adapt existing zoom and clipping while keeping XY ranges separate from Time ranges. The existing sample slider still selects an accepted index and displays its model time and exact X/Y readings. Retain Time-mode measurement cursors across a switch and show them only in Time mode. [Simulation server and clients](../docs/design.md#simulation-server-and-clients)

## Acceptance criteria

- [ ] Plot two 1 Hz Sine signals in quadrature at quarter-second steps. Inspect the accepted sequence `(0,1), (1,0), (0,-1), (-1,0), (0,1)` within absolute tolerance `1e-12` and confirm the curve follows that order. Use distinct channels even when they show the same source or have similar labels.
- [ ] Pin a run and compare a current run with different time spacing and extent. Verify each curve uses pairs from its own rows. Test gaps, missing channels, one point and flat ranges. Switching views or zooming adds no trace requests or mutations.
- [ ] In real Chrome at desktop and narrow widths, select channels and inspect any accepted point by keyboard. Check repeated Fit and zoom, unchanged Time range and cursors on return, and generation/Restart isolation.
