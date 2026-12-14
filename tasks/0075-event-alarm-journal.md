# 0075 · Show an event and alarm journal

**Status** Done

**Dependencies** [0043](0043-find-diagram-instances.md), [0064](0064-operator-panel.md), [0070](0070-discrete-control-blocks.md), [0071](0071-localize-threshold-events.md), and [0074](0074-experiment-schedule.md).

## Description

When a pump changes state or a fault occurs, a trace shows the effect but may leave the cause buried in a nested graph.

## Goal

Read an ordered journal with model times and links to the exact affected placements in the editor. Make the same records available to Python and the read-only server observer.

## Proposed approach

Add optional `alarms` to the experiment plan, including a plan with `writes: []`. Each entry has a unique exact `name` and a `signal` with the existing qualified `instance` and scalar `member` fields. Limit the list to 128 names of at most 160 UTF-8 bytes each. Keep the plan byte limit and explicit `events: true` requirement. Resolve outputs and lanes once using compiled identities. Apply draft attachment checks to output shapes and alias bindings. An unknown, dormant internal or non-Boolean reading makes that alarm **Unavailable**. Real zero and bypass boundary outputs and held signals remain readable. Show each alarm's current active, inactive or unavailable state. Keep its last valid Boolean across unavailable readings. The first valid 1 raises it, later 0 clears it, and a return to the same valid reading creates no duplicate. Use ordinary model logic to produce alarm inputs. [Simulation server and clients](../docs/design.md#simulation-server-and-clients)

Record committed changes for every hosted run. Reuse the schedule stamp and capture the sampled control deltas where prepared memory becomes accepted. Compare modes, including a timer's local deadline, so arm, expiry, cancel and reset are visible. Publish within the same run lock after initialization, a successful step, or a successful live update through the owner, panel or freeze path. For each transaction append the schedule group first, control changes in exact path order, then alarm changes in declaration order. Startup uses the configured initial modes. Mark live records at the current accepted index and keep the recorded sample intact. Journal the terminal batch failure once at the last accepted time and index, with the attempted endpoint when available as typed data. Rejected writes, probes, retries and provisional transitions produce no success records. Polling samples would lose live changes and timer arming. Keep control-free and alarm-free steps free of journal scans and allocations.

Use `GET /journal?generation=G&sequence=S&limit=N` with either run credential. Records carry a zero-based journal sequence, accepted index, model time, phase, kind and exact available targets. Return `generation`, `reset`, `oldest_sequence`, `next_sequence`, `head_sequence`, `records`, `alarms` and a half-open `gap` when the requested sequence was evicted. Restart starts a fresh sequence at zero. Bound the ring to 512 records and 1 MiB, a record to 64 KiB and a page to 128 records and 256 KiB including metadata. The current `alarms` list contains only each name and state, so it leaves room for the first available record even with maximum JSON escaping. A single large event keeps a summary at the same sequence with explicit omitted details. Render only complete qualified paths as links. [Read accepted samples](../docs/http-api.md#read-accepted-samples)

Use a visible journal view in the editor and server observer, with polling only while visible. Fence replies by attachment and generation, including across Restart. Use existing Jump and Back to show the exact placement and return to the preceding diagram view or selected journal entry. The observer displays paths with read-only access. Add `Observer.journal(*, generation=None, sequence=0, limit=128)` with typed page and record results. Standalone execution and its native viewer keep their existing interface.

## Acceptance criteria

- [x] Use two nested occurrences of the same controller. Schedule availability `1→0` at 0.375 s and `0→1` at 0.75 s for one occurrence. Its NOT-availability alarm raises at 0.375 s and clears at 0.75 s. Its timer arms at 0.375 s, expires at 0.625 s and resets at 0.75 s. At expiry it sets the downstream latch. Recovery resets the latch. Verify schedule, control and alarm order, exact accepted indices from the trace, unaffected siblings, and deterministic Restart with fixed and adaptive solvers.
- [x] Move recovery to the timer's 0.625 s deadline and verify no standby alarm or latch pulse. Add `x'=-8*x`, `x(0)=1` and use adaptive initial and maximum step 0.75 s, minimum 0.0001 s, and both tolerances 1e-9 to exercise rejection without extra records. A blocked scheduled group logs one terminal failure with its last accepted index and attempted time, then can be cleared and retried. Check startup, live edits, panel retries and no-plan controls. Alarm readings `(1,0.5,1,0)` emit only the initial raise and final clear.
- [x] Reproduce the sequence in installed Python and Chrome at desktop and 320 px, including read-only observer and exact Jump/Back between repeated nested names. Check stale replies after Restart, selector replacement and lane identity, hidden-view polling, malformed and unauthorized access, count and byte eviction, page cursors and an oversized group with visible omissions. Journal reads leave settings, revisions and samples unchanged.

## Verification

The saved plan produced ordered schedule, control and alarm records at 0.375, 0.625 and 0.75 s for the selected nested controller. Fixed solvers and the adaptive replay agreed on the event order. The adaptive run retained accepted indices 37, 53 and 59 despite three rejected attempts. Checks covered timer cancellation, live records, immutable receipts, alarm recovery after unavailable values and typed attempted times on terminal failures.

Chrome at 320 and 1280 px verified exact Jump and Back, keyboard authoring, read-only observer behavior and stale-response fencing. The installed Python wheel replayed the browser downloads. Count and byte eviction, a 560-target summary and a page with 128 maximally escaped alarm names all preserved cursor progress.

Passed 251 Rust checks including native C and Wasm, 126 JavaScript checks, 64 Python checks in the checkout and installed wheel, three benchmark validation tests and nine matched CPU/Metal comparisons.
