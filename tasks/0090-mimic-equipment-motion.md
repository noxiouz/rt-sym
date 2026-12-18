# 0090 · Show pump rotation and valve travel on the Mimic

**Status** Done

**Dependencies** [0078](0078-model-time-playback.md), [0082](0082-mimic-equipment.md), [0083](0083-mimic-presentation-bindings.md), [0085](0085-mimic-custom-symbols.md), [0087](0087-three-reservoir-operator-demo.md), and [0089](0089-mimic-equipment-cards.md).

## Description

The three-reservoir Mimic reports whether its pumps run and whether valves are open, but its symbols give little sense of mechanical motion or intermediate travel. The station exposes measured running and flow for its pumps and measured opening for its valves. [Station operating guide](../docs/three-reservoir-station.md)

## Goal

Show readable impeller rotation and valve travel in the Mimic, with the same meaning and pose at an equivalent confirmed Live or Playback frame in the editor and standalone observer. Give other models an explicit way to show measured shaft motion.

## Proposed approach

### Pump rotation

Draw an impeller with a visually distinct blade or position mark inside the existing Pump shell. Preserve the pump's Running and Stopped indications and its exact binding. Add an optional `rotation` field on Pump items. Expose **Static**, **Running cue** and **Shaft turns** in its draft inspector. Omitted rotation keeps the existing static artwork. A Running cue with `{"mode":"running"}` uses the existing running threshold and a fixed schematic cadence of 0.75 turns per model second. At ×1, the distinctive mark makes advances visible between the usual 240–250 ms confirmed observations. Use this mode for P-101 and P-102. Explain that it conveys running only. Both station pump flows remain in m³/s.

For a model with a shaft signal, use `{"mode":"shaft_turns","source":…,"rated_rpm":"1440"}` with an exact output, lane or continuous-state selector. The bound quantity represents signed cumulative shaft turns. Validate the editable rated speed as a positive decimal string in the display range 0.01–1,000,000 RPM. At that speed the mark turns at 0.75 turns per model second. Compute the displayed orientation from the cumulative turns modulo one display cycle of `rated_rpm / 45` shaft turns. Use a positive remainder and finite bounded geometry. This keeps slow, fast, zero and reversing shaft motion consistent for a given row. Integrating only the RPM snapshots received by one browser would make its phase depend on polling and seeking. A saved cumulative source supplies the phase in every frame without fetching the intervening history.

Document the runnable recipe in the ordinary model and Python workflows. Feed a model's measured RPM output through a Gain of 1/60 into an Integrator initially at zero, and bind the Integrator output to the pump's **Shaft turns** source. If the operator needs the exact RPM number, configure an RPM reading in the existing [equipment card](../docs/graphical-editor.md#inspect-equipment-cards). On a stopped or unavailable pump, use a stationary or neutral mark and keep the existing state or quality cue. A missing configured shaft source has an explicit unavailable cue and stays static.

### Valve travel

Move the built-in Valve stem or disc within its existing symbol from closed to open. Use its exact existing opening source and minimum and maximum. A valid intermediate opening maps linearly along the travel. Clamp the drawing at the ends for out-of-range values, retain the exact reading and cue, and use a neutral position indicator when the reading is unavailable. Preserve the body, connector positions, accessible labels and hit box.

Keep the XV-201 imported artwork and its tint binding. Add an optional `travel` placement field for a custom symbol, with an exact opening `source`, decimal-string `minimum` and `maximum` and a small vertical `track` with whole percentages `x`, `closed_y` and `open_y` between 5 and 95 in the drawing. The endpoints differ. Render a guide and moving position marker aligned to the symbol's own viewBox, including a nonzero origin and letterboxing. The overlay has no pointer target and uses only renderer-owned geometry. The fixed imported shapes and restriction on raw transforms or executable SVG stay in place. The author can enter the three coordinates and bind the opening in the existing item inspector. For XV-201 bind `Transfer valve / opening` on 0–1 and line the guide up with its stem. XV-301 uses its existing built-in valve binding. [Restricted custom symbols](../docs/graphical-editor.md#import-a-custom-mimic-symbol)

### Confirmed reading and authoring lifecycle

Use the shared Mimic writer and renderer. Reuse its exact source resolver, indexed Live values and bounded Playback projection, deduplicating the new readings with normal equipment, color and card sources where they match. Read configured motion while its visible workspace runs, including with the card closed. Scope the display to the current run, generation, view and confirmed time. Pause and repeated model time hold the pose. A manual step or seek draws the confirmed pose directly, so reopening or revisiting the frame gives the same result. Pending seek, Restart, stale, unavailable and inactive data clear old motion. A same-time paused valve edit immediately changes the confirmed Live pose while Playback keeps the accepted pose.

Start with frame-driven drawing, as for measured pipe pulses. If necessary for visibly smooth normal ×1 operation, use a short shared interpolation bounded by successive confirmed advancing poses of the same run and mode. Cancel it on pause, seek, restart, stale data, workspace exit or hidden artwork. Avoid a continuously running clock or projecting beyond the latest confirmation. Respect **Reduce motion** by keeping pump blades stationary and retaining the running status. Valves still show their measured position immediately. Keep draft artwork usable without an apparent measurement.

Validate and preserve the optional fields through the existing scene budget, browser Save/Open and public Python `Diagram.set_mimic`. Reuse the exact source chooser and known grouping and rename transforms. Detach a removed source, keep the configured mode and range inspectable, and let Undo restore it. Reinserting the same name leaves it detached. Keep author edits in draft history and preserve status, tint and card hit handling. Leave the station graph, commands, schedule, numerical solver and API unchanged. [Mimic presentation rules](../docs/graphical-editor.md#set-presentation-bindings-and-preview-a-rule)

## Acceptance criteria

- [x] In real Chrome at laptop Fit and at 320 px, see the distinctive P-101 and P-102 impeller motion at ×1, the handover and a stationary stopped pump. Capture adjacent advancing poses with a stable Running reading and a stationary pose across a confirmed pause. Check exact matching poses in owner and independent observer at the same recorded frame, a backward seek, step, Restart and a delayed or stale projection. Station equipment exposes no RPM assertion. Reduce motion holds the blades while Running and Stopped remain clear.
- [x] In a separate model, wire the RPM-to-turns recipe and record the Integrator output. Use successive half-seconds at 720, 1440, 0 and −360 RPM, giving cumulative turns of 6, 18, 18 and 15. At rated 1440 RPM, the confirmed display phases in turns are 0.1875, 0.5625, 0.5625 and 0.46875. Show the difference between the slow and fast intervals, stationary and reverse behavior, and exact poses after repeated seeks in two clients. Use the existing equipment card to label the actual RPM. Confirm missing, invalid or uncaptured motion sources stay static with a correct cue.
- [x] In the station, inspect open, half and closed positions for the built-in XV-301 and the imported XV-201. At 1 s, set XV-201 to half-open through the saved control. Its marker travels to half while the accepted index 64 still shows full open, including in an independent observer. Check that XV-301's measured half position is intermediate and full/closed are distinct. Valve positions, connectors, labels and equipment-card pointer and keyboard targets remain correct. Check valve travel with reduced motion, reversed display endpoints and out-of-scale or unavailable values in a separate authored scene.
- [x] Add and edit each optional motion kind in the browser and round-trip the saved model through installed Python. Exercise exact source selection, grouping, rename, removal and Undo, invalid range or track rejection, and a static old scene. Confirm no unsafe SVG syntax is needed or accepted. Verify deterministic model-time mapping and validation in browser-model tests, exact unchanged model outputs for the station replay, and no motion-only reads after leaving the Mimic.

## Verification

Chrome at 1280 and 320 px verified visible impeller motion at ×1, the station handover, stationary paused and stopped poses, and matching editor and observer frames. Backward seeks, Restart, stale data and reduced motion behaved as specified. The installed Python shaft example reproduced all four reference phases in RK4 and Dormand–Prince 5(4).

Both valve markers matched full, half and closed measured positions without changing equipment hit targets. At 1 s, XV-201 showed half opening in Live and full opening at accepted index 64. Browser and installed Python round trips preserved motion settings through edit, grouping, rename, detachment and Undo. Restricted SVG validation and the bounded Mimic read path passed.

Verification passed 261 Rust tests including C and WebAssembly, 156 Node tests, 92 Python client tests, three benchmark validators and nine matched CPU and Metal traces. The 1,040-row station replay passed and all 28,896 compared binary64 output values matched the earlier implementation.
