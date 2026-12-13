# 0052 · Import a reusable block from a saved diagram

**Status** Open

**Dependencies** [0021](0021-save-diagram-layout.md), [0022](0022-draft-undo-redo.md), [0042](0042-compact-diagram.md), and [0051](0051-python-block-library.md).

## Description

A loaded diagram can reuse its own definitions. Reusing one from another project currently requires copying and reconciling version-1 model data. [Current Python reuse](../docs/python-client.md#reuse-a-saved-definition)

## Goal

Import one selected definition from a local saved diagram into the current draft. [Reusable definitions](../docs/design.md#authoring-a-model)

## Proposed approach

Add **Import definition** to the library. Read a local version-1 source file, list its exact definition IDs and ports, and preview what the destination will copy, reuse or reject. In Python, use an operation such as `destination.import_definition(source, "Speed control")` with two `Diagram` objects. Use the existing model format for independent copies without a live file reference.

Walk transitive definition references with cycle guards. Copy each dependency once, preserving internal IDs, bindings, overrides, appearance, sections and valid subsystem positions. Leave source root data behind. Automatic renaming would require rewriting references. Reuse equal IDs only when their definitions and layouts match in both clients. Ignore object key order, retain declaration and connection list order, and compare valid Full and Compact positions by exact IDs. A conflict blocks the entire import and names the ID.

Validate the selected closure before changing the destination. Reject missing dependencies, recursive references and invalid bindings. Refresh and reconfirm a changed preview. Commit the import as one Undo action and offer separate normal placement. Cancel, errors and an exact repeat import leave both documents and history intact.

## Acceptance criteria

- [ ] Import `Speed control` into a blank diagram via Chrome and Python. Copy exactly `Speed control`, `Difference` and `PID`, with no source root instances. Connect 2 and 0.5 rad/s sources. With either solver at 1/1024 s, `amps ref` is within 1e-12 A of 0.45 and 1.575 A at accepted indices 0 and 256. [Motor model](../examples/dc_motor.json)
- [ ] Round-trip exact IDs, nested sharing, bindings, metadata and both layouts between Python and Chrome. Delete a temporary source copy and reopen the destination. Repeat the import with reordered object keys. Test dependency and layout-only conflicts, malformed closures, Cancel and Undo. Failed import leaves all destination data and history unchanged.
