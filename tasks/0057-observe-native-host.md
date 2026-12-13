# 0057 · Observe a running native host in the browser

**Status** Done

**Dependencies** [0010](0010-browser-observer.md), [0013](0013-standalone-export.md), and [0017](0017-select-trace-signals.md).

## Description

A native application can read its exported model through the C ABI. An operator needs to see its states and signal plots while that application keeps running. [Standalone execution](../docs/design.md#standalone-execution)

## Goal

Let a cooperating C host opt in to read-only observation of an existing handle, including after model time has advanced.

## Proposed approach

Add an opt-in C adapter for macOS and Linux. The handle's owner thread copies ABI v1 names on attachment and captures accepted time, outputs and states. It publishes snapshots to a preallocated bounded queue without waiting. A worker frames and forwards them over a private inherited pipe to a local companion. In-process HTTP would couple the host to browser connections. The worker and companion receive no model handle.

Capture index 0 is the boundary at attachment. Advance it after every successful step before queueing. A separate mailbox holds the latest complete snapshot even when the queue is full. If the host stops stepping and stays attached, that snapshot arrives when delivery resumes. On detach, finish any bounded flush and close the pipe. At EOF, retain the last received boundary and label the feed ended with the final boundary unconfirmed. Companion loss leaves the host free to continue.

Serve a gap-aware observer on loopback. Use a fresh session and read-only credential sent only in the Authorization header. Reuse plot and state display code. Bound retained history in the companion and browser to 512 rows and a 1 MiB sample payload budget. Preserve exact paths and members, show unavailable ranges and break curves at gaps. Keep ordinary native exports and Python observation unchanged.

## Acceptance criteria

- [x] Start the exported motor in an external C host at step 1/1024 s. Attach at host step 384, which is capture index 0 at 0.375 s. Wait locally while connecting Chrome. Compare exact names, outputs and states. Check reconnect, wrong-session credentials, denied writes and local stop.
- [x] Stall delivery through 1,000 successful steps to overflow the queue. Stop stepping with the final row dropped from the queue and keep the host attached. Resume reads and verify the latest snapshot and visible gaps. Check history eviction, failed steps and host continuation after companion loss. Verify EOF, ordinary native export and Python observation. [Native ABI](../docs/standalone-export.md#c-abi-version-1)

## Verification

- Chrome matched all 23 motor names and readings at attachment. After 1,000 successful steps with the final enqueue rejected, delivery recovered index 1,000 at 1.3515625 s while the host remained attached and idle. The plot showed gaps and the history caps held. Chrome also verified new-session isolation, denied writes, reconnect and EOF. [Native observation workflow](../docs/standalone-export.md#observe-a-native-host)
- macOS and Linux verified failed-step preservation, queue recovery and host continuation after pipe loss. In the 256-axis model, all 2,816 fields matched the server at both checkpoints and the byte budget kept 46 rows. Ordinary native export and the 3,073-sample Python observer passed.
- The locked build, formatting, strict Clippy, 154 Rust, 94 JavaScript, 49 Python and three benchmark validation tests passed, along with the opt-in Wasm test and nine release CPU/Metal comparisons.
