# 0061 · Disable a block without deleting it

**Status** Done

**Dependencies** [0005](0005-compile-diagrams.md), [0034](0034-mux-demux-vector-wires.md), [0052](0052-import-saved-block.md), [0055](0055-check-diagram.md), [0056](0056-webassembly-export.md), and [0060](0060-freeze-run-block.md).

## Description

Removing a block to compare configurations also removes its wiring and layout. [Feedback semantics](../docs/design.md#feedback-semantics)

## Goal

Save a disabled placement with its wires and configuration intact. Re-enable it in the draft when needed.

## Proposed approach

Store an optional instance field `disabled` with exact values `"zero"` or `"bypass"`. Absent means enabled. In the draft, offer **Disable** with zero outputs as the default, and make bypass an explicit choice. Offer bypass only for one input and one output with the same concrete shape. A width-one vector is still a vector. A flexible inlet is ineligible. A missing effective bypass driver is a Check/Create/export error, so an incomplete draft still saves. Report incompatible modes and qualified ports. A Scope sink cannot be disabled directly.

Keep the original graph for structural checks, including definition validity, wire shapes and aliases. Lower zero and bypass to constant and lane-read assignments in the shared CPU/native/Wasm plan. Body outputs and derivatives never evaluate while dormant, and the plan omits dormant sampled captures and transport-step limits. Check required drivers and output cycles in the effective graph. Bypass contributes a current-input dependency. A visual-only flag would leave behavior unchanged, and deleting the body would lose qualified names and wiring.

Keep the disabled placement's boundary output names. Give a disabled subsystem separate boundary slots so bypass can forward ordered lanes while its internal aliases and signals have zero placeholders. Retain dormant state names and configured initial values. Include the static disabled paths and modes in HTTP observations. Label dormant readings as inactive in the editor and observer, and keep the standalone name and value interface. A Scope outside the subtree can still plot the effective boundary outputs. An internal Scope must clearly identify dormant channels. Direct Freeze and runtime parameter edits inside a disabled placement are unavailable. Freezing an eligible active ancestor holds its effective outputs, including bypasses. Re-enable starts from configured initial conditions. Treat the mode edit as one executable draft change with Undo/Redo and ordinary retained-run, Scope and pin invalidation. Preserve positions, bindings and overrides.

Write `"version": 2, "required_features": ["block_disable"]` whenever any saved graph contains a disabled placement. Validate the header and the feature set in Rust, Python and the browser, including Check/Create, file imports and export. Reject missing, duplicate, unknown or mismatched tags and a known executable extension under version 1. Write feature identifiers in sorted order. Share canonical header generation across each client's edit, import and serialization paths. Imports check the source header, validate the selected closure as before and derive the destination header from its resulting contents. Older readers reject version 2 before they can ignore the mode. Keep accepting and writing version 1 when no extended executable fields remain.

## Acceptance criteria

- [x] Disable a Gain of 2 driven by 3 in Chrome. Check output 0, then 3 with bypass, then 6 after re-enable. Undo/Redo and Save/Open through Python preserve the placement, layouts, parameters and ordered wires. Check keyboard and narrow layout. Reject a flexible inlet, mismatched vector widths and width-one vector to scalar bypass. A compatible two-lane bypass preserves input order.
- [x] Disable one of two shared subsystem occurrences. Its internal signal is a zero placeholder, its internal state with initial value 7 stays 7 and its bypass output follows the external driver. The other occurrence continues normally. Dormant transport delay no longer limits the run step. Check inactive labels, direct Freeze rejection, an active ancestor's hold, and normal Scope invalidation and reacquisition.
- [x] In a Sum feedback loop with Unit Delay, disabled zero compiles and bypass reports the instantaneous cycle. Also check that an unwired bypass is reported as a missing driver. Real C and Wasm hosts match server values and qualified names for enabled, zero and bypass runs under Euler and RK4.
- [x] Old server and exporter from `a575129` reject a correctly saved disabled model, including one with a mode only in an unused definition. Current Rust, Python and browser readers reject malformed headers and unknown required features. Save unchanged legacy files and documents with the last mode removed as version 1. Import a selected definition into version 1 with and without dormant settings in its closure and verify the destination header and atomic failure on invalid input.
- [x] The no-disable 256-axis run matches the locked baseline's accepted times and full/projected values. Confirm the feature adds no per-step allocations or name resolution to that path.

## Verification

Chrome at 320–1280 px showed Gain output 0, 3 and 6 through disable, bypass and re-enable. Browser and Python round trips retained placement, layouts, overrides and ordered wiring. Shared subsystem tests kept dormant state at 7 and marked internal zero placeholders inactive. They verified boundary aliases, active ancestor holds, dormant delay limits and Scope behavior.

Both solvers matched the server in real C and Wasm hosts for enabled, zero and bypass modes, including nested aliases and 17-lane vectors. Check diagram rejected feedback cycles and missing drivers with exact qualified port and lane targets. Prior server and exporters rejected version 2, including an unused-only mode. Chrome rejected 48 malformed files on Open and Import. Removing the last mode restored version 1.

Against locked `a575129`, the 256-axis run matched all 1,001 times, 2,050,048 full records and 9,009 projected records. Allocation counts and bytes matched across ten model and solver pairs. Across 24 alternating warm pairs, median batch time was 174.0 ms before and 177.6 ms after. Passed 171 Rust checks including native and Wasm, 103 JavaScript checks, 53 Python checks, three benchmark validation tests and nine matched CPU/Metal cases.
