# 0050 · Insert a block on one input branch

**Status** Done

**Dependencies** [0022](0022-draft-undo-redo.md), [0034](0034-mux-demux-vector-wires.md), [0042](0042-compact-diagram.md), [0047](0047-library-sections.md), and [0049](0049-edit-input-branch.md).

## Description

Inserting a block requires separate placement and rewiring. On a fan-out, only the receiving input identifies the branch to change. [Feedback semantics](../docs/design.md#feedback-semantics)

## Goal

Insert a compatible library block between the existing driver and one exact receiving input, as one reversible edit.

## Proposed approach

Offer **Insert block** in the wired input's actions. Filter the library to blocks with one declared input and one output that match both sides of the branch. This avoids ambiguous port choices and unfinished extra connections. Use existing starter creation and shared definition reuse. Keep the source and destination IDs independent of wire geometry. Suggest a free position near the receiver or let the user click a free position. Use the active Full or Compact geometry and viewport transform. Leave the other cards in place.

Recheck the driver, ports, wire shapes and subsystem recursion on commit. Splitting one edge adds no feedback path between existing blocks. The compiler checks instantaneous cycles inside definitions. For a bound inlet, confirm shared impact as in 0049 and replace just that binding target. If its accepted shape narrows, check all affected parent drivers and sibling bindings through enclosing inlet chains, even when the preview is truncated. Commit the instance, wiring and position together. Undo reverses the insertion. Cancel or failure preserves history and Scope. Success invalidates the retained Scope and pin as usual.

## Acceptance criteria

- [x] In Chrome insert a reusable Gain preset to 2 at `Speed Scope (rad per s) / Measured`. At RK4 index 384 Measured goes from 2.8987432365 to 5.7974864730 rad/s, Setpoint stays 3.1203324081 rad/s, and feedback stays identical. Test suggested and pointer placement at zoom in Full and Compact, topology invalidation and one Undo/Redo. [Motor reference](../docs/dc-motor.md#headless-verification)
- [x] Shared insertion preserves sibling targets and outer wires. Refuse scalar Gain atomically when another occurrence drives the shared inlet with a vector, even outside the preview. Reject recursion, width mismatch or stale endpoints. Cancel and 0049 same-driver rewiring preserve Redo, pin and Scope. Check legal feedback and the run-creation diagnostic for an internal instantaneous cycle.

## Verification

- Chrome verified suggested and pointer placement in zoomed Full and Compact views, with one Undo and Redo. The saved motor run matched the RK4 reference at index 384. Python confirmed bit-identical values for all 5,390 existing readings and identical final states. All 385 inserted readings doubled. [Editor workflow](../docs/graphical-editor.md#build-and-save-a-diagram)
- Shared inlet checks preserved sibling targets and outer wires. Vector drivers beyond the 512-occurrence preview and in unplaced definitions blocked incompatible insertion. Cancel and same-driver rewiring preserved Redo, the pin and Scope. Create run accepted the stateful feedback case and reported the instantaneous cycle.
- The locked build, formatting, strict Clippy, 77 JavaScript tests, 145 Rust tests, 39 Python tests, three benchmark validation tests and release benchmark checks passed.
