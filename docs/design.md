# Product design

rt-sym models continuous-time control systems as connected blocks. A user should be able to build a diagram with the mouse, run an experiment, and automate the same experiment in Python. The first pilot is a [closed-loop position controller](pilot.md).

## Simulation server and clients

Clients connect directly to a configurable server address. One server runs the entire simulation on its host. For a larger model, that host can be a compute machine while Python and the browser run on a laptop. The pilot exercises the same connection on one machine using a loopback address.

The server owns the model graph, solver, simulation clock, block states, and recorded samples. Clients send model edits and run commands and receive time-stamped samples for the signals they select. The solver advances between commands independently of network round trips.

A terminal script can build and run a model headlessly through the Python client. In the pilot, a browser can attach to that same run after it starts. It reads the current simulation time and block values and plots incoming samples. The browser has read-only access to that run. The server accepts run commands and parameter changes only from the controlling Python client.

A graphical editor can use the same API to build diagrams and control runs it starts itself. The platform and delivery milestone for the full editor are open. Both a browser editor and a native client fit the design.

## Authoring a model

A block declares named inputs and outputs. Depending on the block, it may also declare parameters and continuous state with initial values. A connection carries a signal from an output to an input. The same output can feed a feedback path and a plot. The proposed starter library includes constant and step sources, signed sums, gains, integrators, and differentiators.

A saved diagram can move between clients. A user can build it in Python, edit it graphically, then reopen the edited model from a terminal script. Numerical regression tests use the same Python workflow to run a model and check its outputs.

Users can define blocks with differential equations. A small Lua-like notation is a candidate. The surface syntax and supported equation forms are open. For a derivative of a signal from another block, the pilot uses an explicit differentiator block.

A group of connected blocks can become a named, reusable subsystem with exposed inputs and outputs. A diagram can contain multiple instances of its definition. For example, two axes of a larger installation can use the same controller definition with separate measurements and commands. Each instance owns its state, including the state of any integrator inside it. The editor and Python must both be able to address signals from a particular instance.

## Running an experiment

| Action | Observable behavior |
| --- | --- |
| Run | Start at the configured initial state and advance simulation time. Show current block values and plot selected signals as samples arrive. |
| Pause | Keep the current time, state, and recorded samples available for inspection. |
| Edit and continue | Accept parameter changes at the pause time and advance from the retained state. Append samples to the existing traces. |
| Restart | Start a fresh trace at time zero with the current parameter settings and configured initial values. |

Several traces can share a time axis, for example the commanded and measured positions. The server advances simulation time according to the integration step. A client can redraw the incoming samples at its own refresh rate.

## Numerical execution

A proposed implementation translates the connected model into equations for the solver. For the pilot plant, using position `q` and velocity `v` as states gives a small matrix equation for their derivatives.

```text
[1  0] [q']   [v              ]
[0  m] [v'] = [F - b*v - k*q]
```

Here `m` is the mass, `b` is the damping coefficient, `k` is the spring stiffness, and `F` is the applied force. The matrix is diagonal. For positive mass the evaluator reads `q' = v` and obtains `v'` by dividing the net force by `m`. The assembled equations stay in the numerical core. The pilot UI exposes block values and plots.

If a supported block or feedback loop introduces a small, dense, nonsingular linear system, LU factorization with partial pivoting is a candidate. The factors can be reused for different right-hand sides while the coefficient matrix stays constant. The choice of a general matrix solver and the scope of instantaneous loop support are open. [LAPACK factorization](https://netlib.org/lapack/explore-html/db/d04/group__getrf_gaea332d65e208d833716b405ea2a1ab69.html) and [solve](https://netlib.org/lapack/explore-html/df/d36/group__getrs_gaacd7a8465c8cc0e4e8b88ba4b453630c.html)

Keep the solver interchangeable behind the simulation API. Fixed-step forward Euler is a candidate for the first implementation. It would advance the state by adding the step size times the current derivative. The diagram, block equations, and experiment controls should be reusable with another solver. Rust is the preferred candidate for the core.

The performance priority after the pilot is one run of a large control diagram. Profile the CPU implementation first to identify time spent evaluating blocks, solving any coupled equations, and recording outputs. A GPU experiment should use the same diagram, numerical accuracy, and recorded signals and include data transfer in its timing. [Large-model performance ticket](../tasks/0014-large-model-performance.md)

### Feedback semantics

In the pilot, the load's current position is already part of its state. At each step the controller uses that position to compute a force, which determines the next state. This closes the loop without inserting a delay into the measurement.

A loop made entirely of instantaneous blocks raises a different question. With a sum `e = r - y` and a gain `y = 2*e`, the same-time values at `r = 3` are `e = 1` and `y = 2`. Substituting the previous sample of `y` would introduce a one-step delay and change the response. Whether the pilot solves such loops directly or reports them when assembling the diagram is open.

## Standalone execution

A longer-term goal is to compile a diagram to native code or WebAssembly and run it independently of the simulation server and its clients. A native artifact should expose model values through exported variables or an inspection API. The first target and its external interface remain to be chosen.

## Open design questions

- Which equation forms should the first custom-block language accept, and how should authors specify initial conditions for higher-order equations?
- How should a differentiator initialize its output and handle a discontinuous input?
- Which instantaneous feedback loops, if any, should the first solver support?
- Does a pilot installation need vector signals and a multiplexer? The reference experiment uses sums for forces and overlays separate traces for comparison.
