# 0001 · Agree on the pilot scope

**Status** In progress

Define the first experiment that exercises both model authoring interfaces and can be checked numerically. The [product design](../docs/design.md) records the shared behavior. The [pilot experiment](../docs/pilot.md) provides the candidate diagram and reference values.

## Acceptance criteria

- [x] Define the [local simulation server and client responsibilities](../docs/design.md#simulation-server-and-clients), including how a headless Python script runs the model and retrieves numerical results.
- [x] Specify how a browser joins an active Python-controlled run as a read-only observer and how to check that behavior.
- [x] Describe pause, parameter editing, continuation, and restart.
- [x] Include reusable subsystems with independent state and a closed-loop plant that accepts an external signal.
- [x] Provide a reference result that can be checked from Python.
- [ ] Settle the initial custom-equation forms and the scope of the first block library, including differentiator behavior.
- [ ] Decide how the pilot handles an instantaneous feedback loop and when a user needs an explicit delay.
