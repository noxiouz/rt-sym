# 0057 · Observe a running native host in the browser

**Status** Open

**Dependencies** [0010](0010-browser-observer.md), [0013](0013-standalone-export.md), and [0017](0017-select-trace-signals.md).

## Description

A native application can read its exported model through the C ABI. An operator needs to see its states and signal plots while that application keeps running. [Standalone execution](../docs/design.md#standalone-execution)

## Goal

Let a cooperating C host opt in to read-only observation of an existing handle, including after model time has advanced.

## Proposed approach

Add an opt-in observer adapter and example C host for macOS and Linux. On the handle's owner thread, copy names at attachment and read coherent accepted time, outputs and states through ABI v1. Pass owned snapshots to a preallocated bounded queue without waiting. A worker forwards them to a companion over a private inherited pipe. In-process HTTP would couple the host to browser connections. The worker and companion receive no model handle.

The companion serves the observer on loopback with a session-specific viewing credential in the Authorization header. Reuse the plot and live state table. Retain the latest state and at most 512 signal rows within a fixed byte budget. Keep only that window in the browser. Label values by exact path and member. Start capture at the handle's current time. Use capture-relative indices and show dropped or evicted ranges as gaps. A new handle or attachment uses a new session.

Ordinary exports remain standalone and open no listener by default. The adapter requires the host's explicit cooperation. The companion exposes only reads, and Python-run observation keeps its existing workflow.

## Acceptance criteria

- [ ] Start the exported motor in an external C host and enable observation at accepted index 384 with step 1/1024 s. In Chrome compare exact qualified names, accepted outputs and states against the host log. The first plot time is 0.375 s. Check late attach and reconnect. Reject a wrong-session credential and any control request.
- [ ] Withhold delivery and exceed the history limit, then verify bounded memory, visible gaps and 1,000 successful host steps without waiting for the browser. Verify failed model steps publish no accepted sample and killing the companion leaves the host able to continue. Exercise the unmodified native host and Python observer workflow. [Native ABI](../docs/standalone-export.md#c-abi-version-1)
