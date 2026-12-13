# 0046 · Show live states on equipment symbols

**Status** Open

**Dependencies** [0042](0042-compact-diagram.md) and [0045](0045-equipment-symbols.md).

## Description

In a run the operator needs to see actual valve position and pump operation at a glance. [Live observations](../docs/http-api.md#read-and-control-a-run)

## Goal

Bind an equipment symbol to a model property and show each instance's current state. [Editor run behavior](../docs/design.md#simulation-server-and-clients)

## Proposed approach

In the draft inspector, let a Gate valve or Pump definition choose a scalar output or declared continuous state. A subsystem can use an exposed scalar output. Save the binding kind and member in the definition's optional version-1 appearance metadata. Resolve it using each card's full instance path. Fixed profiles avoid ambiguous mapping formulas and keep the authoring control to one property picker.

For a valve, show green **Open** at 1, red **Closed** at 0, and **Partly open** between them. For a pump's actual running flag, show green **Running** at 1 and **Stopped** at 0. Show **Unknown** for an unbound, missing or invalid reading, including a pump flag other than 0 or 1. Use distinct shapes and status text on focus, hover and in the inspector even with tags hidden. Keep card and terminal geometry.

Index each existing editor snapshot once, including after paused edits. Pause keeps the acknowledged value. Show **Unknown** without a live run and **Stale** on a failed read or after two seconds without a confirmed observation. Guard restart and run transitions against late snapshots. Bindings are visual-only, undoable and preserved through Python interchange. Scope keeps its accepted samples and baseline.

## Acceptance criteria

- [ ] In Chrome, use 12 command → valve pairs sharing a valve definition, command 0.5 and opening alternating 0 and 1. Check opposite glyphs and text in reused subsystems with tags hidden and by keyboard. With `opening' = command - opening`, one 1 s Euler step shows 0.5 for both initial positions. Restart restores 0 and 1. Test state and scalar output bindings. Test a pump output of 0, 1 and 0.5 for **Stopped**, **Running** and **Unknown**.
- [ ] Exercise a paused command edit with unchanged opening, delayed old-generation response, connection failure and recovery. Check stale and unknown display, draft return and unchanged wire geometry. Save/Open via Python with Undo/Redo and an invalid binding. Compare snapshot request counts and Scope traces and baseline against the same run workflow without bindings.
