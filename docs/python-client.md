# Python client

Build and save diagrams in Python. Connect to an rt-sym server to run them, read signals and [watch the same run in a browser](browser-observer.md).

The `rt_sym` client uses only the standard library and requires Python 3.9 or later. If you have the source code, run the examples from the repository root with `PYTHONPATH=python`. To install the package and its `rt-sym-example` command, run `python3 -m pip install .`.

You can [browse the block library](#browse-the-block-library) and save a model offline. To try a complete simulation first, [compare two tanks](getting-started.md#check-the-same-model-from-python).

## Run the integrator example

Start the server from the repository root.

```sh
cargo run --locked --bin rt-sym-server -- --listen 127.0.0.1:8080
```

Run the example from a second terminal.

```sh
PYTHONPATH=python python3 -m rt_sym \
  --base-url http://127.0.0.1:8080 --model /tmp/rt-sym-integrator.json
```

The example builds, saves, and reloads the diagram, then asks the server to advance 3,000 steps. The accepted sample at index 3,000 reports `time=3.000000000 integral=6.000000000`. Supply the address printed by the server if you use an OS-assigned port.

On Unix the same example can connect by local socket. Start a socket-only server in a private directory you own.

```sh
socket_dir=$(mktemp -d /tmp/rt-sym.XXXXXX)
cargo run --locked --bin rt-sym-server -- --unix-socket "$socket_dir/server.sock"
```

In the client terminal, replace `/tmp/rt-sym.XXXXXX` with the directory that `mktemp` created.

```sh
PYTHONPATH=python python3 -m rt_sym \
  --socket-path /tmp/rt-sym.XXXXXX/server.sock --model /tmp/rt-sym-integrator.json
```

## Author a model

Use `Diagram` for the saved document and its shared definition table. A `Graph` contains instances and connections. For `connect` and subsystem bindings, an endpoint is the pair `(instance, port)` within that graph.

```python
from rt_sym import Diagram, Graph

diagram = Diagram()
diagram.add_builtin("source", "constant", parameters={"value": 2})
diagram.add_equation(
    "accumulator", "x' = u * scale\ny = x",
    inputs=["u"], outputs=["y"],
    parameters={"scale": 1}, initial_state={"x": 0},
)
internal = Graph()
internal.add_instance("integral", "accumulator", initial_state={"x": 1})
diagram.add_subsystem(
    "axis", internal,
    inputs={"command": [("integral", "u")]},
    outputs={"position": ("integral", "y")},
)
diagram.root.add_instance("command", "source")
diagram.root.add_instance("left.axis", "axis")
diagram.root.add_instance("right", "axis")
diagram.root.connect(("command", "y"), ("left.axis", "command"))
diagram.root.connect(("command", "y"), ("right", "command"))
diagram.save("model.json")
diagram = Diagram.load("model.json")
```

`add_subsystem` stores a copy of the supplied graph. Use `diagram.subsystem_graph("axis")` to edit the saved internal graph. An input can bind to multiple internal endpoints. Use `add_instance`, `set_parameter`, and `set_initial_state` to set instance overrides. `from_dict` and `to_dict` exchange detached model objects. Saving atomically replaces the previous file after the complete UTF-8 model has been written. It preserves an existing file's mode and follows symbolic links to the file to update. The server checks model references and executable definitions when creating a run.

An equation block can call scalar functions such as `abs` and `min`. Continue with the diagram above to add a reusable magnitude limiter. With the example's input command of 2, this output is 1.5.

```python
diagram.add_equation(
    "magnitude_limit", "y = min(limit, abs(u))",
    inputs=["u"], outputs=["y"], parameters={"limit": 1.5},
)
diagram.root.add_instance("limited_command", "magnitude_limit")
diagram.root.connect(("command", "y"), ("limited_command", "u"))
```

Python preserves the equation source when saving and loading, and the simulation server evaluates it. [Scalar function rules](design.md#equation-block-source)

Loading and saving a browser-authored diagram preserves its optional [layout metadata](graphical-editor.md#saved-layout), including when you edit parameters or save under a new filename.

It also preserves the optional saved operator panel. Load the model with `Diagram.load`, create a run, and attach the read-only browser observer to see the saved instruments. [Browser observer](browser-observer.md)

Add a periodic source with `diagram.add_builtin("reference", "sine", parameters={"amplitude": 1, "frequency": 1, "phase": 0, "offset": 0})`. Read or wire its output `y`. The source uses absolute model time in seconds, frequency in Hz, and phase in radians. All parameters must be finite, and each instance's effective frequency must be nonnegative. Zero frequency keeps the phase-dependent value constant. Zero amplitude returns the offset. Use a step substantially smaller than the period to resolve the waveform.

Add a table source with `diagram.add_sampled_signal("command", [(0, 0), (0.5, 1), (1, 0)], interpolation="linear")`. Pass an iterable of time/value pairs in strictly increasing time order. Times are in model seconds. Times and ordinates may be negative and must be finite. Add an instance and wire or read `y`. Use `interpolation="hold"` to keep the preceding value between knots. Both modes return the stored value at a knot and extend the endpoint values outside the table. One point gives a constant.

The saved parameters use zero-based names such as `t0` and `v0`. An instance can override a declared time or value, or use `interpolation=0` for Linear or `interpolation=1` for Hold. Keep both default and effective times increasing. Each solver evaluates the profile at its trial times and accepted endpoints. Table settings stay fixed during a run. Choose time and value scales that preserve the detail you need in binary64, and a step small enough to resolve short features.

Add a Saturation definition with `diagram.add_builtin("limit", "saturation", inputs=["u"], parameters={"lower": -1, "upper": 1})`. Add an instance with `diagram.root.add_instance("actuator_limit", "limit")`, wire the input to `("actuator_limit", "u")`, and read its output at `("actuator_limit", "y")`. Each instance can override both limits. The defaults and effective limits must be finite and ordered. Equal limits are valid.

Add a Dead Zone definition with `diagram.add_builtin("zone", "dead_zone", inputs=["u"], parameters={"lower": -2, "upper": 1})`. Wire the input to `u` and read the output at `y`. An input of −3, 0, or 3 produces −1, 0, or 2 respectively. A Dead Zone can also have equal limits. For example, both limits at 2 give an output of `u - 2` with zero at 2.

Add a Transport Delay definition with `diagram.add_builtin("lag", "transport_delay", inputs=["u"], parameters={"delay": 0.375, "initial": 0})`. Wire the input to `u` and read the output at `y`. The finite positive `delay` is in model seconds. The finite `initial` value is the output until that duration elapses. The first delayed boundary returns the input sampled at startup. Later outputs use accepted input samples, with linear interpolation for a fractional lookback. For a fixed solver, set `step_size` at or below every effective delay, for example 0.25 s with the definition above. For an adaptive solver, set `min_step` at or below every enabled delay. Active, unheld delays cap the proposed widths.

Add a Unit Delay definition with `diagram.add_builtin("previous", "unit_delay", inputs=["u"], parameters={"initial": 0})`. Wire `u` and read `y`. The finite `initial` value is the output at startup and restart. Each later accepted sample outputs the input captured at the preceding sample. You can set `initial` on the definition or as an instance override.

Add a Transfer Function definition with `diagram.add_transfer_function("filter", numerator=[1], denominator=[1, 1])`. The lists are in descending powers of `s` and keep leading numerator zeros. Wire `u` and read `y`. The denominator starts with a nonzero coefficient, and the effective numerator degree must be at most the denominator degree. The saved parameters use the exponent in their names. In this example, `b0 = 1`, `a1 = 1`, and `a0 = 1`. You can use those names in instance coefficient overrides. The denominator degree determines the number of companion states. To supply a nonzero definition default, pass `initial_state={"x0": 2}`. At run creation the server checks that both the default and effective coefficients can be represented in the companion realization.

Add a filtered PID with `diagram.add_builtin("controller", "pid", inputs=["u"], parameters={"kp": 2, "ki": 1, "kd": 0.5, "tau": 0.5}, initial_state={"integral": 0, "filter": 0})`. Wire the error input to `u` and read the command at `y`. The gains may be signed finite values. The filter time constant `tau` is positive and measured in model seconds. With active filtering, use a step small relative to `tau` and the plant time constants, and compare with a smaller step. Read `integral` and `filter` through `Snapshot.state` and set instance initial values with the usual overrides.

Use `diagram.add_mux("pack", width=2)` and `diagram.add_demux("unpack", width=2)` to define vector ports. The helpers accept widths from 1 to 1,000 and save ordered lane names as ordinary declarations. Connect the Mux output `y` to the Demux input `u` with one ordinary graph connection. The scalar ports are `u1`, `u2` on the Mux and `y1`, `y2` on the Demux. Bind the vector ports through subsystems with ordinary endpoints. A width-one vector still requires a compatible vector input or a flexible sink such as Scope.

### Browse the block library

Use `add_starter` to create a reusable definition from the [block catalog](blocks.md). Use `add_instance` to place a block with that definition in the diagram. In this example, the definition sets the gain to 2 and the instance overrides it with 3.

The editor and Python use the same catalog. This script lists the basic blocks, connects a Constant to a Gain and a Scope, then saves the model.

```python
from rt_sym import Diagram

diagram = Diagram()
for entry in diagram.library.entries(section="Basic", kind="starter"):
    print(entry.id, entry.label)

diagram.add_starter("source", "constant", parameters={"value": 2})
diagram.add_starter("meter_gain", "gain", parameters={"gain": 2})
diagram.add_starter("plot", "scope", channels=3)
diagram.root.add_instance("source", "source")
diagram.root.add_instance("meter", "meter_gain", parameters={"gain": 3})
diagram.root.add_instance("plot", "plot")
diagram.root.connect(("source", "y"), ("meter", "u"))
diagram.root.connect(("meter", "y"), ("plot", "in1"))
diagram.save("meter-diagram.json")
```

In the editor, open `meter-diagram.json` with **File → Open JSON**. The input is 2, so the Scope reads 6 when you run the model. Another instance of `meter_gain` would use the default gain of 2. The two remaining Scope inputs are free.

To look up a definition offline, use `diagram.library`.

- `sections()` lists standard and custom sections, including empty standard sections.
- `entries()` filters by section or by `kind="starter"` or `kind="definition"`.
- `get(kind, id)` looks up an exact ID within that group. The returned data is a separate copy.

Pass `parameters` or `initial_state` when you create the definition to override the starter defaults. Set `channels` for Scope or `width` for Mux and Demux. Each accepts integers from 1 to 1,000 and defaults to 2. Look up the option name and limits in `entry.count`.

List the decision blocks with `diagram.library.entries(section="Logic", kind="starter")`. Create definitions with `diagram.add_starter("decision", "comparison", parameters={"relation": 4})` and `diagram.add_starter("route", "switch")`. Wire `a` and `b` to the comparison, then its `y` to the switch's `control` and connect both data arms. AND, OR and NOT use starter IDs `logic_and`, `logic_or` and `logic_not`. The server validates comparison codes and effective settings when compiling a run. Set the relation in the draft before creating the run. [Switch walkthrough](graphical-editor.md#switch-between-two-signals)

The same section contains `hysteresis_relay`, `sr_latch` and `on_delay_timer`. This example creates a chain that remembers a demand and delays the final output.

```python
from rt_sym import Diagram

diagram = Diagram()
diagram.add_starter("demand", "step", parameters={"time": 0.25})
diagram.add_starter("reset", "constant", parameters={"value": 0})
diagram.add_starter("relay", "hysteresis_relay")
diagram.add_starter("latch", "sr_latch")
diagram.add_starter("timer", "on_delay_timer", parameters={"duration": 0.5})
for name in ("demand", "reset", "relay", "latch", "timer"):
    diagram.root.add_instance(name, name)
diagram.root.connect(("demand", "y"), ("relay", "u"))
diagram.root.connect(("relay", "y"), ("latch", "set"))
diagram.root.connect(("reset", "y"), ("latch", "reset"))
diagram.root.connect(("latch", "y"), ("timer", "u"))
diagram.save("delayed-demand.json")
```

Run with a step of 0.25 s to read the timer output turn on at 1.25 s. The relay and latch initial values and the timer duration are fixed after creating the run. [Sampled controls walkthrough](graphical-editor.md#hold-a-decision-or-delay-a-start)

List the [four hydraulic blocks](hydraulics.md) with `diagram.library.entries(section="Hydraulics", kind="starter")`. Each uses an editable equation with a symbol and parameter defaults. Set `parameters` or `initial_state` on the definition to change the defaults or on `root.add_instance` to change one placement. You can save this model offline.

### Reuse a saved definition

Use `diagram.to_dict()["definitions"]` to find exact definition IDs in a saved diagram. Pass one of those IDs to `add_instance` to reuse the definition within the same document. For the [DC motor example](dc-motor.md), start the server as shown above and run this from the repository root.

```python
from rt_sym import Client, Diagram

diagram = Diagram.load("examples/dc_motor.json")
print(list(diagram.to_dict()["definitions"]))
diagram.root.add_instance("Speed Loop 2", "Speed control")
diagram.root.connect(("Position Loop", "speed ref"), ("Speed Loop 2", "speed ref"))
diagram.root.connect(("DC Motor", "speed"), ("Speed Loop 2", "speed"))

client = Client(base_url="http://127.0.0.1:8080")
run = client.create_run(diagram, step_size=1 / 1024, solver="rk4")
run.advance(384)
sample = run.sample(384)
print(sample.signal("Speed Loop", "amps ref"), sample.signal("Speed Loop 2", "amps ref"))
```

At 0.375 s, both speed controllers report about `0.36230037` A. The new occurrence has its own state and receives the same reference and measured speed as the original.

### Import a definition from another diagram

Pass a local path or a loaded `Diagram` to `destination.import_definition(source, id)`. It returns the exact IDs added to the destination. When all dependencies are already present and identical, it returns an empty tuple. The import checks the selected definition and its dependencies, including their wiring and both saved subsystem layouts. A conflicting ID or malformed dependency raises `ValueError` before any changes. Place instances with `root.add_instance` after importing.

Files must be UTF-8 and may start with a byte order mark. Import requires finite binary64 numbers in the copied definitions, including metadata. It compares numbers at binary64 precision, as the editor does, and retains the copied values in the Python document.

```python
from rt_sym import Diagram

diagram = Diagram()
diagram.import_definition("examples/dc_motor.json", "Speed control")
diagram.root.add_instance("controller", "Speed control")
for name, value, port in (("command", 2, "speed ref"), ("measured", 0.5, "speed")):
    diagram.add_starter(name, "constant", parameters={"value": value})
    diagram.root.add_instance(name, name)
    diagram.root.connect((name, "y"), ("controller", port))
diagram.save("speed-controller.json")
```

Open `speed-controller.json` in the editor or run it with `Client.create_run`. With a 1/1024 s step, the controller's `amps ref` is 0.45 A at index 0 and 1.575 A at index 256 with either Euler or RK4.

#### Preview changes and keep both revisions

Use `preview_definition_import` to compare a saved file or a loaded diagram without changing either model. In the [station](../examples/three_reservoir_station.json), both pumps use the same curve. Giving the revised curve a new ID changes the child reference in its assembly, so the assembly also needs a new ID.

```python
from rt_sym import Diagram

station = Diagram.load("examples/three_reservoir_station.json")
data = station.to_dict()
data["definitions"]["Pump"]["source"] += " / 2"
revision = Diagram.from_dict(data)
assembly = "Pump assembly"
for row in station.preview_definition_import(revision, assembly):
    if row["changes"]:
        print(row["source_id"], row["changes"], row["uses"])

rename = {"Pump": "Pump v2", assembly: "Pump assembly v2"}
for row in station.preview_definition_import(revision, assembly, rename=rename):
    print(row["source_id"], row["id"], row["status"])
added = station.import_definition(revision, assembly, rename=rename)
assert added == ("Pump v2", "Pump assembly v2")
assert station.import_definition(revision, assembly, rename=rename) == ()
```

The preview returns a tuple of detached dictionaries in source ID order. Each row has a `source_id`, destination `id` and target `status` of `add`, `reuse`, `definition conflict`, `full layout conflict` or `compact layout conflict`.

- `changes` compares the incoming copy with the current definition under its source ID and, if different and present, its destination ID. Each change gives the compared `id`, a tuple `path` and the `old` and `new` values. An absent key means the field was missing on that side. List indices and equation lines start at zero. For example, `("source", 0)` identifies the first line and `("layout", "compact", "Pump curve", "x")` identifies a position.
- `uses` lists exact instance paths such as `("Primary pump", "Pump curve")` for the current source ID. The walk visits at most 20,000 placements and reports up to 512 paths per ID. Check `truncated` for incomplete results. `unplaced` lists direct references in unused graphs as `(definition_id, instance_id)` pairs. An existing, differently named target has its own `target_uses` with the same three fields.

Both calls accept the same optional `rename` mapping. Use exact source IDs from the selected dependencies and distinct, nonblank Unicode destination IDs. Omitted IDs keep their names. Renames apply simultaneously to incoming definitions, child references and subsystem layout keys. A side-by-side import rejects additions that would bind an unresolved placement. Import checks the current source, destination and referenced project variable values again, and raises `ValueError` for an invalid mapping or remaining conflict. Existing placements keep their definitions. [Place the new assembly in the editor](graphical-editor.md#keep-two-revisions-of-a-subsystem).

## Share parameters with a project variable

Continue with the `diagram` from [Author a model](#author-a-model). Both placed axes use the same saved subsystem graph, so binding its `scale` reaches both integrators.

```python
from rt_sym import Client

name = "gain/β[1]"
diagram.set_project_variable(name, 2)
diagram.bind_parameter("integral", "scale", name, subsystem="axis")
diagram.save("variable-axes.json")

client = Client(base_url="http://127.0.0.1:8080")
run = client.create_run(diagram, step_size=0.001)
snapshot = run.snapshot()
updated = run.edit_project_variable(name, 5, generation=snapshot.generation)
assert updated.project_variables[name] == 5
assert run.model().project_variables[name] == 2
```

Omit `subsystem` to bind in the root. For nested placements, pass the exact saved subsystem definition ID. A binding replaces that placement's literal override. Use `diagram.detach_parameter("integral", "scale", subsystem="axis")` to materialize the saved value, then call `diagram.subsystem_graph("axis").clear_parameter("integral", "scale")` to restore the default if desired. `remove_project_variable` refuses deletion until no saved placement uses the variable.

A paused runtime edit commits every active binding together. Check `snapshot.project_variable_blockers` for a frozen recipient or an active compile-fixed recipient. A dormant recipient inside a frozen ancestor counts as held. Its `instance` and optional `frozen_by` are exact tuples. Use `run.observer().snapshot()` or the completed batch receipt for readback. Confirmed runtime variables survive Restart. The accepted row at the paused time and the saved draft stay intact. The `project_variables` feature needs a current reader, including when importing a closure that references a destination variable. Matching uses the finite binary64 value.

## Expose subsystem parameters

Reload `model.json` from [Author a model](#author-a-model) to give each axis its own gain. The shared declaration sets the default, and the left placement overrides it.

```python
from rt_sym import Client, Diagram

diagram = Diagram.load("model.json")
name = "Gain / β"
diagram.set_subsystem_parameter("axis", name, 2)
diagram.bind_subsystem_parameter("axis", name, "integral", "scale")
diagram.root.set_parameter("left.axis", name, 3)
diagram.save("exposed-axes.json")

client = Client(base_url="http://127.0.0.1:8080")
run = client.create_run(diagram, step_size=0.001)
snapshot = run.snapshot()
updated = run.edit_parameter("left.axis", name, 4, generation=snapshot.generation)
assert updated.parameter(("left.axis", "integral"), "scale").value == 4
assert updated.parameter(("right", "integral"), "scale").value == 2
```

When building a definition, `add_subsystem` accepts `parameters={name: 2}` and `parameter_bindings={name: [("integral", "scale")]}`. Use `replace_existing=True` on `bind_subsystem_parameter` to replace a child's literal or project variable source. Use `detach_subsystem_parameter` with the same definition, name, child and member to restore the child's declaration default. `remove_subsystem_parameter` requires that the member have no targets, overrides or references. `bind_parameter` can also put a project variable in charge of an exposed parameter.

`Snapshot.parameter(path, member)` gives the confirmed value, its owner, and any blocker. Pass a tuple for a nested path and each ID exactly as stored. Bound recipients are read-only during a run. Pass the current generation when calling `edit_parameter` on an exposed parameter. A paused edit updates that owner's live recipients as one transaction. Existing accepted rows and the saved draft stay intact.

## Disable a placement

Use `Graph.set_disabled` on the graph that contains the placement. Zero mode supplies zero at each output. Bypass forwards the current input through one input and output of the same concrete shape.

Continue with the `diagram` from [Author a model](#author-a-model).

```python
diagram.root.set_disabled("left.axis")
diagram.root.set_disabled("left.axis", None)  # Re-enable before creating the next run.
```

Pass `"bypass"` to choose bypass, or set a mode during placement with `add_instance(..., disabled="zero")`. The server checks bypass wiring and shape at compile time. A model with any configured disabled placement saves as version 2 with `block_disable` in `required_features`. Source headers are checked before importing a saved definition. The destination header reflects the placements that were imported. A model without executable extensions saves as version 1.

## Control and observe a run

Continue with the `diagram` from [Author a model](#author-a-model).

```python
from rt_sym import Client

client = Client(base_url="http://127.0.0.1:8080")
# On Unix, use Client(socket_path="/path/to/server.sock") instead.
run = client.create_run(diagram, step_size=0.001)
finished = run.advance(100, timeout=10)
paused = run.pause()
edited = run.edit_parameter(("left.axis", "integral"), "scale", 2)
assert edited.time == paused.time
later = run.advance(100)
position = later.signal("left.axis", "position")
integral_state = later.state(("left.axis", "integral"), "x")
```

A string instance name is one path segment, so `"left.axis"` keeps the dot. A tuple or list specifies multiple segments. Each snapshot includes model time, mode, trace generation, recorded sample count, remaining step budget, any stepping failure, named states and signals, `frozen_paths` as a tuple of exact path tuples, and `disabled_paths` as `(path_tuple, mode)` pairs for explicitly disabled placements.

To choose classical fixed-step Runge–Kutta 4, call `client.create_run(diagram, step_size=0.001, solver="rk4")`. Omitting `solver` uses forward Euler. `Snapshot.solver` reports `"euler"`, `"rk4"`, or `"dopri5"` on controller and observer reads, including completed batch endpoints. Older server observations without a solver field decode as Euler. The choice stays with the run across continuation and restart. Solver settings belong to the run, independent of the saved diagram.

Use `events=True` on `Client.create_run` to locate supported switching events. The controller and observer expose the confirmed choice as `Snapshot.events`. The following code creates and samples a new event-aware run after connecting `client` to the server.

```python
diagram = Diagram()
diagram.add_equation("ramp", "x' = 1\ny = x", outputs=["y"], initial_state={"x": 0})
diagram.add_starter("relay", "hysteresis_relay", parameters={"lower": -1, "upper": 0.375})
for name in ("ramp", "relay"):
    diagram.root.add_instance(name, name)
diagram.root.connect(("ramp", "y"), ("relay", "u"))

located = client.create_run(diagram, 1.0, solver="rk4", events=True)
located.advance(2)
for sample in located.observer().samples().samples:
    print(sample.time, sample.signal("relay", "y"))
```

The rows are `(0, 0)`, `(0.375, 1)` and `(1.375, 1)`. Use the recorded times when analyzing the run. [Event-aware integration](design.md#event-aware-server-runs)

### Set the simulation speed

`run.set_speed(2.5)` targets 2.5 model seconds per wall second. Supply a finite number from 0.01 through 10, `StepInterval(milliseconds)` with an integer from 1 through 60,000, or `"max"` for unrestricted execution. New runs start at Max.

```python
from rt_sym import StepInterval

current = run.set_speed(2.5)
run.advance(100)
run.set_speed(StepInterval(500), generation=current.generation)
batch = run.start(4)
finished = run.wait(batch, timeout=15)
assert finished.speed == StepInterval(500)
run.set_speed("max")
```

At 500 ms per step the server targets two accepted steps per second, even if the model durations differ. Computation counts toward each interval. Solver work and scheduling can slow the run even at ×1. The setting is independent of each viewer's Playback speed.

The command works while paused or running, including during the final wait. The setting survives Restart. A restored checkpoint uses its saved setting. Pass `generation=...` to use a previously confirmed generation. Omitting it reads the current snapshot after validating the requested speed. Controller and observer snapshots expose `speed` as a number, a frozen `StepInterval` or `"max"`. Missing `speed` and `pace_pending` fields on an older server decode as `"max"` and `False`.

At a paced batch's last accepted boundary, `pace_pending` can be true even though `remaining_steps` is zero. The observer can read that accepted sample while the receipt is still active. `wait`, `advance` and `run_until` default to a 10 s timeout. Pass a longer timeout for longer waits. A timeout leaves the server batch running. Keep the `Batch` returned by `start` to wait for that same result later. [Live speed API](http-api.md#pace-live-simulation)

### Schedule an experiment

Use `ExperimentPlan.from_dict`, `to_dict`, `save` and `load` to work with a schedule offline. Pass it to `Client.create_run(..., events=True, experiment=plan)`. `Snapshot.experiment` reports the count of applied groups, the next time and the most recent application stamp. Restart restores the uploaded values of scheduled owners before applying any time-zero writes. Unscheduled owners retain their confirmed settings. [Runnable example and file details](experiments.md)

### Replay a saved scenario

Use a [scenario](scenarios.md) to send another engineer the diagram, solver settings, named experiment plans and output checks in one file. `Scenario.from_dict(document)` takes a copy and validates the file structure. `scenario.to_dict()` gives you a detached copy to edit. Use `scenario.save(path)` and `Scenario.load(path)` for UTF-8 JSON files up to 2 MiB. The server resolves the chosen plan against the diagram and checks the recorded outputs.

The client measures the 64 KiB checks limit using its compact UTF-8 JSON encoding. Number spellings can change the size of a file from another client near the limit. See [scenario size limits](scenarios.md).

With the installed package and the [standby example](scenarios.md#find-a-brief-standby-command), use either listener.

```sh
python3 -m rt_sym.scenario standby.json --base-url http://127.0.0.1:8080 --report standby.txt
python3 -m rt_sym.scenario standby.json --socket-path "$socket_dir/server.sock" --report local.txt
```

The command prints the named results. The optional `--report` writes the same text to a separate file. An error or incomplete coverage returns 2, even with known violations. With complete coverage the command returns 1 for any violation, 3 if every check was unexercised, and 0 otherwise.

```python
from rt_sym import Client, Scenario

client = Client(base_url="http://127.0.0.1:8080")
scenario = Scenario.load("standby.json")
reports = client.run_scenario(scenario)
for report in reports:
    for result in report["checks"]:
        print(report["name"], result["check"]["name"], result["status"])

report, run = client.inspect_case(scenario, 2)
assert report == reports[2]
for record in run.journal().records:
    if record.alarm == "Standby pump running":
        print(record.index, record.time, record.kind)
```

`run_scenario` submits one case at a time and returns a tuple of report dictionaries in file order. These private runs leave no trace on the server after evaluation. Each report includes the server's plain text in `text`. An explicit `inspect_case` replays one zero-based case and returns its report and a fresh paused `Controller`. The inspected run stays on the server until shutdown. Its credentials belong to the controller and stay out of the report. [Compare evidence with recorded frames](scenarios.md#inspect-the-recorded-rows)

The default request timeout is 120 seconds per scenario case and 5 seconds for ordinary requests. Set `Client(..., timeout=seconds)` to override both.

### Run to a target

Use `Controller.run_until` with an absolute `time` or a `signal` pair of exact path and member plus a `threshold`. The result contains an immutable `endpoint` snapshot and a `stop_reason`. This example continues with the `located` run above at 1.375 s.

```python
result = located.run_until(time=1.625, max_steps=2)
print(result.endpoint.time, result.stop_reason.kind)  # 1.625 time_reached

located.restart()
result = located.run_until(signal=("ramp", "y"), threshold=0.1875, locate=True, max_steps=4)
print(result.endpoint.time, result.stop_reason.basis)  # 0.1875 accepted
```

A condition defaults to `relation="ge"` (at least). Use `"le"` for at most. `locate=True` requires an event-aware run. When no generation is supplied, the client reads the current generation before starting. A stale request is rejected if the run restarts before admission. A `basis` of `live` means the target matched at admission and no new sample was recorded. Otherwise the basis is `accepted`. The default budget is 10,000 accepted steps. The existing `start`, `wait` and `advance` APIs retain their return types. [Run-to-target API](http-api.md#run-to-a-target)

### Adaptive integration

For adaptive Dormand–Prince 5(4), use `solver="dopri5"` and pass the requested initial width as `step_size`. Optional keyword arguments `min_step`, `max_step`, `abs_tol`, and `rel_tol` default to `1e-6`, `0.1`, `1e-6`, and `1e-3`. The `Snapshot.adaptive` value is an `AdaptiveStatus` with those settings, `initial_step`, `last_step`, and `rejected_steps`. Fixed runs return `None`. A Restart clears the last width and rejected count. The `advance` budget counts accepted steps. Use each sample's actual `time` when analyzing an adaptive trace.

```python
from rt_sym import Client, Diagram

client = Client(base_url="http://127.0.0.1:8080")
diagram = Diagram.load("examples/dc_motor.json")
run = client.create_run(diagram, step_size=0.03, solver="dopri5", max_step=0.08)
endpoint = run.advance(120)
print(endpoint.time, endpoint.adaptive.last_step, endpoint.adaptive.rejected_steps)
```

Read the generation with `snapshot = run.snapshot()`. Then call `run.set_frozen(("left.axis", "integral"), True, generation=snapshot.generation)` to hold the integrator inside `left.axis`. Pass `False` to release it. The returned snapshot gives the acknowledged boundary. Freeze works during a batch or while paused. A successful restart clears all holds. Read the same `frozen_paths` through the observer or a completed batch receipt. [Freeze request rules](http-api.md#freeze-a-block)

`start(steps)` schedules work and returns a `Batch` with an ID, its issuing run's scope, and the observation at scheduling time. Pass that acknowledgement to `wait`, or call `advance` to start and wait. A reattached controller can wait for the same batch over either listener of the issuing server. A successful wait returns the snapshot captured when that batch completed. One deadline covers polling, reading, and decoding responses. The wait raises `TimeoutError` when its deadline passes, `RunFailed` when that batch's step fails, and `BatchInterrupted` when the run is paused before it completes. Starting a newer batch or successfully restarting the run supersedes the previous receipt, so waiting for it raises `BatchSuperseded`.

Use `pause` to stop at an accepted boundary. An edit changes the live observation at that time and preserves recorded samples and the completed batch's endpoint. A restart starts a new trace at time zero with the edited parameters.

When editing a Saturation or Dead Zone limit, the server checks the proposed value against the other effective limit on that instance. For example, to move `[-1, 1]` to `[2, 3]`, edit `upper` to 3 before editing `lower` to 2. If a Dead Zone output overflows, the server rejects the edit or step and preserves the prior observation.

Transport Delay's `delay` and `initial` are fixed at run creation. To change them, edit the diagram and create a new run. If you edit an upstream parameter while paused, the changed input enters the delay history at the next accepted step. Restart clears the history and captures the upstream input at time zero using the current parameter values.

Unit Delay's `initial` is also fixed at creation. A paused upstream edit preserves the input already captured at that timestamp. The next accepted endpoint captures its input using the edited upstream parameters. Restart restores the initial output and captures a fresh input at time zero.

Transfer Function coefficients stay fixed for the run. To change them, edit the diagram and create another run. Paused upstream edits still use the ordinary runtime parameter workflow.

The realization accepts exact cancellation and rejects a nonzero normalized or output coefficient that rounds to zero.

Tune PID gains or `tau` with `run.edit_parameter` while paused. The command can update immediately using the current continuous states. A zero `ki` or `kd` holds its state, and re-enabling the branch uses that retained value. Restart uses the effective parameters and configured initial states.

Edit any Sine parameter while paused. The revised waveform is evaluated at the current model time, so a frequency or phase edit can change the live output immediately. Accepted samples and downstream continuous states keep their values. Restart evaluates the effective waveform at time zero.

`run.observer()` returns a read-only handle. To attach from another process or transport, share its `run_id` and `credential` and call `other_client.observer(run_id, credential)`. Use `client.controller(run_id, credential)` to reconnect with an existing controller credential. The server enforces the credential's role. `observer.model()` returns the uploaded diagram, including its original configuration.

```python
observer = run.observer()
page = observer.samples(limit=64)
more = observer.samples(page.cursor, limit=64)
accepted = observer.sample(100, generation=finished.generation)
matching = observer.sample_at_time(0.1, tolerance=1e-9)
assert accepted.index == matching.index
```

A page includes its generation, samples, next index, and a reset flag. When `reset` is true, replace the old trace and continue from the returned cursor. A direct indexed or time-based lookup raises `TraceResetError` if its requested generation has changed. `sample_at_time` finds the nearest accepted timestamp within its explicit absolute tolerance.

Pass `signals` to any of these methods on an observer or controller to retrieve particular outputs. Each item is a `(path, member)` pair, using the same instance path convention as `Sample.signal`. Omitting `signals` or passing `None` reads all outputs. An empty sequence reads the accepted times and indices with empty signal maps.

```python
selection = [("left.axis", "position"), (("left.axis", "integral"), "y")]
page = observer.samples(limit=64, signals=selection)
more = observer.samples(page.cursor, limit=64, signals=selection)
accepted = observer.sample(100, generation=finished.generation, signals=selection)
matching = observer.sample_at_time(0.1, tolerance=1e-9, signals=selection)
```

A cursor carries the trace position and generation. Pass the desired selection on each call. To load earlier history for a changed selection, start again with `observer.samples(signals=selection)`. Selected values belong to accepted samples, including when a paused parameter edit changes the live snapshot at the same time.

Read an individual vector output lane with the existing scalar signal methods. For example, `sample.signal("pack", "y[2]")` reads the second lane, and `observer.samples(signals=[("pack", "y[2]")])` projects it. Exposed subsystem outputs use the same suffix at their own path, such as `("assembly", "bus[2]")`. A Demux output such as `y2` keeps its declared scalar name.

### Read an accepted frame

Create a run with `record_states=True` to save continuous states alongside the existing output trace. The default is output-only, and `Snapshot.record_states` confirms the setting. The server allows up to 64 MiB of additional state payload per run. A batch that cannot reserve the next state row raises `RunFailed` and keeps the prior accepted boundary readable.

```python
run = client.create_run(diagram, 0.001, record_states=True)
end = run.advance(300)
frame = run.observer().frame(
    generation=end.generation,
    time=0.125,
    signals=[("left.axis", "position")],
    states=[(("left.axis", "integral"), "x")],
)
print(frame.index, frame.time, frame.state(("left.axis", "integral"), "x").value)
```

Both controller and observer expose `frame`. Pass a confirmed generation and either `index` or `time`. Time returns the latest accepted row at or before it and clamps to the recorded extent. Use `sample_at_time` for nearest-with-tolerance lookup. A stale frame generation raises `TraceResetError` with the requested and current generations from the single frame request.

`RecordedFrame` contains the selected index and time, the current first and last index and time, and the state recording flag. Its `signals` and `states` are immutable mappings keyed by exact qualified name. Omitted selections return empty mappings. `signal(path, member)` and `state(path, member)` return a `FrameReading` with a number in `value` or a reason in `unavailable`. An inactive slot reports `inactive`. An active state without capture reports `state_not_recorded`. The frame preserves accepted values through edits, holds and releases. A successful Restart starts a fresh frame series at index zero. [Frame HTTP API](http-api.md#read-a-recorded-frame)

HTTP command rejections raise `ServerError` with a `status` field. Connection failures raise `TransportError`. Invalid server responses raise `ProtocolError`. [Simulation HTTP API](http-api.md) documents the endpoint behavior.

### Add a Mimic artboard

`Diagram.mimic` returns a detached copy of the saved artboard or `None`. Pass a complete scene to `set_mimic`. Invalid values raise `ValueError` and keep the current scene. `set_mimic(None)` removes the artboard. Save and load use the same model file as the graphical editor.

```python
diagram.set_mimic({
    "version": 1,
    "artboard": {"width": 1200, "height": 720, "background": "#F4F7FA"},
    "items": [
        {"id": "bay", "name": "Test bay", "kind": "rectangle",
         "x": 80, "y": 80, "width": 440, "height": 240, "fill": "#D9E9EC"},
        {"id": "title", "name": "Bay title", "kind": "label",
         "x": 100, "y": 100, "width": 380, "height": 48,
         "text": "Position control · test bay", "color": "#234452",
         "font_size": 28, "alignment": "left", "weight": "semibold"},
    ],
})
diagram.save("test-bay.json")
```

Items render in back-to-front order. Each ID is unique within the artboard. A separator uses the rectangle's fields with `kind="separator"`. Colors use six hexadecimal digits preceded by `#`. Artboards support 320–4,096 units in width and 240–4,096 in height. Item sizes are positive whole units and positions are nonnegative whole units. Each item must fit inside the artboard. Labels support 10–96 whole units of font size, alignment of `left`, `center` or `right`, and weight of `normal` or `semibold`.

IDs and names require nonblank Unicode text up to 96 UTF-8 bytes. A label's plain text can be empty and has a 1,024-byte limit. The artboard supports up to 256 items and 256 KiB of compact UTF-8 JSON. An empty items list still saves the artboard settings. [Author a Mimic artboard](graphical-editor.md#author-a-mimic-artboard)

The process item kinds are `tank`, `pump`, `valve`, `pipe`, `reading`, `gauge`, and `lamp`. Each uses the same box and optional `unit` of up to 48 UTF-8 bytes. Add a `source` to display a reading. Use `{"kind": "output", "path": ["left.axis"], "port": "position"}` for an output. Add a one-based integer `lane` when the port is a vector. Use `{"kind": "state", "path": ["left.axis", "integral"], "member": "x"}` for a continuous state.

Tanks, valves and gauges require `minimum` and `maximum`. Pumps require `threshold`. A lamp has `mode` set to `"boolean"` or `"threshold"`. Only threshold mode requires `threshold`. Write these numbers as decimal strings such as `"0"`, `"0.0"`, or `"1e-7"`. Strings retain their spelling. Use up to 32 ASCII bytes, with an optional minus, fraction and exponent. A decimal point and exponent each require digits, and multi-digit integer parts cannot start with zero. Values must convert to finite binary64, including finite subnormals. A nonzero value that rounds to zero is invalid. Minimum must be numerically below maximum.

A pipe requires 2–64 `points` such as `[{"x":0,"y":20},{"x":85,"y":20},{"x":85,"y":70}]`. Each point is a whole-unit coordinate inside or on the item's box, and adjacent points must differ. Omitting the source keeps a process item as neutral artwork.

```python
scene = diagram.mimic
scene["items"].append({
    "id": "level", "name": "Reservoir level", "kind": "tank",
    "x": 600, "y": 80, "width": 200, "height": 250,
    "minimum": "0.0", "maximum": "1", "unit": "m",
    "source": {"kind": "state", "path": ["left.axis", "integral"], "member": "x"},
})
diagram.set_mimic(scene)
```

Tank, Pump, Valve and custom symbol items can also save up to three supplemental equipment card `details`. Each row has a nonblank `label` of up to 96 UTF-8 bytes, an optional `unit` of up to 48 UTF-8 bytes, and the same exact `source` shape as other Mimic readings. Omit `source` to keep a visible unbound row. The artboard byte limit includes these rows. [Equipment cards](graphical-editor.md#inspect-equipment-cards)

```python
from rt_sym import Diagram

station = Diagram.load("examples/three_reservoir_station.json")
scene = station.mimic
receiver = next(item for item in scene["items"] if item["id"] == "reservoir-b")
receiver["details"] = [
    {"label": "Delivery to C", "unit": "m³/s",
     "source": {"kind": "output", "path": ["Transfer valve"], "port": "q"}},
]
station.set_mimic(scene)
station.save("station-delivery.json")
```

#### Save pump checks

Pump items can also save `diagnostics` with an optional `command` and one to five ordered `checks`. Each check has a `label` of up to 96 UTF-8 bytes, a numeric `pass_value` of 0 or 1, and optional `block_text` of up to 160 bytes. A `when` object has a required numeric `value` of 0 or 1. A `context` object has a `label` of up to 96 bytes and an optional `unit` of up to 48 bytes. The command and each `source` use an exact output selector, with a one-based lane for vector outputs. An omitted `source` keeps the check, prerequisite or context unbound. `Diagram.set_mimic` validates these fields as part of the artboard.

Open the bundled station, edit the wording and save the same exact check sources.

```python
from rt_sym import Diagram

diagram = Diagram.load("examples/three_reservoir_station.json")
scene = diagram.mimic
standby = next(item for item in scene["items"] if item["id"] == "standby-pump")
_, high, _, delay = standby["diagnostics"]["checks"]
assert high["source"]["path"] == ["Station control", "Receiver high relay"]
assert high["context"]["unit"] == "m"
assert delay["when"]["source"]["path"] == ["Station control", "Outage permitted"]
high["block_text"] = "Receiving reservoir interlock"
diagram.set_mimic(scene)
diagram.save("station-with-checks.json")
```

[Author checks in the editor](graphical-editor.md#explain-pump-conditions)

### Show measured pump motion

Run this example against a local server. The model supplies cumulative turns through an Integrator, so the displayed pose can be reconstructed from any accepted row. The separate drive status stays enabled in this example. The signed RPM card distinguishes forward, stationary and reverse shaft motion.

```python
from math import isclose
from rt_sym import Client, Diagram

shaft = Diagram()
shaft.add_starter("RPM", "constant", parameters={"value": 720})
shaft.add_starter("Turns per second", "gain", parameters={"gain": 1 / 60})
shaft.add_starter("Turns", "integrator", initial_state={"x": 0})
shaft.add_starter("Drive enabled", "constant", parameters={"value": 1})
for name in ("RPM", "Turns per second", "Turns", "Drive enabled"):
    shaft.root.add_instance(name, name)
shaft.root.connect(("RPM", "y"), ("Turns per second", "u"))
shaft.root.connect(("Turns per second", "y"), ("Turns", "u"))

def output(instance):
    return {"kind": "output", "path": [instance], "port": "y"}

shaft.set_mimic({
    "version": 1,
    "artboard": {"width": 500, "height": 280, "background": "#ECF5F7"},
    "items": [{
        "id": "shaft", "name": "P-1 · Shaft test", "kind": "pump",
        "x": 165, "y": 45, "width": 170, "height": 180,
        "threshold": "0.5", "source": output("Drive enabled"),
        "rotation": {"mode": "shaft_turns", "rated_rpm": "1440", "source": output("Turns")},
        "details": [{"label": "Speed", "unit": "RPM", "source": output("RPM")}],
    }],
})
shaft.save("pump-shaft.json")

client = Client(base_url="http://127.0.0.1:8080")
for solver in ("rk4", "dopri5"):
    run = client.create_run(shaft, 1 / 64, solver=solver)
    for interval, (rpm, expected) in enumerate(zip((720, 1440, 0, -360), (6, 18, 18, 15)), 1):
        run.edit_parameter(("RPM",), "value", rpm)
        model_time = interval * 0.5
        run.run_until(time=model_time)
        current = run.snapshot()
        turns = current.signal(("Turns",), "y")
        assert current.time == model_time
        assert isclose(turns, expected, rel_tol=0, abs_tol=1e-10)
        print(solver, model_time, rpm, turns)
```

Open `pump-shaft.json` in the editor to use the same model and Mimic. Advance to 0.5 s at 720 RPM. Pause and set the `RPM / value` parameter in Diagram to 1440, 0 and −360 for the next half-second intervals. In Mimic the four poses are 0.1875, 0.5625, 0.5625 and 0.46875 display turns. The configured 1440 RPM gives one display cycle per 32 cumulative shaft turns. Select the pump to read RPM on the equipment card or see its accepted trend. [Configure motion in the editor](graphical-editor.md#show-pump-rotation-and-valve-travel)

Pump `rotation` accepts `{"mode":"running"}` for the schematic cue or `{"mode":"shaft_turns","rated_rpm":"1440","source":...}` for measured turns. Omitting `rotation` keeps the static glyph. A custom symbol can save `travel` with decimal-string `minimum` and `maximum` and a `track` object with whole percentages `x`, `closed_y`, and `open_y` from 5 to 95. The endpoints must differ. Both measured modes use the existing exact source selector. Omitting `source` leaves the setting visible and unbound. These fields count against the saved artboard byte limit.

### Bind Mimic presentation

An item can save one binding per property in its optional `bindings` array. The properties are `color`, `text`, `visible`, `offset_x`, and `offset_y`. Color applies to the item's existing foreground, fill, or equipment accent. Text applies to labels and equipment captions. The `source` uses the same exact shape as an equipment source. A rule without a source keeps its evaluation settings and uses its `default`.

This example uses the `left.axis` position output from the preceding model.

```python
source = {"kind": "output", "path": ["left.axis"], "port": "position"}
position_banner = {
    "id": "position-high", "name": "Position banner", "kind": "label",
    "x": 620, "y": 36, "width": 400, "height": 60,
    "text": "Position above limit", "color": "#A42B36",
    "font_size": 30, "alignment": "center", "weight": "semibold",
    "bindings": [
        {"property": "visible", "mode": "ranges", "source": source,
         "default": False, "bands": [{"from": "2", "value": True}]},
        {"property": "offset_x", "mode": "linear", "source": source,
         "default": 0, "minimum": "1", "maximum": "3", "start": 0, "end": -80},
    ],
}
scene = diagram.mimic
scene["items"].append(position_banner)
diagram.set_mimic(scene)
```

The `ranges` mode uses 1–8 ordered, nonoverlapping bands. Each has a typed `value`, an inclusive `from`, an exclusive `to`, or both endpoints. Omit an open end. Endpoints use the process item's exact decimal-string rules. A gap uses the default.

Text also supports `mode="number"` with `precision` of 0–9 fractional digits and an optional `unit` up to 48 UTF-8 bytes. Readings with magnitude at least 1e9 use scientific notation. Offsets use `mode="linear"`, with ordered decimal strings `minimum` and `maximum` and whole-unit `start` and `end` values. Defaults and band values accept six-digit hexadecimal colors, literal text up to 1,024 UTF-8 bytes, booleans for visibility, and whole-unit offsets from −4,096 to 4,096. An empty bindings array is omitted on save. The artboard's existing size limits include its bindings. [Configure rules in the editor](graphical-editor.md#set-presentation-bindings-and-preview-a-rule)

### Import a Mimic symbol

`Diagram.import_mimic_svg(svg, symbol_id=…, name=…)` adds one definition to an existing artboard. Pass UTF-8 bytes or Unicode text. IDs and names use the same 96-byte rule as artboard items. A duplicate ID or invalid import raises `ValueError` and leaves the previous scene intact. Use the detached `mimic` scene to add placements or remove an unused definition.

```python
from pathlib import Path
from rt_sym import Diagram

station = Diagram.load("examples/pumping_station.json")
station.set_mimic({
    "version": 1,
    "artboard": {"width": 600, "height": 300, "background": "#F4F7FA"},
    "items": [],
})
station.import_mimic_svg(Path("examples/mimic-actuated-valve.svg").read_bytes(),
                         symbol_id="actuated-valve", name="Actuated valve")
scene = station.mimic
for identifier, x, width, tint in [("outlet", 50, 200, "#237462"), ("bypass", 330, 150, "#A3452C")]:
    scene["items"].append({
        "id": identifier, "name": identifier.title(), "kind": "symbol",
        "x": x, "y": 50, "width": width, "height": 150,
        "symbol_id": "actuated-valve", "tint": tint,
    })
station.set_mimic(scene)
station.save("station-symbols.json")
```

The source must fit in 32 KiB, including any initial UTF-8 BOM. Use one unprefixed `svg` root with a four-number `viewBox` and either the standard SVG default namespace or no namespace. An initial XML 1.0 declaration may declare UTF-8. Comments and XML whitespace are allowed. Namespace declarations below the root, entity references, additional declarations and processing instructions are rejected. Optional root width and height must be positive finite unitless or pixel values. The import uses the viewBox to size and position the drawing.

Use untransformed groups and the following drawing shapes.

| Element | Geometry |
| --- | --- |
| `path` | Begin with a move. The commands are `M L H V C S Q T A Z` and their lowercase relative forms. Repeated operands expand to separate commands. Arc radii must be nonnegative and each arc flag is a separate `0` or `1`. |
| `line` | Endpoints `x1`, `y1`, `x2`, and `y2` default to zero. |
| `polyline`, `polygon` | At least two or three point pairs, respectively. |
| `rect` | `x` and `y` default to zero. Width and height are positive. Optional `rx` and `ry` are nonnegative. |
| `circle`, `ellipse` | `cx` and `cy` default to zero. Radius `r` or radii `rx` and `ry` are positive. |

Numbers use ASCII digits, an optional sign, decimal point, and exponent. XML whitespace or a single comma separates coordinate operands. In paths, a leading sign can also separate adjacent numbers. Coordinates and viewBox values are limited to ±16,384. The viewBox width and height must be at least 0.001. A path supports up to 128 commands and a polygon or polyline up to 128 points. The incoming SVG supports up to 128 elements including the root, six levels below the root, and 1–64 drawable shapes.

The root, groups and shapes can specify inherited `fill`, `stroke`, `stroke-width` and `fill-rule`. Paints can be three- or six-digit hex colors, `none`, or `currentColor`. The defaults are black fill, no stroke, width one and `nonzero`. Stroke width is 0–64 and `evenodd` is also a valid fill rule. Styles, transforms, references, links, text, images and other elements or attributes are rejected.

The version-1 scene stores an optional ordered `symbols` array. Each definition has `id`, `name`, a `view_box` array of four decimal strings, and `shapes`. Each shape has `kind`, effective `fill`, `stroke`, `stroke_width` and `fill_rule`. Paths use `commands` such as `["M", "0", "1"]`. Polylines and polygons use `points` such as `["2", "4"]`. The other shapes use their coordinate attribute names as fields. Hex paints expand to six digits and numbers use the Mimic decimal-string grammar, including a 32-byte limit, while preserving their fractional digits. The model stores this data and renders it with the placement's `tint` wherever the paint is `currentColor`. Placements accept color, visibility and offset rules.

The library supports 32 definitions of up to 32 KiB of compact UTF-8 JSON each. The existing 256 KiB limit covers the whole scene. All symbol placements together can draw up to 4,096 shapes and 16,384 path commands and points. Hidden placements and repeated uses of a definition count toward these totals. [Import and place symbols in the editor](graphical-editor.md#import-a-custom-mimic-symbol)

### Save a Mimic command

Use `set_mimic_control(item, switch=card)` to place a command on a saved artboard. This example puts separate commands for the same project variable on the artboard. Open the saved file in the graphical editor and create a run to use the controls.

```python
from rt_sym import Diagram

controls = Diagram()
controls.add_starter("constant", "constant")
controls.root.add_instance("Valve command", "constant")
controls.set_project_variable("Valve opening", 0.0)
controls.bind_parameter("Valve command", "value", "Valve opening")
controls.set_mimic({
    "version": 1,
    "artboard": {"width": 600, "height": 300, "background": "#F4F7FA"},
    "items": [],
})
valve = {
    "id": "intake", "kind": "switch", "label": "Intake valve",
    "target": {"kind": "project_variable", "name": "Valve opening"},
    "off": {"label": "Close", "value": 0.0},
    "on": {"label": "Open", "value": 1.0},
}
for position, name, x in [("off", "Close intake", 40), ("on", "Open intake", 320)]:
    controls.set_mimic_control({
        "id": position, "name": name, "kind": "button", "position": position,
        "x": x, "y": 48, "width": 220, "height": 155,
    }, switch=valve)
controls.save("valve-controls.json")
```

A `kind="switch"` item shows both positions and omits `position`. The helper replaces a placement by its exact ID and reuses an identical saved panel switch by its card ID. A switch can also target an exact parameter path and member. Use finite numeric position values in the card. The item's `control` stores the `card_id`, `target`, `off` and `on`, with position values as decimal strings and the same exact labels. New settings normalize signed zero to zero. An existing signed-zero position that would change sign during a browser save stays unavailable. A duplicate card ID, invalid placement, or conflicting saved capability raises `ValueError` and leaves the model intact. An owner that loses its assignment requires explicit reattachment. [Saved operator controls](http-api.md#saved-operator-controls).

### Save and restore a checkpoint

Save a confirmed paused boundary, then use the source controller to open a separate branch. This example branches the bundled pumping station at 0.75 s and compares the reservoir level at 1 s.

```python
from uuid import uuid4
from rt_sym import Diagram, ExperimentPlan

station = Diagram.load("examples/pumping_station.json")
plan = ExperimentPlan.load("examples/pumping_station_experiment.json")
source = client.create_run(station, 0.015625, solver="rk4", events=True,
                           experiment=plan, record_states=True)
paused = source.run_until(time=0.75).endpoint
saved = source.save_checkpoint(
    "Waiting for standby", generation=paused.generation, index=paused.sample_count - 1,
)
attempt = uuid4().hex
branch = source.restore_checkpoint(saved.checkpoint_id, attempt_id=attempt)
print(branch.origin.label, branch.snapshot().trace_start_time)
reference = source.run_until(time=1).endpoint
comparison = branch.run_until(time=1).endpoint
assert reference.signal("Reservoir", "h") == comparison.signal("Reservoir", "h")
print(comparison.signal("Reservoir", "h"))
assert source.checkpoints() == (saved,)
source.delete_checkpoint(saved.checkpoint_id)
```

The branch opens at local index zero with fresh credentials. Use `branch.observer()` for its read-only handle. A snapshot or completed endpoint has `origin` and `trace_start_time`. An ordinary run has no origin and begins at zero. The saved accepted row and any paused Live edits are both available at the branch's start. A normal Restart starts its next generation at zero.

If the restore result is uncertain, pass the same `attempt_id` again to recover the same branch. Use a new ID for a separate branch. A source may hold eight checkpoints and each permits eight distinct successful attempts. The server allocates up to 64 MiB for the archive across all runs. Checkpoints survive Restart and last until deletion or server shutdown. Deleting a checkpoint leaves its existing branches available. [Checkpoint HTTP API](http-api.md#save-and-restore-checkpoints)

## Run the client tests

```sh
cargo build --locked --bin rt-sym-server
PYTHONPATH=python python3 -m unittest discover -s tests -p 'test_python*.py' -v
```

The tests start real server processes on OS-assigned loopback ports and, on Unix, temporary local sockets. Set `RT_SYM_SERVER` to use a server binary outside `target/debug`.


## Read the event journal

Load the pump model and its separate experiment plan from the repository root with a server listening on port 8080.

```python
from rt_sym import Client, Diagram, ExperimentPlan

client = Client(base_url="http://127.0.0.1:8080")
model = Diagram.load("examples/journal_pumps.json")
plan = ExperimentPlan.load("examples/journal_pumps_experiment.json")
run = client.create_run(model, 1, solver="rk4", events=True, experiment=plan)
run.run_until(time=1, max_steps=4)
observer = run.observer()
page = observer.journal()
for record in page.records:
    print(record.sequence, record.time, record.kind)
```

There are 11 records across 0.375, 0.625 and 0.75 s. To page, pass the returned `generation` and `next_sequence` to `journal`. `head_sequence` is the next sequence the server would assign. Check `page.reset` after Restart and `page.gap` if earlier records were evicted. `page.alarms` contains the current named alarm states. Both controllers and read-only observers can call `journal`. [HTTP request and record fields](http-api.md#read-the-event-journal)
