# 0038 · Trim built-in storage and clean up a trace test

**Status** Done

**Dependencies** [0017](0017-select-trace-signals.md), [0018](0018-compiled-numeric-slots.md), and [0032](0032-transfer-function-block.md).

## Description

At `bec51de`, all-targets Clippy reports a size difference between the two `Executable` variants and a needless `vec!` for the fixed selection in the HTTP trace test. The transfer-function realization occupies inline space inside every built-in, including blocks that never use it.

## Goal

Resolve both warnings and reduce the common built-in footprint while preserving the existing numeric plans and selected trace checks.

## Proposed approach

Store the optional transfer realization in `Option<Box<TransferFunction>>`. Allocate the box once for the chosen realization after resolving and validating defaults and overrides. Keep the borrowed transfer accessor and the compiled slot operations. Boxing the entire `Executable::BuiltIn` variant would allocate for every built-in during diagram compilation. A wider change to separate all operation-specific state would affect unrelated blocks. Moving only the transfer payload addresses the stored size and leaves common built-ins inline.

Use an array for the five-member selected trace fixture. Pass its slices into the same requests and preserve the order, duplicate member, empty selection, authorization and response assertions.

## Acceptance criteria

- [x] `cargo clippy --locked --offline --all-targets -- -D warnings` passes. Record the relevant `size_of` values on the same host and toolchain before and after. For the baseline Clippy reported variant payloads of 264 and 56 bytes on Apple Silicon. Confirm reduced common built-in storage and that the new allocation is limited to resolving a transfer-function instance.
- [x] Run the locked build, formatting check, Rust suite including the native C host tests, Python client suite, JavaScript tests and benchmark validation tests. Confirm transfer defaults, overrides and native behavior and the unchanged full-versus-selected HTTP assertions.
- [x] Compare the locked release candidate against `bec51de` on the existing [256-axis comparison](../docs/large-model-performance.md#compiled-numeric-slots-over-tcp). Require byte-identical ordered full traces and the same selected values, including 1,001 accepted timestamps, 2,050,048 full and 9,009 projected values, and the existing accuracy tolerances. The driver writes the comparison before applying its historical speedup gates. Evaluate those gates separately against the original selected-trace baseline `0e38de5`.

## Verification

- On Apple Silicon with rustc 1.99.1, `BuiltIn` and `Executable` decreased from 264 to 192 bytes, and `Leaf` decreased from 336 to 264 bytes. `EquationInstance` stayed at 56 bytes. In 46 probes across all 17 operations, only successful Transfer Function resolution added an allocation, one 80-byte box.
- Strict all-targets Clippy, locked build and formatting passed. The suites passed 145 Rust tests including 18 native C host tests, 39 Python tests, 38 JavaScript tests and three benchmark validation tests. Release Chrome matched the motor example at all 3,073 accepted samples.
- Four locked release pairs against `bec51de` matched 1,001 timestamps, 2,050,048 full records byte for byte, and all 9,009 selected values per run. The full SHA-256 was `bcd91c65ede7fb745d8abcfd4199c039bb83ac858563db9a085b94ee28cdd164` in all runs. The adjacent comparison wrote its results and then exited on the historical batch speedup gate.
- The separate comparison against the historical baseline `0e38de5` passed the accuracy and timing gates. Warm median batch time was 0.64962 s on that baseline and 0.13274 s on the candidate. Warm median total time to the selected trace was 0.67262 s and 0.14822 s, respectively.
