# 0014 · Evaluate CPU and GPU execution for one large model

**Status** Open

**Scope** Post-pilot

**Dependencies** [0005](0005-compile-diagrams.md), [0006](0006-solver-interface.md), and [0011](0011-pilot-experiment.md).

## Description

A user wants a shorter wait for one run of a large control diagram on the simulation server. The workload is one coupled installation with feedback and observable signals.

## Goal

Choose a CPU or GPU execution path for a representative model using measured time to deliver an accurate trace.

## Proposed approach

Select a model with a documented physical coupling, for example several controlled axes acting on a common load. Keep those dependencies in the benchmark. Profile the CPU baseline by phase. Count states and blocks, inspect any matrix dimensions and nonzero patterns, and identify which operations can run in parallel within a step and which must wait for other results.

Use the structure the model actually produces. For the pilot plant, evaluating the diagonal mass equation requires one division by mass. Forward Euler uses the resulting derivatives to advance time. CPU LU with partial pivoting is a candidate if the larger model contains small dense linear systems. If the profile shows enough parallel work, prototype the dominant operation on a GPU and measure its effect on the complete run.

## Acceptance criteria

- [ ] Record the model, coupling, input schedule, initial state, simulation interval, signals, and sample times so both execution paths can reproduce the same experiment.
- [ ] Set numerical tolerances for the selected outputs and check their trajectories against a reference at the same simulation times. Record each implementation's precision and solver settings.
- [ ] Report the CPU baseline, hardware, and repeatable timing procedure. Measure from model submission to receipt of the requested traces. For a GPU prototype include setup, host/device transfers, synchronization, simulation, and result readback.
- [ ] Record the CPU or GPU recommendation for this workload. Support it with end-to-end timings at the agreed accuracy, or with a profiling-based upper bound if the potential GPU speedup is too small to justify a prototype.
