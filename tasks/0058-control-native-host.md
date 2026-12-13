# 0058 · Pause and single-step an opted-in native host

**Status** Done

**Dependencies** [0013](0013-standalone-export.md) and [0057](0057-observe-native-host.md).

## Description

Read-only observation shows an accepted snapshot. To investigate a transient, the operator needs the host to stop at a boundary and advance one step on request. [Standalone execution](../docs/design.md#standalone-execution)

## Goal

Offer Pause and Step in the browser when a cooperating native host explicitly grants control. Resume stays with the local host.

## Proposed approach

Use a private inherited socket pair for opt-in control alongside the existing telemetry pipe. Sharing plot delivery could stall commands. The loopback companion checks a separate control credential and one renewable lease. The owner services a bounded mailbox even while paused. It alone calls ABI v1 and selects the solver and interval. Hide Pause and Step for view-only attachments.

Pause acknowledges an accepted boundary. Step attempts one ABI call while paused. Success accepts one step and stays paused. Failure reports the prior endpoint. Allow one pending numbered request per lease. Cache its result for retries and reject stale request numbers. Receipts carry session, grant, lease, request, owner revision and accepted snapshot. Use the owner revision to order mode and permissions. Older plot rows may enter history, but only a strictly newer capture can replace the acknowledged live snapshot.

The owner checks the current grant, lease and its own monotonic deadline before starting each command. Revocation, expiry or control link loss cancels unstarted commands. An in-flight step may finish. The host keeps its mode on loss. Local Resume clears the existing grant and lease. Regrant issues fresh control authority. The read-only launch, ABI and Python observer stay unchanged.

## Acceptance criteria

- [x] In Chrome, pause a running motor at host boundary 384 and step to 385 at `1/1024` s with telemetry and a plot response held. Retry a lost reply from the same lease without an extra step. Test concurrent tabs and delayed older requests. After success and revocation, deliver old plot and same-index mode data and verify the live readout and authority stay current.
- [x] At `1/1024` s, fail the step from host boundary 511 in the overflow fixture. Verify the unchanged time, state and capture and one attempt on retry with plotting held. Reject view-only or wrong credentials and remote Resume. Check owner-side expiry under a held control link, pending revocation, disconnect while paused, local Resume and regrant, and stale leases. [Overflow fixture](../tests/fixtures/dead_zone_overflow.json), [Native host contract](../docs/standalone-export.md#c-abi-version-1)

## Verification

- With telemetry and a plot reply held, Chrome paused at the motor's host boundary 384 and accepted one Step to 385 at 0.3759765625 s. Retrying the lost reply reused the outcome without another ABI call. The overflow test made one failed attempt with ABI status 3 at boundary 511 and kept the snapshot at 0.4990234375 s. [Host workflow](../docs/standalone-export.md#pause-and-step-an-opted-in-host)
- Concurrent tabs, overlapping retries, delayed requests and same-index replies could neither repeat a step nor restore revoked authority. macOS and Linux verified owner-side expiry and revocation of queued commands, loss while paused, local Resume and regrant, rejected remote Resume, and the read-only workflow.
- The 256-axis run matched 298,496 values across both solvers. The locked build, formatting, strict Clippy, 158 Rust, 95 JavaScript, 49 Python and three benchmark validation tests passed. The opt-in Wasm integration and nine release CPU/Metal comparisons passed.
