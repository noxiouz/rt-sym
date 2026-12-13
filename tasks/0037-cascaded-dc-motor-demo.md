# 0037 · Demonstrate cascaded DC motor control

**Status** Done

**Dependencies** [0004](0004-equation-blocks.md), [0009](0009-python-client.md), [0012](0012-graphical-editor.md), [0013](0013-standalone-export.md), [0016](0016-oscilloscope.md), [0019](0019-fixed-step-rk4.md), [0021](0021-save-diagram-layout.md), [0025](0025-compare-scope-runs.md), [0033](0033-pid-controller-block.md), and [0036](0036-sampled-signal-source.md).

## Description

The position pilot shows one feedback loop around a mechanical plant. This demonstration combines position, speed and winding-current feedback around a DC motor, with a commanded move and an opposing shaft load.

## Goal

Ship a legible, ready-to-run diagram that users can open, inspect, tune and compare in the editor. Provide the same example as a public Python builder and a repeatable headless and native check. [DC motor demonstration design](../docs/design.md#dc-motor-demonstration)

## Proposed approach

Model a rigid, direct-drive DC motor in one equation block, with voltage `v` and opposing load torque `load` as inputs. Expose position `angle`, angular velocity `speed`, and winding `current` as states and outputs, initialized to zero. Use `angle' = speed`, `speed' = (kt*current - b*speed - load)/j`, and `current' = (v - r*current - ke*speed)/l`. Use illustrative SI values `r = 2 Ω`, `l = 0.02 H`, `j = 0.001 kg·m²`, `b = 0.01 N·m·s/rad`, `kt = 0.1 N·m/A`, and `ke = 0.1 V·s/rad`. This model includes viscous friction, winding resistance and inductance, torque proportional to current and speed-dependent back EMF. It uses ideal voltage actuation and linear motor constants. Treat the results as an illustrative simulation of the specified model.

Use three explicit feedback subsystems. In each, a Signed Sum subtracts the corresponding motor measurement from the reference and feeds a PID. The position loop is P with `kp = 5 s⁻¹`, commanding speed. The speed loop is PI with `kp = 0.3 A·s/rad` and `ki = 3 A/rad`, commanding current. The current loop is PI with `kp = 4 V/A` and `ki = 400 V/(A·s)`, commanding voltage. Set `kd = 0`, `tau = 0.1 s` and zero controller initial states in all three. Use the same Signed Sum and PID leaf definitions with instance parameters and construct the three reusable subsystem definitions with a common Python builder helper. Version-1 wrapper instances cannot override their internal parameters. One opaque equation block for the entire closed loop would hide the three references, and assembling every leaf at root would make the schematic harder to inspect.

Drive position from the linear Sampled Signal with knots `(0,0), (0.125,0), (0.375,1), (3,1)` in seconds and radians. Apply a Step of magnitude `0.05 N·m` at `t = 1.5 s` in the negative angular direction. Use `h = 0.0009765625 s` (`1/1024 s`) and 3,072 steps, giving 3,073 accepted samples through 3 s. Recommend RK4 for the demo. The dyadic step places the command and load knots on exact accepted times for either solver and fits one ordinary browser batch. At the loaded equilibrium, the expected current is `load/kt = 0.5 A` and the winding voltage is `r*current = 1 V` at zero speed.

Check in `examples/dc_motor.json` as an ordinary version-1 model with deliberate root and per-definition layouts. Keep short card and port names. Arrange the command and cascade prominently and keep the three prewired Scope pairs easy to find. Label the two channels Setpoint and Measured in each Scope and show its unit, with position in rad, speed in rad/s, and current in A. Position command and Position Scope should be reachable in the initial horizontal view at laptop widths. Give feedback routes space around cards and save an error-to-PID layout inside each loop.

Expose one demo entry point at `/editor?example=dc-motor`. Serve the checked-in JSON from a fixed same-origin URL. Load it through the same version-1 parser and draft replacement helper as Open JSON. Prefill RK4, step and batch count on that initial demo page for untouched controls. A delayed load must respect changes to the initial draft, authoring actions and manual Open JSON. The draft is ready for Create run and Start / continue. Bare `/editor` uses its usual defaults, and manual file import leaves the controls as set. The checked-in file also works through Open JSON if the demo link is unavailable.

Put the public builder and finite headless check in `python/rt_sym/dc_motor.py`, using public model and run APIs. Keep the checked-in diagram reproducible from the builder, including layouts, with the model as the executable reference used by the browser and native exporter. Document a headless command such as `PYTHONPATH=python python3 -m rt_sym.dc_motor --base-url http://127.0.0.1:8080 --model examples/dc_motor.json`. Provide the commands and expected checkpoint readings in `docs/dc-motor.md`, linked from the repository README. Give the exact solver, step and batch count for manual Open JSON, plus native commands using the existing loader and a small `examples/native/dc_motor_host.c`. The host should report the same qualified checkpoints after loading the exported library from a separate runtime directory.

Teach one gain change. Complete and pin the baseline in Position Scope. Restart with the baseline parameters, run to accepted index 384, and pause on that boundary. Open the Position Loop and tune the inner PID's `kp` from 5 to 3. At that timestamp the live speed command changes from about 3.12033 to 1.87220 rad/s. Inspect both the recorded row and the live value before restarting. Restart and run the same 3,072-step batch to compare the curves in the same Scope. The lower gain reduces peak current before the load from about 0.359 A to 0.270 A and delays the position response. At index 384 the position is about 0.24756 rad with the edited gain and 0.37593 rad with the original gain. A runtime gain edit applies to the restarted run. Saving that gain in the model requires a draft override.

## Independent reference

Use the angle error, speed error and current error to substitute the three control laws into a linear system for `(angle, speed, current, speed_integral, current_integral)`. Augment it with reference, load and reference slope. Apply `I + hA` for Euler and `I + hA + (hA)^2/2 + (hA)^3/6 + (hA)^4/24` for RK4 using high-precision decimal arithmetic. The reference slope is 0 before index 128, 4 between indices 128 and 384, and 0 afterward. At index 1,536 set the load to 0.05 N·m. The preceding RK4 step's final rate trial sees the new load, which contributes an additional `-50*h/6` rad/s to the speed at that boundary. Euler reads the new load starting with the next step. Check the recurrence against direct solver stages and compute the setpoints from the accepted states.

RK4 checkpoints from the independent recurrence use the six columns below, in addition to the known position command.

| Index | Angle (rad) | Speed setpoint (rad/s) | Speed (rad/s) | Current setpoint (A) | Current (A) | Voltage (V) |
| --- | --- | --- | --- | --- | --- | --- |
| 384 | 0.3759335184 | 3.1203324081 | 2.8987432365 | 0.3623003697 | 0.3591607532 | 1.0133647243 |
| 1,600 | 0.9525357336 | 0.2373213321 | -0.8833411966 | 0.4959164332 | 0.4800591724 | 0.9323126994 |
| 3,072 | 0.9999385831 | 0.0003070843 | 0.0003789532 | 0.5000134634 | 0.5000145348 | 1.0000651684 |

Euler gives angles `0.3750861990`, `0.9524796669` and `0.9999402185` rad at those same indices. The position minimum after load is `0.9085643190 rad` at index 1,710 in RK4 and `0.9081261122 rad` at index 1,709 in Euler. At load index 1,536 the speed is `-0.0043737653 rad/s` in RK4 and `+0.0036903661 rad/s` in Euler. The independent tuned RK4 angles at indices 384 and 3,072 are `0.2475616121` and `0.9978761276` rad.

## Acceptance criteria

- [x] The checked-in model opens through the demo link and Open JSON. Its builder regenerates the same executable model and saved layout. In real Chrome at a laptop viewport around 1280 × 800, locate the command and Position Scope without horizontal scrolling, find the other two Scopes, and trace the forward cascade and each feedback through distinct labeled ports. Open each loop and confirm the saved layout and inspectable error and PID. Check a narrow viewport for usable access with the ordinary canvas scroll. Save and reopen with exact IDs, bindings and positions. The demo link pre-fills the three run settings without creating a run. A delayed response cannot replace a newer draft or overwrite edited run controls. Unknown examples leave the normal editor available.
- [x] Execute the checked-in file and regenerated Python model on both solvers. Check 3,073 accepted times including exact knot boundaries, initial rest, the ramp to 1 rad and the load step at index 1,536. Check the tabulated RK4 output values and Euler position, load-edge speed and sag references within `1e-8` in their units. Verify recovery after the sag and loaded current and voltage at 3 s within `0.001 A` and `0.001 V` of 0.5 A and 1 V. Confirm the public headless command reports the checkpoint results and fails if they differ.
- [x] In Chrome run the ready-to-open model and open all three prewired Scopes. Verify each tab has the two labeled same-unit traces, the recorded sample count and readings at indices 384, 1,600 and 3,072. Compare live and accepted values against the same saved model in Python. Open and run a browser-downloaded model through the ordinary public workflow.
- [x] At paused index 384, tune the Position Loop PID from 5 to 3. Confirm the unchanged recorded row and plant state and the live speed command of about `1.8721994448 rad/s`. After Restart the tuned generation matches a fresh instance of the tuned builder. Confirm its two listed position readings and visible comparison with the pinned baseline in the same Position Scope.
- [x] Export the checked-in diagram and run the C host for Euler and RK4 with the moved library. Compare the qualified Scope-pair values and voltage with Python and Rust at the documented checkpoints, and verify that the native host starts and reaches 3 s. Run the locked Rust, native C, Python and editor suites. The README points to a concise demo guide with a launch link, a manual file workflow, a gain comparison, the headless check and native instructions.

## Verification

- The builder, checked-in JSON and browser download matched, including root and all three nested layouts. Chrome verified the laptop schematic and narrow manual-open workflow, fixed demo settings and late-load guards, and all three paired Scope tabs with unit labels.
- Each solver produced 3,073 samples at the exact dyadic times. Python matched the independent 48-digit reference within 5.4e-15 across the checked signals. The headless verification passed over TCP and a Unix-domain socket and rejected a model with the wrong baseline gain.
- The three Scope traces matched Python. At the paused gain edit, the recorded row and plant state stayed intact and the live speed command changed to about 1.87219944 rad/s. The restarted run matched a fresh tuned model and appeared beside the pinned baseline. A subsequent draft override was saved and verified through Undo and Redo.
- The moved C library matched the Rust checkpoints and Python's complete 3,073-row traces for both solvers. The README links to the demo guide with launch, manual Open JSON, gain comparison, headless and native instructions.
- The locked build, formatting and links passed, along with 145 Rust tests including 18 native C host tests, 39 Python client tests, 38 editor and Scope tests, and three benchmark validation tests.
