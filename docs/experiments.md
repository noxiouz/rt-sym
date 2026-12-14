# Schedule an experiment

An experiment plan is a separate JSON file. It sets exact parameter owners at model times. For example, set a pump availability variable to zero to model a failure, and set it back to one to restore availability.

## Attach a plan in the editor

Open the diagram and choose **Experiment plan**. Use **Add write** to enter a time in seconds, an exact parameter owner, a value and an optional label. You can also open an existing plan. **Save plan** downloads its JSON separately from **Save JSON** for the diagram.

Choose **Review attachment**, inspect the owners, and choose **Attach to draft**. The toolbar shows the attachment and automatically selects **Locate events**. Choose **Create run**. The run reports the number of applied writes and the next scheduled time. Use Scope or **Run until** to inspect the accepted rows.

A numeric edit or a layout change keeps the attachment. An ownership change, such as deleting a placement or binding a parameter, requires review and attachment again. Undo and Redo preserve that review requirement. New or Open diagram detaches the plan. To replay saved work, open the model and deliberately attach its separate plan.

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
