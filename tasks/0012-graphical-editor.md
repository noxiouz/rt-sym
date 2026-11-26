# 0012 · Author and edit diagrams graphically

**Status** Open

**Scope** Post-pilot

**Dependencies** [0002](0002-model-format.md), [0008](0008-simulation-server.md), and [0009](0009-python-client.md).

## Description

After the observer pilot, a graphical editor can support building diagrams with the mouse and running them from the same interface.

## Goal

Round-trip a model between the editor and Python while preserving executable behavior.

## Proposed approach

Choose the editor platform after comparing browser reuse of the monitoring view with native application integration. Use the common model representation for blocks, wires, and reusable subsystem instances. Connect to the server through the same model and run API. Give an editor-started experiment its own controlling handle.

## Acceptance criteria

- [ ] Open a Python-created diagram, add a block, wire its input and output, edit a parameter, and save. A headless script uses the public Python API to load the saved file, submit the complete model to the server, and run it.
- [ ] Use the editor to group connected blocks into a named subsystem and place two instances with independent states.
- [ ] Run, pause, edit a gain, continue, and restart an editor-controlled experiment. The traces agree with the Python-controlled version for matching settings.
