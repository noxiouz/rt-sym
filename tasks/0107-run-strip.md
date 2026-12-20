# 0107 · Keep run controls on one row when they fit

**Status** Done

**Dependencies** [0101](0101-run-workspace.md) and [0106](0106-narrow-inspector.md).

## Description

At 677 × 630, run the [DC motor](../examples/dc_motor.json) for 3,072 steps and inspect the beginning in Playback. Both the paused Live view and Playback reserve the first row for the readout alone. About 470 px of that row are empty. History and the action buttons occupy a second row. The diagram starts at y = 164 CSS px.

## Goal

Give the drawing the unused height while keeping the [server and playback controls](../docs/design.md#running-an-experiment) legible and reachable.

## Proposed approach

In the [editor stylesheet](../src/bin/server/editor/style.css), lower the 690 px breakpoint that forces `#run-readout` to take 100% of the row. Start at the existing 620 px app bar breakpoint and verify both sides. Above it the readout can already grow into the remaining space and wrap its own contents. Leave the live actions together and the phone fallback intact. Check both states of the [transport](../src/bin/server/editor/run-strip.js), which moves Pause playback beside Go Live while playing.

At shared widths through 920 px, allow two readout lines within the height of a pause button. Above 620 px and through 670 px, keep the History and speed captions and omit their decorative icons. This leaves room for a five-digit index and the longest step interval without changing the text size. Keep the breakpoint stable as the clock advances. Wrapping individual buttons by content width could move a pause action between rows mid-run. Allow exceptional readouts and errors room to wrap. Keep the exact time and pace available through the existing controls and accessible labels. Preserve button order and focus. No changes to the shared transport or observer are needed.

## Acceptance criteria

- [x] In a browser at 677 × 630 open `/editor?example=dc-motor`. Create a run and advance the default 3,072 steps. With tools closed check Live at index 3,072 and 3 s, then use History to select Beginning. Playback shows index 0 at 0 s and a separate paused server at 3 s. Both normal states use one row with History and the applicable actions. Record the new canvas top and verify the open Inspector still shares the space with the selected block.
- [x] Check just below and above the revised breakpoint, at 670, 671, 690 and 691 px, and at 800, 390 and 320 px. Verify no overlap or horizontal overflow with a five-digit step count, custom pace, a long step interval and fractional times. Inspect a pending seek or failure. Narrow screens can use two rows. Verify the exact confirmed setting in Simulation speed and exact times in History.
- [x] Exercise a paced run and local replay with History closed. The active pause button stays visible and steady as ordinary clock digits change. Reach Pause run, Pause playback and Go Live by keyboard and pointer in their respective modes. Check focus return on Escape and run `node --test tests/editor_model.mjs`.

## Verification

In the in-app browser at 677 × 630, the Live and Playback strips fell from 70 to 47 px. The drawing now starts at y = 141 and measures 677 × 489. Live showed index 3072 at 3 s. Playback showed index 0 at 0 s and the paused server at 3 s. Opening Inspector kept the selected motor, nine Compact blocks and the zoom controls visible in a 677 × 297 drawing.

Checked 21 widths from 320 through 921 px, including 620, 621, 670, 671, 690 and 691. No page overflow or obstructed run buttons appeared. Independent review identified a 3 px height change at 621 px between integer and fractional clocks. After the fix Pause run stayed at y = 72 across both readings at ×2.3456 with a 10,000-step budget. At 621 px, omitting two decorative icons gave the readout 207 px instead of 161. The entire strip still fit in 47 px with 60000 ms/step and index 13073 at 12.7666015625 s. History showed that exact time. Simulation speed confirmed the interval. Long readouts and errors wrapped above the actions on phones.

With History closed, verified pointer and keyboard activation of Pause run, Pause playback and Go Live. Local replay at ×0.1 left the server paused. Escape returned focus to the opener. After disconnecting the disposable server, seeking End left frame 0 visible with a frame error and an accessible Go Live action. Independent review checked the final breakpoints, captions and focus order.

Locked debug and release builds, 292 Rust tests including opt-in Wasm checks, the standalone C host, 190 Node tests, 116 Python client tests and three benchmark validation tests passed. All nine scalar, SIMD and Metal benchmark outputs passed verification.
