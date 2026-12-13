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

Index each existing editor snapshot once, including after paused edits. A confirmed pause keeps the acknowledged value. Show **Unknown** without a live run and **Stale** on a failed read or after two seconds without a confirmed observation while running. Guard restart and run transitions against late snapshots. Bindings are visual-only, undoable and preserved through Python interchange and ordinary definition edits. A removed member shows **Unknown**. Binding edits preserve the retained Scope. Executable edits follow existing invalidation.

## Acceptance criteria

- [ ] In 12 command → valve pairs, use two direct placements of one definition with opening overrides 0 and 1 and command 0.5. With `opening' = command - opening`, one 1 s Euler step makes both 0.5. Restart restores 0 and 1. Separately drive two occurrences of a shared subsystem from external values 0 and 1, and verify their exposed scalar openings show opposite states. Check glyphs and keyboard text with tags hidden. Pump 0, 1 and 0.5 show **Stopped**, **Running** and **Unknown**.
- [ ] A paused command edit leaves the measured opening unchanged. Check rejection of late snapshots, stale display and recovery, draft return, wire geometry, Undo/Redo and Python interchange. Edit equation, Transfer Function and Sampled Signal definitions and verify their bindings survive. Remove a bound member and check **Unknown**. Compare snapshot request counts, Scope traces and baseline with and without bindings.
