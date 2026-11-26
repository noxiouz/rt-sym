# Pilot experiment

Regulate the position of a load attached to a spring and damper. A step in the reference gives the operator a known input. A second input applies an external force, so the same diagram can demonstrate recovery from a disturbance. The apparatus and numbers below are a proposed reference case.

## Diagram

```mermaid
flowchart LR
    ref["Position reference r"] --> error["Position error r - q"]
    error --> controller["PI controller"]
    controller --> force["Sum of forces"]
    load["Disturbance force d"] --> force
    force --> plant["Mass, spring and damper"]
    plant -->|"Measured position q"| error
```

Build the proportional-integral (PI) controller as a reusable subsystem. Its input is the position error `e`. Inside it, a gain produces `Kp*e`, an integrator accumulates `z' = e`, and a second gain produces `Ki*z`. Their sum is the controller output. Put the disturbance sum outside the subsystem so the controller can be reused with another plant.

Define the plant as a custom equation block. It takes total force `F` as input, exposes position `q` and velocity `v`, and has parameters for mass `m`, damping `b`, and stiffness `k`. The design notation below describes the physics. The custom-block syntax is still open.

```text
e  = r - q
z' = e
F  = Kp*e + Ki*z + d
q' = v
m*v' = F - b*v - k*q
```

## Reference run

Use SI units, with `m = 1`, `b = 3`, `k = 1`, `Kp = 2`, and `Ki = 1`. Start the plant and controller at `q = v = z = 0`. Apply a unit position command at time zero and hold the disturbance at zero. The initial controller force is 2 N and the initial acceleration is 2 m/s². At one second the exact position is `1 - 1.5/exp(1)` metres, approximately `0.448181` m.

Overlay reference and measured position. In a separate run, apply a disturbance or pause and change the controller gain. Continue from the saved position, velocity, and controller integral. Restarting with those parameter settings should reproduce a fresh run using those settings from time zero.

## Pilot checks

- Build the diagram in Python from a terminal, save it, run it, and read the time and position samples. Using a proposed fixed step of 0.001 s, check the position at one second against the reference within 0.001 m.
- Open the saved diagram in the editor, inspect a block's current value, and watch the two position traces appear during the run. Save a parameter edit and verify that a headless Python run of that diagram uses the edited value.
- Pause after the load has started to move, change a gain, and resume. The clock and accumulated states continue from the pause point, and earlier samples remain available. Restart and check the initial conditions and trace origin.
- Place two instances of the same PI subsystem in one diagram and drive them independently. Driving one with a nonzero error while the other receives zero must leave the second instance's initially zero integral at zero.
- As a small independent Python check, drive an integrator with a constant input of 2 from an initial state of zero. Its output at 3 s should be 6 within numerical tolerance.
