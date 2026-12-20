# Simulate a control system

A pump fills a tank while a valve drains it. The water rises from 1 m to 1.95 m in four seconds. Model the loop in the rt-sym editor or Python.

[Follow the tutorial](getting-started.md) [Browse the blocks](blocks.md)

[![Pump P-101 fills tank T-101 while valve XV-101 drains it. The level feeds back to both flows and rises from 1 to 1.95 metres in four seconds.](assets/pump-loop.svg)](assets/pump-loop.svg)

## Choose a starting point

- [Draw a diagram](graphical-editor.md#build-and-save-a-diagram) Connect blocks, trace a signal and group a subsystem.
- [Test a scenario](scenarios.md) Repeat a fault and check how the controller responds.
- [Automate a run](python-client.md) Build a model and read its signals from a script.
- [Export a model](standalone-export.md) Run a compiled model in a host application.

## Explore working examples

| Model | Question |
| --- | --- |
| [Pump and tank](hydraulics.md#fill-and-drain-a-tank) | Why does the level settle at 2 m? |
| [Motor controller](dc-motor.md) | How do three feedback loops control position, speed and current? |
| [Pump drive](pump-drive.md) | Did the motor start when it received the command? |
| [Pumping station](pumping-station.md) | When does the standby pump take over? |
| [Three reservoirs](three-reservoir-station.md) | How does the station respond to two different outages? |

For the calculation behind a run, see [numerical methods](design.md#numerical-execution) and [CPU and GPU measurements](large-model-performance.md).
