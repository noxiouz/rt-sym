# 0068 · Add scalar functions to equation blocks

**Status** Done

**Dependencies** [0004](0004-equation-blocks.md), [0018](0018-compiled-numeric-slots.md), [0020](0020-browser-equation-blocks.md), and [0056](0056-webassembly-export.md).

## Description

Real-valued curves, limits and physical models need operations beyond the equation editor's four arithmetic operators.

## Goal

Use `sin`, `sqrt`, `abs`, `min`, `max`, `exp` and `pow` in reusable equation blocks from the browser and Python, with the same meaning in Rust and standalone exports.

## Proposed approach

Extend the existing parser and postfix instructions with a closed table of fixed-arity calls. `min`, `max` and `pow` take two arguments. `sin`, `sqrt`, `abs` and `exp` take one. Commas separate full expressions, evaluated in argument order. Calls count toward the existing nesting bound. Resolve function names only in call syntax so a bare input named `sin` still works. Read dependencies from every argument before lowering to numeric slots. Account for each call's arity in the compiled stack size and reuse that stack at runtime. A general expression runtime would add execution and export paths for a small set of operations. [Equation block source](../docs/design.md#equation-block-source)

Use one small finite-real numeric helper for the named and slot evaluators and generated Rust used for C and Wasm. Sine takes radians. Reject negative `sqrt` inputs, negative bases with nonintegral exponents, either signed zero as a base with a negative exponent, and nonfinite results. Either signed zero to exponent zero gives 1. `sqrt(-0)` and `sin(-0)` keep the sign and `abs(-0)` returns positive zero. Between opposite signed zeros, `min` returns negative zero and `max` returns positive zero in either argument order. Ordinary finite rounding and underflow to zero are allowed. Preserve ordinary arithmetic order and error context. Diagnostics identify the function and source position for syntax errors and the block target and function for evaluation errors, with the exact placement path available in compiled diagrams. Keep the standalone numerical failure status and ABI.

The existing equation validation endpoint remains authoritative for browser edits. Update its authoring help and the Python source example. The source remains an ordinary equation declaration. Older execution engines reject the new syntax during compilation, and existing sources still use the same format and behavior. [Standalone execution](../docs/design.md#standalone-execution)

## Acceptance criteria

- [x] Use a shared equation with `x' = sqrt(4)` and `y = sin(0) + abs(-2) + min(3,1) + max(-4,0) + exp(0) + pow(-2,3) + x`. From `x=0`, `y` is −4 at startup and −3 at 0.5 s. Match named Rust, all server solvers, C and Wasm with corresponding widths, and check `sin` at `pi/2` against 1 and `exp` at 1 against `2.718281828459045` within 1e-12.
- [x] Check arity, nested calls, argument order, unknown calls, bad commas, excessive nesting and a bare name matching a function. A wired self-loop through `max(0,u)` is rejected. An output that only reads state remains available before inputs. Check signed zeros, `pow(-2,0.5)` and `pow(-0,-1)` errors, `pow(2,1024)` overflow and `exp(-1000)` underflow.
- [x] Apply and reopen a browser-authored definition after a Python Save/Open round trip. Reject a paused edit that would evaluate `sqrt(-1)` or `exp(1000)` and preserve the prior setting and trace. With `x'=1`, `z'=sqrt(0.25-x)`, `y=sqrt(0.25-x)` and both states initially zero, RK4 width 1 s fails at a midpoint and Euler width 1 s fails at the endpoint. Both keep their time-zero observation and state. Retry with 0.25 s and verify `x=0.25`, `y=0`, and `z=0.125` for Euler or `(0.5+sqrt(2))/24` for RK4 within 1e-12. Check standalone rollback and retry against the same fixed fixture.

## Verification

Checked 504 expressions against independent arithmetic. Native C and Wasm matched across 1,254 fixed-step readings within 2.1e-16 scaled error. Fourteen signed-zero cases matched across seven evaluator and solver combinations. Euler endpoint and RK4 trial failures preserved state and trace. The shorter retry matched the specified values in Rust, C and Wasm. Paused domain and overflow errors preserved settings in all three server solvers.

Chrome at 320 and 1280 px authored a shared version-1 equation, displayed source diagnostics, and reopened its Python round trip. Both placements read −4 at startup and −3 at 0.5 s. Ordinary DC motor traces matched the 0067 release across all solvers. Passed 202 Rust checks including C and Wasm, 122 JavaScript checks, 58 Python checks, three benchmark validation tests and nine matched CPU/Metal comparisons.
