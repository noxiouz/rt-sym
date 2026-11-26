# 0004 · Load custom blocks from differential equations

**Status** Open

**Dependencies** [0002](0002-model-format.md), the shared output and derivative contract from [0003](0003-starter-blocks.md), and the equation-form decision in [0001](0001-agree-pilot-scope.md). The differentiator policy can be settled independently.

## Description

The pilot plant is authored as a block with a force input, position and velocity outputs, and configurable mass, stiffness, damping, and initial state.

## Goal

Run a user-defined plant from its equations through the same model interface as the built-in blocks.

## Proposed approach

Parse declarations and arithmetic expressions when loading the block. Resolve names to port, parameter, or state references and expose evaluators for outputs and state derivatives. Each continuous state has a default initial value, an optional instance override, and one explicit first-order derivative equation. The pilot plant has separate position and velocity states.

## Acceptance criteria

- [ ] Load the [pilot plant](../docs/pilot.md#diagram) from a model definition. At zero position and velocity, mass 1 and input force 2, it gives position derivative 0 and acceleration 2.
- [ ] An instance that overrides the default initial velocity with a nonzero value reports that value as its velocity output and position derivative at time zero.
- [ ] An unknown name or incomplete state definition produces a diagnostic that identifies the offending declaration or expression.
