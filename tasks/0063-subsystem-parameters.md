# 0063 · Expose reusable subsystem parameters

**Status** Open

**Dependencies** [0005](0005-compile-diagrams.md), [0053](0053-independent-subsystem.md), [0054](0054-subsystem-ports.md), and [0062](0062-project-variables.md).

## Description

A reused controller can expose signals but tuning it requires entering the shared graph and editing child settings. [Reusable definitions](../docs/design.md#authoring-a-model)

## Goal

Give reusable subsystems named parameter defaults, per-placement overrides and bindings to child parameters.

## Proposed approach

Use the subsystem definition's parameter declarations and an explicit binding list from each parameter to direct child parameters. A nested subsystem can pass a value through its own exposed parameter. Require a single source for each child parameter. A parent binding, project reference or local override is chosen explicitly. Refuse removal of a parameter still used by a caller or binding. Save subsystem parameters under their own required executable feature using the compatibility decision in [0061](0061-disable-block.md).

Expose declarations, binding targets and affected shared definitions in the editor. Add matching options to the Python builders. Resolve bindings as numeric slots at compile time. A general expression language would add another evaluation order. Reuse the project-variable edit transaction so a paused change updates every bound child in the selected placement, with a qualified error and full rollback when any child rejects it. Expose the effective value and its owner. Use the same saved resolution for native and Wasm export.

## Acceptance criteria

- [ ] Add a proportional parameter to the repeated PI controller and pass it through a wrapper. At index 0 with zero state, change only `pi128`'s gain from 2 to 3 N/m. Its live startup command goes from 5/3 to 5/2 N, and `pi127`'s stays at 4/3 N. The earlier accepted row stays intact. Verify continuation uses the changed gain and Restart records the new startup command. [Benchmark fixture](../examples/large_model/benchmark.py)
- [ ] Bind one value to multiple children and a project variable to a subsystem parameter. Verify exact owner reporting, missing or conflicting bindings, read-only compiled targets and atomic rejection. Save/Open, fork, copy and Python round trips preserve definitions and overrides. Native and Wasm export match the saved model's effective settings.
- [ ] Confirm readers from 0062 reject a saved model with subsystem parameter bindings before they can use child defaults. New readers keep ordinary version-1 files and existing project-variable models executable without migration.
