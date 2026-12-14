# 0063 · Expose reusable subsystem parameters

**Status** Done

**Dependencies** [0005](0005-compile-diagrams.md), [0024](0024-copy-paste-blocks.md), [0052](0052-import-saved-block.md), [0053](0053-independent-subsystem.md), [0054](0054-subsystem-ports.md), and [0062](0062-project-variables.md).

## Description

A reused controller can expose signals but tuning it requires entering the shared graph and editing child settings. [Reusable definitions](../docs/design.md#authoring-a-model)

## Goal

Give reusable subsystems named parameter defaults, per-placement overrides and bindings to child parameters.

## Proposed approach

Use finite defaults in the subsystem definition's existing `parameters` map. Add `bindings.parameters`, mapping each exposed name to a list of exact direct-child targets `{"instance": "child", "member": "gain"}`. A child subsystem forwards through its own public parameter. Reuse placement `parameters` and `parameter_refs`. A member has one explicit source among a literal, a project variable or a parent binding. Its declaration default applies when no source is specified. Reject duplicate or conflicting targets and undeclared names. The directional graph walk resolves these sources without introducing expression evaluation or arbitrary cross-graph references.

Place **Edit subsystem parameters** beside **Edit ports** in the placement inspector. The dialog edits shared defaults and exact local targets and identifies affected occurrences. Show per-instance overrides and owner/effective-value readback in the inspector. Replacing an existing literal or global source requires an explicit action. Detaching a parent binding restores the child's declaration default for every affected occurrence. Preview that effect and leave other targets intact. Refuse removing a parameter still used by any binding, override or reference, including in unplaced saved definitions. Extend the Python subsystem builder and editing methods to express the same operations.

Expand ownership once at compile time. Track the project variable or exact placed subsystem parameter that owns each forwarded member and leaf slot. Reuse the cold transaction from [0062](0062-project-variables.md) for both owners. Every expanded recipient, including intermediate and dormant recipients, participates in frozen-ancestor checks. Only active slots contribute compile-fixed rules, validation or writes. Direct edits to a bound member name its owner. Reuse controller-only paused `POST /parameter` and Python `edit_parameter`, with an expected generation required for exposed-parameter writes and optional for existing leaf calls. Read back confirmed values, owners and blockers in snapshots and immutable batch receipts. Restart retains committed runtime settings. Accepted samples and the saved document stay intact. Export uses saved values through the normal native and Wasm compiler.

Treat binding edits as one Undo action and apply ordinary retained Scope invalidation. Group selected targets by adding forwarding parameters on the new wrapper. Fork retains the full interface and bindings. A copied subsystem reuses its definition and retains its placement overrides or project references. Refuse a selection with an incoming parent parameter binding, and explain how to copy the owning subsystem or detach first. Imports compare the complete selected closure and enforce the project-variable match from 0062.

Use version 2 with the required feature `subsystem_parameters` when any saved subsystem declares parameters or parameter bindings. Compose it in sorted order with earlier features. Reject missing or inconsistent tags. Keep legacy diagrams without this feature executable. Rust `SubsystemBindings` literals gain an empty `parameters` map for old behavior.

## Acceptance criteria

- [x] Add a proportional parameter to the repeated PI controller and pass it through a wrapper. At index 0 with zero state, change only `pi128`'s gain from 2 to 3 N/m. Its live startup command goes from 5/3 to 5/2 N and `pi127`'s stays at 4/3 N. The earlier accepted row stays intact. Verify continuation and Restart with both solvers. [Benchmark fixture](../examples/large_model/benchmark.py)
- [x] Author a parameter and bind it to two child instances in desktop and narrow Chrome by keyboard. Set two placed overrides, forward through two levels and bind one owner to a project variable. Verify exact source labels for punctuation-bearing names, blocked direct writes, and confirmed paused changes through browser and Python. Reopen the actual saved file and verify values and existing Scope behavior.
- [x] Bind both Saturation limits through one owner and update them together. Reject conflicting ownership and prove rollback on a rejected bound or non-finite evaluation. Freeze a nested recipient, including a dormant child under a frozen parent. Verify whole-edit rejection with the exact path for both project and subsystem owners. Thaw and retry. An active fixed slot blocks tuning. An unfrozen dormant fixed slot does not.
- [x] Verify shared detach fallback, refusal to remove a used parameter, and cleanup when deleting a target. Group selected bound targets without changing effective values. Check fork, whole-subsystem copy, refusal to copy externally bound children, Undo/Redo and Python import. A missing or conflicting dependency changes nothing. Both exports match server names and values under Euler and RK4.
- [x] The 0062 server and exporters reject a new saved file, including declaration-only use in an unplaced definition. Current readers reject malformed tags and targets and accept exact combined tags. An unchanged version-1 model and a prior project-variable model retain their traces. Compare a no-subsystem-parameter run with `74e61da` for unchanged steady-state allocations and accepted values.

## Verification

The 256-axis PI wrapper matched direct leaf controls in both solvers through continuation, a second edit and Restart. At zero state, the live command for `pi128` changed from 5/3 to 5/2 N while `pi127` stayed at 4/3 N and the accepted row stayed intact. Real Chrome at 320–1280 px verified nested authoring, both owner types, keyboard and focus, saved-file reopen, partial and whole Group forwarding, copy and fork, detach fallback and Scope behavior.

Coupled limits committed together. Failed constraints and evaluations rolled back, and a dormant recipient under a frozen ancestor blocked both owner types. Active compile-fixed recipients blocked writes until reconfigured. Real C and Wasm hosts matched 858 named values against the server. The preceding release rejected the new feature, including unplaced declarations. Current execution rejected all 126 malformed variants.

Against locked `74e61da`, all 1,001 times, 2,050,048 full records and 9,009 projected records matched. Allocation counts and bytes matched across ten model and solver pairs. Passed 182 Rust checks including native and Wasm, 107 JavaScript checks, 57 Python checks, three benchmark validation tests and nine matched CPU/Metal cases.
