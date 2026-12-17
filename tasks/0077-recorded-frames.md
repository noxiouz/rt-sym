# 0077 · Read an accepted frame by model time or index

**Status** Done

**Dependencies** [0017](0017-select-trace-signals.md), [0046](0046-live-symbol-states.md), [0066](0066-adaptive-integration.md), and [0075](0075-event-alarm-journal.md).

## Description

The server keeps every accepted output row in the current generation. Clients can page those rows or fetch a known index. The server has no direct model-time lookup, and continuous states currently exist only in the live observation of a compact run. Historical equipment can be bound to a state with no corresponding output.

## Goal

Give either run credential efficient random access to an immutable frame and expose historical states when the run records them. Use the same frame as the time reference for every recorded view.

## Proposed approach

### Frame query

Add `POST /v1/runs/{id}/samples/frame` to [the hosted server](../src/bin/rt-sym-server.rs), using reader authorization and the existing exact name selectors. Require a JSON object with a nonnegative integer `generation` and exactly one of `index` and `time`. The index is a zero-based nonnegative integer. The time is finite model seconds. Optional `signals` and `states` each default to an empty list and take `{instance, member}` objects. Empty lists request only timing metadata. Use path segments verbatim and compiled signal member names, including the existing one-based lane notation. Keep aliases as separate requested names even when they resolve to the same slot. Deduplicate and sort exact names within each list using the existing qualified name order. [Accepted samples](../docs/http-api.md#read-accepted-samples)

For a time, binary search the strictly increasing accepted timestamps and select the latest accepted row at or before it. Clamp a time below the first or above the last to the corresponding end. Exact binary64 timestamp equality selects that row. Use the accepted trace directly, so fixed, adaptive and event-shortened intervals follow the same rule. Return the confirmed `generation`, `index`, `time`, `first_index`, `first_time`, `last_index`, `last_time`, `record_states`, and projected `signals` and `states`. The bounds refer to the same coherent trace as the selected frame. Each present reading contains `instance`, `member` and its numeric `value`. Each unavailable reading has `value: null` and a stable `unavailable` reason. Resolve the extent, selected row and both projections under one execution lock, then serialize after releasing it.

Reuse the signal guard's strict-descendant rule for disabled placements. An output on the outermost disabled boundary still reads its effective zero or bypass value. A signal strictly inside any disabled placement and a state at or inside any disabled placement return `inactive`. Other known states without capture return `state_not_recorded`. Directly or indirectly frozen executable slots retain their actual recorded numbers. Unknown names in either namespace are selection errors, including on runs without state recording. Keep the legacy sample pages and their current values and cursor semantics.

Limit this request to 128 KiB of JSON and 512 selectors in total before deduplication. Limit the encoded success response to 256 KiB. Reject an over-limit request or projection with a diagnostic that allows a caller to split the projection. Use HTTP 400 for unknown names, an index beyond the last or excess selectors, HTTP 409 for a stale generation, and HTTP 413 for a byte limit. Follow the established JSON syntax, request shape and authentication status conventions. For a validly shaped stale request, check the generation before resolving the index or names and return the current generation in `generation` beside the error. A conflict returns no frame.

### State capture and lifecycle

At run creation accept the optional named boolean `record_states`, with false as the default. Require a literal boolean when present. Keep existing positional creation behavior. Expose the capability in observed run metadata and completed batch endpoints, omitting the field when false to preserve the old response shape. Place the capture storage in the server's execution state. The [compact run](../src/run.rs) already exposes continuous state through `state()`; use that vector in compiled state-slot order. Leave compact output-only records and standalone execution on their existing paths.

Capture index zero on creation. For each accepted boundary, reserve capacity before stepping and append a copy only after the solver accepts, including ordinary and target-limited steps. Keep the paired rows coherent in the same execution lock, before publishing journal and batch completion. A failed trial, failed step, edit, freeze, thaw, immediate target or reader call adds no row. Limit additional recording storage to 64 MiB of binary64 payload per run, with checked growth and fallible allocation. A recording run with zero state slots needs no state buffer. Reject impossible initial capture before creating the hosted run. Capacity or allocation failure during an active batch uses the existing batch failure path and preserves the latest accepted row and the solver and experiment state at that boundary. Avoid creating per-row qualified names or allocating state capture storage for output-only runs.

Successful Restart replaces accepted outputs and states together at index zero of the next generation, retains the capture setting, and resets the logical storage budget. Clear the state buffer only after the core restart succeeds, then seed it from the new initialized state. A failed Restart preserves the generation, batch and both recorded projections.

### Python and editor

Add `record_states=False` to public Python `Client.create_run` and include the flag in parsed snapshot metadata, defaulting false when absent. Add `Observer.frame(generation=…, index=…)` or `Observer.frame(generation=…, time=…)` with optional `signals` and `states` using the existing Python `(path, member)` selection style. Return an immutable public frame with the same bounds and explicit availability information. Controller inherits the read. Make one frame request per lookup. Keep the existing Python nearest-with-tolerance method and its behavior available to current callers. [Python run API](../docs/python-client.md#control-and-observe-a-run)

In the editor creation form add **Record continuous states**, checked by default, with help describing the 64 MiB cap and output-only option for large runs. Send it as the named creation field and preserve the user's selection during draft changes and example loading. This ticket ends at capture configuration and API access. [Graphical run setup](../docs/graphical-editor.md#run-from-a-draft)

## Acceptance criteria

- [x] With either run credential, read an exact time, an intermediate time, both clamped ends and an explicit index. Compare the selected index, time, bounds and signals with the legacy timeline in fixed and adaptive event-aware scenarios. Test distinct adjacent representable timestamps, literal punctuation in nested paths, an exposed alias and a physical vector lane. Repeat an old lookup while the trace grows and check its readings stay identical.
- [x] At one paused boundary edit a setting and thaw a held block. The live readings reflect the new setting and freeze state. The frame repeats its original accepted output and continuous state. Effective disabled leaf and subsystem boundary signals still read their values, dormant descendant outputs and dormant states report `inactive`, and an uncaptured active state reports `state_not_recorded`.
- [x] Exercise fixed, adaptive, scheduled and Run until boundaries in a state-enabled run. Compare accepted state values with a reference and check rejected attempts and immediately completed targets add no rows. Simulate a state storage limit or reservation failure before a step that would change a setting or advance sampled history. The accepted count, model time, state and applied schedule progress stay at the prior boundary, with an observable failed batch receipt and readable complete prefix.
- [x] Create runs from Python and Chrome with capture on and off. Check the editor defaults on, keeps the user's choice, sends the named boolean and explains the cap. Existing default compact creation, sample reads and nearest-with-tolerance lookup keep their previous behavior. Python returns timing metadata and immutable projected values from one request.
- [x] Cover missing or unrelated credentials, malformed JSON and field types, both and neither selectors, unknown names in both namespaces, excessive counts and bytes, and an out-of-range index. Check deduplication and qualified-name order. Verify a response exactly at the selector cap with repeated names and a clear error when the raw request exceeds the cap.
- [x] Successfully restart a state-enabled run after it has advanced. An old-generation frame request returns HTTP 409 with the current generation, and index zero of the new generation has its initialized output and state. During Restart, concurrent successful reads are wholly from one generation. A failed Restart retains the prior frame, extent and generation.

## Verification

The frame query matched fixed and adaptive timelines, including floor seeks in a 100,001-row trace and four adjacent binary64 event timestamps. Projected vector lanes, aliases, frozen readings and unavailable states kept their exact qualified identities. HTTP checks covered both credentials, request size and selector count edges. Across 960 TCP and Unix socket reads during 11 restarts, every successful frame belonged to one generation. Failed restarts kept the prior trace and any active batch.

The release server stored 8,192 rows of 1,024 states at the 64 MiB cap. It failed the next batch before the due schedule write could commit and kept the complete prefix available. A successful Restart restored the full recording allowance. Independent reruns passed the targeted Rust and Python checks, the failed Restart cases and the release capacity test.

Chrome at 1,280 and 320 CSS px confirmed both recording modes and preserved the choice across delayed example loading. The installed Python wheel returned immutable frames. Independent review approved the implementation. The locked build, 254 Rust tests including native C and WebAssembly, 127 JavaScript tests, 68 Python tests, benchmark validation and nine matched CPU and Metal benchmark cases passed.
