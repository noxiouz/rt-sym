# 0005 · Compile reusable subsystems and feedback paths

**Status** Open

**Dependencies** [0003](0003-starter-blocks.md), [0004](0004-equation-blocks.md), and the instantaneous-loop decision in [0001](0001-agree-pilot-scope.md).

## Description

A diagram may use the same subsystem definition several times and connect a plant's position output back to its controller.

## Goal

Produce an executable evaluation order and independent runtime state for every subsystem instance.

## Proposed approach

Expand subsystem port bindings into qualified instance paths and assign each state a slot per instance. Order outputs by their same-time dependencies before computing derivatives. Use dependencies at output-port level because a block can expose both a state and an output that directly reads an input. Apply the [pilot feedback rules](../docs/design.md#feedback-semantics) and identify the blocks involved when compilation detects an instantaneous cycle.

## Acceptance criteria

- [ ] Two instances of the same PI definition have separate integrator state slots and separately addressable signals. Updating one instance's state leaves the other instance at its initial value.
- [ ] The spring feedback diagram evaluates the same force and derivatives after permuting its block declarations. At the initial unit command those values include force 2 and acceleration 2.
- [ ] For the loop `e = 3 - y`, `y = 2*e`, compilation reports the sum and gain as an instantaneous cycle before integration starts.
