# 0003 · Implement the starter control blocks

**Status** Done

**Dependencies** [0002](0002-model-format.md). The differentiator depends on its policy in [0001](0001-agree-pilot-scope.md).

## Description

The pilot uses signal sources, arithmetic blocks, and an integrator. The initial library also needs an explicit block for differentiating an input signal.

## Goal

Provide the blocks needed to build the pilot controller and to measure a signal derivative.

## Proposed approach

Define a common block contract for built-in and user-defined blocks. A block declares its ports, parameters, continuous states, and the current inputs each output depends on. Given a simulation time, parameter values, current inputs, and a state snapshot, its evaluators return the named outputs and the derivatives of its continuous states. A signed sum can serve both the force and error paths. Apply the [backward-difference convention](../docs/design.md#differentiator) to the differentiator and declare its dependency on the current input.

Resolve a built-in operation from an existing model definition using the [starter block declaration conventions](../docs/design.md#starter-block-declarations), and initialize each instance from definition defaults and instance overrides. Keep JSON format validation independent of executable operation validation. Evaluate a named output separately from state derivatives so an integrator's output can be read before its input is available. Keep the integrator state in the caller's state snapshot and keep committed differentiator samples in per-instance runtime history. Candidate evaluation reads that history, while acceptance commits it and restart reseeds it.

## Acceptance criteria

- [x] A constant holds its value, a step changes at its configured time, and a signed sum and gain produce the expected scalar outputs for known inputs.
- [x] With initial value 4 and input 2, an integrator reports output 4 and state derivative 2 at initialization.
- [x] A ramp with slope 3 gives an initial output of 0 and a derivative of 3 at later samples within numerical tolerance. A unit step at a sample after startup gives `1/h` at the jump for step size `h` and 0 at the next sample.
- [x] Rejected candidate evaluations leave the committed input and output unchanged. At an accepted sample at 1 s, pause and edit an upstream constant from 0 to 1. Repeated reads still give differentiator output 0 at 1 s. With a 0.25 s step, every read at the accepted sample at 1.25 s gives 4, and the sample at 1.50 s gives 0. Restart with the edited constant commits input 1 at time zero and gives output 0 initially and at the next sample.
- [x] Load a diagram through the checked JSON entry point, resolve and evaluate its built-ins using the stored defaults and overrides, and report unsupported operations or malformed executable declarations when resolving a block. An integrator output can be read from state without its current input. Reading its derivative requires that input.
