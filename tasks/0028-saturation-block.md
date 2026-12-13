# 0028 · Add the Saturation block

**Status** Done

**Dependencies** [0003](0003-starter-blocks.md), [0007](0007-run-lifecycle.md), [0009](0009-python-client.md), [0012](0012-graphical-editor.md), [0013](0013-standalone-export.md), [0018](0018-compiled-numeric-slots.md), and [0019](0019-fixed-step-rk4.md).

## Description

Control diagrams need a way to impose lower and upper limits on a signal, such as an actuator command.

## Goal

Provide a scalar Saturation block in the usual authoring and execution paths. [Starter block declarations](../docs/design.md#starter-block-declarations)

## Proposed approach

Add the stateless version-1 built-in operation `saturation` with input `u`, output `y`, parameters `lower` and `upper`, and an empty `initial_state`. Saturation returns `lower` for `u < lower`, `upper` for `u > upper`, and `u` otherwise, including at each exact boundary. Choose finite starter defaults of −1 and 1. Equal limits are legal. The block requires the current `u` even with equal limits. An equation block would require expressing the ordered branches in the equation language. The new built-in fits the existing declaration, scheduling and export paths, and needs no additional language feature.

Apply existing declaration and finite-number validation. When resolving an executable instance, validate both the definition's default pair and the pair after applying all instance overrides. Validate the merged pair together so two overrides may move the interval outside the default interval. Reject an inverted pair with a diagnostic naming `lower`, `upper`, and the qualified instance when available. Keep structural draft loading and saving through the existing version-1 format. The browser inspector uses the ordinary numeric default and override fields. A draft can be incomplete while the user edits it. **Create run** reports executable validation errors and keeps the draft available to fix.

Use the same scalar clamp semantics in the named block evaluator, the compiled CPU plan, and the standalone export. Lower the input and two effective parameters to numeric slots. Resolve the current-input dependency through the existing output scheduler, including inside subsystems. A feedback path through an Integrator is valid, and an instantaneous cycle is diagnosed by the existing compiler. Evaluate Saturation at the solver's supplied trials and accepted endpoints. The block contributes neither continuous state nor sampled history. Reuse the existing standalone artifact and C ABI with the exported effective parameters.

Use the existing paused single-parameter edit. Check the proposed limit against the other effective slot before evaluating the candidate. An inverted pair fails without partially applying an edit. If downstream evaluation fails with an otherwise valid pair, restore the previous effective value through the existing transactional path. Successful edits refresh only the live observation at the paused boundary. Accepted samples, continuous state and sampled history keep the existing edit semantics. Restart uses the effective limits and starts a new trace generation. Each qualified instance owns its effective parameter slots.

Add **Saturation** to the top Block library with a clipped diagonal symbol and its ordinary text label. Reuse standard pointer and keyboard placement, wiring, draft and paused-runtime inspection, and Save/Open. Use `Diagram.add_builtin("limit", "saturation", inputs=["u"], parameters={"lower": -1, "upper": 1})` in Python. The generic builder, instance overrides, and model round trip carry the usual version-1 block data.

## Acceptance criteria

- [x] Resolve a named Saturation and verify below, at, between and above the two bounds, plus equal limits. Test missing or extra port, parameter or state declarations, non-finite input or limits, reversed defaults, and inverted effective limits from one or both overrides. A reversed default pair fails even if both overrides would repair it. Both overrides can legally move the interval from `[−1, 1]` to `[2, 3]`. Verify a disconnected input and an instantaneous self-loop are rejected even with equal limits, with qualified diagnostics. A stateful feedback path through an Integrator compiles.
- [x] In a version-1 graph use a Constant of 1 driving an Integrator initialized at −3 and wire the Integrator to Saturation with limits −1 and 1. Euler and RK4 with step 1 s yield Saturation values `[-1, -1, -1, 0, 1, 1, 1]` at accepted indices 0–6. Load and save this graph through public Python and check the exact qualified signal in selected accepted reads. Export the same graph, exercise both solvers from a real native C host, and compare accepted outputs, times and Integrator state. Also check solver trial behavior in the stateful feedback `x' = −saturation(x)` from `x(0) = 2` with limits −1 and 1 and step 0.5 s. At 1.5 s, Euler gives `x = 0.5` and RK4 gives `233/384` (approximately `0.6067708333333334`), within 1e-12.
- [x] Run a Constant of 4 through Saturation `[-1, 1]` with a downstream Differentiator and an equation `y = 1/u`. With step 0.5 s, pause after the first step. Edit `upper` to 3 then `lower` to 2. The live Saturation output is 3, the accepted output at 0.5 s is still 1, and the live Differentiator value there is 0. Attempt `upper = 1` and verify rejection against effective `lower = 2`. Set `lower = -1` and attempt `upper = 0`. This ordered pair fails downstream and restores `upper = 3`. Both failures preserve the time, accepted trace, live values from before each failed edit, and sampled history. At the next accepted step the Differentiator outputs 4. Restart starts a new generation with Saturation 3 and Differentiator 0. Check a second qualified instance sharing the definition retains its own overridden limits. Exercise the normal paused-edit path through Python or HTTP.
- [x] In Chrome, find the labeled Saturation starter and distinct symbol at desktop and narrow width. Place it from the top library with pointer and keyboard, wire and inspect `u` and `y`, then run the ramp and compare its clipped output in a wired Scope. Edit a limit in the draft and show a runtime limit edit on the selected qualified instance while paused. Save JSON, reopen it in the editor and round-trip through Python with the expected operation, declarations, instance overrides and layout. Show an inverted draft interval's actionable Create run error and correct it in the inspector. Run the locked Rust, standalone C, Python client and editor suites, and document usage in the [editor workflow](../docs/graphical-editor.md#build-and-save-a-diagram) and [Python client guide](../docs/python-client.md#author-a-model).

## Verification

Named and compiled Rust checks covered finite and equal bounds, exact boundaries, complete override pairs, required input, and cycle diagnostics. Independent review verified 300 boundary values. The ramp returned `[-1, -1, -1, 0, 1, 1, 1]` with Euler and RK4 through Python and the standalone C host. The native comparison also checked accepted times, Integrator state and the exposed alias. Feedback at 1.5 s matched the Euler value 0.5 and the RK4 value 233/384.

Python verified isolated edits on qualified instances with different limits. An inverted pair and a downstream division failure preserved the paused snapshot and accepted trace. Continuation reported Differentiator output 4, and Restart reported Saturation 3 and Differentiator 0 in the new generation.

Chrome verified the labeled starter and symbol, mouse and keyboard placement, wiring, nested draft diagnostics, runtime editing and the wired Scope. The 390 px library kept the starter accessible. The saved diagram reopened in Chrome and round-tripped through Python with the same declaration, overrides and layout.

The locked build and formatting check passed, along with 79 Rust tests including doctests and native C host checks, 20 Python client tests, 24 JavaScript tests, and 3 benchmark validation tests.
