# 0003 · Implement the starter control blocks

**Status** Open

**Dependencies** [0002](0002-model-format.md). The differentiator depends on its policy in [0001](0001-agree-pilot-scope.md).

## Description

The pilot uses signal sources, arithmetic blocks, and an integrator. The initial library also needs an explicit block for differentiating an input signal.

## Goal

Provide the blocks needed to build the pilot controller and to measure a signal derivative.

## Proposed approach

Define a common block contract for built-in and user-defined blocks. A block declares its ports, parameters, continuous states, and the current inputs each output depends on. Given a simulation time, parameter values, current inputs, and a state snapshot, its evaluators return the named outputs and the derivatives of its continuous states. A signed sum can serve both the force and error paths. Apply the [backward-difference convention](../docs/design.md#differentiator) to the differentiator and declare its dependency on the current input.

## Acceptance criteria

- [ ] A constant holds its value, a step changes at its configured time, and a signed sum and gain produce the expected scalar outputs for known inputs.
- [ ] With initial value 4 and input 2, an integrator reports output 4 and state derivative 2 at initialization.
- [ ] A ramp with slope 3 gives an initial output of 0 and a derivative of 3 at later samples within numerical tolerance. A unit step at a sample after startup gives `1/h` at the jump for step size `h` and 0 at the next sample.
- [ ] Rejected candidate evaluations leave the committed input and output unchanged. At an accepted sample at 1 s, pause and edit an upstream constant from 0 to 1. Repeated reads still give differentiator output 0 at 1 s. With a 0.25 s step, every read at the accepted sample at 1.25 s gives 4, and the sample at 1.50 s gives 0. Restart with the edited constant commits input 1 at time zero and gives output 0 initially and at the next sample.
