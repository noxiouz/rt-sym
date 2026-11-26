# 0011 · Verify the closed-loop pilot through its clients

**Status** Open

**Dependencies** [0009](0009-python-client.md) and [0010](0010-browser-observer.md).

## Description

The [reference experiment](../docs/pilot.md) exercises a PI subsystem, a user-defined spring plant, a disturbance input, a controller, and a separate observer.

## Goal

Demonstrate an end-to-end run that can be reproduced from Python and checked against an independent numerical reference.

## Proposed approach

Build the diagram through the public Python API. Save it as a reusable example and run it against a server on the same machine. Use model timestamps to select comparison samples. For the observation check, keep a separate run active while the browser attaches. The analytic position supplies a check independent of the server implementation.

## Acceptance criteria

- [ ] With the documented parameters, zero initial state, unit command, and zero disturbance, the initial force is 2 N. With a 0.001 s step, position at 1 s is within 0.001 m of `1 - 1.5/exp(1)` m.
- [ ] In a separate run with zero command, zero initial state, and mass 1 kg, apply a +1 N disturbance at time zero. After one forward Euler step of 0.001 s the velocity is 0.001 m/s within 0.000001 m/s.
- [ ] Save and reload the diagram and reproduce the samples. In a separate check, expose two PI instances to different errors and verify the zero-driven instance retains its zero integral.
- [ ] Configure Python and the browser to use the same chosen loopback endpoint. The browser follows a Python-controlled run through pause, a gain change, and continue. A restart reproduces a fresh run with the new gain.
