# 0097 · Separate measured pump stops from current interlocks

**Status** Open

**Dependencies** [0089](0089-mimic-equipment-cards.md) and [0091](0091-mimic-pump-diagnostics.md).

## Description

At 4 s in the [station tour](../docs/three-reservoir-station.md#inspect-pump-permissives), the receiver interlock blocks P-102. Its running indication fell earlier, in the row where the primary recovered. A current block alone cannot establish why the pump stopped.

## Goal

Give the editor and observer separate evidence for the last measured stop and the conditions at the inspected position.

## Proposed approach

On a pump card with diagnostics, label the existing summary and checks **Current conditions** with their Live or Playback basis. Add **Last measured stop** with the exact source, accepted index, model time and **Seek to stop**. Keep **Seek to recorded transition** on the corresponding interlock. Both actions move only the viewer's cursor. Show coincident changes as observations without inferring a cause.

Use the pump's exact running output and existing threshold, independent of command, flow and selected trend. Extend the single-output page limit from 0089 to at most two distinct outputs per [card history](../src/bin/server/mimic/equipment-history.js) page. Include the running selector once, alongside the trend if needed. Keep the 512-row window ending at the confirmed head or Playback index. A journal-only search would miss pumps without an alarm and evicted records.

Scan backward for consecutive accepted rows going from at or above threshold to below. Use the second row's exact timestamp. Never interpolate, cross a gap, include a Live edit or search a parent run. Distinguish no stop in the visible window from unavailable evidence, including a disabled, missing or state-only source or an incomplete later interval. Suppress stale links during a seek, restart or card change. Keep the existing request limits and require no new saved fields or server storage.

## Acceptance criteria

- [ ] With the baseline plan, event-aware RK4 at 1/64 s and **Run until** 4 s, P-102 shows the stop at index 160, 2.5 s. Seek to it and compare indices 159 and 160. Both measured running and primary fault fall from 1 to 0 while receiver high remains 0. From 4 s the receiver check separately seeks to index 225 near 3.5001005 s. P-102 is already stopped on both sides of that trip.
- [ ] In both viewers, inspect 1 s, a short-outage run and a branch restored at 4 s. No future or inherited stop appears. Verify a paused edit alone creates no stop. Exercise a second stop, exact threshold equality, a truncated window, a missing reading and a delayed reply after switching cards. Selecting a state-only trend still retrieves the running output and preserves the evidence. No lookup writes to the run or moves another viewer.
