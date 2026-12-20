# rt-sym

rt-sym simulates control systems described by differential equations. Connect blocks in the browser or build the same diagram in Python. A simulation server runs the model, so you can watch a Python experiment in the browser and replay its recorded signals.

[Read the documentation](https://noxiouz.github.io/rt-sym/) · [Run your first model](docs/getting-started.md) · [Browse the block library](docs/blocks.md)

With Rust and Cargo installed, start the server from the repository root.

```sh
cargo run --locked --bin rt-sym-server
```

Open the [pump and tank example](http://127.0.0.1:8080/editor?example=pump-tank). Choose **Create run**, then **Start / continue**. After four seconds of model time, the water level should read **1.95021 m**. If the server prints a different address, append `/editor?example=pump-tank` to it.

## Build and run a model

- [Product design](docs/design.md) covers model authoring, simulation controls, numerical execution, and standalone export.
- [Graphical editor](docs/graphical-editor.md) shows how to build, run, and save diagrams.
- [Browser observer](docs/browser-observer.md) shows how to plot a Python-controlled run or connect to an opted-in native host.
- [Python client](docs/python-client.md) shows how to author a diagram and run it from a terminal.
- [Simulation HTTP API](docs/http-api.md) shows how to start the server and control or observe a run.
- [Experiment guide](docs/experiments.md) shows how to schedule parameter changes, faults and alarms.

## Examples

- [Pilot experiment](docs/pilot.md) follows a position controller from a change in its setpoint to the motion of a spring-mounted load.
- [Cascaded DC motor demo](docs/dc-motor.md) runs three feedback loops and compares the position response before and after a gain edit.
- [Operator panel example](docs/graphical-editor.md#adjust-a-run-from-the-panel) adjusts a command and gain with a saved switch and knob.
- [Hydraulic equipment](docs/hydraulics.md) includes a [working pump and tank loop](docs/hydraulics.md#fill-and-drain-a-tank) built from the shared browser and Python library.
- [Pumping station demo](docs/pumping-station.md) follows a primary pump outage, automatic standby, and an outlet valve adjustment.
- [Three-reservoir operator demo](docs/three-reservoir-station.md) opens an interactive Mimic, compares a checkpoint branch, and verifies both fault plans from Python.
- [Pump drive example](docs/pump-drive.md) compares a motor that accelerates and confirms running with one that receives the same command but fails to start.
- [Saved scenario checks](docs/scenarios.md) reproduce a short standby pulse and a negative reservoir level from a single file per test.
- [Custom Mimic symbol example](docs/graphical-editor.md#import-a-custom-mimic-symbol) shows how to import a sample valve drawing and reuse it on an artboard.
- [Phase portrait example](docs/graphical-editor.md#plot-a-phase-portrait) shows position versus velocity for a damped oscillator.

## Standalone models

- [Preview a host loop](docs/standalone-export.md#preview-a-host-loop) compares fixed steps, event location and a scheduled experiment before export.
- [Standalone native export](docs/standalone-export.md) shows how to export and run a model in a C host with optional browser observation and control.
- [Standalone WebAssembly export](docs/wasm-export.md) runs a compiled model in Node.js or a browser.

## Project

- [Documentation](docs/index.md) lists the guides. See [how to preview and publish the site](docs/documentation.md) when editing them.
- [CPU and GPU measurements](docs/large-model-performance.md) compare implementations on a coupled system of 256 axes.
- [Task tracker](tasks/README.md) lists the pilot work in dependency order and links to each ticket.
- [Agent instructions](AGENTS.md) describe how to work in this repository.

rt-sym uses the [MIT license](LICENSE).
