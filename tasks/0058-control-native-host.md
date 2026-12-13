# 0058 · Pause and single-step an opted-in native host

**Status** Open

**Dependencies** [0013](0013-standalone-export.md) and [0057](0057-observe-native-host.md).

## Description

Read-only observation shows an accepted snapshot. To investigate a transient, the operator needs the host to stop at a boundary and advance one step on request. [Standalone execution](../docs/design.md#standalone-execution)

## Goal

Offer Pause and Step in the browser when a cooperating native host explicitly grants control. Resume stays with the local host.

## Proposed approach

Add an opt-in bidirectional channel separate from plot delivery. The loopback companion checks a separate control credential and renewable lease. The handle's owner thread checks its grant and services a bounded mailbox even while paused. It alone calls the ABI and chooses the solver and interval. Direct companion calls would bypass host scheduling. Hide controls for view-only attachments.

Pause acknowledges an accepted boundary. Step issues one ABI call while paused. Success accepts one step and stays paused. Failure reports the error at the prior endpoint. Allow one pending request. A retry returns its status without repeating a step. Send mode and snapshot acknowledgements tied to session, lease, request and accepted capture index. After acknowledgement or revocation, reject older live plot and mode observations, even at the same index if their control revision is older.

Revocation, lease expiry or companion loss cancels unstarted commands. An in-flight step can finish. On browser loss the lease expires and the host keeps its running or paused mode. The host can resume locally or grant fresh control. The commands apply only to the authorized native session.

## Acceptance criteria

- [ ] In Chrome, with plot delivery stalled, pause an external host and Step once at the host's interval. Verify the acknowledgement matches the accepted boundary. Drop its reply and retry without an extra step. Deliver old telemetry after success and revocation and check current values, mode and permissions stay correct.
- [ ] Force a failed step and confirm state stays fixed. In a Pause-and-Step session, verify remote Resume is absent and refused, and local Resume restores scheduling. Check hidden controls and rejected requests for view-only users, wrong credentials, queued-command revocation and disconnect while paused. Verify local recovery and rejection of requests from a previous lease. [Native host contract](../docs/standalone-export.md#c-abi-version-1)
