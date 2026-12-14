# Pumping station demonstration

A primary pump fills a reservoir, a standby pump takes over during an outage, and a valve drains the reservoir. The same saved diagram supports the browser walkthrough and the headless check. The fault schedule is a separate file.

## Run the browser demonstration

Start the [simulation server](http-api.md) and open `http://127.0.0.1:8080/editor?example=pumping-station`. This shortcut opens the [diagram](../examples/pumping_station.json) and attaches the [fault plan](../examples/pumping_station_experiment.json) together. The editor displays **Experiment attached · 2 writes · 2 alarms**, with **Locate events**, **Runge–Kutta 4**, and a nominal step of 0.015625 s selected. The default budget is 512 accepted steps. The preset only prepares the draft.

To open the files manually, use **Open JSON** for the diagram. In **Experiment plan**, choose **Open plan**, select the experiment file, then choose **Review attachment** and **Attach to draft**. Set the solver, nominal step, and step budget as above. Opening only the diagram leaves the fault plan unattached. Use **Save JSON** and **Save plan** for separate downloads.

1. Choose **Create run**. The run is paused at 0 s. Below the run controls, choose **Run until**, enter `1` under **Model time (s)**, and choose **Advance to target**.
2. Open **Operator panel**. The reservoir level is about 1.0057824 m. P-101 is off, P-102 is on, delivery flow is about 1.9942176 m³/s, and outlet flow is about 0.5028912 m³/s. These instruments show the accepted sample. The XV-101 knob reports the confirmed opening separately. **On** for the **Primary unavailable** lamp means the fault is true. The journal shows the active alarm.
3. In **Diagram**, open **Level Scope (m)** or **Flow Scope (m³ per s)** to inspect the latest values. **Control Scope** shows demand, both commands, and the primary-loss signal as 0/1 readings. Use **Fit diagram** for an overview. **Compact** with **Names** shows the equipment tags. The two pump cards share a definition and retain separate live states.
4. Open **Event journal**. At 0.5 s the schedule changes the primary setting, the standby timer arms, and the primary-loss alarm raises. At 1 s the timer turns on and the standby-running alarm raises. **Jump to Station control** on the schedule record selects the parameter owner. The alarm's link locates its output. Diagram **Back** returns to the journal row.
5. Use **Run until** again with 3.5 s. At 2.5 s the scheduled fault clears while demand is off. P-101 only restarts when the level falls to 0.8 m, around 2.7154493 s. The [read-only observer](browser-observer.md) can show the same panel and journal.

## Adjust the outlet valve

Create a fresh run from the same draft and advance to 1 s. In **Operator panel**, focus the **XV-101 · Valve opening** knob, press Left four times, then Enter. Each increment is 0.125. The knob confirms an opening of 0.5, while the already accepted outlet reading stays at about 0.5028912 m³/s. In **Diagram**, select the outlet valve. Its live flow is about 0.2514456 m³/s. The next accepted level at 1.015625 s is about 1.032749 m. Restart retains the adjusted opening. Create a fresh run from the unchanged draft for the original replay.

## Verify from Python

Install the [Python client](python-client.md). With the server running, run the following from the repository root.

```sh
python -m rt_sym.pumping_station \
  --model examples/pumping_station.json \
  --experiment examples/pumping_station_experiment.json \
  --base-url http://127.0.0.1:8080
```

The check follows the same two time targets. It reads accepted samples and journal records, repeats with adaptive Dormand–Prince, and checks a half-open valve and a shorter outage in separate runs. The shorter plan restores primary availability at 0.75 s. Demand is still on, the primary resumes immediately, and the standby never starts. The level at restoration is about 1.1397008 m.

## Model and reference values

The reservoir has area 1 m² and starts at 0.5 m above a fixed head datum. The pump has 3 m shutoff head and resistance 1 s/m². A running pump supplies `3 − h` m³/s over the operating range shown. The fully open outlet has resistance 2 s/m² and drains `h/2` m³/s. Thus `dh/dt = 3 − 1.5h` while one pump is running and `dh/dt = −0.5h` with both off. The tank state is continuous through switching. Demand turns on at 0.8 m and off at 1.5 m. The standby starts after 0.5 s of continuous demand during the outage. Both pumps' commands are gated so that recovery or loss of demand stops standby. The indicated running signals come from measured positive flow.

| Time (s) | Level (m) | Event |
| --- | ---: | --- |
| 0.5 | 1.2914501709 | Primary loses availability and flow |
| 1 | 1.0057824044 | Standby starts |
| ≈1.4582319956 | 1.5 | Demand clears and standby stops |
| 2.5 | 0.8909928341 | Primary availability returns with demand off |
| ≈2.7154493144 | 0.8 | Demand returns and the primary starts |
| ≈3.2990951393 | 1.5 | Demand clears and the primary stops |
| 3.5 | 1.3566422021 | Reservoir drains with both pumps off |

These are piecewise solutions of the stated equations. The head and flow use ideal static curves, with no pipe inertia or pressure network. The demonstration assumes the reservoir stays in its operating range and models neither overflow nor empty-tank protection. [Hydraulic starters](hydraulics.md)

The attached schedule, exact timer and relay boundaries, and event journal belong to the event-aware server. [Native C](standalone-export.md) and [WebAssembly](wasm-export.md) can run the same saved diagram in ordinary boundary-only Euler or RK4 mode using the uploaded availability and opening defaults. In that mode the separate fault plan is absent and relay changes occur on accepted step boundaries.
