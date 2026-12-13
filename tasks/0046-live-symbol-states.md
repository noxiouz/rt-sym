# 0046 · Show live states on equipment symbols

**Status** Done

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

- [x] In 12 command → valve pairs, use two direct placements of one definition with opening overrides 0 and 1 and command 0.5. With `opening' = command - opening`, one 1 s Euler step makes both 0.5. Restart restores 0 and 1. Separately drive two occurrences of a shared subsystem from external values 0 and 1, and verify their exposed scalar openings show opposite states. Check glyphs and keyboard text with tags hidden. Pump 0, 1 and 0.5 show **Stopped**, **Running** and **Unknown**.
- [x] A paused command edit leaves the measured opening unchanged. Check rejection of late snapshots, stale display and recovery, draft return, wire geometry, Undo/Redo and Python interchange. Edit equation, Transfer Function and Sampled Signal definitions and verify their bindings survive. Remove a bound member and check **Unknown**. Compare snapshot request counts, Scope traces and baseline with and without bindings.

## Verification

- Chrome verified all 12 valve pairs, the exact 0.5 Euler result and opposite restarted states. Shared nested output bindings stayed occurrence-specific, width-one vectors were excluded, and pump flags 0, 1 and 0.5 gave the specified states. Color, glyphs and keyboard text worked with names hidden, including at 390 CSS px. Card and wire geometry stayed unchanged.
- Held and late replies exercised restart, run replacement, read and command failure, and recovery. Running readings became stale after about two seconds. Confirmed paused readings stayed valid past that interval. A missing or nonfinite reading left sibling states available.
- Bound and unbound runs each used four snapshot reads in the paired interval and returned the same 257 Scope samples and baseline. Binding Undo/Redo preserved the Scope and pin, Python preserved the metadata, and removing a bound member yielded Unknown. All three custom definition editors retained bindings. The locked build, formatting, strict Clippy, 67 JavaScript, 145 Rust, 39 Python and three benchmark validation tests passed. [Live states workflow](../docs/graphical-editor.md#live-equipment-states)
