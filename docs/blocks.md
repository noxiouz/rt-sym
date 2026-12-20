# Block library

The editor and Python share [27 starter definitions](../python/rt_sym/block_library.json). In the editor, open **Blocks**, choose a section and click a card. Click the canvas to place the block. Select it and open **Inspector** to override parameters for that instance. To change a shared default on a block such as Gain, use **Definition parameters**. For equations, including hydraulic blocks, use **Edit definition**.

## Hydraulics

[![The Hydraulics section of the library with Tank, Pump, Adjustable valve and Linear resistance cards.](assets/hydraulic-blocks.jpg)](assets/hydraulic-blocks.jpg)

| Block | Python starter ID | What it does |
| --- | --- | --- |
| Tank | `hydraulic_tank` | Integrates inlet minus outlet flow over the surface area. The icon shows the level `h`. |
| Pump | `hydraulic_pump` | Delivers forward flow from a command and a head rise. Flow stops at the shutoff head. |
| Adjustable valve | `hydraulic_valve` | Restricts forward flow according to opening and head drop. |
| Linear resistance | `hydraulic_resistance` | Allows flow in either direction according to the signed head drop. |

Connect heads and flows explicitly. The [pump and tank loop](hydraulics.md#fill-and-drain-a-tank) shows the units, parameters and feedback path. The tank has no physical limits at empty or full. Its display range only controls the icon.

For shaft motion and failed starts, use the [pump drive example](pump-drive.md). Flow alone cannot tell you whether the shaft is turning. [Bind a symbol](graphical-editor.md#live-equipment-states) to the measurement that represents its state.

## Basic

| Task | Python starter IDs | How to choose |
| --- | --- | --- |
| Generate an input | `constant`, `step`, `sine` | Hold a value, change it once or drive a periodic signal. |
| Combine and scale | `signed_sum`, `gain` | Subtract a measurement from its reference or multiply a signal by a gain. |
| Limit the response | `saturation`, `dead_zone` | Clip the output at its limits or return zero inside a band. |
| Regulate an error | `pid` | Combine proportional, integral and filtered derivative terms. |
| Accumulate or estimate a rate | `integrator`, `differentiator` | Integrate a continuous input or take the backward difference of accepted samples. |
| Delay a signal | `unit_delay`, `transport_delay` | Read the preceding sample or look back by a duration in model time. |
| Route a vector | `mux`, `demux` | Combine scalar signals into ordered lanes or split the lanes back out. |
| Inspect a trace | `scope` | [Plot several signals together](graphical-editor.md#plot-signals-with-scope) during a run or in Playback. |

For a table of recorded values, choose **Sampled Signal**. For a ratio of polynomials in `s`, choose **Transfer Function**. Both open definition editors. See [the block declarations](design.md#starter-block-declarations) for parameter names, port types and initial states.

## Logic

| Task | Python starter IDs | How to choose |
| --- | --- | --- |
| Combine conditions | `logic_and`, `logic_or`, `logic_not` | Require all, accept either or invert one condition. |
| Select an input | `comparison`, `switch` | Test a relation and use the result to choose between `off` and `on`. |
| Hold a decision | `hysteresis_relay` | Keep the previous output between two thresholds. |
| Remember a request | `sr_latch` | Keep the output set until reset. Reset takes priority. |
| Wait for a stable input | `on_delay_timer` | Turn on after the input has stayed true for the configured duration. |

Try [switching between signals](graphical-editor.md#switch-between-two-signals) or [delaying a pump start](graphical-editor.md#hold-a-decision-or-delay-a-start).

## Use the same blocks in Python

From the repository root, list the hydraulic starters and place two pumps with different shutoff heads. This builds a draft in memory. The inputs are still unwired.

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
