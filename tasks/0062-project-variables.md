# 0062 · Share adjustable project variables

**Status** Done

**Dependencies** [0009](0009-python-client.md), [0018](0018-compiled-numeric-slots.md), [0052](0052-import-saved-block.md), [0056](0056-webassembly-export.md), [0060](0060-freeze-run-block.md), and [0061](0061-disable-block.md).

## Description

Tuning a value shared by several blocks currently requires separate overrides. [Model authoring](../docs/design.md#authoring-a-model)

## Goal

Declare one named scalar in a project, bind it explicitly to block parameters, and adjust it in the draft and during a paused run.

## Proposed approach

Add a top-level `project_variables` map from exact nonempty names to finite binary64 numbers, and a per-placement `parameter_refs` map from parameter names to variable names. Omit empty maps. Advertise `project_variables` as a required version-2 feature, in sorted order with `block_disable` when both are used. Reuse the header helpers and check the root and all saved graphs, including unused definitions. Support existing legacy JSON. Rust `Document` and `Instance` literals need empty maps for the new fields.

Use one explicit source per declared leaf parameter. Reject a literal override and reference for the same member, or a reference to an unknown variable. Attaching replaces the old instance override. Detaching writes the current saved variable value as a literal. The usual override reset restores the definition default. In draft, offer a compact project variable editor and show each bound member's owner in its inspector. Add Python draft methods for variables and bindings in the root or an exact saved subsystem graph. An edit inside a shared definition affects its occurrences. Make each edit one Undo step. Use existing retained Scope invalidation for executable edits and preserve the signal pin. Refuse to delete a referenced name anywhere in the saved graph. Import a selected definition only if its closure's referenced variables already exist in the destination with matching finite binary64 values. Import neither copies nor overwrites declarations.

Resolve referenced values before the existing effective parameter validators and slot lowering. Keep a reverse list of expanded occurrence paths and active slots for each variable. Implicit name matching would make lexical names affect unrelated blocks. Baking constants into the plan would prevent runtime adjustment. Exports use the saved resolved values through the same compiler. Use one internal transaction on resolved parameter slots that future subsystem parameter bindings can reuse.

Add a controller-only paused write, `POST /project-variable` under the run, with `name`, `value` and expected `generation`. Preflight every bound occurrence against frozen paths and reject the whole update with the qualified blocker if any is held directly or by an ancestor. Dormant recipients in disabled placements have no writable slots and their compile-fixed rules do not constrain a run. Any active compile-fixed recipient makes the entire variable read-only. Stage every proposed value together, validate each affected group against that candidate, then evaluate once at the current boundary. Commit only on full success. Leave accepted rows, clocks and histories intact. Include confirmed variable values and any qualified frozen or compile-fixed blocker in snapshots. Reject ordinary runtime edits of bound members with their owner. Restart retains committed variable values. Saved drafts and `GET /model` retain saved values.

## Acceptance criteria

- [x] Bind a Gain parameter in a shared definition driven by 3 and −2 in two placed occurrences. Change the global from 2 to 5 at pause. Live outputs change from 6 and −4 to 15 and −10, with the accepted row and a literal Gain unchanged. Exercise browser and Python edits, continuation and Restart. Verify readback, exact names such as `gain/β[1]` and `__proto__`, attach and detach, keyboard and narrow editor, Save/Open and Undo.
- [x] Bind both Saturation limits to one variable. Change both from 1 to 2 together. With an unchanged literal upper bound of 1, reject the same lower bound edit and preserve every consumer. Separately reject a finite edit making a reciprocal input zero. Verify unchanged live values, project values, accepted rows and any sampled histories. Check stale generation, running and observer rejection.
- [x] Freeze one bound occurrence directly and then through its enclosing reused subsystem. Attempt the same global edit and check the exact path and unchanged siblings. Thaw and retry successfully. Check a compile-fixed active consumer blocks the whole change. Check a dormant compile-fixed recipient does not block an otherwise valid edit, and its saved value applies on re-enable in a new run.
- [x] Reject malformed binding maps and header combinations, missing names, dual sources and deletion used only in unused definitions. The 0061 reader rejects declarations-only and bound version-2 files. Keep legacy files at version 1. Test combined tags, exact matching imported values, atomic conflict or missing declaration, and export parity for saved values in real C and Wasm under both solvers.
- [x] Compare the 256-axis no-variable run against `84bd288`. Accepted times and full and projected readings agree, and stepping performs no new allocations or name lookups.

## Verification

Chrome and Python changed the two shared Gain outputs from 6 and −4 to 15 and −10 while the accepted readings and literal Gain stayed intact. Chrome covered keyboard and focus at 320 px, Save/Open, Undo/Redo, Scope and pin behavior, and stale responses. Import tests checked exact values, including a one-ULP mismatch. Declarations and bindings preserved canonical feature tags and older readers rejected them. Real C and Wasm hosts matched all 402 checked values in both solvers.

Both solvers accepted the joint Saturation limit change and rolled back rejected limits and reciprocal evaluations. A dormant recipient under a frozen parent blocked the whole edit in both disabled modes, with the exact path and unchanged variable, live outputs and trace. Thaw restored editability. Compile-fixed active and dormant cases, histories, accepted batch receipts and Restart passed.

Against locked `84bd288`, all 1,001 times, 2,050,048 full records and 9,009 projected records matched. Allocation counts and bytes matched across ten model and solver pairs. Passed 177 Rust checks including native and Wasm, 105 JavaScript checks, 55 Python checks, three benchmark validation tests and nine matched CPU/Metal cases.
