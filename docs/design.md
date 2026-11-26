# Product design

rt-sym models continuous-time control systems as connected blocks. A user should be able to build a diagram with the mouse, run an experiment, and automate the same experiment in Python. The first pilot is a [closed-loop position controller](pilot.md).

## Authoring a model

A block declares named inputs and outputs. Depending on the block, it may also declare parameters and continuous state with initial values. A connection carries a signal from an output to an input. The same output can feed a feedback path and a plot. The proposed starter library includes constant and step sources, signed sums, gains, integrators, and differentiators.

The graphical editor and Python operate on a common model. Both can create blocks and connect ports. A diagram built by a script can be opened and edited graphically, and Python can reopen the edited diagram. A terminal script can build the model, run it headlessly, and read signal samples with their simulation times. This is also the entry point for numerical regression tests.

Users can define blocks with differential equations. A small Lua-like notation is a candidate. The surface syntax and supported equation forms are open. For a derivative of a signal from another block, the pilot uses an explicit differentiator block.

A group of connected blocks can become a named, reusable subsystem with exposed inputs and outputs. A diagram can contain multiple instances of its definition. For example, two axes of a larger installation can use the same controller definition with separate measurements and commands. Each instance owns its state, including the state of any integrator inside it. The editor and Python must both be able to address signals from a particular instance.

## Running an experiment

| Action | Observable behavior |
| --- | --- |
| Run | Start at the configured initial state and advance simulation time. Show current block values and plot selected signals as samples arrive. |
| Pause | Keep the current time, state, and recorded samples available for inspection. |
| Edit and continue | Accept parameter changes at the pause time and advance from the retained state. Append samples to the existing traces. |
| Restart | Start a fresh trace at time zero with the current parameter settings and configured initial values. |

Several traces can share a time axis, for example the commanded and measured positions. The integration step controls numerical advancement. The display can refresh at a separate rate. Wall-clock pacing remains a UI choice.

## Numerical execution

A proposed implementation translates the connected model into equations for the solver. For the pilot plant, using position `q` and velocity `v` as states gives a small matrix equation for their derivatives.

```text
[1  0] [q']   [v              ]
[0  m] [v'] = [F - b*v - k*q]
```

Here `m` is the mass, `b` is the damping coefficient, `k` is the spring stiffness, and `F` is the applied force. At a given state the right-hand side can be evaluated, the derivatives obtained, and the state advanced. The matrix representation and how much of the diagram to assemble together are internal design decisions. The pilot UI exposes block values and plots. Equation and matrix inspection are outside its scope.

Keep the solver interchangeable behind the simulation API. Fixed-step forward Euler is a candidate for the first implementation. It would advance the state by adding the step size times the current derivative. The diagram, block equations, and experiment controls should be reusable with another solver. Rust is the preferred candidate for the core. The choice of a browser or native editor is open.

### Feedback semantics

In the pilot, the load's current position is already part of its state. At each step the controller uses that position to compute a force, which determines the next state. This closes the loop without inserting a delay into the measurement.

A loop made entirely of instantaneous blocks raises a different question. With a sum `e = r - y` and a gain `y = 2*e`, the same-time values at `r = 3` are `e = 1` and `y = 2`. Substituting the previous sample of `y` would introduce a one-step delay and change the response. Whether the pilot solves such loops directly or reports them when assembling the diagram is open.

## Standalone execution

A longer-term goal is to compile a diagram to native code or WebAssembly and run it independently of the editor. A native artifact should expose model values through exported variables or an inspection API. The first target and its external interface remain to be chosen.

## Open design questions

- Which equation forms should the first custom-block language accept, and how should authors specify initial conditions for higher-order equations?
- How should a differentiator initialize its output and handle a discontinuous input?
- Which instantaneous feedback loops, if any, should the first solver support?
- Does a pilot installation need vector signals and a multiplexer? The reference experiment uses sums for forces and overlays separate traces for comparison.
