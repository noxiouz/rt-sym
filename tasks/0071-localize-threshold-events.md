# 0071 · Locate threshold crossings between accepted steps

**Status** Open

**Dependencies** [0030](0030-transport-delay-block.md), [0060](0060-freeze-run-block.md), [0066](0066-adaptive-integration.md), and [0070](0070-discrete-control-blocks.md).

## Description

A coarse trial can cross a relay threshold or timer deadline before the next accepted sample. The time error matters when that change alters the rates.

## Goal

Offer event-aware server runs that split at a localized or known switching boundary, using the selected CPU solver and one coherent accepted sample per boundary.

## Proposed approach

Enable event handling explicitly at run creation in the editor and Python. For this slice, register a relay's currently eligible directional guard and an armed timer's exact local deadline. Also cap proposals at known Step and Hold-table jumps on unheld clocks. Ordinary runs keep their existing timing, accepted-step shape and fast path. Boundary-only C and Wasm remain supported for the diagram itself. Event-aware run settings are server-only and must not be accepted as standalone export settings. [Numerical execution](../docs/design.md#numerical-execution)

Separate proposal, endpoint preparation and commit on the event path. Trial solves read the same accepted histories and held modes. Detect a directional crossing from a sign-changing or inclusive endpoint bracket and bisect using shorter proposals from the same accepted start. Re-solving brackets works with Euler, RK4 and Dormand–Prince without adding a dense-output solver. Choose the earliest satisfying endpoint and stage events located at that represented time together. Use a `1e-9 s` localization tolerance, a representable-time floor and a trial budget that fails clearly if localization cannot finish. Carry known exact endpoints explicitly, since a time reconstructed from elapsed width may round differently. Keep distinct known times separate even inside the localization tolerance. Multiple crossings that leave no endpoint bracket and arbitrary discontinuities outside the registered sources are not guaranteed. [Feedback semantics](../docs/design.md#feedback-semantics)

Integrate the interval with the preceding discrete modes and the left side of a known source jump at the closing trial. At the endpoint expose the right-side inputs before deciding due timer transitions. False at the deadline cancels an armed timer. Settle newly enabled transitions in bounded same-time rounds, recomputing from prior accepted memory and provisional inputs so an intermediate pulse cannot leave a latched value. Publish only the settled changes and fail clearly on chatter. At startup use the right side. Re-arm held guards and timers from their retained local state on thaw. For an owner edit or thaw that changes a guard at the current boundary, settle in the live edit transaction without appending or rewriting the accepted row.

Sampled histories and clocks commit once, after the complete candidate succeeds. Preserve actual elapsed widths, delay caps and adaptive error checks. An exact event cap may shorten a final adaptive fragment below the usual minimum. If it fails error control and no legal retry fits, retain the prior accepted boundary. One positive event-limited advance uses one accepted-step budget entry. The next fixed proposal uses the configured width from that boundary.

## Acceptance criteria

- [ ] Set `x'=1`, `z'=relay(x)`, initial states zero and relay thresholds −1 and 3/8. With nominal 1 s steps and events enabled, stop first at 0.375 s within 1e-9 s with relay 1 and `z=0`. The next fixed step reaches 1.375 s with `z=1`. Run all three methods, and compare the unchanged boundary-only fixed run.
- [ ] Exercise earliest-of-two brackets, exact ties, a Step jump with an integral left limit, a timer deadline between steps, freeze/thaw, and an unbracketed-event limit described in the guide. An input true at startup that drops at the timer's 0.5 s deadline leaves the timer and a downstream set latch off, with one boundary row. A rejected probe, failed transition or chatter leaves no partial history, event, time, or row. Include Unit Delay, a differentiator and a forced failed adaptive retry.
- [ ] In real Chrome and Python read the same event-aware timestamps and post-transition rows, including on Restart. Show that a crossing outside the saved trace generation cannot appear in the new run and that ordinary fixed fixtures preserve their accepted readings and times.
