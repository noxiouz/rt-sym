# Cascaded DC motor demo

Three nested feedback loops control the position of a motor shaft. Compare the requested and measured position, speed and current as the motor accelerates and a load comes on.

If you have the source code, start the server from the repository root.

```sh
cargo run --locked --bin rt-sym-server -- --listen 127.0.0.1:8080
```

Open the [DC motor demo](http://127.0.0.1:8080/editor?example=dc-motor). The editor loads the editable diagram and fills in **Runge–Kutta 4**, a step of **0.0009765625 s**, and **3072** steps. Choose **Create run**, then **Start / continue**. To open the same model manually, use **Open JSON** with [examples/dc_motor.json](../examples/dc_motor.json). Select that solver and step before creating the run, and enter **3072** in **Steps** before starting.

The **Command** ramps from 0 to 1 rad between 0.125 and 0.375 s. The **Position Loop** commands speed, the **Speed Loop** commands winding current, and the **Current Loop** commands voltage. Select a loop and choose **Open subsystem** to see its error calculation and PID.

The motor model uses illustrative constants and assumes no voltage saturation. It includes winding resistance and inductance, back EMF, torque and viscous friction. At 1.5 s, **Load Step** adds an opposing shaft torque of 0.05 N·m. The [independent reference calculation](../tasks/0037-cascaded-dc-motor-demo.md#independent-reference) uses the same inputs.

Open **Position Scope (rad)**, **Speed Scope (rad per s)**, and **Current Scope (A)** from their diagram cards. Each tab plots **Setpoint** and **Measured** in the indicated unit. A completed run has 3,073 accepted samples through exactly 3 s.

## Run with adaptive steps

Open the DC motor demo. Before creating a run, choose **Dormand–Prince 5(4)**. Set **Initial step** to `0.03` s and **Maximum step** to `0.08` s. Keep the default minimum of `0.000001` s, absolute tolerance `0.000001`, and relative tolerance `0.001`. Choose **Create run**, set **Steps** to `120`, and select **Start / continue**. The count covers 120 accepted steps and the model time reaches about 2.13 s with these settings.

Open **Position Scope (rad)** and clear **Follow editor**. Focus the playback scrubber and use the arrow keys to compare consecutive accepted rows. The widths vary through the command ramp and load change. The editor's run toolbar shows the last accepted width and rejected-attempt count. In the Live editor, select **DC Motor** and choose **Freeze**, then continue for a few steps. Model time advances while the motor's outputs stay held. Unfreeze it to resume and choose **Restart** to return to time zero with the same solver settings.

With tighter tolerances of `1e-8` absolute and `1e-5` relative, the solver can reach the default minimum near the load change at 1.5 s. A minimum of `1e-8` s lets this example continue with those tolerances. The solver responds to estimated error at its trial times and uses its ordinary accepted endpoints through the load change.

## Monitor the motor in one panel

In the draft, choose **Operator panel** and add a numeric display for `DC Motor / angle` in `rad`, a gauge for `DC Motor / speed` in `rad/s` with limits 0 and 2, and a lamp for `DC Motor / current` in `A` with threshold 0.3. Use **Save JSON** to keep the panel with the model. Create a Runge–Kutta 4 run at 1/1024 s and set **Steps** to 384. Start from the panel to see all three values at 0.375 s. The speed gauge reads about 2.899 rad/s with the needle at the maximum. The current lamp is on. [Build an operator panel](graphical-editor.md#build-an-operator-panel)

## Compare a gain change

1. Finish the original 3,072-step run. In Position Scope, enter a baseline description such as `Kp = 5` and choose **Pin baseline**.
2. In the editor, choose **Restart**, set **Steps** to **384**, and start that shorter batch. It finishes paused at 0.375 s.
3. Open **Position Loop**, select **PID**, and set its **Runtime parameters** `kp` field to **3**. In Speed Scope, the live speed setpoint changes to about **1.87219944 rad/s**. The accepted sample at index 384 still shows **3.12033241 rad/s**. The plant state stays at the accepted boundary.
4. Choose **Restart** again, set **Steps** to **3072**, and run. Position Scope keeps its pinned baseline. At index 384 the tuned position is about **0.24756 rad**, compared with **0.37593 rad** in the baseline. At 3 s the tuned position reaches **0.99788 rad**. The peak current before the load decreases from about **0.359 A** to **0.270 A**.

The runtime gain persists across restart. To save it in a model, choose **Return to draft**, open **Position Loop**, and set the PID instance's `kp` override before saving JSON.

## Headless verification

```sh
PYTHONPATH=python python3 -m rt_sym.dc_motor \
  --base-url http://127.0.0.1:8080 --model examples/dc_motor.json
```

The command checks both solvers against the reference and compares the saved model with the public `rt_sym.dc_motor.build_dc_motor()` builder at all accepted samples. It also checks that a paused edit preserves the boundary and that restart agrees with a fresh model built with `position_kp=3`. It exits nonzero if a check fails. To generate a copy of the arranged model, run `PYTHONPATH=python python3 -m rt_sym.dc_motor --write-model /tmp/dc_motor.json`.

The `--model` check expects the original gain of 5. A gain-3 variant fails that reference check. Save it under a separate filename and open it in the editor to run it.

| Index | Time (s) | RK4 angle (rad) | Speed setpoint (rad/s) | Speed (rad/s) | Current setpoint (A) | Current (A) | Voltage (V) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 384 | 0.375 | 0.3759335184 | 3.1203324081 | 2.8987432365 | 0.3623003697 | 0.3591607532 | 1.0133647243 |
| 1600 | 1.5625 | 0.9525357336 | 0.2373213321 | −0.8833411966 | 0.4959164332 | 0.4800591724 | 0.9323126994 |
| 3072 | 3 | 0.9999385831 | 0.0003070843 | 0.0003789532 | 0.5000134634 | 0.5000145348 | 1.0000651684 |

Euler gives angles of 0.3750861990, 0.9524796669, and 0.9999402185 rad at the same indices. After the load step, the position falls to 0.9085643190 rad at index 1710 with RK4 and 0.9081261122 rad at index 1709 with Euler. At the exact load boundary, index 1536, RK4's final trial sees the new load. The accepted speed is −0.0043737653 rad/s with RK4 and +0.0036903661 rad/s with Euler. Both solvers recover near 1 rad with about 0.5 A and 1 V at 3 s.

## Run the exported model

Use the [native export toolchain](standalone-export.md) on macOS or Linux. Compile the [C host](../examples/native/dc_motor_host.c) against the generated header, then run it beside the moved library.

```sh
work_dir=$(mktemp -d /tmp/rt-sym-motor.XXXXXX)
cargo run --locked --bin rt-sym-export -- examples/dc_motor.json "$work_dir/export"
mkdir "$work_dir/runtime"
case "$(uname -s)" in
  Darwin) library=librt_sym_model.dylib; set -- ;;
  Linux) library=librt_sym_model.so; set -- -ldl ;;
esac
cc -std=c11 -I "$work_dir/export" examples/native/dc_motor_host.c \
  -o "$work_dir/runtime/dc_motor_host" "$@"
mv "$work_dir/export/$library" "$work_dir/runtime/"
(cd "$work_dir/runtime" && ./dc_motor_host "./$library" euler && ./dc_motor_host "./$library" rk4)
```

The host prints the three setpoint and measurement pairs, applied voltage, and load at indices 0, 384, 1536, 1600, and 3072 for each solver.

To attach Chrome to a running external C host at 0.375 s, follow the [native observer example](standalone-export.md#observe-a-native-host).
