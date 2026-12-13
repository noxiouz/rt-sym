# 0029 · Add the Dead Zone block

**Status** Done

**Dependencies** [0003](0003-starter-blocks.md), [0013](0013-standalone-export.md), [0016](0016-oscilloscope.md), [0018](0018-compiled-numeric-slots.md), [0019](0019-fixed-step-rk4.md), and [0028](0028-saturation-block.md).

## Description

A controller may need to ignore inputs in a band and respond continuously to excursions beyond it.

## Goal

Provide a scalar Dead Zone block in the editor, Rust, Python, and standalone export. [Starter block declarations](../docs/design.md#starter-block-declarations)

## Proposed approach

Add the stateless version-1 operation `dead_zone` with input `u`, output `y`, parameters `lower` and `upper`, and no `initial_state` members. For `u < lower`, return `u - lower`. For `u > upper`, return `u - upper`. Return positive zero throughout `[lower, upper]`, including both exact boundaries. Permit asymmetric limits and intervals entirely to one side of zero. Equal limits `c` give `u - c` on either side and zero at the boundary. Use −1 and 1 as the editor starter defaults.

Reuse Saturation's finite declarations, validation of the default and merged effective pairs, and paused-edit rule that checks two effective slots. Use an ordered-limit diagnostic with the operation and qualified instance or output where available. The default pair must be valid even when overrides would repair it. Keep the existing structural draft and inspector workflow. Inverted pairs can be corrected in the draft after an executable validation error. Use the existing single-member runtime edit and require a valid effective pair at each edit.

Lower Dead Zone to an operation with numeric slots for input and both limits. Share the interval validation and paused-edit rule with Saturation and keep their output rules explicit. The identity `u - clamp(u, lower, upper)` uses the same ordered-bound semantics and at most one subtraction, so it can keep the named evaluator, compiled plan and generated Rust in agreement without another evaluator framework. Check the result for finiteness through the existing output error path. Finite inputs and limits can still produce a non-finite difference on an outer branch. Reject creation, a paused edit, restart or a step if its evaluation fails. Preserve the previously accepted state, time, trace and sampled history, or the pre-edit effective slot and live snapshot, through the existing transaction. Native stepping returns the existing numerical error and keeps the last accepted endpoint.

Use direct feedthrough from `u` to `y` in the existing output scheduler, including when the input currently falls inside the zone or the limits are equal. Use the solver's trial inputs at their trial times and the accepted input at the endpoint. The block has no sampled history. Keep native ABI and model version. Reuse the Saturation ramp fixtures and C host where their topology and signal names fit, with Dead Zone-specific reference values and an overflow case.

Add an accessible **Dead Zone** button to the top Block library with a symbol showing a flat middle and sloped outer segments. Reuse normal placement, wiring, inspection, Save/Open and Scope. Python uses `Diagram.add_builtin("zone", "dead_zone", inputs=["u"], parameters={"lower": -2, "upper": 1})` with normal instance overrides.

## Acceptance criteria

- [x] For limits `[−2, 1]` and inputs `−3, −2, −1, 0, 1, 2, 3`, verify `[-1, 0, 0, 0, 0, 1, 2]` through named evaluation and the compiled graph. Check positive zero at each exact boundary and for signed zero inside the zone, a legal equal nonzero pair, and a legal interval entirely to one side of zero. Exercise missing or malformed declarations, non-finite limits and input, an inverted default even if overridden, and an inverted merged pair. An unconnected input and a direct self-loop give qualified diagnostics. A connection through an Integrator permits stateful feedback.
- [x] Reuse or adapt the version-1 ramp model from Saturation. With an input ramp from −3 at rate 1 and step 1 s, run Euler and RK4 and match all seven Dead Zone samples, times and Integrator states across the Rust evaluator, Python selected reads and a standalone C host. Verify the exact qualified leaf signal and its exposed alias. For a separate check add a zero-initialized Integrator driven by Dead Zone and advance from time zero by one 6 s step. The RK4 trial rates for that Integrator are `−1, 0, 0, 2`, yielding state `1`. Euler gives `−6`. The accepted ramp state is `3` and the Dead Zone output is `2` with each solver.
- [x] In a paused run with input `H = 2^1023` and initial bounds `[−H, H]`, verify Dead Zone initially outputs zero. Set `upper = H/2` legally and verify live output `H/2` while the prior accepted row stays zero. Try `lower = H` and verify the inverted effective pair rejects. Try `upper = −H` with effective `lower = −H`. That ordered pair overflows the subtraction. The qualified error and complete rollback preserve the prior accepted row and live output. With a downstream Differentiator and an Euler step of 0.5 s, the next accepted derivative is `H`. Restart reports Dead Zone output `H/2` and Differentiator zero. Also use a Step from 0 to `H` at 0.5 s through a Dead Zone with both limits `−H`. The 0.5 s advance fails with the original accepted time, state and output intact. Use the Rust stepper or standalone C host to retry with 0.25 s and observe output `H`. Check the standalone C numerical error and its preserved endpoint.
- [x] In Chrome at desktop and narrow width, place Dead Zone from its library button by pointer and keyboard, identify its distinct labeled symbol, adjust asymmetric limits and wire input and output to Scope. Run the ramp, compare the seven accepted readings with Python, and inspect and edit an instance limit while paused. Save and reopen the model, and verify the version-1 declarations, overrides and layout through a Python round trip. Run the locked Rust, standalone C, Python client and editor suites. Add examples to the [editor workflow](../docs/graphical-editor.md#build-and-save-a-diagram) and [Python client guide](../docs/python-client.md#author-a-model).

## Verification

Named and compiled checks covered asymmetric limits, equal nonzero limits, signed zero, complete overrides, and qualified dependency errors. Independent review checked 396 public boundary cases. Python and the standalone C host reproduced `[-1, 0, 0, 0, 0, 1, 2]` and the exposed alias with Euler and RK4. The 6 s trial check produced accumulator states −6 and 1, respectively.

An inverted edit and an overflowing subtraction preserved the live snapshot and accepted samples. Euler continuation returned a Differentiator output of `H`. The same fixture with RK4 rejected the midpoint because `(H/2)/0.25 = 2H` overflows, and kept the prior accepted sample. Startup, restart and step overflow checks covered qualified errors. Rust and native C both kept the accepted boundary after a failed 0.5 s step and advanced successfully with a 0.25 s retry.

Chrome verified mouse and keyboard placement, the distinct symbol at 390 px, asymmetric editing, an actionable inverted-pair error, a paused instance edit, and seven Scope samples. The saved diagram reopened in the browser and round-tripped through Python with the same declaration, limits and layout.

The locked build and formatting check passed, along with 85 Rust tests including doctests and eight native C host checks, 23 Python client tests, 24 JavaScript tests, and 3 benchmark validation tests.
