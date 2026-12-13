# 0054 · Edit exposed subsystem ports and bindings

**Status** Open

**Dependencies** [0022](0022-draft-undo-redo.md), [0034](0034-mux-demux-vector-wires.md), [0046](0046-live-symbol-states.md), [0049](0049-edit-input-branch.md), and [0053](0053-independent-subsystem.md).

## Description

Grouping creates exposed ports automatically. Authors need to revise that interface as the surrounding diagram evolves. [Subsystem aliases](../docs/design.md#compiled-diagrams)

## Goal

Add, rename, rebind or remove an exposed port from the editor without breaking its callers.

## Proposed approach

Add a draft **Edit ports** form with exact names, separate input and output lists, and internal ports to choose from. An input binds to zero or more targets and an output to exactly one source. Reject duplicate declarations, wrong directions and inputs already driven elsewhere. The form changes only the selected definition's interface.

On rename, update same-direction references in root and every saved graph, including enclosing bindings in unplaced parents. Preserve their public aliases and update a live symbol binding on the renamed member. Refuse removal while external wires or bindings reference the port. If removal only affects a symbol binding, warn and clear it on confirmation so its status becomes **Unknown**. For a referenced port, retain its scalar, fixed vector width or flexible shape on rebind. Resolve nested shapes and reject inconsistent fan-out and generated lane collisions. Check executable cycles at run creation.

Preview affected occurrences before confirming a shared edit, including named unplaced parents. Point to **Make independent** for a one-station edit. Apply the interface and reference updates in one Undo action. Cancel, stale references or validation errors leave the draft intact.

## Acceptance criteria

- [ ] In Chrome rename `pi / error` to `command/error` in the benchmark. Both inner inputs retain their signal. Wires to `pi127` and `pi128` and an unplaced parent's binding update. Rename `pi / command` behind that parent's `axis force` alias and verify `axis force` stays public. Check preview, refused removal, unchanged values, Python round trip and Undo/Redo. [Benchmark fixture](../examples/large_model/benchmark.py)
- [ ] Rebind a connected vector output to a same-width source and keep its taps. Add, rename and remove an otherwise unused symbol-bound output. Confirm the warning and **Unknown** result. Reject narrowing a nested Scope-only inlet driven by both scalar and width-two sources, and a vector `bus` beside a scalar `bus[1]`. Cancel and rejection preserve draft, history and retained Scope.
