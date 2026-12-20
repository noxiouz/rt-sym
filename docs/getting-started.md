# Run your first model

What happens if you double the surface area of a tank? The water rises more slowly, but it reaches the same final level. You can follow the results here or [download the model](../examples/pump_tank.json) to try it in rt-sym.

## Compare the two tanks

Both tanks start at 1 m. Pump P-101 fills the tank while valve XV-101 drains it. As the level rises, the pump delivers less water and the valve lets more out. At 2 m the two flows balance. The wider tank needs twice as much water for the same rise in level.

| Time | 2 m² tank | 4 m² tank |
| ---: | ---: | ---: |
| 0 s | 1 m | 1 m |
| 1 s | 1.52763 m | 1.31271 m |
| 2 s | 1.77687 m | 1.52763 m |
| 4 s | **1.95021 m** | **1.77687 m** |

[![The Scope trace starts at 1 m and approaches 2 m, reaching 1.95021 m at 4 s.](assets/tank-level.jpg)](assets/tank-level.jpg)

The trace shows the 2 m² tank. It reaches 1.77687 m in 2 s. The wider tank takes 4 s to reach the same level. See [the flow equations](hydraulics.md#rebuild-the-original-loop) to check the numbers.

## Try the model

These pages show recorded results. Running the model requires an rt-sym server.

- **Server already running?** [Open the example on this computer](http://127.0.0.1:8080/editor?example=pump-tank) at the default address, or add `/editor?example=pump-tank` to your server's address. Then [watch the tank fill](#watch-the-tank-fill).
- **First time using rt-sym?** [Start a local server](#start-the-simulation-server) from the public source code with Cargo.
- **Using Python?** With a running server and the Python client, [compare both tanks from a script](#check-the-same-model-from-python).

## Start the simulation server

Install Git and a Rust toolchain with Cargo. Clone [rt-sym on GitHub](https://github.com/noxiouz/rt-sym) and start the server. If you already have a checkout, run just the last command from its root.

```sh
git clone https://github.com/noxiouz/rt-sym.git
cd rt-sym
cargo run --locked --bin rt-sym-server
```

Leave this terminal open. The server prints its address. If it differs from `http://127.0.0.1:8080`, use the printed address in the browser and the Python script.

## Watch the tank fill

1. Open [the local example](http://127.0.0.1:8080/editor?example=pump-tank). In the draft, select **Tank** (T-101), the icon above the valve.
2. Open **Inspector** if it is closed. Check that **Surface area** is 2 m² and **Initial level** is 1 m.
3. Choose **Create run**. The model pauses at zero seconds. Leave the speed at **Max** for a fast run. For real time, click **Max**, set **Pace** to **×1 (real time)** and close the speed panel.
4. Choose **Start / continue**. After 1,024 steps the model pauses at 4 s. T-101 reads **1.95021 m** and the tank icon is 65% full on its 0–3 m scale.
5. Click **Level (m)**, the Scope at the far right. The plot includes the initial state, so you see 1,025 samples.

The solver uses fourth-order Runge–Kutta with a step of 1/256 s. **Pace** controls how fast the run appears on screen. **Step (s)** changes the time interval used in the calculation.

## Double the surface area

Choose **Run details → Return to draft**. Select T-101 and change **Surface area** to `4` in **Inspector**. Press Tab to apply the value. Leave **Initial level** at `1`.

Create another run and advance the same 1,024 steps. The level at 4 s should now be **1.77687 m**.

## Check the same model from Python

Use Python 3.9 or later in a second terminal at the repository root. The script loads the original model and starts a separate run for each area. You can close the editor.

```sh
PYTHONPATH=python python3 - <<'PY'
from rt_sym import Client, Diagram

model = Diagram.load("examples/pump_tank.json")
client = Client(base_url="http://127.0.0.1:8080")
for area in (2, 4):
    model.root.set_parameter("Tank", "area", area)
    run = client.create_run(model, step_size=1 / 256, solver="rk4")
    end = run.advance(1024)
    level = end.signal("Tank", "h")
    print(f"{area} m²  {end.time:.0f} s  {level:.5f} m  {end.sample_count} samples")
PY
```

Expect the two readings below. The Python instance name is `Tank`. Its diagram tag is `T-101`.

```text
2 m²  4 s  1.95021 m  1025 samples
4 m²  4 s  1.77687 m  1025 samples
```

To run your own edit from Python, choose **File → Save JSON** in the editor and pass the saved path to `Diagram.load`. Solver and step settings belong to the run, so supply those to `create_run`.

## Where to go next

- [Choose blocks](blocks.md) and connect their signals in a new diagram.
- [Build the loop in Python](hydraulics.md#rebuild-the-original-loop) from catalog definitions.
- [Follow a Python run in the browser](browser-observer.md) while the script controls the simulation.
