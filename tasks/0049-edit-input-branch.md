# 0049 · Disconnect or rewire one input branch

**Status** Done

**Dependencies** [0022](0022-draft-undo-redo.md), [0034](0034-mux-demux-vector-wires.md), [0039](0039-readable-orthogonal-wiring.md), [0043](0043-find-diagram-instances.md), and [0044](0044-pin-signal-path.md).

## Description

Replacing a wire targets an input, but an inner input can silently lose its exposed subsystem binding. A shared wire trunk also makes it hard to indicate which receiver should disconnect. [Subsystem aliases](../docs/design.md#compiled-diagrams)

## Goal

Change one exact input's driver and preserve the other receivers of its signal.

## Proposed approach

Activate a wired input without a pending source to see its driver and a keyboard-accessible **Disconnect input** action. Keep normal source-to-input clicks and drags for replacement. Use the destination's exact instance and port IDs. Selecting a drawn trunk would be ambiguous at branches and crossings. A Scope input has the same action without opening a plot.

Use one preflight and commit for click, drag and disconnect. Check the endpoints, driver and shape before mutating. For shared changes, confirm the definition, input and any detached inlet. Preview affected occurrence paths using the bounded navigation walk, with more results or a clear truncation notice. Confirm that the edit applies to every occurrence. Remove only that binding target or connection and add a replacement if supplied. Preserve other targets, the exposed port and its outer wires. Leave general interface editing for separate work.

Commit one Undo action. Cancel, mismatches, stale targets and same-driver requests leave the draft, history, pinned signal path and retained Scope unchanged. A successful edit uses normal topology invalidation. Disable editing during runs.

## Acceptance criteria

- [x] In Chrome, disconnect and rewire `Speed Scope (rad per s) / Measured`, preserving `DC Motor / speed` → `Speed Loop / speed` and the Scope's other input. Test click, drag, keyboard, Escape and Undo/Redo. [Motor model](../examples/dc_motor.json)
- [x] In `pi128`, start replacing the binding to `integral / u` with a local source. Find both `pi127` and `pi128` in the preview and verify Cancel changes neither. Confirm the edit, verify both change and `proportional / u` and outer wiring stay intact, then Undo. Test detaching the final target, rejection of a stale action or width mismatch, and disconnecting a vector Scope tap while preserving the matched Demux branch. [Benchmark fixture](../examples/large_model/benchmark.py)

## Verification

- Chrome verified mouse, drag and keyboard edits on the motor's Measured tap, with both sibling wires intact and one Undo per edit. Held Enter and a double-click near the lower canvas edge committed no edit. Cancel and same-driver requests preserved Redo, the signal pin and the 3,073-sample Scope baseline.
- At 390 CSS px, the shared preview showed 256 PI occurrences, including `pi127` and `pi128`. A larger fixture reported truncation. Detaching the final target kept the empty inlet and outer wiring. Vector tap removal preserved the Demux branch. Stale, duplicate-driver and incompatible-shape requests left data unchanged. Four fixtures round-tripped through Python. The locked build, formatting, strict Clippy, 73 JavaScript, 145 Rust, 39 Python and three benchmark validation tests passed. [Branch editing workflow](../docs/graphical-editor.md#build-and-save-a-diagram)
