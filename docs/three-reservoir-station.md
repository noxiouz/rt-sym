# Three-reservoir station

The [station diagram](../examples/three_reservoir_station.json) connects a source reservoir, parallel transfer pumps, a receiving reservoir, a service reservoir, and a fixed-head sink. Open the diagram and attach the [baseline fault plan](../examples/three_reservoir_station_experiment.json) separately. The [short-outage plan](../examples/three_reservoir_station_short_outage.json) restores the primary pump before standby can start. [Experiment attachment workflow](experiments.md#attach-a-plan-in-the-editor)

## Follow the process in the editor

In Full, follow the heads out of each reservoir and the flow lines into its `qin` and `qout` inputs. Both pump flows enter **Combined pump flow**. Its sum drains A and enters B. The transfer valve sends flow from B to C. The discharge valve drains C to the fixed-head sink, and **Discharged volume** integrates that flow. Use **Compact** and **Names** to see the equipment tags A, B, C, P-101, P-102, XV-201 and XV-301. On a small screen, use **Find**, **Focus selection** and zoom to inspect one part at a time.

Select a reservoir or pump, then choose **Open subsystem** in the inspector. Use **Back** to return to the station. Each reservoir has its own Tank initial state and area. All three use the same Tank and head-offset definitions. The exact local level is both the Tank state and the reservoir's `h` output. The `head` output adds the reservoir's bottom elevation.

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

The replay runs both solvers on each plan. It checks the analytical reference at every accepted time, the volume balance, and the exact sample indices and order of journal records. It also checks both valve openings and both station settings by their exposed owner paths. In a separate run paused at 1 s it sets XV-201 to half opening, then disables the station. The Live transfer flow halves immediately from about 0.5048986 m³/s. Discharge stays unchanged and the recorded frame keeps the full-open transfer value.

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
