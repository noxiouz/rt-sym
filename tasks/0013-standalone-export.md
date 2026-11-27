# 0013 · Export a runnable model for a standalone host

**Status** Done

**Scope** Post-pilot

**Dependencies** [0005](0005-compile-diagrams.md), [0006](0006-solver-interface.md), and [0011](0011-pilot-experiment.md).

## Description

The longer-term design calls for compiled diagrams that a native application or WebAssembly host can run independently.

## Goal

Demonstrate the first export target using an external host that can advance the model and inspect its values.

## Proposed approach

Use a native shared library with a versioned C ABI for the first target. A C host can load the artifact using the installed native compiler and linker. Generate standalone Rust and build it with the local Rust compiler and standard library. WebAssembly is a future target.

Load and compile the saved diagram through the checked model API. Use the resulting leaf instances, output dependency order, port aliases, and state slots to generate fixed model-specific code and data. Lower resolved built-in operations and compiled equation operands to assignments addressed by slot. Keep effective parameters and configured initial state in the artifact. Ordinary execution of the exported model uses its generated evaluator and does not depend on the source document or a runtime parser.

Provide an opaque model instance with initialization, fixed-step forward Euler advancement, time and named-value inspection, and destruction. Each instance owns its continuous state and accepted differentiator history. The host chooses the requested step interval. Use the solver's realized elapsed-time convention. Evaluate and validate an entire endpoint before committing time, state, or sampled history. Keep qualified instance segments separate from state and output names in the public inspection API.

## Acceptance criteria

- [x] Record the chosen target and its host interface. Export the pilot and run it in a separate host process with the server and editor stopped.
- [x] With the same parameters and step, the exported model's position at 1 s meets the pilot tolerance of 0.001 m.
- [x] The host can read a named signal and an instance-specific state at a known model time. For a native artifact, verify this through its documented public exports.
- [x] Compare accepted values with the Rust engine for multiple samples, including named states in two nested instances of one subsystem driven by different inputs. Verify that a rejected step leaves time, state, and outputs intact. Then take a successful step and verify that a differentiator still uses the prior accepted sample.

## Verification

On arm64 macOS, the [native host commands](../docs/standalone-export.md#export-and-run-the-pilot) ran the exported library in a separate process without the server, editor, or model file. The host read an initial force of 2 N through the C ABI. At the accepted sample near one second, it read position 0.448272831 m and `controller / integral / x` equal to 0.816336319. Position met the 0.001 m pilot tolerance.

The host matched the Rust engine at accepted indices 0, 250, 500, 750, and 1000. Further checks covered nested instances driven by different inputs, separate C handles, rejected endpoint atomicity, and differentiator history on the next successful step. `cargo test --locked --test standalone_export` passed all five tests from a fresh source copy, including moved library loading, conventional macOS linkage after relocation, and retry after missing compiler output.
