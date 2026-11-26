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

The controller and force sum implement these relationships.

```text
e  = r - q
z' = e
F  = Kp*e + Ki*z + d
```

Define the plant as a custom equation block. It takes total force `F` as input, exposes position `q` and velocity `v`, and has parameters for mass `m`, damping `b`, and stiffness `k`. The states `q` and `v` each default to zero. A plant instance can override either initial value. The [equation source](design.md#equation-block-source) defines the state derivatives and outputs.

```text
q' = v
v' = (F - b*v - k*q) / m
q = q
v = v
```

## Reference run

Use SI units, with `m = 1`, `b = 3`, `k = 1`, `Kp = 2`, and `Ki = 1`. Start the plant and controller at `q = v = z = 0`. Apply a unit position command at time zero and hold the disturbance at zero. The initial controller force is 2 N and the initial acceleration is 2 m/s². At one second the exact position is `1 - 1.5/exp(1)` metres, approximately `0.448181` m.

Overlay reference and measured position. In a separate run, apply a disturbance or pause and change the controller gain. Continue from the saved position, velocity, and controller integral. Restarting with those parameter settings should reproduce a fresh run using those settings from time zero.

## Pilot checks

Run the server, Python client, and browser on one machine. Start the server on a loopback address with a port chosen for this run, and supply that address and port to both clients.

- Connect from a Python script in a terminal. Build the diagram, save it, run it, and read the time and position samples with the graphical client closed. Using a proposed fixed step of 0.001 s, check the position at one second against the reference within 0.001 m.
- During a Python-controlled run, connect the [browser observer](browser-observer.md) after the load has started to move. Display the reference and measured position. Compare a position sample in both clients at the same simulation time. Verify that the server rejects a pause command submitted by the observer.
- Pause from Python, change a gain, and resume. The browser follows the pause and continuation of the same trace. The clock and accumulated states continue from the pause point, and earlier samples remain available. Restart from Python and check the initial conditions and trace origin.
- When the graphical editor is available, open the saved diagram and start a run from the editor. Save a parameter edit and verify that a headless Python run of that diagram uses the edited value.
- Place two instances of the same PI subsystem in one diagram and drive them independently. Driving one with a nonzero error while the other receives zero must leave the second instance's initially zero integral at zero.
- As a small independent Python check, drive an integrator with a constant input of 2 from an initial state of zero. Its output at 3 s should be 6 within numerical tolerance.
