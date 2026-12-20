# Three-reservoir station

Compare two responses to a pump outage. Save a checkpoint when the standby pump starts. Continue with the outlet valve fully open, then restore the checkpoint and close the valve halfway. See how that changes the time of the high-level trip.

The [station diagram](../examples/three_reservoir_station.json) connects a source reservoir, parallel transfer pumps, a receiving reservoir, a service reservoir and a fixed-head sink. Append `/editor?example=three-reservoir-station` to your server address to open the Mimic with the [baseline fault plan](../examples/three_reservoir_station_experiment.json).

You can also [attach a plan manually](experiments.md#attach-a-plan-in-the-editor). The [short-outage plan](../examples/three_reservoir_station_short_outage.json) restores the primary pump before standby can start.

To compare several recovery times or check the source level, use the [scenario workflow](experiments.md#compare-cases-in-the-editor). A single file can reproduce the model, settings and checks on a fresh server.

The station uses positive flow to indicate that a pump is running. Its ideal pumps respond immediately. The separate [pump drive example](pump-drive.md) measures shaft speed and shows the delay between a start command, confirmed rotation and a failed-start indication.

Before running the station in a native or WebAssembly host, [preview the host loop](standalone-export.md#preview-a-host-loop). The baseline outage is scheduled in the experiment file. An export of the diagram alone keeps `primary_available` at its saved value of 1.

## Operate and compare two runs

### Save the checkpoint

1. In **Tools**, check for **Experiment attached · 2 writes · 3 alarms**. In **Run settings**, confirm **Runge–Kutta 4**, **Locate events** and a step of `0.015625` s.
2. Choose **Create run** and set **Simulation speed** to ×1. Open **Steps and Run until**, check that **Steps** is `512` and advance to `1` s. The standby pump delivers flow at index 64.
3. Find the three command cards below the tanks. On narrow screens, open **View** for **Fit** and **Pan**. To operate a command, turn off **Pan**, choose it under **Control** and select **Zoom to control**.
4. At 1 s, stay in **Live**, open **Checkpoints** and save **Standby delivering**.

### Follow the original run

1. Choose **Tools → Open read-only observer**. In the new tab, select **Mimic**, open **History** and seek to `1` s. The observer's cursor will stay there as you continue in the editor.
2. In the editor's **Diagram**, open **Pump flows (m³/s)** to compare both channels in Scope. Leave **Follow editor** enabled and return to **Mimic**.
3. Use **Run until** to reach `4` s. The receiver banner still shows the trip even though the level in B has fallen below 1.70 m.
4. Open **History** and compare `0.49` and `0.5` s, `0.99` and `1` s, then `2.49` and `2.5` s. Scope, Mimic and Diagram show the same index and time. The flow pulse holds while paused. **Playback speed** controls the replay. **Simulation speed** stays at ×1.
5. Choose **Go Live** so the **Event journal** includes the high-level trip. Find **Receiving reservoir high** near 3.5001005034 s. Choose **Seek to event** to find the exact sample. Compare it with the previous sample, then return to **Mimic** to see the pumps and receiver banner change.

### Compare a half-open valve

1. Choose **Go Live** and open **Checkpoints**. Select **Restore branch** for **Standby delivering**. The new run starts paused at 1 s, with its own index starting at zero.
2. Set XV-201 to **Half open** in the Mimic. The symbol turns amber and the measured position reads **Half open**. In Live, transfer flow is about 0.2524493144 m³/s. Choose **Beginning** to see the recorded full-open flow of 0.5048986288 m³/s at the same time.
3. Choose **Go Live** again. Open **Run until**, set **Steps** to `1`, close the tool and select **Start / continue**. At 1.015625 s the transfer flow is about 0.2530894677 m³/s.
4. Set **Steps** back to `512` and use **Run until** to reach `4` s. Less flow leaves B through XV-201, so this branch trips earlier, near 2.6641669049 s. The final level in B is about 1.6023246519 m.
5. Use **Run family** to return to the original run. XV-201 is fully open and B is near 1.6303464002 m. The separate observer still shows the original 1 s frame.

[Playback](graphical-editor.md#play-back-accepted-frames) · [Checkpoint branches](graphical-editor.md#save-and-branch-from-an-accepted-boundary) · [Read-only observer](browser-observer.md)

Click **B · Receiving** at 4 s to inspect its level, inflow and outflow. Its Level trend covers all 258 accepted rows and shows the rise to the high trip, then the fall after the pumps stop. Choose **Inflow** or **Outflow** to switch the chart to m³/s. On the paused half-open branch, inspect the **XV-201** valve symbol to compare the current opening and flow with its accepted trend endpoint at 1 s. At narrow widths, open **Equipment**, choose a name and select **Inspect**. Scroll the card to read the trend. **Close** or Escape restores the overview. [Equipment cards](graphical-editor.md#inspect-equipment-cards)

At ×1 the marked impeller turns while its pump is running. P-101 stops at 0.5 s and P-102 takes over at 1 s. The motion is a running cue. Flow badges and equipment cards report the measured m³/s. On XV-201 and XV-301 the stem marker shows the measured opening. At the same paused 1 s position, the half-open XV-201 branch has its marker halfway along the guide in Live and at the full-open end in its initial accepted frame. [Equipment motion](graphical-editor.md#show-pump-rotation-and-valve-travel)

### Inspect pump permissives

In the station Mimic, inspect P-102 before advancing and expand **Permissive checks**. Standby is in reserve and its delay check is **Not applicable**. With the baseline plan, look at 0.5 or 0.75 s to see the primary unavailable and the standby delay still unqualified. P-102 reports running at 1 s. Standby returns to reserve when the primary recovers at 2.5 s.

At 4 s, **Current conditions** on both pump cards reports **Receiver high interlock** and a receiver level near 1.63035 m. The check shows the latched relay output of 1, with configured thresholds of 1.7 and 1.55. On P-102, use **Seek to stop** under **Last measured stop**. Step back one sample to compare the running output with the primary fault and the receiver trip.

Return to 4 s. Under **Receiver interlock clear**, choose **Seek to recorded transition**. With event-aware RK4 at 1/64 s, the four accepted samples show why the two actions open different frames.

| Index | Time (s) | P-102 running | Primary fault | Receiver high |
| ---: | ---: | ---: | ---: | ---: |
| 159 | 2.484375 | 1 | 1 | 0 |
| 160 | 2.5 | 0 | 0 | 0 |
| 224 | 3.5 | 0 | 0 | 0 |
| 225 | ≈3.500100504 | 0 | 0 | 1 |

In the editor, **View source** selects the specific relay output in **Station control**. The standalone read-only observer can open the same cards and seek without moving the editor's cursor. A branch made at 4 s inherits the latched condition and starts its own history. Its first row alone cannot establish an earlier stop. [Configure diagnostic checks](graphical-editor.md#explain-pump-conditions)

## Follow the process in the editor

In Full, follow the heads out of each reservoir and the flow lines into its `qin` and `qout` inputs. Both pump flows enter **Combined pump flow**. Its sum drains A and enters B. The transfer valve sends flow from B to C. The discharge valve drains C to the fixed-head sink, and **Discharged volume** integrates that flow. Use **Compact** and **Names** to see the equipment tags A, B, C, P-101, P-102, XV-201 and XV-301. On a small screen, use **Find**, **Focus selection** and zoom to inspect one part at a time.

Select a reservoir or pump, then choose **Open subsystem** in the inspector. Use **Back** to return to the station. Each reservoir has its own Tank initial state and area. All three use the same Tank and head-offset definitions. The exact local level is both the Tank state and the reservoir's `h` output. The `head` output adds the reservoir's bottom elevation.

The reservoir icons show local depth `h` in Full, Compact and Mimic. A uses a display range of 0 to 3 m. B and C use 0 to 2.2 m. Compare the water surfaces at 0 and 4 s to see A fall as B and C rise. Focus or hover over a tank to read the exact level. Playback updates the water surfaces at the selected accepted index in the editor and the independent Mimic observer.

| Tag | Role | Area | Initial level | Bottom elevation |
| --- | --- | ---: | ---: | ---: |
| A | Source | 10 m² | 2.5 m | 0 m |
| B | Receiving | 4 m² | 1.2 m | 2.5 m |
| C | Service | 6 m² | 0.7 m | 1 m |

With the baseline attached, check **Locate events**, choose **Runge–Kutta 4** and enter `0.015625` s. Create a run and use **Run until** with model time `4` s and a budget of at least `512` accepted steps. The fixed baseline ends at index 257. For an adaptive comparison, use **Dormand–Prince 5(4)** with initial and maximum step `0.125` s, minimum step `0.000001` s, and both tolerances `0.000000001`.

Open **Reservoir levels (m)**, **Pump flows (m³/s)** or **Valve flows (m³/s)** to compare their named Scope channels. In **Event journal**, use **Jump to Station control** on the scheduled write to locate the owner. The high alarm has a separate jump to `Station control / receiver_high`. Choose **Seek to event** to inspect an entry's accepted frame. Save the diagram and the experiment plan separately. [Scope workflow](graphical-editor.md#plot-signals-with-scope) · [Event journal](graphical-editor.md#inspect-the-event-journal)

## Replay the two plans from Python

Install the [Python client](python-client.md) and start a local server. From the project directory or another working directory, pass the paths of the three files to the installed replay.

```sh
python -m rt_sym.three_reservoir_station --base-url http://127.0.0.1:8080 \
  --model examples/three_reservoir_station.json \
  --experiment examples/three_reservoir_station_experiment.json \
  --short-outage examples/three_reservoir_station_short_outage.json
```

The replay runs both solvers on each plan. It checks the analytical reference at every accepted time, the volume balance, and the exact sample indices and order of journal records. It checks both valve openings and both station settings by their exposed owner paths. In a separate paused run, the Live transfer flow halves immediately and station disable stops the pumps. The checkpoint comparison uses RK4 and checks every branch row against the same reference with half transfer opening after 1 s. Repeating a restore attempt ID recovers the same branch.

Save the model with **Save JSON** and use **Save plan** in **Experiment plan** for the separate plan. In the draft Mimic, use **Layers** to find an item. Move it by pointer or arrow keys or set its exact coordinates in **Properties**. Check Undo and Redo before saving. Pass those saved files to the replay with the short-outage plan. The same model can be edited through Python and reopened with **Open JSON**.

```python
from rt_sym import Diagram

station = Diagram.load("examples/three_reservoir_station.json")
scene = station.mimic
heading = next(item for item in scene["items"] if item["id"] == "command-heading")
heading["x"] += 4
station.set_mimic(scene)

transfer = next(item for item in station.mimic["items"] if item["id"] == "transfer-opening")
switch = next(card for card in station.to_dict()["operator_panel"]["cards"]
              if card["id"] == transfer["control"]["card_id"])
station.set_mimic_control({**transfer, "y": transfer["y"] + 2}, switch=switch)
station.save("station-edited.json")
```

## Expected handovers and levels

Both plans lose primary flow at 0.5 s. In the baseline, the standby timer reaches 0.5 s of qualified outage at time 1 s, and standby delivers about 1.6347200 m³/s. Primary resumes at 2.5 s and standby stops in that accepted row. The receiving high interlock trips at about 3.5001005034 s and remains raised through 4 s. B reaches 1.70 m at the trip and the reset threshold is 1.55 m.

| Baseline time | A (m) | B (m) | C (m) |
| ---: | ---: | ---: | ---: |
| 0.5 s | 2.4159290751 | 1.3457946498 | 0.7309993804 |
| 1 s | 2.4159290751 | 1.2812090498 | 0.7616145346 |
| 2.5 s | 2.2125962707 | 1.5884818377 | 0.8552674233 |
| 4 s | 2.1114508907 | 1.6303464002 | 0.9507541735 |

In the short outage, primary resumes at 0.75 s at about 1.6027991 m³/s. The timer cancels and standby stays off. The receiver trips at about 3.0781046615 s and ends at about 1.5727558174 m.

The reference uses an affine balance between fault boundaries and the trip. For one running pump, `qP = 0.5 + A − B`. With valve openings `uT` and `uD`, the valve flows are `qT = uT × (B − C + 1.5)/4` and `qD = uD × C/5`. The four rates are `−qP/10`, `(qP − qT)/4`, `(qT − qD)/6` and `qD`. The replay evaluates the matrix exponential on these constant-coefficient intervals and finds the trip by bisection on B's analytical level. Total stored plus discharged volume is 34 m³. The check assumes positive local levels, positive valve head drops, pump head rise between zero and shutoff, ideal storage, and a sink fixed at head 1 m. [Hydraulic starter blocks](hydraulics.md)
