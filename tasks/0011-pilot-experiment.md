# 0011 · Verify the closed-loop pilot through its clients

**Status** Done

**Dependencies** [0009](0009-python-client.md) and [0010](0010-browser-observer.md).

## Description

The [reference experiment](../docs/pilot.md) exercises a PI subsystem, a user-defined spring plant, a disturbance input, a controller, and a separate observer.

## Goal

Demonstrate an end-to-end run that can be reproduced from Python and checked against an independent numerical reference.

## Proposed approach

Build the diagram through the public Python API. Save it as a reusable example and run it against a server on the same machine. Use model timestamps to select comparison samples. For the observation check, keep a separate run active while the browser attaches. The analytic position supplies a check independent of the server implementation.

Build the baseline, disturbance, and tuned cases with one model builder and use the same PI definition in the isolation check. Save and reload the baseline as version-1 JSON using the existing Python model API. A terminal check runs these cases through the server and retrieves accepted samples by index and model time. Follow the [pilot instructions](../docs/pilot.md#run-the-pilot-from-python) to repeat the headless and browser checks.

## Acceptance criteria

- [x] With the documented parameters, zero initial state, unit command, and zero disturbance, the initial force is 2 N. With a 0.001 s step, position at 1 s is within 0.001 m of `1 - 1.5/exp(1)` m.
- [x] In a separate run with zero command, zero initial state, and mass 1 kg, apply a +1 N disturbance at time zero. After one forward Euler step of 0.001 s the velocity is 0.001 m/s within 0.000001 m/s.
- [x] Save and reload the diagram and reproduce the samples. In a separate check, expose two PI instances to different errors and verify the zero-driven instance retains its zero integral.
- [x] Configure Python and the browser to use the same chosen loopback endpoint. Attach to an active run and compare the plotted reference and measured position with Python at the same accepted sample index. The browser follows the run through pause, a gain change, and continue. Restart resets the browser trace and reproduces a fresh run with the new gain.

## Verification

The [headless pilot command](../docs/pilot.md#run-the-pilot-from-python) measured an initial force of 2 N and position of 0.448272831 m at one second, against the analytic value of 0.448180838 m. The disturbance case gave 0.001 m/s after one step. The driven and undriven PI integrals were 1 and 0. All 1,001 accepted samples matched after saving and reloading, and all 1,001 accepted samples matched between the restarted and fresh runs with gain 3. The locked server build and 16 Python tests passed.

Using the [interactive procedure](../docs/pilot.md#follow-a-python-controlled-run-in-the-browser), Chrome attached while the Python-controlled run was advancing on the same loopback endpoint. The reference and position matched at the selected accepted index, including a late sample with a rounded display time. Pause and gain editing preserved the accepted samples, continuation extended the same trace, and restart began a new generation at index zero.
