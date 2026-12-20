# Check a saved scenario

A scenario lets another engineer repeat your test on a fresh server using a single file. It includes the diagram, solver settings, one or more named [experiment plans](experiments.md) and a list of checks. The separate text report gives the result for each check in each case, including the first violation.

Use up to 16 cases and 32 checks. The file and request each have a 2 MiB limit. The checks array has a 64 KiB limit after removing whitespace between JSON tokens.

Leave some room when exchanging a large file. Each client counts the bytes it sends, and one encoder may write `1e-7` where another writes `1e-07`. The [HTTP example](http-api.md#run-a-saved-scenario) sends the original bytes unchanged.

You can [set up the test in the editor](experiments.md#compare-cases-in-the-editor) or follow the Python steps below. Both clients use the same server checks.

## Find a brief standby command

In the [three-reservoir station](three-reservoir-station.md), the primary pump fails at 0.5 s. The standby timer expires at 1 s. Compare three recovery times around that boundary and require the standby command to stay high for at least 0.1 s whenever it rises.

Install the [Python client](python-client.md). The example loads the station diagram and its experiment plan from the `examples/` directory. Run it from the root of a source checkout, or put the two files from the station guide in an `examples/` subdirectory. You can create the scenario offline.

```python
from rt_sym import Diagram, ExperimentPlan, Scenario

model = Diagram.load("examples/three_reservoir_station.json")
baseline = ExperimentPlan.load("examples/three_reservoir_station_experiment.json")
standby = {"instance": ["Station control"], "member": "standby_run"}

cases = []
for recovery in (0.999, 1, 1.001):
    plan = baseline.to_dict()
    plan["writes"][1]["time"] = recovery
    cases.append({"name": f"Recovery at {recovery} s", "experiment": plan})

pulse = Scenario.from_dict({
    "kind": "rt-sym-scenario", "version": 1,
    "model": model.to_dict(),
    "settings": {
        "solver": "rk4", "step_size": 1 / 64, "events": True,
        "record_states": True, "end_time": 4, "max_steps": 512,
    },
    "cases": cases,
    "checks": [{
        "kind": "min_high", "name": "Minimum standby command",
        "signal": standby, "seconds": 0.1,
    }],
})
pulse.save("standby.json")
```

Start a [server](http-api.md). From any directory containing the saved file, run the installed client with the server's address.

```sh
python3 -m rt_sym.scenario standby.json --base-url http://127.0.0.1:8080 --report standby.txt
```

For a local Unix listener, replace `--base-url http://127.0.0.1:8080` with `--socket-path "$socket_dir/server.sock"`. The example deliberately returns exit code 1. The first two cases never issue the standby command. The third issues it for 0.001 s.

| Recovery | Check | Accepted rows in RK4 |
| --- | --- | --- |
| 0.999 s | `not_exercised` | No rise |
| 1 s | `not_exercised` | Recovery takes effect before the command is sampled |
| 1.001 s | `fail` | 64 at 1 s reads 1, then 65 at 1.001 s reads 0 |

## Inspect the recorded rows

By default, the server evaluates each case in order without retaining the runs. To inspect a result, rerun that case once and keep the run paused on the server. Case and sample indices start at zero.

The following example opens a new connection. It also works after a server restart.

```python
from rt_sym import Client, Scenario

client = Client(base_url="http://127.0.0.1:8080", timeout=60)
scenario = Scenario.load("standby.json")
reports = client.run_scenario(scenario)
report, run = client.inspect_case(scenario, 2)
assert report == reports[2]
evidence = report["checks"][0]["first_violation"]
generation = run.snapshot().generation
for row in (evidence["origin"], evidence["failure"]):
    signal = row["signal"]
    key = (tuple(signal["instance"]), signal["member"])
    frame = run.frame(generation=generation, index=row["index"], signals=[key])
    assert frame.time == row["time"] and frame.signal(*key).value == row["value"]
    print(row["index"], row["time"], row["value"])
```

The plan also monitors the standby pump's measured running output. In this example its journal edges coincide with the command changes. Checks use the selected outputs directly and still work if the journal has evicted an older edge.

## Compare settings and checks

Run the following after the first Python example. Save a separate scenario for each solver or time horizon.

```python
adaptive = pulse.to_dict()
adaptive["settings"].update(
    solver="dopri5", step_size=0.125,
    adaptive={"min_step": 1e-6, "max_step": 0.125, "abs_tol": 1e-9, "rel_tol": 1e-9},
)
Scenario.from_dict(adaptive).save("standby-adaptive.json")

limits = pulse.to_dict()
limits["settings"].update(end_time=120, max_steps=10_000)
limits["cases"] = [{"name": "Baseline", "experiment": baseline.to_dict()}]
fault = {"instance": ["Station control"], "member": "primary_fault"}
limits["checks"] = [
    {"kind": "range", "name": "Source level", "min": 0,
     "signal": {"instance": ["Source reservoir"], "member": "h"}},
    {"kind": "response", "name": "Quarter second",
     "trigger": fault, "signal": standby, "seconds": 0.25},
    {"kind": "response", "name": "Half second",
     "trigger": fault, "signal": standby, "seconds": 0.5},
]
Scenario.from_dict(limits).save("station-limits.json")
```

The adaptive solver records the same short pulse at indices 8 and 9. The longer RK4 run first records a negative source level at index 6045, about −0.0001725 m at 94.4207477 s. The preceding row is positive. This ideal tank can drain below zero. The check records the excursion and allows the solver to continue to 120 s. The fault at 0.5 s misses the 0.75 s deadline and meets the 1 s deadline exactly.

## Interpret a report

Checks evaluate accepted samples from index zero through the last recorded row. They cannot establish what happened between samples.

- **Range** includes both bounds. Every valid sample counts as an activation. A continuous stretch outside the range counts as one excursion.
- **Minimum high** starts when the signal rises from 0 to 1 and ends at the first low sample.
- **Response deadline** starts at each rise of the trigger. The response is on time if it reads 1 at the trigger or at an accepted sample through the deadline, inclusive. Each trigger has its own deadline.

For both temporal checks, each rise starts an activation. An initial value of 1 counts as a rise.

The server compares stored times against the sum of the origin time and the requested seconds, using binary64 arithmetic. Display rounding has no effect. A missing reading, a non-Boolean temporal signal or an unfinished interval can leave a check inconclusive. Proven violations remain visible even with partial coverage. The report counts later violations and gives exact rows for the first one.

| Exit code | Meaning |
| --- | --- |
| 2 | An error or incomplete coverage, even if a violation was already proved |
| 1 | Complete evaluation with at least one violation |
| 3 | All checks in all cases were unexercised |
| 0 | At least one check passed, no violations and complete coverage |

The scenario stores the inputs. The report stores measurements. Neither includes a run credential or server address. Send the scenario to reproduce a test and include the report for comparison. The [HTTP API](http-api.md#run-a-saved-scenario) describes request limits, inspection and the result fields.
