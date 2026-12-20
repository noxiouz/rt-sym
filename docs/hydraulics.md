# Hydraulic starter blocks

Open **Blocks** and choose **Hydraulics** under **Section**. Compare the starter symbols, units and default values. Choose a card, then click the drawing or press Enter. To change just this placement, select the block and open **Inspector**. Clear an override to use the definition default again. Use **Edit definition** to change the shared equation. [Graphical editor](graphical-editor.md#use-hydraulic-blocks)

| Starter ID | Inputs | Output | Defaults |
| --- | --- | --- | --- |
| `hydraulic_tank` | Inlet flow `qin` and outlet flow `qout`, both in m³/s | Liquid level `h` in m | Surface `area` of 1 m² and initial `h` of 0.5 m |
| `hydraulic_pump` | Dimensionless `command` and `head_rise` in m | Forward flow `q` in m³/s | `shutoff_head` of 3 m and linear resistance `r` of 1 s/m² |
| `hydraulic_valve` | Dimensionless `opening` and `head_drop` in m | Forward flow `q` in m³/s | Linear resistance `r` of 2 s/m² |
| `hydraulic_resistance` | Signed `head_drop` in m | Signed flow `q` in m³/s | Linear resistance `r` of 2 s/m² |

Tank integrates the difference between inlet and outlet flow divided by the surface area. Use a positive area and a physically meaningful initial level. Keep the level within the tank's operating range. The ideal storage equation has no empty-tank or overflow clamp.

New starters keep their symbols in Full and Compact. For a pump or valve, `q` is a flow rate. It does not measure shaft motion or valve travel. Both symbols start neutral. To show a measured state on a custom definition, choose a [state source](graphical-editor.md#live-equipment-states). Linear resistance uses a static zigzag.

New Tank starters bind the water surface to `h` with a display range of 0 to 3 m. The fill and drain example starts one third full and approaches two thirds full. Change the range in the draft inspector to suit another operating range. Saved diagrams keep the range when opened from Python. [Tank display settings](graphical-editor.md#live-equipment-states)

Pump scales its linear flow curve by `command` clamped to 0–1. It treats negative head rise as zero and delivers zero flow at or above shutoff head. Use positive resistance and nonnegative shutoff head. The adjustable valve clamps its opening to 0–1 and closes against reverse head. Linear resistance allows reverse flow. Both use positive resistance. Connect scalar heads and flows explicitly. The library does not solve a pressure or flow network. A direct instantaneous loop of flow blocks fails **Check diagram**. A tank breaks this feedback through its stored level. A zero area or resistance causes the ordinary qualified equation error.

## Fill and drain a tank

Open `/editor?example=pump-tank` at the server's HTTP address. The [example file](../examples/pump_tank.json) opens as an editable draft. Choose **Create run**. To watch the water rise, switch **Max** to **×1 (real time)** before **Start / continue**. Open **Level (m)** for the trace. The included settings use Runge–Kutta 4 with a step of 1/256 s. After 1024 steps the level in T-101 reaches about 1.95021 m. The Scope has 1025 samples including the initial value.

P-101 supplies water. XV-101 drains it. Both use the same enable signal and the tank level feeds back to each flow calculation. In the draft, select T-101 and open **Inspector** to change **Surface area** from 2 to 4 m². After the same 4 s run, the level reaches about 1.77687 m. With a larger surface the level rises more slowly toward the same steady level.

### Rebuild the original loop

Place one tank, pump and adjustable valve. Use the tank level as both the pump's head rise and the valve's head drop, relative to the tank bottom. Set command and opening to 1. Connect pump flow to the tank inlet and valve flow to its outlet. Set the tank's area to 2 m² and its initial level to 1 m. Wire the level `h` to Scope.

For levels between 0 and 3 m, this model has `qin = 3 - h` and `qout = h/2`. Its steady level is 2 m, where both flows are 1 m³/s. Starting at level 1 m, the continuous solution is `h(t) = 2 - exp(-0.75*t)`. With a 0.5 s step, Forward Euler gives 1.375 m after one step and Runge–Kutta 4 gives approximately 1.31265 m. Use a smaller step and more samples for a smoother trace.

The public Python library can create the same model offline. The following example saves a version-1 model that you can open in the editor or export for a fixed-step host. [Python block library](python-client.md#browse-the-block-library)

```python
from rt_sym import Diagram

model = Diagram()
model.add_starter("tank", "hydraulic_tank", parameters={"area": 2}, initial_state={"h": 1})
model.add_starter("pump", "hydraulic_pump")
model.add_starter("valve", "hydraulic_valve")
model.add_starter("one", "constant")
model.add_starter("scope", "scope", channels=1)
for block in ("tank", "pump", "valve", "one", "scope"):
    model.root.add_instance(block, block)

model.root.connect(("one", "y"), ("pump", "command"))
model.root.connect(("one", "y"), ("valve", "opening"))
model.root.connect(("tank", "h"), ("pump", "head_rise"))
model.root.connect(("tank", "h"), ("valve", "head_drop"))
model.root.connect(("pump", "q"), ("tank", "qin"))
model.root.connect(("valve", "q"), ("tank", "qout"))
model.root.connect(("tank", "h"), ("scope", "in1"))
model.save("tank-loop.json")
```

For a complete model with automatic standby, a separate fault plan, and live valve adjustment, see the [pumping station demonstration](pumping-station.md).
