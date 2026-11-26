# 0012 · Author and edit diagrams graphically

**Status** Done

**Scope** Post-pilot

**Dependencies** [0002](0002-model-format.md), [0008](0008-simulation-server.md), [0009](0009-python-client.md), [0010](0010-browser-observer.md), and [0011](0011-pilot-experiment.md) for the reference diagram.

## Description

After the observer pilot, a graphical editor can support building diagrams with the mouse and running them from the same interface.

## Goal

Round-trip a model between the editor and Python while preserving executable behavior.

## Proposed approach

Serve a browser editor from the existing configurable TCP server. This reuses its same-origin API, deployed observer assets, and platform-independent document workflow. A native client would require its own installation and drawing and plotting code. Use local browser assets and the existing [HTTP API](../docs/http-api.md). Keep the observer page for Python-controlled runs read-only.

Open and save complete version-1 JSON documents. Keep definition references, identifier segments, equation source, instance overrides, and subsystem bindings intact. Present a mouse-operated canvas with draggable blocks, named input and output ports, and a parameter and initial-state inspector. Draw connections as horizontal and vertical segments with an arrow at the destination port. Route around block bodies where space allows, and update routing when blocks move. Creating a connection to an occupied input replaces its driver as one edit. Give loaded diagrams a deterministic initial layout. Positions are local to the editor session and the version-1 document carries the executable model.

Offer the starter block palette in a new empty document. Show inline schematic symbols for constant, step, signed sum, gain, integrator, and differentiator alongside readable operation labels. Choose symbols from the built-in operation identifier so cards show the same symbol in new, imported, and nested diagrams. Use the existing Python workflow to author equation source and preserve imported equations for execution.

Group selected instances in the current graph into a named subsystem definition. Preserve internal wires and instance settings. Combine incoming edges with the same external driver into one exposed input with all internal targets. Bind one exposed output per internal source and preserve its external destinations. Apply equivalent rewrites to enclosing subsystem bindings when a selection touches an exposed port. Place instances of the new definition from the block palette. Saved edits inside a subsystem definition affect its instances through that shared definition.

Submit the working document to create an editor-controlled run with its own credential. Reuse observer-style named snapshots and accepted trace cursors for live values and plots. Paused runtime parameter edits target one qualified executable instance and preserve accepted history. Draft changes to topology, parameters, and initial values require a new run from the draft. Leave the current run at an acknowledged pause before returning to the draft. The earlier run keeps its own model, state, and traces. Restart within a run uses its effective parameters and configured initial state.

See the [editor workflow](../docs/graphical-editor.md) for the browser and Python round-trip checks.

## Acceptance criteria

- [x] Start from a new empty document. Place a constant and an integrator with the mouse, wire them, set the constant to 2 and the integrator initial value to 0, and save. Load the saved version-1 document through the public Python API and verify that the integrator output at 3 s is 6 within 0.000001.
- [x] Open the Python-built full PI pilot in the browser. Follow the plant-to-error and controller-to-force wires between their named ports without tracing behind block bodies. Place a gain in the disturbance path by replacing the old force-sum input wire, wire both ports, and edit its saved gain. Save the document. A headless script loads it through the public Python API, runs it, and confirms that the new gain affects the force while the plant and PI feedback remain intact.
- [x] On the full PI diagram, verify that forward and feedback wires have only horizontal and vertical segments, attach to their named ports, and show arrowheads at inputs. Move a block and resize the viewport, then verify that routes follow the displayed ports and remain traceable where space allows. In new and imported diagrams, including a nested graph, verify that the six starter operations show distinct symbols with readable labels.
- [x] Group connected blocks with an incoming fan-out and an outgoing fan-out into a named subsystem. Place two instances, supply different inputs, and verify independent state at qualified paths. Save and load the grouped model in Python and check the same state behavior. Include a grouping check that preserves exposed bindings when performed inside a subsystem.
- [x] Run the full PI model from the editor. Compare live states and accepted traces with a Python-controlled run using equal settings and sample indices. Pause, edit a runtime gain, continue, and restart. Earlier samples survive the edit, and the new trace matches a fresh Python run using the edited gain. A structural or initial-value edit starts a new run from the changed draft.
- [x] A browser can still attach to a Python-controlled run through the read-only observer while editor runs use separate controller credentials.

## Verification

The [editor workflow](../docs/graphical-editor.md) was verified in Chrome with the Python client on the same loopback server. A constant and integrator placed and wired in an empty diagram produced 6 at 3 seconds after export and reload in Python. In the imported PI diagram, replacing the disturbance wire with a gain of 3 produced an initial force of 5 N and preserved the feedback path.

Forward and return wires used horizontal and vertical segments, met the intended ports, and showed input arrows. The default return paths stayed clear of the cards. Routes tracked the ports after dragging and resizing, including with an 8 px gap. All six operation marks appeared beside their labels, including on renamed and nested blocks.

Grouping retained incoming and outgoing fan-out and enclosing bindings. Two instances of the same grouped definition produced integrator states of 1 and 0 in Python. For the editor-controlled PI run, named live values and accepted samples agreed with Python at matching indices. A paused edit preserved prior samples and continuation extended the trace. Restart matched a fresh Python run with the edited gain. Returning to the draft allowed an initial-value change to take effect in a new run. The separate observer could read the Python-controlled run and received HTTP 403 for a control request.

The four Node.js regressions, 51 Rust integration tests, two Rust doctests, and 16 Python tests passed.
