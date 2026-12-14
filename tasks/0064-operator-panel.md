# 0064 · Build a saved operator panel

**Status** Open

**Dependencies** [0017](0017-select-trace-signals.md), [0043](0043-find-diagram-instances.md), and [0046](0046-live-symbol-states.md).

## Description

An operator wants to monitor a handful of important measurements without navigating the wiring or opening multiple Scopes.

## Goal

Build one saved project panel with numeric displays, threshold lamps and needle gauges that show accepted measurements and their quality.

## Proposed approach

Use a responsive grid with add, edit, remove and keyboard reorder. Free-position drawing would add canvas and collision handling with little benefit for the first three instrument types. Each instrument has a label, optional units and an exact qualified scalar output or vector lane binding. Give lamps a finite threshold, distinctive state shapes and text. Give gauges a finite increasing range and a limited needle sweep. Keep the actual number visible if it is outside the configured range.

Save the panel as optional presentation metadata. Resolve bindings against the current run's qualified output names. Omit unresolved selectors from the single projected request for the latest accepted row so one instrument cannot block its neighbors. A paused live parameter edit can change a snapshot without changing that row. Reuse the existing observer model and run permissions. Show the row time and explicit pending, unknown or stale quality. An idle pause with a confirmed row stays valid. Fence replies from old runs and generations.

Use the editor’s exact instance paths. Remap a binding on an identity-preserving rename when the edit knows the correspondence. Persist unresolved bindings when the target is removed or its identity cannot be established. A new signal reusing the path requires deliberate rebinding. [Simulation server and clients](../docs/design.md#simulation-server-and-clients)

## Acceptance criteria

- [ ] Match position, speed and current instruments to the DC motor's accepted readings at index 384 with RK4 and `h = 1/1024 s`. Check lamp threshold and gauge out-of-range behavior. Repeat in a browser observing a Python-created run. [DC motor reference values](../docs/dc-motor.md#headless-verification)
- [ ] Save/Open, Python load/save and Undo preserve order, settings and qualified bindings. Check narrow layout and keyboard authoring. Preserve a retained Scope through panel-only edits.
- [ ] Test two nested occurrences, a vector lane, a known rename, delete and recreate with the same name, and a fresh rebind. Confirm valid instruments keep updating beside an invalid binding and that the invalid one remains unbound through Save/Open.
- [ ] Hold a delayed reply through Restart, then test paused idle, a paused live edit, failed reads and recovery. Verify the existing accepted value survives the live edit. Check quality, accepted index and model time without per-instrument polling.
