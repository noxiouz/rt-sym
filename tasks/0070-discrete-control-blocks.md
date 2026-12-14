# 0070 · Add hysteresis relays, latches and timers

**Status** Done

**Dependencies** [0031](0031-unit-delay-block.md), [0051](0051-python-block-library.md), [0056](0056-webassembly-export.md), [0060](0060-freeze-run-block.md), [0066](0066-adaptive-integration.md), and [0069](0069-logic-switch-blocks.md).

## Description

A controller must retain demand between two thresholds, remember a command, or wait before starting backup equipment.

## Goal

Provide three reusable blocks with transparent accepted-boundary behavior in the editor, Python and local standalone hosts.

## Proposed approach

Add three starters to the shared **Logic** catalog. Each has scalar output `y`, empty declared continuous state and private per-occurrence memory. Ports and parameter names match between Python, the editor and the compiler. [Running an experiment](../docs/design.md#running-an-experiment)

- **Hysteresis relay**, `hysteresis_relay(u)`, defaults `lower=0`, `upper=1`, `initial=0`. Turn on at or above `upper`, off at or below `lower`, and retain the prior value inside. Require finite bounds with `lower < upper` and Boolean `initial`.
- **Set/reset latch**, `sr_latch(set,reset)`, default `initial=0`. Read both Boolean inputs. Reset wins, then set, otherwise retain. Require Boolean `initial`.
- **On-delay timer**, `on_delay_timer(u)`, default `duration=1` s. Start off and arm on a sampled true input. The finite positive duration selects a strictly later representable local deadline. Emit one when sampled true at or beyond that deadline, then hold while true. False cancels or resets, including at the deadline.

Validate defaults and effective parameters under the existing binding rules. The parameters are draft-only, with the existing compile-fixed blocker for active recipients through leaf, exposed and project owners. Boolean inputs and outputs use `0` or `1` as in 0069. Zero-disabled blocks keep the normal structural checks and no active capture.

Extend the sampled transaction without treating the new inputs as instantaneous output dependencies. Their drivers remain required. At startup and each later accepted boundary, preview the input fan-in of these controls at the candidate state and time, using their prior outputs. Startup uses configured initial outputs in this preview. Compute all transitions from that common view and evaluate the final graph with the staged outputs. A chain of new controls uses one boundary per hop. An unrelated output or derivative need only be evaluated for the final graph. Connecting inputs directly in output order would make results depend on graph ordering or disallow valid sampled feedback. [Unit Delay semantics](../docs/design.md#unit-delay)

Both passes use the same prior histories. Unit Delay uses its ordinary next-output preview at the endpoint. Only the final graph records inputs for Unit Delay, Differentiator and Transport Delay. Commit all sampled memory only after the whole candidate succeeds. Rates in every solver stage hold the last accepted control outputs. A future public preview does not commit. A same-time read or repeated accept leaves memory intact, and an earlier timestamp requires restart. Keep the existing fast path for plans without active controls. Reuse transition code in generated Rust for C and Wasm and leave ABI and model version unchanged. Older executors reject the new placed operations.

Freeze retains memory and the timer's local clock. Thaw and ordinary live edits refresh outputs without sampling control inputs. A newly invalid sampled Boolean is reported on the next acceptance attempt. Restart reconstructs memory and timer deadlines from the initial values and current inputs. Locating deadlines and settling chains at one time belong to [0071](0071-localize-threshold-events.md).

## Acceptance criteria

- [x] With relay thresholds 0 and 1, initial 0 and inputs `(0.5,1,0.5,0,0.5,2)`, record `(0,1,1,0,0,1)`. Check independent shared occurrences, startup, latch hold and reset priority, and a latch reset by its own output. With an initially high input, a relay starting from 0 drives a Unit Delay initialized to 0, which drives a set latch. Record `(relay, delay, latch) = (1,0,0)` at startup and `(1,1,1)` at the next boundary. Also check a direct latch chain under reordered instance names.
- [x] With quarter-second steps, timer duration 0.5 s and input true on `[0.25,1)` s, record `(0,0,0,1,0)` through 1 s. A zero integrator driven by the timer reaches 0.25 at 1 s for Euler and RK4. With input true from startup, freeze at global 0.25 s and thaw at 0.75 s. The timer turns on at global 1 s, when its local clock reaches 0.5 s. Check deadline cancellation, an unrepresentable deadline and Restart.
- [x] Set a latch at 0.25 s with its output driving `1/(1-u)`. The final graph fails while trial rates read the old latch. Verify no memory, state or sample advances, and retry at 0.125 s on the same core, C and Wasm instance. Check mixed histories and rejected adaptive attempts, live-only invalid Boolean edits, and same-time accept.
- [x] Author and wire all three in Chrome and Python. Check malformed ports and parameters, missing drivers and compile-fixed owner writes. Compare accepted traces in Rust, C and Wasm at the same fixed widths.

## Verification

Chrome at 320 and 1280 px authored, wired and reopened all three controls after a Python round trip. Scope showed the timer high at 0.75 s and its integrator at 0.25 at 1 s. Checks covered reset priority, one-boundary chain propagation, mixed sample histories, freeze and thaw, deadline cancellation and compile-fixed owners.

A 15-controller feedback ring matched 6,948 fixed-step readings across Rust, native C and Wasm. Rejected endpoints preserved prior samples and allowed a shorter retry on the same host. With 128 accepted steps and four rejected attempts in an adaptive run, only accepted steps advanced the controls. Fifteen legacy traces and ten allocation profiles matched `ee6689f`.

Passed 223 Rust checks including real C and Wasm, 122 JavaScript checks, 58 Python checks, three benchmark validation tests and nine matched CPU/Metal comparisons.
