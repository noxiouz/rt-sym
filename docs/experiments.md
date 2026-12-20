# Schedule an experiment

Use an experiment plan to change settings at specific times in a simulation. To simulate a pump failure, set its availability variable to zero, then restore it to one when the pump recovers. A separate JSON file stores the schedule and identifies the exact parameter owner for each change.

To share the diagram, solver settings, one or more plans and checks together, save a [scenario](scenarios.md). Each plan becomes a named case. The scenario can be replayed on another server.

## Attach a plan in the editor

Open your diagram in the editor on a running rt-sym server. Choose **Tools → Experiment plan**. Load a saved schedule with **Open plan** or build one in the dialog.

- **Add write** schedules a change. Enter **Time (s)** and **Value**, add an optional label and select the **Parameter owner**. Choose **Save write**.
- **Add alarm** names a Boolean output to monitor. Search by the full output path. For a vector, choose a lane. Choose **Save alarm**.

**Save plan** downloads the plan as JSON. Use **File → Save JSON** to save the diagram separately.

Choose **Review attachment**, check the parameter owners and alarm sources, then choose **Attach to draft**. The **Tools** menu shows the attachment. The editor selects **Locate events** in **Run settings**.

Choose **Create run**. The run reports how many writes it has applied and when the next one is due. Use Scope or **Run until** to inspect the recorded samples.

Changing a number or moving a block keeps the plan attached. Review and reattach the plan if you delete a selected block, change who owns a parameter, or change the shape or alias binding of an alarm output. **Undo** and **Redo** preserve that review requirement.

Starting a new diagram or opening another one detaches the plan. To replay a saved experiment, open the diagram and attach its plan again.

## Compare cases in the editor

Open the [station preset](http://127.0.0.1:8080/editor?example=three-reservoir-station) on the local server. The draft has a primary pump outage at 0.5 s and a recovery at 2.5 s. Use **Runge–Kutta 4** with step `0.015625` s and continuous state recording.

1. Open **Tools → Scenarios**. Check the solver, set **End time (s)** to `4` and **Max steps** to `512`. Each case runs from the same saved initial conditions with event location enabled.
2. Edit the first case. Give it the name `Recovery at 0.999 s`. Edit the second write, enter `0.999` for the time and choose **Save write**, then **Save case**. Keep the three alarms.
3. Choose **Copy**. Name the next case `Recovery at 1 s` and set the second write to `1`. Copy again for `Recovery at 1.001 s` with the second write at `1.001`. Saving a case only changes that case. Cancelling its edit discards the pending changes.
4. Choose **Add check**, enter a name and select **Minimum high**. Search for `standby_run` and select the output on `Station control`. Enter `0.1` s and save the check. For a vector output, the lane numbering starts at one.
5. Choose **Run all cases**. The first two cases show no rise. The third shows a short pulse. The report has one result per check and case, including counts and the first violation. A cancelled request, a run that exhausted its step budget and a completed case with no qualifying rise have different meanings. See [how to interpret a report](scenarios.md#interpret-a-report).
6. Choose **Save scenario** and **Save report**. Keep the JSON file for replay and the text file for comparison. The JSON includes the diagram, its Full and Compact layouts, the Mimic, solver settings, checks and all plans. It excludes the report and live run data.

The first case starts as a copy of the attached plan or an empty schedule. Changes to the cases leave the ordinary **Experiment plan** attachment alone. To compare a different solver, close **Scenarios**, change the draft solver settings and reopen the dialog. Changing the tested inputs clears the old results. Review any changed owners or output bindings before running again.

Scenario files preserve the sign of zero in model settings. This can affect which boundaries a Step block registers. If a browser cannot write a negative zero exactly, the editor reports the limitation before saving or running an affected scenario. The [Python client](python-client.md#replay-a-saved-scenario) can also replay that file.

## Inspect a failed case

Choose **Inspect case** on the third result. Confirm that the server should replay this case and keep a paused run for inspection. The editor checks the new report against the selected result. Each confirmed inspection retains a separate run until the server exits. If the connection drops after the request, the server may already have retained it.

Use the evidence buttons to open rows 64 and 65. The diagram focuses on the `standby_run` output. In Playback its recorded value changes from 1 at 1 s to 0 at 1.001 s.

Switch to **Event journal** to compare the measured **Standby pump running** alarm, or to **Mimic** to see the equipment at the selected time. Jumps use the accepted sample index, so they still work after the journal drops the corresponding event.

Choose **Go Live**, then **Run details → Return to draft** to recover the unchanged test. Changing an operator setting in Live leaves the saved inputs intact. After a restart or a switch to another branch, inspect the case again to obtain links for that run.

### Watch the pulse in slow steps

For the inspected RK4 case at 1.001 s recovery, choose **Go Live** and **Restart**. Leave **Simulation speed** at **Max**. Use **Run until** with a budget of at least 64 steps to reach `0.984375` s, the accepted row before standby starts. Then select **Step interval**, enter `500` ms and choose **Apply**. Set **Steps** to `2`, open **Mimic** and choose **Start / continue**.

The first step shows P-102 running at 1 s. The second shows it stopped at 1.001 s. The server targets half a second between those step starts. The model still records a 1 ms pulse. A slow viewer can miss a live update. Use Playback to check both rows. [Live speed controls](graphical-editor.md#set-the-live-simulation-speed)

## Hand off a test

Choose **Tools → Scenarios → Open scenario** to load saved inputs. Review the replacement before confirming. Opening a scenario detaches the ordinary experiment plan and leaves the diagram in draft mode. To load a diagram alone, choose **File → Open JSON**. To load a schedule alone, choose **Open plan** in **Experiment plan**.

Send the scenario and report to another engineer. Start a fresh server, then use the [installed Python client](python-client.md#replay-a-saved-scenario) from the directory containing the downloaded files.

```sh
python3 -m rt_sym.scenario scenario.json --base-url http://127.0.0.1:8080 --report replay.txt
cmp scenario.txt replay.txt
```

The short pulse deliberately produces exit code 1. Compare the reports even in that case. The [Python example](scenarios.md#inspect-the-recorded-rows) shows how to inspect the same evidence on a new server. Substitute the downloaded filename for `standby.json`.

Repeat the handoff with the [adaptive settings and longer baseline](scenarios.md#compare-settings-and-checks). Save a separate pair of files for each. The adaptive solver records the pulse at indices 8 and 9. For the original recovery at 2.5 s, choose RK4 at `0.015625` s, end time `120` s and a step budget of `10000`. Set a **Range** check with minimum `0` and the maximum blank on `Source reservoir / h`. Compare rows 6044 and 6045. A **Response deadline** check from `Station control / primary_fault` to `Station control / standby_run` fails at 0.25 s allowed response time and passes at 0.5 s.

## Replay a load change from Python

This model has `x' = rate`, `x(0) = 0` and `rate = 2`. The plan changes the rate to zero at 0.375 s and back to two at 0.75 s.

```python
from rt_sym import Client, Diagram, ExperimentPlan

model = Diagram()
model.add_equation(
    "process", "x' = rate\nx = x\nu = rate",
    outputs=["x", "u"], parameters={"rate": 2}, initial_state={"x": 0},
)
model.root.add_instance("process", "process")
target = {"kind": "parameter", "path": ["process"], "member": "rate"}
plan = ExperimentPlan.from_dict({
    "kind": "rt-sym-experiment",
    "version": 1,
    "writes": [
        {"time": 0.375, "target": target, "value": 0, "label": "Load lost"},
        {"time": 0.75, "target": target, "value": 2, "label": "Load restored"},
    ],
})
model.save("process.json")
plan.save("process-experiment.json")

client = Client(base_url="http://127.0.0.1:8080")
run = client.create_run(Diagram.load("process.json"), 1, solver="rk4",
                        events=True, experiment=ExperimentPlan.load("process-experiment.json"))
run.run_until(time=1, max_steps=3)
for row in run.samples().samples:
    print(row.time, row.signal("process", "x"), row.signal("process", "u"))
```

The rows `(time, x, rate)` are `(0, 0, 2)`, `(0.375, 0.75, 0)`, `(0.75, 0.75, 2)` and `(1, 1.25, 2)`.

## Accepted boundaries

Scheduled times and values use positive zero for either signed zero. The solver uses the old settings up to each scheduled time. The writes at that time apply together before the controls settle and the sample is recorded. If a group fails validation or evaluation, the last accepted boundary and pending group remain available. Clear the blocker and continue to retry. A manual edit at the same accepted time changes the live reading after the recorded sample.

Restart restores the uploaded values of scheduled owners and then applies the time-zero writes before the first sample. Unscheduled owners retain their confirmed runtime settings. [HTTP plan and progress fields](http-api.md#attach-an-experiment-plan)


## Read the event and alarm journal

Open [journal_pumps.json](../examples/journal_pumps.json) in the editor. In **Experiment plan**, open [journal_pumps_experiment.json](../examples/journal_pumps_experiment.json), review it and attach it. Choose **Runge–Kutta 4**, set a 1 s step and create a run. Open **Event journal** and advance three steps. The two pump placements use the same controller definition. The plan changes only `Pump / A[1]`.

| Accepted time | Changes on Pump A |
| --- | --- |
| 0.375 s | Primary availability goes to 0. The fallback timer arms and the primary-availability alarm raises. |
| 0.625 s | The timer turns on, sets the standby latch and raises the standby alarm. |
| 0.75 s | Primary availability returns to 1. The timer and latch turn off and both alarms clear. |

The journal shows the scheduled group first, then control transitions in path order, then alarms in plan order. Use **Jump to** on the timer or latch row to open the exact occurrence. Diagram **Back** returns to that journal row. **Restart** starts a new journal and repeating the steps gives the same ordered changes.

An alarm raises on output 1 and clears on 0. A missing selector, an output inside a disabled placement, or another numeric reading is **Unavailable**. Returning to the same valid Boolean after an unavailable reading produces no duplicate. A paused live change can raise or clear an alarm at the current sample index. That row is marked **Live** and the recorded sample stays intact. An alarm-only plan uses `"writes": []`.

The [read-only observer](browser-observer.md) offers the same journal. Use either run credential for the [journal API](http-api.md#read-the-event-journal).
