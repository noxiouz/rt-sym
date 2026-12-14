# 0061 · Disable a block without deleting it

**Status** Open

**Dependencies** [0005](0005-compile-diagrams.md), [0034](0034-mux-demux-vector-wires.md), [0055](0055-check-diagram.md), and [0056](0056-webassembly-export.md).

## Description

Removing a block to compare configurations also removes its wiring and layout. [Feedback semantics](../docs/design.md#feedback-semantics)

## Goal

Save a disabled placement with its wires and configuration intact. Re-enable it in the draft when needed.

## Proposed approach

Store an optional executable setting on the placed instance. The default disabled mode supplies zero on every declared output and vector lane. Offer explicit bypass for one input and one output of the same concrete shape, including equal vector widths. Keep each exposed output name. Reject a bypass with an ambiguous or unwired input. Show the mode on the card and in the inspector. Keep original overrides and all endpoints through Undo, Save/Open and Python.

Lower the selected mode into the ordinary compiled dependency graph. A zero source needs no input and does not evaluate the disabled body. A bypass is a current-input dependency and must pass the usual cycle check. A visual-only flag would let the block keep affecting the model. Keep checking declared ports, wire shapes and aliases, including around a disabled subsystem. Check required inputs and execution cycles in the effective graph. Mark descendants of a disabled subsystem inactive in live inspection. A new run or export uses the saved mode. Re-enable restores the original executable body from configured initial conditions in a fresh run. Models without a setting keep today's behavior.

Use a file header that older readers reject when new executable settings are present, even in unused graphs. Version-1 readers can ignore an added field and run an enabled block. Prefer a version-2 envelope with required feature identifiers, checked by Rust, Python and the browser before reading or importing executable data. This also lets early version-2 readers reject later features. Choose the exact header on activation. Keep accepting and writing version 1 for diagrams that use only version-1 executable fields.

## Acceptance criteria

- [ ] Disable a Gain of 2 driven by 3 in Chrome. Check output 0, then 3 with explicit bypass, then 6 after re-enable. Save through Python and reopen with the same placement, parameters, ports and ordered wires. Undo and Redo each mode change. Check a two-lane passthrough, a width-one vector and a scalar/vector mismatch.
- [ ] In a Sum feedback loop with Unit Delay, confirm disabled zero compiles and explicit bypass reports the instantaneous cycle via Check diagram. The enabled and disabled-zero models run through the server and exported C and Wasm runtimes with the same qualified output values for both solvers.
- [ ] Run an unchanged version-1 model and verify it can still be saved as version 1. A prior release must reject a saved disabled model before simulation or export. Current readers reject future required features and executable settings advertised under the wrong version, without changing the open destination document.
