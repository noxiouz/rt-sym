# Simulate a control system

Build a feedback loop in the browser or Python. The rt-sym server advances the model, records each signal and lets you replay the run one sample at a time.

[Run your first model](getting-started.md)    [Browse the blocks](blocks.md)

[![Pump P-101 fills tank T-101 while valve XV-101 drains it. The level feeds back to both flows and rises from 1 to 1.95 metres in four seconds.](assets/pump-loop.svg)](assets/pump-loop.svg)

## Choose a starting point

- **Draw a diagram.** [Wire blocks](graphical-editor.md#build-and-save-a-diagram), [group a subsystem](graphical-editor.md#group-blocks-and-reuse-a-definition) or [write an equation](graphical-editor.md#author-an-equation-block).
- **Run a test.** [Set up an experiment](experiments.md), [plot signals in Scope](graphical-editor.md#plot-signals-with-scope) and [save a scenario](scenarios.md) to reproduce the result.
- **Automate a run.** Use the [Python client](python-client.md) or the [HTTP API](http-api.md). A [browser observer](browser-observer.md) can watch while the script keeps control.
- **Embed a model.** Export a [native library with a C ABI](standalone-export.md) or a [WebAssembly module](wasm-export.md).

## Explore working examples

| Model | What to look for |
| --- | --- |
| [Pump and tank](hydraulics.md#fill-and-drain-a-tank) | How the water level changes the inlet and outlet flows |
| [Motor controller](dc-motor.md) | How three feedback loops control position, speed and current |
| [Pump drive](pump-drive.md) | How to distinguish a start command from measured motion |
| [Pumping station](pumping-station.md) | How a standby pump responds to a supply failure |
| [Three reservoirs](three-reservoir-station.md) | How to inspect a trip and compare two continuations of a run |

For the numerical model, see [how the server advances time](design.md#numerical-execution) and the [CPU and GPU measurements](large-model-performance.md).
