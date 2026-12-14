# 0069 · Add logic, comparison and Switch blocks

**Status** Open

**Dependencies** [0003](0003-starter-blocks.md), [0051](0051-python-block-library.md), [0056](0056-webassembly-export.md), and [0061](0061-disable-block.md).

## Description

Control diagrams need to combine conditions and route an analog signal using the resulting decision. Sign conventions or threshold tricks in a Gain make these connections hard to read.

## Goal

Place AND, OR, NOT, Comparison and Switch from the shared block library and connect them to ordinary scalar signals.

## Proposed approach

Use scalar values `0` and `1` for false and true. This keeps existing scalar ports, qualified measurements, panel lamps, Scope, and standalone ABI. Boolean inputs admit exactly those values, including signed zero. Other finite values produce a qualified error. Comparing a continuous signal explicitly makes the intended threshold visible. Adding a Boolean wire type would require shape and client changes without improving this use case. [Starter block declarations](../docs/design.md#starter-block-declarations)

Comparison reads two finite inputs and emits `0` or `1` for the chosen `<`, `<=`, `==`, `!=`, `>=` or `>` relation, using numerical equality without an implicit tolerance. Show the selected relation in the editor and make it a draft-only named choice backed by a documented validated declaration shared with Python. Switch chooses `off` or `on` using a Boolean `control` input and emits the selected finite value without blending. AND, OR and NOT implement the usual truth tables. Give each block a clear library label, symbol and port names.

Both comparison operands and both Switch data arms are required and use the ordinary instantaneous dependency graph. The other arm remains an evaluated graph signal. Conditional scheduling or hiding failures in an upstream branch would alter feedback validation. These are new operations in an ordinary model declaration. Pre-feature executors reject unknown operations explicitly. Trials, freeze, disabled zero mode and failed steps use existing semantics. [Feedback semantics](../docs/design.md#feedback-semantics)

## Acceptance criteria

- [ ] Exhaust the Boolean truth tables and check all six relations at `a<b`, `a=b` and `a>b`, including signed zero and adjacent binary64 inputs. Check invalid Boolean input `0.5`, invalid comparison mode and width-one vector wiring errors with qualified diagnostics. Both Switch arms retain dependencies and an instantaneous loop through either arm is rejected.
- [ ] In Chrome wire `Step → Comparison → Switch` and show the result in Scope. With comparator `>=`, threshold 1, a Step from 0 to 1 at 0.5 s, and data arms −3 and 7, inspect `−3,−3,7,7` at 0, 0.25, 0.5 and 0.75 s. Save, edit the relation, Undo and reopen through Python. Verify matching accepted outputs in Euler, RK4, adaptive Rust with all widths set to 0.25 s, native C and Wasm. Existing starter files and traces remain compatible.
