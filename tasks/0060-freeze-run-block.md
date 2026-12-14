# 0060 · Freeze a block during a run

**Status** Open

**Dependencies** [0007](0007-run-lifecycle.md), [0018](0018-compiled-numeric-slots.md), [0019](0019-fixed-step-rk4.md), [0030](0030-transport-delay-block.md), and [0031](0031-unit-delay-block.md).

## Description

Pause stops the entire experiment. An operator needs to hold one part of a running diagram while the remaining blocks continue. [Experiment lifecycle](../docs/design.md#running-an-experiment)

## Goal

Freeze and unfreeze one placed executable block or subsystem at an accepted boundary, including one occurrence of a shared definition.

## Proposed approach

Use the run owner's browser controls and a controller-only command available from Python. Resolve exact instance paths to compiled slots. A frozen subtree holds its current acknowledged outputs, continuous state and sampled history. The rest of the model reads the held outputs and advances normally. A whole-run pause also stops unrelated blocks. Zero derivatives alone leave time-dependent outputs and sampled histories free to change.

Suspend local active time for the frozen occurrence. On thaw, continue its local time, preserving phase and delay history. The global clock and trace timestamps continue throughout. Leave earlier accepted rows intact. Apply commands between accepted steps, acknowledge the affected path and time, and report the frozen paths in snapshots for owners and observers. Keep controls read-only for observers. Reject overlapping frozen ancestor and descendant requests with the controlling path. A failed thaw leaves the freeze intact. Pause and continue preserve freezes. Successful Restart clears them and starts all local clocks at zero. Keep export and saved drafts independent of this run-only control.

## Acceptance criteria

- [ ] Place a reused subsystem containing a unit-rate integrator with initial state zero twice. Freeze one at 0.5 s. At 1 s it still reports state and output 0.5, and the other reports 1. Thaw and step by 0.25 s to see 0.75 and 1.25. Compare Euler and RK4, exact nested paths, owner and observer snapshots, and accepted Scope rows.
- [ ] Freeze one of two unit-amplitude 1 Hz Sine sources at 0.25 s with phase and offset zero. On thaw at 0.75 s it retains its phase. At 0.875 s with a 0.125 s step its local time is 0.375 s and its output is about 0.7071067812, while the uninterrupted source reports about −0.7071067812. Also freeze a sampled delay and check retained history, with no synthetic input captures or failed-trial commits.
- [ ] Check pause and batch completion preserving the freeze. Wrong-path and observer writes fail. Failed thaw and failed Restart preserve freeze status and histories. Successful Restart resets times and initial readings, and both owner and observer snapshots show no frozen paths.
