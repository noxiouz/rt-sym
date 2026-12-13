# 0054 · Edit exposed subsystem ports and bindings

**Status** Open

**Dependencies** [0022](0022-draft-undo-redo.md), [0034](0034-mux-demux-vector-wires.md), [0046](0046-live-symbol-states.md), [0049](0049-edit-input-branch.md), and [0053](0053-independent-subsystem.md).

## Description

Grouping creates exposed ports automatically. Authors need to revise that interface as the surrounding diagram evolves. [Subsystem aliases](../docs/design.md#compiled-diagrams)

## Goal

Add, rename, rebind or remove an exposed port from the editor without breaking its callers.

## Proposed approach

Add a draft **Edit ports** form with exact names, separate input and output lists, and internal ports to choose from. An input binds to zero or more targets and an output to exactly one source. Reject duplicate declarations, wrong directions and inputs already driven elsewhere. The form changes only the selected definition's interface.

On rename, update same-direction references to that definition in root and every saved graph, including enclosing bindings and unplaced parents. Preserve their own exposed aliases. Update a live symbol binding on the renamed member. Refuse removal while external wires or bindings reference the port. For a referenced port, allow rebinding only within its existing scalar, fixed vector width or flexible shape. This avoids narrowing a caller's accepted signal shape. Resolve shapes through nested bindings and reject inconsistent fan-out and collisions with generated lane aliases. Keep executable cycle checks at run creation.

Preview affected occurrences before confirming a shared edit, including named unplaced parents. Point to **Make independent** for a one-station edit. Apply the interface and reference updates in one Undo action. Cancel, stale references or validation errors leave the draft intact.

## Acceptance criteria

- [ ] In Chrome rename `pi / error` to `command/error` in the benchmark. Both bound inner inputs retain their signal. Wires to `pi127` and `pi128` and an unplaced parent's exposed binding update. Check the preview, refused removal, unchanged values, round trip through Python and one Undo/Redo. [Benchmark fixture](../examples/large_model/benchmark.py)
- [ ] Add and remove an unused output. Rebind a connected vector output to another source of the same width and keep all external taps. Verify a symbol binding follows a rename. Feed a nested Scope-only inlet with scalar and width-two sources in two occurrences. Reject narrowing it to Demux and reject exporting a vector `bus` alongside a scalar `bus[1]`. Cancel and rejection preserve the draft, history and retained Scope.
