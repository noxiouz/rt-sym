# 0004 · Load custom blocks from differential equations

**Status** Done

**Dependencies** [0002](0002-model-format.md), the shared output and derivative contract from [0003](0003-starter-blocks.md), and the equation-form decision in [0001](0001-agree-pilot-scope.md). The differentiator policy can be settled independently.

## Description

The pilot plant is authored as a block with a force input, position and velocity outputs, and configurable mass, stiffness, damping, and initial state.

## Goal

Run a user-defined plant from its equations through the same model interface as the built-in blocks.

## Proposed approach

Use the input, output, parameter, and state declarations already stored in the model definition. Follow the [equation source conventions](../docs/design.md#equation-block-source) for assignments, arithmetic, and name resolution.

Compile and resolve expressions when preparing a definition for execution. Reuse the compiled equations across instances and evaluations. Resolve each instance's defaults and overrides independently and expose named outputs, current-input dependencies per output, and derivatives through the shared block evaluator. A state-reading output can be evaluated before inputs used only by derivatives are available. Preserve the checked JSON format and validate executable equation source at compilation, as with executable built-in declarations.

## Acceptance criteria

- [x] Load the [pilot plant](../docs/pilot.md#diagram) from a model definition. At zero position and velocity, mass 1 and input force 2, it gives position derivative 0 and acceleration 2.
- [x] An instance that overrides the default initial velocity with a nonzero value reports that value as its velocity output and position derivative at time zero.
- [x] An unknown name or incomplete state definition produces a diagnostic that identifies the offending declaration or expression.
- [x] Each output reports its own current-input dependencies. State-only outputs evaluate from the caller's state without the force input, and an output that reads the force declares that dependency. Invalid arithmetic or a missing runtime operand produces an evaluation error.
