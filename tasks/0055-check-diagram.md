# 0055 · Check a diagram before creating a run

**Status** Done

**Dependencies** [0005](0005-compile-diagrams.md), [0008](0008-simulation-server.md), [0031](0031-unit-delay-block.md), [0034](0034-mux-demux-vector-wires.md), and [0043](0043-find-diagram-instances.md).

## Description

Create run reports compilation errors as text. On a large diagram the user must then locate the affected input or loop. [Compiled diagrams](../docs/design.md#compiled-diagrams)

## Goal

Check the draft and jump directly to an unwired required input or a block in an instantaneous loop.

## Proposed approach

Add **Check diagram** and a stateless `POST /v1/diagrams/check` with a `{model}` request. Use the same validation and compilation as Create run. Browser-only checks could misread nested bindings or confuse stateful feedback with a cycle. Return HTTP 200 with `valid: true` or HTTP 422 with the first validation or compiler `error`. Keep normal JSON request errors. Compile without evaluating startup, accepting a sample or registering a run. Leave startup values, numeric execution and solver-step constraints to run creation and stepping.

Preserve Create run's error text and add structured detail to the check response for a missing required input or one instantaneous cycle. Send exact path segments, direction and declared port. Carry a one-based lane separately where a physical vector port is lowered, using compiler metadata. Render messages as text and use the existing Jump and Back actions. Checking leaves selection unchanged until a link is activated. Discard results after a draft edit, replacement, newer check or Create run request. Revalidate jump targets. Leave history, the pin and retained runs and Scopes intact.

## Acceptance criteria

- [x] Remove the wire feeding `pi128 / error` in the benchmark. Follow the link to `pi128 / proportional / u`, including with punctuation in path segments. Keyboard Back restores the earlier view. A disconnected Demux links to physical input `u` and identifies the lane. An input literally named `u[1]` keeps that declared name. Hold a reply across edits, Open or Create run and verify selection and links stay current. [Benchmark fixture](../examples/large_model/benchmark.py)
- [x] Check a Sum–Gain instantaneous loop and jump to both blocks. Insert a Unit Delay into that loop and check again. Disconnect the delay input and verify its diagnostic links to `u`. Check a nested vector loop with unrelated branches. The stateful pilot with an unwired Scope passes. Compare compiler messages with Create run and confirm checking creates no run, accepts no sample and preserves a retained Scope baseline.
- [x] Connect a Constant valued at `1e308` to a Gain of 2. Check passes compilation. Create run reports a nonfinite startup result.

## Verification

- HTTP checks preserved status and error text across 82 cases. Disconnecting each of the 256 PI inlets in turn found its exact nested target over TCP and Unix sockets. Checks left the existing run and its samples intact and consumed no run IDs. The overflow case compiled and failed at startup as expected. [Check API](../docs/http-api.md#check-a-diagram)
- Chrome verified exact port and lane links, keyboard Back, literal bracketed names, scalar and nested vector cycles, Unit Delay and the unwired Scope case. Held replies were discarded after newer checks, edits, Open and Create run. The motor's retained Scope, baseline, 385 accepted samples, pin and Redo survived checking. [Editor workflow](../docs/graphical-editor.md#run-from-a-draft)
- The locked build, formatting, strict Clippy, 90 JavaScript, 149 Rust, 49 Python and three benchmark validation tests passed. The release 256-axis and nine CPU/Metal comparisons passed.
