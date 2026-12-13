# 0056 · Export a standalone WebAssembly model

**Status** Done

**Dependencies** [0013](0013-standalone-export.md), [0018](0018-compiled-numeric-slots.md), [0019](0019-fixed-step-rk4.md), and [0034](0034-mux-demux-vector-wires.md).

## Description

The native exporter embeds a resolved diagram in an operating-system-specific library. A browser or headless JavaScript host needs a portable artifact. [Standalone execution](../docs/design.md#standalone-execution)

## Goal

Export a small `.wasm` and JavaScript host module that run without rt-sym, the simulation server or the source model.

## Proposed approach

Add `--target wasm` to `rt-sym-export` and keep native as the default. Invoke `rustc` for `wasm32-unknown-unknown` on the same generated evaluator, solver and runtime. A JavaScript evaluator would duplicate time rounding, block behavior and trial acceptance. Embed the resolved model, defaults, slots and names. Publish the `.wasm` and `.mjs` together from a staging directory. Report missing compiler or target support without leaving a partial bundle. [Rust target requirements](https://doc.rust-lang.org/rustc/platform-support/wasm32-unknown-unknown.html)

Use a small versioned ES module that accepts bytes, verifies the Wasm interface and rejects external imports. Keep memory and raw handles private. Enumerate the compiled UTF-8 names and look up exact path segments and members in JavaScript. Expose independent Euler or RK4 instances with explicit release, one variable-interval step, accepted time and scalar state and output reads, including aliases and lanes. Preserve native interval validation, including Transport Delay limits, and rollback on rejected trials and endpoints. A host can retry with a valid interval.

## Acceptance criteria

- [x] Move a bundle and run it in Node.js and Chrome with only the artifacts and a sample host. Verify version, zero imports, file sizes, independent handles, exact qualified names and release. An invalid model or missing compiler or target leaves no partial bundle and the destination can be retried. Native export and its existing hosts still work.
- [x] Compare native C, Node.js and Chrome for Euler and RK4. Check motor states and aliases at indices 0, 384, 1536 and 3072. Compare vector lanes by qualified key and numeric lane index in the member name. Enumeration order may differ. Match times exactly and values within `1e-12` absolute. Use unequal steps and check rollback and retry after trial and endpoint failure. [Native host contract](../docs/standalone-export.md#c-abi-version-1)

## Verification

- Moved bundles ran in Node.js and Chrome with zero imports. The release motor bundle measured 53,709 bytes for Wasm and 7,009 bytes for the ES module. Tests verified ABI and byte-view handling, independent handles, release, and export failure cleanup and retry. [WebAssembly host workflow](../docs/wasm-export.md#run-the-moved-motor-example)
- Node.js and Chrome each matched 1,052 named native C readings within `1e-12` and matched 74 times and statuses exactly. The fixtures covered both solvers, vector lanes, unequal intervals and retries after rejected trials and endpoints. The 256-axis bundle also matched the server across 33,792 readings.
- Locked build, formatting, strict Clippy, 150 Rust tests and the separate 20-test standalone run with opt-in Wasm coverage passed. The 90 JavaScript, 49 Python and three benchmark validation tests passed, along with the 256-axis release and nine CPU/Metal comparisons.
