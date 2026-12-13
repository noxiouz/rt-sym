# 0056 · Export a standalone WebAssembly model

**Status** Open

**Dependencies** [0013](0013-standalone-export.md), [0018](0018-compiled-numeric-slots.md), [0019](0019-fixed-step-rk4.md), and [0034](0034-mux-demux-vector-wires.md).

## Description

The native exporter embeds a resolved diagram in an operating-system-specific library. A browser or headless JavaScript host needs a portable artifact. [Standalone execution](../docs/design.md#standalone-execution)

## Goal

Export a small `.wasm` and JavaScript host module that run without rt-sym, the simulation server or the source model.

## Proposed approach

Add an explicit WebAssembly target to `rt-sym-export` and keep the native default. Compile the existing generated evaluator and shared solver/runtime code for `wasm32-unknown-unknown`. A second JavaScript evaluator would duplicate time rounding, block behavior and trial acceptance. Use the same checked model and embedded defaults, slots and names. The bundle needs no WASI or external runtime imports. Reuse staged publication and report a missing compiler or target library before publishing a bundle.

Provide a versioned ES module that accepts Wasm bytes, checks the interface version and keeps linear memory and raw handles private. Expose creation with Euler or RK4, independent handles, explicit release, one variable-interval step, current time and enumeration and reads of outputs and states by exact path segments and member. Include aliases and scalar lane members. Preserve native interval validation, including Transport Delay limits. A rejected step leaves time, accepted state, outputs and sampled history intact. The host can retry with a valid interval.

## Acceptance criteria

- [ ] Move a bundle and run it in Node.js and Chrome with only the artifacts and a sample host. Verify version, imports, file sizes, independent handles, exact qualified names and release. A missing target gives an actionable error and a retryable destination. Native export and its existing hosts still work.
- [ ] Compare native C, Node.js and Chrome for Euler and RK4. Check motor states and aliases at indices 0, 384, 1536 and 3072. Compare vector lanes by qualified key and numeric lane index in the member name. Enumeration order may differ. Match times exactly and values within `1e-12` absolute. Use unequal steps and check rollback and retry after trial and endpoint failure. [Native host contract](../docs/standalone-export.md#c-abi-version-1)
