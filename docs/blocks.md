# Block library

The editor and Python share [27 starter blocks](../python/rt_sym/block_library.json). Use the name in **Blocks** to find a block in the editor. Pass its ID to `add_starter` in [Python](#use-the-same-blocks-in-python).

## Hydraulics

| Block and Python ID | What it does |
| --- | --- |
| **Tank** `hydraulic_tank` | Tracks the liquid level from inlet flow, outlet flow and tank area. The icon shows the level. |
| **Pump** `hydraulic_pump` | Converts a command and a head rise into forward flow. Flow stops at the shutoff head. |
| **Adjustable valve** `hydraulic_valve` | Restricts forward flow according to the opening and head drop. |
| **Linear resistance** `hydraulic_resistance` | Allows flow in either direction. The sign of the head drop determines the direction. |

In the [pump and tank example](hydraulics.md#fill-and-drain-a-tank), you wire the heads and flows explicitly. The tank icon has a display range. The equation itself allows the level to drop below zero or rise past the top of the tank.

To detect a failed start, measure shaft speed. Flow alone cannot tell you whether the shaft is turning. See the [pump drive example](pump-drive.md) and [bind a symbol to a measurement](graphical-editor.md#live-equipment-states).

## Basic

| Block and Python ID | What it does |
| --- | --- |
| **Constant** `constant` | Holds a fixed value. |
| **Step** `step` | Changes from one value to another at a specified time. |
| **Sine** `sine` | Generates a periodic signal with adjustable amplitude, frequency, phase and offset. |
| **Signed sum** `signed_sum` | Adds or subtracts inputs. Use it to subtract a measurement from a setpoint. |
| **Gain** `gain` | Multiplies a signal by a constant. |
| **Saturation** `saturation` | Clips a signal at lower and upper limits. |
| **Dead Zone** `dead_zone` | Returns zero inside a band and the signed distance from the nearest limit outside it. |
| **PID** `pid` | Combines proportional, integral and filtered derivative terms. |
| **Transport Delay** `transport_delay` | Looks back by a fixed duration in model time. |
| **Unit Delay** `unit_delay` | Returns the input from the previous accepted step. |
| **Integrator** `integrator` | Accumulates an input over time, starting from an initial value. |
| **Differentiator** `differentiator` | Estimates the rate of change from consecutive accepted samples. |
| **Mux** `mux` | Combines scalar signals into a vector in port order. |
| **Demux** `demux` | Splits a vector into scalar signals in the same order. |
| **Scope** `scope` | [Plots one or more signals](graphical-editor.md#plot-signals-with-scope) during a run or in Playback. |

For recorded values, choose **Sampled Signal**. For a ratio of polynomials in `s`, choose **Transfer Function**. Both open definition editors. The [block reference](design.md#starter-block-declarations) lists port types, parameters and initial states.

## Logic

| Block and Python ID | What it does |
| --- | --- |
| **AND** `logic_and` | Returns 1 when both inputs are true. |
| **OR** `logic_or` | Returns 1 when at least one input is true. |
| **NOT** `logic_not` | Inverts a Boolean input. |
| **Comparison** `comparison` | Tests two inputs and returns 1 if the selected relation holds. |
| **Switch** `switch` | Selects the `off` or `on` input according to `control`. |
| **Hysteresis relay** `hysteresis_relay` | Holds the previous output between two thresholds. |
| **Set/reset latch** `sr_latch` | Remembers a set request until reset. Reset takes priority. |
| **On-delay timer** `on_delay_timer` | Turns on after the input has stayed true for the configured duration. |

Try [switching between signals](graphical-editor.md#switch-between-two-signals) or [delaying a pump start](graphical-editor.md#hold-a-decision-or-delay-a-start).

## Place a block in the editor

1. Open **Blocks**, choose a section and select a card. Click the canvas to place the block.
2. Select the block and use **Inspector** to override a parameter for just that instance.
3. To change the shared default for a block such as Gain, use **Definition parameters**. For equation blocks, including the hydraulic starters, use **Edit definition**.

[![The Hydraulics section of the library with Tank, Pump, Adjustable valve and Linear resistance cards.](assets/hydraulic-blocks.jpg)](assets/hydraulic-blocks.jpg)

## Use the same blocks in Python

Call `add_starter` once to define a pump. Call `add_instance` twice to place two pumps with different shutoff heads. Run this from the repository root. The draft stays in memory, and its inputs are still unwired.

```sh
PYTHONPATH=python python3 - <<'PY'
from rt_sym import Diagram

model = Diagram()
for block in model.library.entries(section="Hydraulics", kind="starter"):
    print(block.id, block.label)

model.add_starter("Feed", "hydraulic_pump")
model.root.add_instance("P-101", "Feed")
model.root.add_instance("P-102", "Feed", parameters={"shutoff_head": 4})
PY
```

Both instances use the definition `Feed`. P-101 inherits 3 m. P-102 overrides it with 4 m. See [how to wire and save a model](python-client.md#browse-the-block-library) or [build the complete tank loop](hydraulics.md#rebuild-the-original-loop).

## Extend the library

- [Group a controller into a subsystem](graphical-editor.md#group-blocks-and-reuse-a-definition) and use it more than once.
- [Author an equation](graphical-editor.md#author-an-equation-block) with explicit derivatives and initial values.
- [Choose a symbol and tag](graphical-editor.md#equipment-symbols-and-tags) for the new equipment.
- [Reuse a saved definition in Python](python-client.md#reuse-a-saved-definition) for another project.
