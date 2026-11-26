# 0013 · Export a runnable model for a standalone host

**Status** Open

**Scope** Post-pilot

**Dependencies** [0005](0005-compile-diagrams.md), [0006](0006-solver-interface.md), and [0011](0011-pilot-experiment.md).

## Description

The longer-term design calls for compiled diagrams that a native application or WebAssembly host can run independently.

## Goal

Demonstrate the first export target using an external host that can advance the model and inspect its values.

## Proposed approach

Select the first target with a concrete embedding application. A native library fits a native caller, while a WebAssembly module fits a Wasm host. Generate the model's state layout and evaluation functions from the compiled diagram. Define how the host initializes the model, advances simulation time, and reads named states or outputs. For a native target, expose an inspection API or documented exported variables.

## Acceptance criteria

- [ ] Record the chosen target and its host interface. Export the pilot and run it in a separate host process with the server and editor stopped.
- [ ] With the same parameters and step, the exported model's position at 1 s meets the pilot tolerance of 0.001 m.
- [ ] The host can read a named signal and an instance-specific state at a known model time. For a native artifact, verify this through its documented public exports.
