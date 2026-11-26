# 0001 · Agree on the pilot scope

**Status** Done

**Dependencies** None.

## Description

The [pilot experiment](../docs/pilot.md) defines a closed-loop plant with an independent numerical reference. The equation forms, differentiator behavior, and feedback rules determine how its blocks and connections are compiled.

## Goal

Record the equation forms, differentiator behavior, and feedback rules the first implementation can rely on in the [product design](../docs/design.md).

## Proposed approach

Compare the spring equation `m*q'' + b*q' + k*q = F` with its two first-order state equations. For each form, specify how the author sets the initial position and velocity. Drive a differentiator with a ramp of slope 3 and a unit step, and specify the output at startup, at the jump, and after restart.

For the instantaneous loop `e = 3 - y`, `y = 2*e`, choose between solving the simultaneous values `e = 1`, `y = 2` and reporting the cycle before integration. Record the answers beside the examples.

## Acceptance criteria

- [x] Define the [server and client responsibilities](../docs/design.md#simulation-server-and-clients), including how a headless Python script retrieves results and how the pilot exercises a configurable server address on one machine.
- [x] Specify how a browser joins an active Python-controlled run as a read-only observer and how to check that behavior.
- [x] Describe pause, parameter editing, continuation, and restart.
- [x] Include reusable subsystems with independent state and a closed-loop plant that accepts an external signal.
- [x] Provide a reference result that can be checked from Python.
- [x] Settle the [initial custom-equation forms and starter library](../docs/design.md#authoring-a-model), including [differentiator behavior](../docs/design.md#differentiator).
- [x] Decide [how the pilot handles an instantaneous feedback loop and when a user needs an explicit delay](../docs/design.md#feedback-semantics).
