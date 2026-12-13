# 0055 · Check a diagram before creating a run

**Status** Open

**Dependencies** [0005](0005-compile-diagrams.md), [0008](0008-simulation-server.md), [0031](0031-unit-delay-block.md), [0034](0034-mux-demux-vector-wires.md), and [0043](0043-find-diagram-instances.md).

## Description

Create run reports compilation errors as text. On a large diagram the user must then locate the affected input or loop. [Compiled diagrams](../docs/design.md#compiled-diagrams)

## Goal

Check the draft and jump directly to an unwired required input or a block in an instantaneous loop.

## Proposed approach

Add **Check diagram** and a stateless `POST /v1/diagrams/check` for the current version-1 draft. Use the same model validation and compiler as Create run. Browser-only checks could misread nested bindings or confuse stateful feedback with a cycle. Return one diagnostic at a time. Compile without evaluating startup, accepting a sample or registering a run. Leave startup values, numeric execution and solver-step constraints to run creation and stepping.

Preserve existing messages and add structured targets for missing required inputs and instantaneous cycle members. Send exact path segments, with a declared member and direction where useful. Carry physical port and lane separately from compiler metadata. Other compiler errors can remain text. Render messages as text and use the existing jump and Back actions. Check never moves selection until a link is activated. Ignore superseded responses after document edits or run creation and revalidate jump targets. Leave history and retained runs or Scopes intact.

## Acceptance criteria

- [ ] Remove the wire feeding `pi128 / error` in the benchmark. Follow the link to `pi128 / proportional / u`, including with punctuation in path segments. Keyboard Back restores the earlier view. A disconnected Demux input links to its declared port. Hold a reply across an edit or Open and verify selection and links stay current. [Benchmark fixture](../examples/large_model/benchmark.py)
- [ ] Check a Sum–Gain instantaneous loop and jump to both blocks. Insert a Unit Delay and check again. The stateful pilot with an unwired Scope passes. Compare compiler messages with Create run and confirm checking creates no run, accepts no sample and preserves a retained Scope baseline.
- [ ] Connect a Constant valued at `1e308` to a Gain of 2. Check passes compilation. Create run reports a nonfinite startup result.
