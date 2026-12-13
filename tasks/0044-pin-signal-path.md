# 0044 · Pin a signal and follow it through subsystems

**Status** Done

**Dependencies** [0034](0034-mux-demux-vector-wires.md), [0039](0039-readable-orthogonal-wiring.md), and [0043](0043-find-diagram-instances.md).

## Description

Hovering a port traces wires in the current graph. A signal can cross several subsystem boundaries before it reaches all the inputs it drives, and the local highlight disappears when the user navigates.

## Goal

Pin one signal, follow links to its source and all of its receivers, and keep the trace visible while navigating a draft or run.

## Proposed approach

Offer **Pin signal** for an input with a driver and for any output. A pinned signal keeps its highlight over hover, jumps and **Back**. Show an active pin with a **Clear pin** control. A local SVG wire selection would depend on the rendered graph. Storing the originating output by exact instance path and port lets the trace span graphs.

Find the source by following the input driver or the output's binding to its originating block. Walk its outgoing connections through exposed input fan-out and output aliases. List the source, every distinct receiving input, and each intervening subsystem port as links using the existing jump action. Keep exact occurrence paths and port direction. A single vector wire stays whole, and two inputs on the same Scope remain distinct. Stop at processing blocks. Highlight the matching wires and ports in the active view, including bound inputs without a drawn wire. Show when the pinned signal has no local connection there. [Subsystem alias semantics](../docs/design.md#compiled-diagrams)

Traverse iteratively with bounded work per batch. Guard against revisiting ports and recursing into an ancestor definition. Offer more results until all reachable consumers are available, and report incomplete paths in a malformed draft. Replacing the document or making a topology edit clears the pin. Zoom, presentation and layout changes, entering a run, and returning to the same draft preserve it. The pin lives in the editor view and is independent of a Scope baseline.

## Acceptance criteria

- [x] In the 256-axis fixture, pin `pi128 / integral / u`. Verify the source `e128 / y`, boundary input `pi128 / error`, and exactly two consumers, `pi128 / proportional / u` and `pi128 / integral / u`. Follow the source link, then use Back. Verify focus returns to `pi128 / integral / u` and both inner inputs remain highlighted without a local SVG wire. Verify that pinning from the source resolves the same path and that `pi127` shows none of it. [Benchmark fixture](../examples/large_model/benchmark.py)
- [x] In a nested fixture follow one signal through at least two levels of output aliases and input bindings. Verify all alias links, a vector wire, and two distinct Scope inputs fed by the same source. Check that the walk stops at an ordinary Gain input. Exercise more than one result batch and a malformed or stale target.
- [x] In Chrome, pin, jump and clear by pointer and keyboard in draft and active run. Check that incidental hover and Back preserve the pin, layout and zoom keep it, and a topology edit clears it. Scope links reveal their ports without opening new tabs. Verify the accepted samples and any pinned Scope baseline remain available through view navigation.

## Verification

- Chrome traced `pi128 / integral / u` to `e128 / y`, restored terminal focus with Back, and highlighted both inner inputs without a local wire. `pi127` stayed unhighlighted. Pinning from the source returned the same path.
- The nested vector check found 70 receivers and six boundary ports across two levels. Local highlights were correct before loading later pages. Distinct Scope inputs remained separate and tracing stopped at Gain. Malformed duplicate drivers reported an incomplete path. An independent comparison matched 148 terminal starts and 165 local projections.
- Pointer and keyboard actions passed in draft and at 390 CSS px during a run. Hover, view changes and layout edits preserved the pin, and topology edits cleared it. Scope links opened no extra tab and retained the baseline and 3,073 motor samples. The locked build, formatting, strict Clippy, 63 JavaScript, 145 Rust, 39 Python and three benchmark validation tests passed. [Pin workflow](../docs/graphical-editor.md#navigate-a-large-diagram)
