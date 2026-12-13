# 0054 · Edit exposed subsystem ports and bindings

**Status** Done

**Dependencies** [0022](0022-draft-undo-redo.md), [0034](0034-mux-demux-vector-wires.md), [0046](0046-live-symbol-states.md), [0049](0049-edit-input-branch.md), and [0053](0053-independent-subsystem.md).

## Description

Grouping creates exposed ports automatically. Authors need to revise that interface as the surrounding diagram evolves. [Subsystem aliases](../docs/design.md#compiled-diagrams)

## Goal

Add, rename, rebind or remove an exposed port from the editor without breaking its callers.

## Proposed approach

Add a draft **Edit ports** form with separate input and output lists and exact internal endpoints. An input binds to zero or more targets and an output to exactly one source. A single form can check a rename or transfer between inlets against the final interface. Reject duplicate names on the same side, wrong directions and multiple drivers from local wires or bindings.

On rename, use the original side and ID to update root and saved parent wires and bindings, including unplaced parents. Keep enclosing alias names and update an exact symbol binding. Refuse removal while a wire or enclosing binding uses the port. If only a symbol binding uses it, warn and clear that binding on confirmation so its status becomes **Unknown**.

Keep referenced scalar and fixed-width vector contracts, including width one. Scope-only and empty inlets accept any shape independently at each use. Allow a flexible inlet to narrow only if every saved caller still fits through nested aliases and sibling targets. Check generated output lane names for collisions. Check executable cycles at run creation.

Preview affected occurrences and name unplaced parent definitions. Point to **Make independent** for a one-station edit. Recheck the candidate before one Undo action. A committed change invalidates the retained Scope and pin. Cancel, unchanged forms, stale references and errors preserve them and history.

## Acceptance criteria

- [x] In Chrome rename `pi / error` to `command/error` in the benchmark. Both inner inputs retain their signal. Wires to `pi127` and `pi128` and an unplaced parent's binding update. Rename `pi / command` behind that parent's `axis force` alias and verify `axis force` stays public. Check preview, refused removal, unchanged values, Python round trip and Undo/Redo. [Benchmark fixture](../examples/large_model/benchmark.py)
- [x] Rebind a connected vector output to a same-width source and keep its taps. Add, rename and remove an otherwise unused symbol-bound output. Confirm the warning and **Unknown** result. In a nested Scope-only inlet with scalar and width-two drivers, allow a flexible rebind and reject scalar narrowing. Allow narrowing when every caller is scalar, including unplaced callers. Reject a vector `bus` beside a scalar `bus[1]`. Cancel and rejection preserve draft, history, pin and retained Scope.

## Verification

- The shared benchmark rename updated all 512 directed wire endpoints and preserved the unplaced parent's `axis force` alias. Python and Chrome preserved the saved bindings and layouts, including after Undo/Redo. After mapping the renamed output, all 264,192 readings per solver were bit-identical across 129 accepted samples.
- Chrome at 320–1,280 CSS px verified exact name swaps, vector tap preservation, symbol binding removal to **Unknown**, and atomic shape rejection through nested and unplaced callers. Flexible rebinds with mixed callers and narrowing with scalar callers passed. Preview refresh caught changed callers beyond the 512-occurrence display limit. Cancel, rejection and unchanged forms preserved Redo, the pin and Scope. [Editor workflow](../docs/graphical-editor.md#edit-exposed-subsystem-ports)
- The locked build, formatting, strict Clippy, 89 JavaScript, 145 Rust, 49 Python and three benchmark validation tests passed. The release 256-axis and nine CPU/Metal comparisons passed.
