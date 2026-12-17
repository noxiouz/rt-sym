# 0077 · Read an accepted frame by model time or index

**Status** Open

**Dependencies** [0017](0017-select-trace-signals.md), [0046](0046-live-symbol-states.md), [0066](0066-adaptive-integration.md), and [0075](0075-event-alarm-journal.md).

## Description

The server keeps every accepted output row in the current generation. A browser can page those rows from the beginning or fetch a known index, but it has no direct model-time lookup. Continuous states currently exist only in the live observation of a compact run. A historical equipment symbol can be bound to a state with no matching output.

## Goal

Give either run credential efficient random access to an immutable frame and expose historical states when the run records them. Use the same frame as the time reference for every recorded view.

## Proposed approach

Add a bounded one-frame query using the existing qualified name and slot machinery in [accepted samples](../docs/http-api.md#read-accepted-samples). Require an expected generation and exactly one selector, a zero-based index or a finite model time in seconds. For a time, binary search the accepted timestamps and return the latest row at or before that time, with explicit clamping to the first or last row outside the interval. Accept an exact timestamp as itself. Reject unknown names, out-of-range indices and stale generations explicitly. Return the generation, selected index and accepted time, current first and last time and index, and projected outputs and available states from the same lock acquisition. Reuse current vector-lane and subsystem alias naming. Carry stable unavailable reasons for a requested state without capture and for inactive descendants whose compiled slots are placeholders. Effective bypass and zero outputs remain readable at the disabled boundary.

Keep the current samples endpoints and default compact output storage for existing API users, benchmarks and native execution. Add a run creation option for recording continuous-state slots and surface its capability in the current run metadata. Offer a visible **Record continuous states** setting before Create run, on by default in the editor. Describe the state storage limit in that control so large runs can opt for output-only recording. Expose the option through public Python creation for observer sessions. Store the initial state and every newly accepted state row when enabled, with the same lifecycle and indices as outputs. Reuse compact numeric slots and avoid per-row names, parameter snapshots or runtime history. Bound additional state payload, initially at 64 MiB per run, with checked allocation. Reject impossible initial reservations and report a run failure before accepting a step that would exceed the storage bound. This preserves a complete paired prefix for any published generation. Leave the old compact code path and wire schema available to current clients.

The frame lookup only reads from accepted storage. Paused edits, freeze or thaw and live alarm state are independently observable through their existing interfaces. Failed trials and apply-time refreshes add no frame. A successful Restart replaces all recorded columns together, while a failed Restart keeps the previous generation and its frames. Expose the same random-access read on Python Observer and Controller.

## Acceptance criteria

- [ ] Seek exact time, between rows, before the first row and after the endpoint in an adaptive event-aware run. Compare the selected index and time with the existing timeline projection. Check a pair of distinct neighboring representable times and a vector lane inside a shared nested subsystem with punctuation in its path.
- [ ] At one paused boundary, change a setting that changes a live output. The live snapshot changes while the frame repeats the original accepted value and continuous state. Disabled descendants report unavailable while a disabled subsystem boundary still exposes its effective output.
- [ ] Exercise output-only creation and state-enabled creation from Python and with the editor recording checkbox. The existing samples response and output-only memory path remain compatible. A simulated state storage limit or allocation failure publishes no partial row, preserves the prior accepted endpoint, and leaves the server responsive.
- [ ] Read with observer and controller credentials. An unrelated credential, stale generation, malformed selector, unknown name and invalid index produce the documented error. Restart during reads, reset to index zero in the new generation, and verify no mixed state and output rows.
