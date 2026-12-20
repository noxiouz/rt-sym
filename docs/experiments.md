# Schedule an experiment

An experiment plan is a separate JSON file. It sets exact parameter owners at model times. For example, set a pump availability variable to zero to model a failure, and set it back to one to restore availability.

To share the diagram, solver settings, one or more plans and checks together, save a [scenario](scenarios.md). Each plan becomes a named case. The scenario can be replayed on another server.

## Attach a plan in the editor

Open the diagram and choose **Experiment plan**. Use **Add write** to enter a time in seconds, an exact parameter owner, a value and an optional label. Use **Add alarm** to name a Boolean output. Search by its full path and choose a lane for a vector output. You can also open an existing plan. **Save plan** downloads its JSON separately from **Save JSON** for the diagram.

Choose **Review attachment**, inspect the owners and alarm sources, and choose **Attach to draft**. The toolbar shows the attachment and automatically selects **Locate events**. Choose **Create run**. The run reports the number of applied writes and the next scheduled time. Use Scope or **Run until** to inspect the accepted rows.

A numeric edit or a layout change keeps the attachment. Deleting a selected placement, changing parameter ownership, or changing an alarm’s output shape or alias binding requires review and attachment again. Undo and Redo preserve that review requirement. New or Open diagram detaches the plan. To replay saved work, open the model and deliberately attach its separate plan.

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
