# 0089 · Inspect equipment readings and history on the Mimic

**Status** Done

**Dependencies** [0077](0077-recorded-frames.md), [0078](0078-model-time-playback.md), [0082](0082-mimic-equipment.md), [0083](0083-mimic-presentation-bindings.md), [0085](0085-mimic-custom-symbols.md), [0087](0087-three-reservoir-operator-demo.md), and [0088](0088-tank-level-icons.md).

## Description

An operator can see the station overview, but inspecting the exact readings and recent behavior of one device takes a separate view or a prewired Scope. Clicking the equipment should put its readings and trend within reach. [Three-reservoir operator tour](../docs/three-reservoir-station.md)

## Goal

Open a compact, read-only card from the actual equipment on the Mimic. Show precise readings and a small model-time chart in Live and Playback, in both the run owner and a standalone observer. Allow authors to configure the same card on their own equipment.

## Proposed approach

### Opening and reading a card

Make a visible Tank, Pump or Valve with a source or configured readings open its equipment card on deliberate activation. A placed custom symbol opens a card when the author adds readings. Give each target a clear focus ring and a discoverable accessible name. Keep draft selection, drag and resize behavior. Pan gestures and overlapping artwork use the existing item hit order, and commands keep their own explicit activation. Keep cards read-only even for the owner.

Show one unscaled card in the same Mimic workspace, in a nonmodal region alongside the artboard where that fits or below it where it does not. Keep the artboard and Playback controls usable. Place the name and basis at the top, then exact readings and units, followed by the chart. Move keyboard focus to the card on open and return it to the opening equipment or the relevant toolbar control on close. Support Escape within the card and a visible Close action. At narrow widths retain a labelled route to the equipment, using artboard pan or zoom for direct clicks and a compact equipment selector if needed for keyboard access. Keep the selected card across seek and Go Live. Close it when the workspace or run attachment changes or its equipment becomes hidden, and clear its data while a Restart is pending. [Mimic navigation](../docs/graphical-editor.md#author-a-mimic-artboard)

### Saved readings

Use the existing source and unit as the first reading for the built-in Tank, Pump and Valve. Label it Level, Running status or Opening according to the item, and reuse its current indication where it has one. The precise scalar is available separately. Add an optional `details` array of up to three supplemental readings on those three kinds and on a custom symbol. Each row has a literal `label` of up to 96 UTF-8 bytes, an exact Mimic `source` and an optional authored `unit` of up to 48 UTF-8 bytes. A detached row keeps the caption with a clear unbound status and omits the source. Reuse the existing source shape, including output lanes and continuous states. The whole scene stays within the existing byte limit. A symbol's color binding remains independent of its details. No reading is inferred from an item caption, port name or visual relationship.

Add an **Equipment card** section to the author's existing item inspector. Reuse exact source search for each supplementary row and allow add, change and remove through ordinary draft history. Extend the browser and Python scene validators. Public Python can add the same metadata through `Diagram.set_mimic`. Carry known grouping and exposed-port renames through exact selectors. Deletion or an unresolved port or lane detaches the row, and Undo restores the source. Reusing a name does not silently rebind it. Use the same scene preflight before an edit that changes qualified paths. [Exact Mimic sources](../docs/graphical-editor.md#bind-process-equipment-and-readings) · [Python artboard metadata](../docs/python-client.md#add-a-mimic-artboard)

Give both pumps and both valves a flow reading in m³/s. Keep XV-201's existing custom artwork and configure its exact transfer flow and opening outputs. For the three tanks, display local level in m and these exact flow sources in m³/s.

| Tank | Inflow output | Outflow output |
| --- | --- | --- |
| A · Source | `Zero inflow / y` | `Combined pump flow / y` |
| B · Receiving | `Combined pump flow / y` | `Transfer valve / q` |
| C · Service | `Transfer valve / q` | `Discharge valve / q` |

### Current readings and accepted history

Use the existing indexed observations for Live and the accepted-frame projection for Playback. Fetch at most one small projection of the open card's exact sources per selected frame, reusing already confirmed data where available. Guard responses against attachment, generation, card, mode and frame. Show current quality and time or accepted index and time. Report stale, pending, inactive, uncaptured state and missing values explicitly. Confirmed zero remains a number. An outermost disabled boundary can report its effective output, while inactive interiors provide no fabricated trace.

Use a compact chart with one selectable reading on a labelled Y axis and model seconds on X. Level is selected initially for an output-backed Tank. For pumps, valves and custom symbols prefer the first configured output row, which is flow in the station. Opening remains selectable. This keeps metres, flow and dimensionless position separate. Reuse the existing observation chart primitives where practical. Show the accepted endpoint's exact value, time and index in accessible text, and handle a single sample, a flat series, and missing data. State readings remain available at individual frames when recorded. The current page API supports output history, so a state-only selection shows an explanation that an output is needed for this chart. [Accepted histories and frames](../docs/http-api.md#read-a-recorded-frame)

When a card and output are selected, request one projected page of at most 512 accepted rows for that output, ending at the confirmed Live head or selected Playback index. The complete 258-row station run fits within that window. Use actual accepted times and start at the branch's own index zero when the window reaches its beginning. Label the actual time window for longer runs. Paused Live edits can change the current value at the same timestamp while the chart and its endpoint keep their accepted value. Advance the chart as accepted rows are added. Keep one history request outstanding and coalesce fast changes with at most four starts per second during run or playback. Abort or discard superseded requests and generation resets. A chart retained during a refresh keeps its own endpoint label until replacement, and an explicit seek clears any obsolete display. Fetch card history only while its card is open. Reuse the read-only projection route so opening a card needs neither controller access nor new solver or server storage. Keep Scope as the existing multi-channel inspection tool.

## Acceptance criteria

- [x] In real Chrome open all seven station cards by clicking the actual equipment, including the XV-201 symbol. At desktop Fit, read the title, useful readings, units, basis and chart with the Mimic and Playback controls accessible. At 320 px reach the card by pointer and keyboard, read it without clipped text, dismiss it with Escape and Close, and verify focus returns. A pan, draft drag, hidden item or nearby command does not open the wrong card or send a command.
- [x] At accepted index 64 and 1 s, compare all three tanks' local levels and the six flow readings with their exact sources. A's inflow is 0 m³/s, both sides of the combined pump path are about 1.6347200253 m³/s, both sides of the transfer path are about 0.5048986288 m³/s, and C's discharge is about 0.1523229069 m³/s. Verify standby and primary states and both valve openings and flows. Switch a tank trend among level and flow, verify units and time spacing, and see the same numerical readings in an independent observer at that index.
- [x] On an independent run paused at 1 s, use the existing XV-201 command to set half opening. The card shows Live opening 0.5 and flow near 0.2524493144 m³/s, while its accepted endpoint remains 0.5048986288 m³/s. Playback at the same accepted row shows opening 1 and the recorded flow. At 1.015625 s the chart records about 0.2530894677 m³/s. A separate observer can stay at the original frame while the owner seeks, returns to Live or changes runs. Exercise Restart or a different attachment during a delayed card request. The obsolete result cannot restore old readings or history.
- [x] Build a card in a user-created Mimic with a custom-labelled output, a distinct similarly named signal or vector lane, and a continuous state. Verify exact sources, a unitless case, a one-point chart, negative or flat readings, and state history unavailable with correct frame readback or **State not recorded**. Group and rename the output, then remove it and exercise Undo. Save/Open with the browser and an installed Python client. Existing artboards and Scope keep working.
- [x] At 4 s, opening a tank card shows all 258 accepted station rows. Exercise a long adaptive run in Chrome using a delayed response, rapid seeks and a branch. Verify a single projected output and at most 512 consecutive accepted rows per history page, bounded in-flight requests, no card reads when closed, and no line connecting across missing data or from a previous run. The branch begins at its saved model time, and irregular accepted times determine chart spacing.

## Verification

Chrome verified direct activation of all seven station devices, including XV-201, with keyboard and pointer access at desktop and 320 px. Owner and independent observer readings matched at accepted index 64. The receiving tank chart included all 258 station rows at 4 s. After a paused half-open command, XV-201 displayed Live flow of about 0.2524493144 m³/s and an accepted endpoint of about 0.5048986288 m³/s at 1 s.

Browser and installed Python round trips preserved authored scalar, vector lane and state readings through grouping, rename and Undo. State bindings remained readable at recorded frames and explained that history uses outputs. Delayed requests, rapid seeks, Restart and an adaptive branch verified the 512-row cap, gaps, accepted model-time spacing and no card reads when closed.

Verification passed 261 Rust tests including C and WebAssembly, 153 Node tests, 90 Python client tests, three benchmark validators and nine matched CPU and Metal traces. All 28,896 compared output values and the 1,040-row station replay matched the earlier implementation.
