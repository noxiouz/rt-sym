# 0007 · Preserve state and traces across run controls

**Status** Open

**Dependencies** [0006](0006-solver-interface.md).

## Description

An operator can pause a moving plant, change a controller gain, continue the trace, or start the experiment again from its initial conditions.

## Goal

Give each run consistent time, state, parameters, and signal history through pause, continue, and restart.

## Proposed approach

Keep the run clock, state vector, sampled-block history, and time-stamped trace together. Apply a pause at an accepted step boundary and acknowledge the time reached. On continuation, evaluate the next step with the edited parameters. On restart, initialize a fresh trace using the current parameters and configured initial state. Give clients a way to distinguish traces across a restart.

## Acceptance criteria

- [ ] Run to a positive model time, pause, and edit a gain. The acknowledged pause time, accumulated integrator values, and earlier samples survive the edit.
- [ ] Continuing appends samples after the pause and uses the new gain. Repeated reads while paused return the same simulation time.
- [ ] Restart begins a fresh trace at time zero with the edited gain. Its samples agree with a fresh run using that gain and the same initial conditions.
