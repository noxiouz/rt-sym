# Run your first model

A pump fills a tank while an open valve drains it. As the water rises, the pump delivers less water and the drain carries more away. Run this loop, change the tank area, then check the result from Python.

## Start the simulation server

The documentation is static. The editor and simulation run on a separate server. To build it from source, use Git and a Rust toolchain with Cargo. Run these commands in a terminal. If you already have a checkout, start with the last command from its root.

```sh
git clone https://github.com/noxiouz/rt-sym.git
cd rt-sym
cargo run --locked --bin rt-sym-server
```

Leave this terminal open. The server prints its address. The default is `http://127.0.0.1:8080`. If you use a different address, keep it in both the browser URL and the Python example below.

## Watch the tank fill

1. Open the [pump and tank example](http://127.0.0.1:8080/editor?example=pump-tank) or append `/editor?example=pump-tank` to the server address. The editor opens a draft. Select **Tank** (T-101), the tank icon above the valve. Open **Inspector** if it is closed. Check that **Surface area** is 2 m² and **Initial level** is 1 m.
2. Choose **Create run**. The model pauses at zero seconds. For a fast run, leave the speed at **Max**. To follow the water level in real time, click **Max**, set **Pace** to **×1 (real time)** and close the speed panel.
3. Choose **Start / continue**. After 1,024 steps the simulation pauses at 4 s. T-101 should read about **1.95021 m**. The icon is 65% full on a 0–3 m scale.
4. Click **Level (m)**, the Scope at the far right. The Scope tab plots the tank output `h` against model time. The trace includes 1,025 samples because the server records the initial state.

[![The Scope trace starts at 1 m and approaches 2 m, reaching 1.95021 m at 4 s.](assets/tank-level.jpg)](assets/tank-level.jpg)

The example chooses Runge–Kutta 4 with a step of 1/256 s. **Pace** changes how quickly you see the results. **Step (s)** changes how far the numerical method advances each time.

## Double the surface area

In the editor, open **Run details → Return to draft**. Select T-101. In **Inspector**, change **Surface area** to `4` and press Tab. Leave **Initial level** at `1`. Create a new run and continue for the same 1,024 steps.

| Surface area | Level at 0 s | Level at 4 s | Steady level |
| --- | --- | --- | --- |
| 2 m² | 1 m | 1.95021 m | 2 m |
| 4 m² | 1 m | 1.77687 m | 2 m |

The wider tank needs twice as much water for the same rise in level. At 2 m the two flows balance in either tank. [Rebuild the loop](hydraulics.md#rebuild-the-original-loop).

## Check the same model from Python

Use Python 3.9 or later in a second terminal at the repository root. This example loads the original [pump_tank.json](../examples/pump_tank.json) and creates a separate run. It works with the editor closed.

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
