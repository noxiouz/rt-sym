# 0007 · Preserve state and traces across run controls

**Status** Done

**Dependencies** [0006](0006-solver-interface.md).

## Description

An operator can pause a moving plant, change a controller gain, continue the trace, or start the experiment again from its initial conditions.

## Goal

Give each run consistent time, state, parameters, and signal history through pause, continue, and restart.

## Proposed approach

Keep the run clock, state vector, sampled-block history, and time-stamped trace together. Apply a pause at an accepted step boundary and acknowledge the time reached. On continuation, evaluate the next step with the edited parameters. On restart, initialize a fresh trace using the current parameters and configured initial state. Give clients a way to distinguish traces across a restart.

Edit a declared parameter on a qualified leaf instance while paused. Validate the change using the executable block's parameter rules and evaluate the changed diagram at the current time and state before publishing it. Preserve accepted history and recorded samples. Use the edited live snapshot for current reads, and append the next recorded sample at the next accepted timestamp. A runtime edit to one instance does not change a shared definition.

Reuse the solver's accepted-step boundary when appending samples. Follow the [run controls](../docs/design.md#running-an-experiment) for paused observations and trace samples. Restart starts a new trace generation with a single time-zero sample and resets sampled history using the effective parameters. Keep pause and advance synchronous so the caller controls step timing.

## Acceptance criteria

- [x] Run to a positive model time, pause, and edit a gain. The acknowledged pause time, accumulated integrator values, and earlier samples survive the edit.
- [x] Continuing appends samples after the pause and uses the new gain. Repeated reads while paused return the same simulation time.
- [x] Restart begins a fresh trace at time zero with the edited gain. Its samples agree with a fresh run using that gain and the same initial conditions.
- [x] A qualified parameter edit affects the selected built-in or equation instance. Invalid edits and failed steps leave the run's time, state, current observation, trace, and sampled history unchanged.
