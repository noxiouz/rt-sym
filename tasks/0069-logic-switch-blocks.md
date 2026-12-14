# 0069 · Add logic, comparison and Switch blocks

**Status** Done

**Dependencies** [0003](0003-starter-blocks.md), [0051](0051-python-block-library.md), [0056](0056-webassembly-export.md), and [0061](0061-disable-block.md).

## Description

Control diagrams need to combine conditions and route an analog signal using the resulting decision. Sign conventions or threshold tricks in a Gain make these connections hard to read.

## Goal

Place AND, OR, NOT, Comparison and Switch from the shared block library and connect them to ordinary scalar signals.

## Proposed approach

Use scalar values `0` and `1` for false and true. This keeps existing scalar ports, qualified measurements, panel lamps, Scope, and standalone ABI. Boolean inputs admit exactly those values, including signed zero. Other finite values produce a qualified error. Comparing a continuous signal explicitly makes the intended threshold visible. Adding a Boolean wire type would require shape and client changes without improving this use case. [Starter block declarations](../docs/design.md#starter-block-declarations)

Use `logic_and(a,b)`, `logic_or(a,b)`, `logic_not(u)`, `comparison(a,b)` and `switch(control,off,on)` as the operation and starter IDs with named scalar ports. Each has output `y` and no state. Give each a clear label and symbol in the shared **Logic** catalog section. Switch emits the selected data input directly. AND, OR and NOT use the usual truth tables and validate every Boolean operand, including the second input when the first determines the result.

Comparison uses exact numerical comparisons. Its `relation` parameter takes codes 0 through 5 in order `<`, `<=`, `==`, `!=`, `>=` and `>`, with starter default 4. Use labeled draft selectors for the default and instance override, including clearing an override. Python can use `add_starter` with `parameters={"relation": ...}`. Validate the default and resolved value after overrides and parameter bindings. Resolve the relation when compiling and mark active recipients compile-fixed for all owner write paths. Show the confirmed relation read-only during a run.

All enabled inputs are required and use the ordinary instantaneous dependency graph. Both Switch arms remain evaluated graph signals. Conditional scheduling or hiding errors in an upstream block would alter feedback validation. Reuse the same scalar operations in named Rust, numeric slots and generated C and Wasm, with qualified CPU errors and the existing standalone status. Use the existing model format. Pre-feature executors reject these operations when compiling a placed block. Disabled zero mode validates declarations and wire shapes while bypassing logic evaluation. The usual scalar bypass is available for unary NOT and rejects the multi-input blocks. Trials, freeze and failed steps keep their existing semantics. [Feedback semantics](../docs/design.md#feedback-semantics)

## Acceptance criteria

- [x] Exhaust the Boolean truth tables and check all six relations at `a<b`, `a=b` and `a>b`, including signed zero and adjacent binary64 inputs. Check invalid Boolean input `0.5`, invalid default and effective comparison modes, and width-one vector wiring errors with qualified diagnostics. Check active leaf, project variable and exposed owner writes against the compile-fixed rule. Both Switch arms retain dependencies and an instantaneous loop through either arm is rejected. Disabled zero yields 0 without evaluating a dormant Boolean input, and the generic bypass forwards the input through a unary NOT.
- [x] In Chrome wire `Step → Comparison → Switch` and show the result in Scope. With comparator `>=`, threshold 1, a Step from 0 to 1 at 0.5 s, and data arms −3 and 7, inspect `−3,−3,7,7` at 0, 0.25, 0.5 and 0.75 s. Save, edit the relation, Undo and reopen through Python. Verify matching accepted outputs in Euler, RK4, adaptive Rust with all widths set to 0.25 s, native C and Wasm. Existing starter files and traces remain compatible.
- [x] Change a Switch's Boolean control from 0 to 0.5 via a Step at 0.25 s. The first 0.25 s Euler or RK4 step fails and leaves the time-zero reading and state intact. A standalone or core retry of 0.125 s succeeds on the same instance. Pass the same numerical error status without publishing a sample on failure.

## Verification

Independent checks passed 72 Boolean and comparison cases, including signed zero and adjacent binary64 inputs. Invalid settings and shapes produced qualified errors. Compiler checks covered both Switch arms, dormant zero and unary bypass. Direct, project and exposed writes respected the compile-fixed relation and preserved the prior observation on rejection.

Chrome at 320 and 1280 px exercised starter placement, labeled choices, Undo and a Python round trip. Scope read `(-3,-3,7,7)` at the specified times. Across the numerical fixtures, 784 readings matched exactly across Rust, native C and Wasm. Invalid Switch control left the previous boundary intact and the same core and standalone handles accepted a 0.125 s retry. The previous server and exporter rejected the new placed operations.

Passed 211 Rust checks including real C and Wasm, 122 JavaScript checks, 58 Python checks, three benchmark validation tests and nine matched CPU/Metal comparisons.
