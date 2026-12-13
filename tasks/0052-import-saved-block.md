# 0052 · Import a reusable block from a saved diagram

**Status** Done

**Dependencies** [0021](0021-save-diagram-layout.md), [0022](0022-draft-undo-redo.md), [0042](0042-compact-diagram.md), and [0051](0051-python-block-library.md).

## Description

A loaded diagram can reuse its own definitions. Reusing one from another project currently requires copying and reconciling version-1 model data. [Current Python reuse](../docs/python-client.md#reuse-a-saved-definition)

## Goal

Import one selected definition from a local saved diagram into the current draft. [Reusable definitions](../docs/design.md#authoring-a-model)

## Proposed approach

Add **Import definition** to the library. Read a local version-1 source file, list exact definition IDs and ports, and preview which IDs will be added, reused or blocked. Python accepts a `Diagram` or local path as the source, for example `destination.import_definition(source, "Speed control")`. The copy has no live file reference.

Walk transitive references iteratively, checking each definition once. Validate the version-1 envelope, then check only the selected closure for missing dependencies, recursion, undeclared overrides, invalid endpoints and bindings, and duplicate input drivers. Source root contents and unrelated definitions do not take part. Leave executable validation to Create run.

Copy internal IDs, sharing, bindings, overrides, appearance, sections and valid subsystem positions. Automatic renaming would require rewriting references. Reuse an existing ID only when its definition and both layout maps match. Ignore object key order, keep list order, and use the editor's section normalization and valid position rules by exact ID. A conflict names its ID and blocks the whole import.

Recheck live destination definitions and layouts on confirmation. Refresh and reconfirm if the plan changed. Import takes one Undo action. It leaves the retained Scope and pin available because placement is a separate action. Cancel, errors and exact repeat imports leave both documents and history intact.

## Acceptance criteria

- [x] Import `Speed control` into a blank diagram via Chrome and Python. Copy exactly `Speed control`, `Difference` and `PID`, with no source root instances. Connect 2 and 0.5 rad/s sources. With either solver at 1/1024 s, `amps ref` is within 1e-12 A of 0.45 and 1.575 A at accepted indices 0 and 256. [Motor model](../examples/dc_motor.json)
- [x] Round-trip exact IDs, nested sharing, bindings, metadata and both layouts between Python and Chrome. Delete a temporary source copy and reopen the destination. Reordered object keys give a no-op. Broken references outside the closure do not block import. Reject malformed closures and dependency or layout-only conflicts atomically. Check refreshed preview, Cancel, Undo/Redo, and retained Scope and pin before placement.

## Verification

- Chrome and the isolated Python wheel imported the three motor definitions into a blank draft. Python reproduced both reference readings after source deletion. The installed-wheel example matched the analytic current command across all 257 accepted rows in Euler and RK4 within 5.56e−17 A. [Python import workflow](../docs/python-client.md#import-a-definition-from-another-diagram)
- Exact IDs, shared dependencies, bindings and both subsystem layouts survived the round trip. Tests verified reordered keys, finite binary64 equality, strict UTF-8 with optional BOM, atomic conflicts and refreshed previews. Chrome at 320, 390 and 1,280 CSS px verified keyboard use, cancellation, and Undo/Redo with the selection, signal pin and retained Scope intact before placement. [Editor import workflow](../docs/graphical-editor.md#import-a-saved-definition)
- The locked build, formatting, strict Clippy, 83 JavaScript, 145 Rust, 49 Python and three benchmark validation tests passed. The 256-axis release and nine CPU/Metal traces passed their checks.
