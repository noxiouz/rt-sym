# 0014 · Evaluate CPU and GPU execution for one large model

**Status** Done

**Scope** Post-pilot

**Dependencies** [0005](0005-compile-diagrams.md), [0006](0006-solver-interface.md), and [0011](0011-pilot-experiment.md).

## Description

A user wants a shorter wait for one run of a large control diagram on the simulation server. The workload is one coupled installation with feedback and observable signals.

## Goal

Choose a CPU or GPU execution path for a representative model using measured time to deliver an accurate trace.

## Proposed approach

Model one installation of 256 PI-controlled masses. Use an open chain with a spring between each pair of adjacent axes. Each mass has `m=1`, damping `b=3`, ground spring `k=1`, and coupling spring `kc=0.5` in SI units. Axis `i` uses `e_i = r_i - q_i`, `z'_i = e_i`, `q'_i = v_i`, and `v'_i = 2*e_i + z_i - 3*v_i - q_i + 0.5*sum(q_j - q_i)` over adjacent axes `j`. Both endpoints of each coupling read the same accepted state snapshot. There are 768 continuous states, diagonal mass equations, and nearest-neighbor dependencies. Start with zero position, velocity, and integral. At time zero apply and hold `r_i = ((i mod 13) - 6) / 6` for zero-based axis indices. Build the connected graph through the public model interface with reusable PI definitions and record the expanded size. Run forward Euler for 1,000 accepted steps of 0.001 s. Check and report position, velocity, and integral for axes 0, 128, and 255 at indices 0 through 1000.

Compute an independent float64 RK4 reference from the physical equations with eight substeps per accepted interval and check convergence against sixteen. Fix maximum absolute trajectory errors before timing at 0.001 m for position, 0.002 m/s for velocity, and 0.001 m·s for the integral. Apply them to every selected sample for every measured numerical path. Use the same requested endpoints and sample contract for float32 and float64 candidates, and report their precision.

Use a locked release server on loopback for the main CPU baseline. Time model submission through receipt of the complete requested trace. Report first-run and repeated timing separately, with at least three repeated runs. Measure upload and compilation, stepping and recording, and trace retrieval separately. Use local measurements or a profiler to distinguish data layout, allocation, numerical evaluation, and serialization. Identify the dependency between consecutive accepted steps and the work that can run concurrently within one step. Compare a lean CPU evaluator with the same trace contract when server bookkeeping obscures the numeric work.

Test whether hardware acceleration can improve total time. On the available arm64 Mac mini, use Swift and Metal runtime shader compilation if the device is accessible. Prototype the coupled stepping and trace capture when measured headroom is material. Compare with a CPU run of the same workload and trace contract, including shader or executor setup, input preparation, dispatch and synchronization, and result readback. Report unmatched server transport separately. If measurements already rule out a useful gain, state the measured phases a GPU change would leave intact, compute an optimistic upper bound, and state the changes that could invalidate that bound.

Use the Apple M6 host with 12 CPU cores, 12 GPU cores, 32 GiB RAM, and macOS 27.2.1. Record actual compiler and build settings. Report the real server timing and the matched compact CPU and Metal timings as separate comparisons. Require the compact executions to take the same input and deliver the same sample data, and include cold setup and warm execution costs. Use the independent reference to confirm that all selected trajectories have nonzero dynamics. As a separate model check, change only the first axis command and verify that the second axis position changes by more than 0.001 m at one second. For the prototype decision, treat a reduction of at least 10 percent in total elapsed time as useful.

The [benchmark report](../docs/large-model-performance.md) records the commands, measured results and decision.

## Acceptance criteria

- [x] Record the model, coupling, input schedule, initial state, simulation interval, signals, and sample times so both execution paths can reproduce the same experiment. Show nonzero selected trajectories and demonstrate the effect of one axis command on its neighbor.
- [x] Set numerical tolerances for the selected outputs and check their trajectories against a reference at the same simulation times. Record each implementation's precision and solver settings.
- [x] Report the release CPU baseline, hardware, and repeatable timing procedure for one coupled run. Measure from model submission to receipt of the requested traces and report the measured phases separately. For a GPU prototype include setup, host/device transfers, synchronization, simulation, and result readback, compared against the same trace work on CPU.
- [x] Record the CPU or GPU recommendation for this workload. Support it with end-to-end timings at the agreed accuracy, or with a profiling-based upper bound if the potential GPU speedup is too small to justify a prototype.

## Verification

The [benchmark procedure](../docs/large-model-performance.md#reproduce) ran one 256-axis chain on Apple M6. All nine selected trajectories had nonzero dynamics. Changing only axis 0's command moved axis 1 by 0.013176 m at one second. Every selected value at the 1,001 accepted indices met its preset tolerance against the converged float64 RK4 reference. An independent modal solution agreed with the reference within 2.21e-14. The three verifier regressions passed for valid and corrupt traces, including with Python optimization enabled.

The generic float64 release server delivered the trace in a warm median of 2.11265 s and returned 138,613,745 bytes of sample pages. The report separates model submission, stepping, recording, and sample retrieval. On the matched float32 compact contract, the warm medians were 0.24650 ms for scalar CPU, 0.06058 ms for SIMD CPU, and 0.75065 ms for Metal, including preparation, synchronization, and host trace delivery. Independent timing reproduced the same ordering. CPU is the measured choice for this workload and host.
