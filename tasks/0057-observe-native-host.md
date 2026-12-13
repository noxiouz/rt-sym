# 0057 · Observe a running native host in the browser

**Status** Open

**Dependencies** [0010](0010-browser-observer.md), [0013](0013-standalone-export.md), and [0017](0017-select-trace-signals.md).

## Description

A native application can read its exported model through the C ABI. An operator needs to see its states and signal plots while that application keeps running. [Standalone execution](../docs/design.md#standalone-execution)

## Goal

Let a cooperating C host opt in to read-only observation of an existing handle, including after model time has advanced.

## Proposed approach

Add an opt-in observer adapter and example C host for macOS and Linux. On the handle's owner thread, copy names at attachment and read coherent accepted time, outputs and states through ABI v1. Pass owned snapshots to a preallocated bounded queue without waiting. A worker forwards them to a companion over a private inherited pipe. In-process HTTP would couple the host to browser connections. The worker and companion receive no model handle.

The companion serves the observer on loopback with a session-specific viewing credential in the Authorization header. Capture index 0 is the boundary at attachment. Advance the index on every successful step before queueing, even for dropped rows. A separate replaceable slot keeps the latest snapshot available if the last enqueue is lost. Reuse plots and live state rendering with a gap-aware reader. Keep at most 512 signal rows within a fixed byte budget in the companion and browser. Label values by exact path and member and show dropped or evicted ranges. A new handle or attachment uses a new session.

Ordinary exports remain standalone and open no listener by default. The adapter requires the host's explicit cooperation. The companion exposes only reads, and Python-run observation keeps its existing workflow.

## Acceptance criteria

- [ ] Start the exported motor in an external C host at step 1/1024 s. Attach at host step 384, which is capture index 0 at 0.375 s. In Chrome compare exact names, outputs and states to the host log. Check reconnect and rejection of wrong-session credentials and control requests.
- [ ] Stall delivery through 1,000 successful steps and overflow the queue and history. Stop stepping after a dropped row. On catch-up verify the latest accepted snapshot, visible gaps and bounded memory. Verify a failed step leaves the capture unchanged and companion loss lets the host continue. Check ordinary native export and Python observation. [Native ABI](../docs/standalone-export.md#c-abi-version-1)
