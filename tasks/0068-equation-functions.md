# 0068 · Add scalar functions to equation blocks

**Status** Open

**Dependencies** [0004](0004-equation-blocks.md), [0018](0018-compiled-numeric-slots.md), [0020](0020-browser-equation-blocks.md), and [0056](0056-webassembly-export.md).

## Description

Real-valued curves, limits and physical models need operations beyond the equation editor's four arithmetic operators.

## Goal

Use `sin`, `sqrt`, `abs`, `min`, `max`, `exp` and `pow` in reusable equation blocks from the browser and Python, with the same meaning in Rust and standalone exports.

## Proposed approach

Extend the existing parser and postfix instructions with a closed table of fixed-arity calls. `min`, `max` and `pow` take two arguments. The others take one. Commas separate full expressions, and calls count toward the existing nesting bound. Resolve function names only in call syntax so a bare input named `sin` still works. Read dependencies from every argument before lowering to numeric slots. A general expression runtime would add execution and export paths for a small set of operations. [Equation block source](../docs/design.md#equation-block-source)

Use one small finite-real numeric helper for the named and slot evaluators and generated Rust used for C and Wasm. Sine takes radians. Reject negative `sqrt` inputs, negative bases with nonintegral exponents, zero bases with negative exponents, and nonfinite results. Define `pow(0,0) = 1`. Ordinary finite rounding and underflow to zero are allowed. Preserve ordinary arithmetic order and error context. Diagnostics identify the function and source position for syntax errors and the qualified block, target and function for evaluation errors.

The existing equation validation endpoint remains authoritative for browser edits. Update its authoring help and the Python source example. The source remains an ordinary equation declaration. Older execution engines reject the new syntax during compilation, and existing sources still use the same format and behavior. [Standalone execution](../docs/design.md#standalone-execution)

## Acceptance criteria

- [ ] Use a shared equation with `x' = sqrt(4)` and `y = sin(0) + abs(-2) + min(3,1) + max(-4,0) + exp(0) + pow(-2,3) + x`. From `x=0`, `y` is −4 at startup and −3 at 0.5 s. Match named Rust, all server solvers, C and Wasm with corresponding widths, and check `sin` at `pi/2` against 1 and `exp` at 1 against `2.718281828459045` within 1e-12.
- [ ] Check exact arity, unknown calls, bad commas, excessive nesting and a bare name matching a function. A wired self-loop through `max(0,u)` is rejected. An output that only reads state remains available before inputs.
- [ ] Apply and reopen a browser-authored definition after a Python Save/Open round trip. Reject a paused edit that would evaluate `sqrt(-1)` or `exp(1000)`, and a step with a bad trial expression. The prior setting, accepted sample and state survive rejection. Retry successfully.
