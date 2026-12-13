# 0035 · Add the Sine generator block

**Status** Done

**Dependencies** [0003](0003-starter-blocks.md), [0007](0007-run-lifecycle.md), [0009](0009-python-client.md), [0012](0012-graphical-editor.md), [0013](0013-standalone-export.md), [0016](0016-oscilloscope.md), [0018](0018-compiled-numeric-slots.md), and [0019](0019-fixed-step-rk4.md).

## Description

A periodic reference or disturbance lets users exercise a control loop beyond a single step input. A Sine source supplies that signal as an ordinary connectable and observable block.

## Goal

Provide a stateless Sine generator in the browser, Python, named and compiled Rust, and standalone export. [Sine generator design](../docs/design.md#sine-generator)

## Proposed approach

Add the version-1 built-in `sine` with no inputs, one output `y`, and no continuous state. Use finite signed `amplitude` and `offset`, a finite nonnegative `frequency` in Hz, and a finite signed `phase` in radians. The default source has amplitude 1, frequency 1 Hz, phase 0 and offset 0. Amplitude sets polarity and scale. Frequency denotes cycles per second. At zero frequency the result is the constant `offset + amplitude*sin(phase)`. At zero amplitude, return the offset after validating the parameters and time.

Evaluate `offset + amplitude*sin(2π*frequency*t + phase)` using the supplied absolute model time `t` in seconds. A phase accumulator would add state, introduce a step-size dependence unless integrated separately, and require a history policy for paused tuning and rejected trials. The time-based source behaves like the existing Step source at a supplied timestamp. Euler uses its start time for rates. RK4 uses each scheduled trial time, and accepted outputs use the selected endpoint. A direct Rust caller can evaluate finite negative or nonzero start times.

Compute the binary64 cycle product `frequency*t` first and reduce its signed remainder modulo one cycle before converting that remainder to radians. An exactly integral cycle count repeats the initial phase. A fraction already lost in the rounded product cannot be recovered by reduction. Use the standard sine and cosine in the addition identity `sin(phase)*cos(angle) + cos(phase)*sin(angle)`. This keeps the bounded time angle effective even when adding it directly to a large finite phase would round it away. Bound the combined sine to the interval from -1 to 1 for roundoff, then scale it and add the offset. Report a non-finite cycle product or output through the existing qualified evaluator error. Keep the math in one helper for named Rust, the slot plan and the generated library. Use the existing native scalar APIs and parameter storage.

Validate exact declarations, default parameters and effective per-instance overrides. Use existing draft fields and qualified paused edits for all four parameters. The edited values apply at the same model time and may change the live output immediately, including for a frequency or phase edit. The continuous state of downstream blocks and earlier accepted rows remain intact. A failed edit or step leaves the prior parameter values and accepted boundary available for retry. Restart starts a new trace at zero with the effective source parameters.

Place **Sine** in the top Block library with a distinct full-wave symbol. Use ordinary placement, wiring, inspection, and Save/Open. Show Hz and radians beside the applicable fields. Python uses `Diagram.add_builtin("reference", "sine", parameters={"amplitude": 1, "frequency": 1, "phase": 0, "offset": 0})`. For a resolved plot use a step substantially smaller than the period.

## Acceptance criteria

- [x] Validate exact declarations, finite defaults and overrides, and nonnegative effective frequency. Verify negative amplitude, zero frequency and zero amplitude, including zero amplitude with a finite time and frequency whose product would overflow. In named and compiled Rust, evaluate the same source at the same supplied time in different read orders and verify the same output. Check a negative time, a large exact whole-turn count such as `t = 2^52 s` at 1 Hz, and a large phase such as `2^54 rad` whose 0.25 s reading at 1 Hz gives the cosine of the initial phase for amplitude 1 and offset 0. Compare ordinary values within 1e-12 absolute tolerance.
- [x] Use amplitude 3, frequency 1 Hz, phase 0 and offset 2. Read `[2, 5, 2, -1, 2]` at times 0, 0.25, 0.5, 0.75 and 1 s. Feed the source to an Integrator starting at zero, with 0.5 s steps. At 0.5 s the integral is 1 with Euler and 2 with RK4. Both reach 2 at 1 s. Verify times, named outputs and states in Rust, Python and a real C host. These integral readings test solver trial times, including the RK4 midpoint which is absent from the accepted 0.5 s grid.
- [x] In the same fixture, pause at 0.5 s and edit the phase to π/2. The live output changes from 2 to -1, with the recorded output still 2 and the retained integral unchanged. The next accepted integral at 1 s is 0.5 for Euler and 3 for RK4. Restart gives output 5 and integral 0. Check an immediate frequency edit against absolute time and a scoped edit to one of two reused instances. A negative frequency edit and an otherwise finite edit producing a non-finite output must leave parameters, live values and trace intact.
- [x] With amplitude and offset `H = 1.5 * 2^1023`, frequency 1 Hz and phase `-π/2`, drive the same Integrator from zero. From startup a 1 s step has finite endpoints and fails in RK4 at its midpoint, where the source would be `2H`. Euler accepts that step. In a fresh run a 0.5 s request fails for both solvers at the final timestamp. Check qualified diagnostics in Rust and the corresponding failure status in a real C host. After each failure verify that time and state remain at startup, and that a 0.125 s retry succeeds and matches a fresh run. At that boundary a paused phase edit to `π/4` would also overflow. Check cycle overflow independently with nonzero amplitude, `frequency = 2^1023 Hz` and `t = 2 s`.
- [x] In Chrome at desktop and narrow widths, find Sine in the Block library, place it with pointer and keyboard, configure its parameters and wire it to an Integrator and Scope. Compare readings from a run and a paused edit against Python and inspect the retained accepted trace. Save and reopen the diagram through the editor and public Python with its definition, overrides and layout intact. Run the locked Rust, native C, Python and editor suites. Document [editor authoring](../docs/graphical-editor.md#build-and-save-a-diagram), [Python authoring](../docs/python-client.md#author-a-model), [paused edits](../docs/http-api.md#read-and-control-a-run) and the use of model time.

## Verification

- Named and compiled Rust agreed on negative times, whole turns, large phase and zero amplitude or frequency. Independent Rust and native probes covered more than 600 times. After 10,001 uneven steps, the accepted source value matched a direct read at the final time bit for bit.
- Rust, Python and the C host matched the quarter-period values and both solver Integrator references. Paused edits applied at the current model time to the qualified instance. The retained trace, phase-edit continuation and restart matched the fixtures.
- The 1 s step passed Euler and failed at the RK4 midpoint for the overflow fixture. Both solvers rejected the 0.5 s endpoint and matched a fresh run after the 0.125 s retry. Non-finite cycle products and rejected edits preserved the prior accepted boundary.
- Chrome desktop and 390 CSS px checks covered placement, wiring, units, plotting and paused edits. The inspector kept both finite maximum offset values readable. Browser Save/Open and Python preserved the authored waveform, overrides and layout.
- The locked build, formatting and links passed, along with 137 Rust tests including 15 native C host tests and two doctests, 36 Python client tests, 35 editor and Scope tests, and three benchmark validation tests.
