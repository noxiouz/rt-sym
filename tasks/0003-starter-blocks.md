# 0003 · Implement the starter control blocks

**Status** Open

**Dependencies** [0002](0002-model-format.md). The differentiator depends on its policy in [0001](0001-agree-pilot-scope.md).

## Description

The pilot uses signal sources, arithmetic blocks, and an integrator. The initial library also needs an explicit block for differentiating an input signal.

## Goal

Provide the blocks needed to build the pilot controller and to measure a signal derivative.

## Proposed approach

Define a common block contract for built-in and user-defined blocks. A block declares its ports, parameters, continuous states, and the current inputs each output depends on. Given a simulation time, parameter values, current inputs, and a state snapshot, its evaluators return the named outputs and the derivatives of its continuous states. A signed sum can serve both the force and error paths. If the selected differentiator uses a backward difference, retain its previous accepted input sample and time. Update this history once per accepted step so repeated solver evaluations give the same result.

## Acceptance criteria

- [ ] A constant holds its value, a step changes at its configured time, and a signed sum and gain produce the expected scalar outputs for known inputs.
- [ ] With initial value 4 and input 2, an integrator reports output 4 and state derivative 2 at initialization.
- [ ] A ramp with slope 3 gives a derivative of 3 after startup within numerical tolerance. Startup, a unit step, and a restart follow the convention recorded in 0001.
