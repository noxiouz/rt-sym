# 0075 · Show an event and alarm journal

**Status** Open

**Dependencies** [0043](0043-find-diagram-instances.md), [0064](0064-operator-panel.md), [0070](0070-discrete-control-blocks.md), [0071](0071-localize-threshold-events.md), and [0074](0074-experiment-schedule.md).

## Description

When a pump changes state or a fault occurs, a trace shows the effect but may leave the cause buried in a nested graph.

## Goal

Read an ordered journal with model times and links to the exact affected placements in the editor. Make the same records available to Python and the read-only server observer.

## Proposed approach

Collect typed records at the server's transaction boundary, where the scheduler knows which transitions actually succeeded. Include successful relay, latch and timer transitions, applied scheduled setting groups and terminal batch failures. Allow named alarm declarations on exact scalar output selectors in the experiment plan, including a plan with no writes. Apply the plan's attachment and draft identity rules to alarm targets. A Boolean output of 1 raises the alarm and 0 clears it. At startup a true alarm raises once. A missing, inactive or non-Boolean reading is unavailable and cannot invent a raise or clear. This lets a diagram implement its own alarm logic with 0069 and 0070 instead of giving the journal another expression language. Deriving events from polled samples would miss short transitions and could not explain failed transactions. [Simulation server and clients](../docs/design.md#simulation-server-and-clients)

Store a bounded history for the current generation with monotonically ordered record IDs, model time, accepted index, kind, label and exact available paths. Distinguish a successful live edit at an existing boundary from an accepted sample. Failures reference the last accepted index and identify the attempted time when known. Rejected probes and failed transition plans produce no transition or alarm entry. Publish once after commit, including deterministic same-time ordering. Cap entries and retained bytes, expose eviction gaps, and reset cursors on Restart. No trace is transferred to read the journal. [Read accepted samples](../docs/http-api.md#read-accepted-samples)

Reuse the run's read credentials and the editor's instance Jump and Back. The observer displays exact paths with no owner access. Keep journal polling scoped to a visible view and fence outstanding responses on run or generation change. Standalone artifacts continue exposing accepted signals without a server journal.

## Acceptance criteria

- [ ] Schedule availability `1→0` at 0.375 s and `0→1` at 0.75 s. A named NOT-availability alarm raises at the first boundary and clears at the second. With a 0.25 s fallback timer, read its completion at 0.625 s. Verify one record per committed change, same ordered timestamps on replay, and exact Jump/Back on one of two identically named nested placements with distinct qualified paths.
- [ ] Force a failed scheduled transaction and an adaptive retry. Their rejected changes produce no phantom alarm or transition. Show the terminal failure once, with its accepted index. A scheduled availability recovery at a timer deadline creates no transient standby alarm. Exercise ring eviction, paging, stale replies after Restart, unavailable alarm sources, replacement of an alarm's original placement, observer authorization and no revision or sample changes due to journal reads.
