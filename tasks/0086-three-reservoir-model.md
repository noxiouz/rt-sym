# 0086 · Model and verify a three-reservoir station

**Status** Open

**Dependencies** [0073](0073-hydraulic-block-library.md), [0074](0074-experiment-schedule.md), [0075](0075-event-alarm-journal.md), and [0076](0076-pumping-station-demo.md).

## Description

The next example needs an operator to distinguish storage, transfer, discharge, standby handover and an automatic process interlock.

## Goal

Deliver an editable three-reservoir model and fault plan with reusable equipment, independent analytical reference values and public Python replay.

## Proposed approach

Use the [hydraulic starters](../docs/hydraulics.md) inside tagged wrappers, with explicit signal paths and SI units. Give source A, receiving reservoir B and service reservoir C areas of 10, 4 and 6 m², initial local levels of 2.5, 1.2 and 0.7 m, and bottom elevations of 0, 2.5 and 1 m above a common datum. P-101 and P-102 pump A to B using 3 m shutoff head and 1 s/m² resistance each. Feed the pumps the difference of absolute surface heads. XV-201 transfers B to C with 4 s/m² resistance and XV-301 discharges C to a fixed sink at elevation 1 m through 5 s/m². Both valves start fully open. A supplies finite stored water and has no inflow over this experiment. Use separately stored local levels and the Tank blocks' explicit inflow, outflow and area. Keep pressure/flow network solving and out-of-range empty/overflow behavior outside the demonstration's operating range.

While one pump runs in the nominal envelope, total pump flow is `0.5 + A - B` m³/s, where A and B in the expression are local levels in metres. Transfer and discharge are `(B - C + 1.5)/4` and `C/5` m³/s at opening 1. When both pumps are off, pump flow is zero. Use the same signed volume balances `10 A' = -qPump`, `4 B' = qPump - qTransfer`, and `6 C' = qTransfer - qDischarge` to derive an independent analytic oracle. The affine coefficients are constant between transitions, so augment the level vector by 1 and evaluate the matrix exponential on each interval. Locate the interlock time on the analytic B curve by independent scalar bisection. Include an integrated discharge total so `10 A + 4 B + 6 C + cumulative discharge` can be checked along every accepted row against 34 m³.

Request the primary pump initially. Use an Enable command and B high-level permissive for both pumps. A high-level relay inhibits both pumps at B ≥ 1.70 m and clears at B ≤ 1.55 m. A reproducible plan drops primary availability exactly at 0.5 s and restores it at 2.5 s. Standby requires primary unavailability and a continuously permitted 0.5 s on-delay. Use existing Boolean gates to prevent simultaneous commands and expose stable exact outputs for both pumps, both openings and flows, all levels, primary availability or loss, standby status and high-level interlock. Declare the primary-loss, standby and receiver high alarms. Provide block positions, Compact equipment tags and Scopes with legible units. Keep control logic and storage interfaces accessible in the draft.

Ship a saved model and plan, the Python replay entry point and reference workflow. Use event-aware RK4 at 1/64 s and a Dormand–Prince repeat with initial and maximum width 0.125 s, minimum 1e-6 s and absolute and relative tolerances of 1e-9. Replay through public Diagram, ExperimentPlan, run, samples and journal interfaces. Use a second fault plan restoring primary at 0.75 s to demonstrate cancellation of the standby timer.

## Acceptance criteria

- [ ] The fixed and adaptive baseline agree with the independent affine solution within 2e-7 m at 0.5, 1, 2.5 and 4 s. The expected A/B/C triples are `(2.4159290751,1.3457946498,0.7309993804)`, `(2.4159290751,1.2812090498,0.7616145346)`, `(2.2125962707,1.5884818377,0.8552674233)` and `(2.1114508907,1.6303464002,0.9507541735)`. Compare physical endpoints with identical experimental step constraints, or compare requested reference times offline without altering the baseline accepted grid. Check volume balance within 1e-8 m³ throughout and the positive-head operating assumptions at every recorded boundary.
- [ ] The primary loses flow at 0.5 s, standby delivers flow at 1 s, and primary resumes with standby off at 2.5 s. The high interlock trips near 3.5001005034 s within 2e-7 s and shuts both pumps through 4 s. At 1 s compare standby, transfer and discharge flows with about 1.6347200253, 0.5048986288 and 0.1523229069 m³/s. Check exact scheduled boundaries, chronological journal order, and no simultaneous commanded or measured pump flow at accepted samples. The shorter outage cancels standby and primary flow resumes at 0.75 s at about 1.6027990767 m³/s.
- [ ] Use installed Python to load and replay the shipped diagram and plan. In the browser open the diagram, follow its readable connections and Scopes, and verify each named reading, alarm target and unit. Both clients can edit and resave the unchanged numerical model without drifting from the reference.
