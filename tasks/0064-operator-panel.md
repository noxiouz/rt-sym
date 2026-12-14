# 0064 · Build a saved operator panel

**Status** Done

**Dependencies** [0017](0017-select-trace-signals.md), [0022](0022-draft-undo-redo.md), [0043](0043-find-diagram-instances.md), [0046](0046-live-symbol-states.md), [0054](0054-subsystem-ports.md), and [0061](0061-disable-block.md).

## Description

An operator wants to monitor a handful of important measurements without navigating the wiring or opening multiple Scopes.

## Goal

Build one saved project panel with numeric displays, threshold lamps and needle gauges that show accepted measurements and their quality.

## Proposed approach

Add a visible **Operator panel** view in the editor. The draft empty state offers **Add instrument** and identifies what can be measured. Keep run controls usable while the panel is open and restore the diagram viewport when switching back. Use a responsive ordered grid with add, edit, remove and keyboard reorder. Free-position drawing would introduce canvas and collision handling for three card types. Use the same renderer in the regular Python run observer. It reads panel configuration through its authorized `GET /model` on attachment. A run with a saved panel offers it beside the ordinary trace view. Scope tabs keep their existing purpose.

Each card has a label, optional units and an output selected by exact instance path, physical output name and optional one-based lane. Reuse qualified navigation and existing lane naming. Save the card order, stable IDs and settings as optional `operator_panel` presentation metadata with no new executable feature. Keep unknown card kinds opaque on round trip. Use finite increasing gauge ranges with marked limits and a clamped needle. Keep the actual number visible outside the range. Lamps compare to a finite threshold and show distinct shapes and text as well as color. Cover the three cards in a DC motor walkthrough using the existing model.

Use the current snapshot for run identity, disabled ancestry, selector availability and accepted head index. Fetch that row with one deduplicated `/samples/query` at `limit: 1`. Omit unknown and dormant selectors. Real zero and bypass boundary outputs remain measurable. Use only accepted row values and its recorded time. Coalesce in-flight requests and fence replies by session, generation, expected index and current view/configuration. Reuse the confirmed row while paused and avoid background calls for a hidden panel. Pause observer plot backfill while the panel is visible and resume from its cursor on return. Distinguish no run, pending data, an unknown or inactive source, and stale data after a failed or overdue active read. A paused or completed batch with a confirmed row stays valid. Show a solver failure separately from measurement quality. A same-generation connection failure can retain the last displayed row with its time and stale status. Clear readings on run changes or Restart.

Update bindings in known structural edits such as a qualified port rename or Group path move. Fork preserves a placed identity. When a target is deleted, missing or no longer compatible, retain the card and persist it unbound so path reuse cannot silently reconnect it. Copying or importing blocks does not copy the panel. Undo restores the binding with the structural edit. Panel-only edits use draft history and preserve retained Scope, pin and execution. Browser and Python preserve the optional metadata in version 1 or 2. [Simulation server and clients](../docs/design.md#simulation-server-and-clients)

## Acceptance criteria

- [x] In Chrome at desktop and 320 px, create position display, speed gauge and current lamp for the motor. Operate Create run, Start and Pause with the panel visible. At RK4 index 384 with `h = 1/1024 s`, verify 0.375 s, angle about 0.3759335184 rad, speed 2.8987432365 rad/s and current 0.3591607532 A. Check the lamp threshold, capped gauge needle and uncapped number. Repeat on a Python-owned run in the read-only observer. [DC motor reference values](../docs/dc-motor.md#headless-verification)
- [x] Reorder and configure cards by keyboard. Save/Open, Python load/save and Undo/Redo preserve documented settings and qualified bindings. An older client can still open and run a panel-bearing version-1 file. A retained Scope and pin survive panel-only edits. Regeneration of the original motor JSON stays byte-identical.
- [x] Bind two reused occurrences and a vector lane with punctuation in its physical port. Rename, Group, fork, delete and recreate, then deliberately rebind. Confirm invalid cards stay unbound after Save/Open and do not block valid readings. Check disabled internal placeholders are inactive while true boundary values still read 0 or bypassed input.
- [x] Hold model/config and projected replies across Restart, run replacement and switching views. Check no-run, paused idle, failed reads and recovery. A paused `kp` change from 5 to 3 at index 384 can change live speed setpoint to about 1.872199445 rad/s, while an instrument bound to its accepted setpoint holds about 3.120332408 rad/s. Inspect requests for one deduplicated row per refresh and coherent index, time and quality.

## Verification

Chrome at 320 and 1280 px verified keyboard authoring, ordering and round trips through Save/Open and Python. The editor and read-only Python observer matched the motor's accepted readings at index 384. The gauge retained the number beyond its needle limit, and the current lamp switched at its threshold. A paused gain edit changed the live setpoint to about 1.872199445 rad/s while the panel kept the accepted 3.120332408 rad/s.

Shared port rename, Group and fork preserved exact sources, including lane 12. Delete and ID reuse left the card unbound until deliberate rebind. Disabled internal sources showed inactive status, and zero and bypass boundaries remained readable. Scope, pin and viewport survived panel-only edits. Held replies across Restart and attachment changes were discarded. The panel requested one deduplicated accepted row, and switching back resumed plot reads at the prior cursor.

The original motor JSON regenerated byte-identically. A panel-bearing file matched its 385 accepted rows on the previous and current servers in both solvers. Native C and Wasm comparisons matched 1,518 named values. Passed 182 Rust checks, 111 JavaScript checks, 57 Python checks, three benchmark validation tests, the 256-axis comparison and nine matched CPU/Metal cases.
