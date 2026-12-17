# 0082 · Show process equipment and readings on the Mimic

**Status** Done

**Dependencies** [0045](0045-equipment-symbols.md), [0046](0046-live-symbol-states.md), [0064](0064-operator-panel.md), [0078](0078-model-time-playback.md), and [0081](0081-mimic-workspace.md).

## Description

A process overview needs to show physical relationships directly. The author needs to place equipment, draw routes and choose readings without editing the executable graph.

## Goal

Author tanks, pumps, valves, pipes, numeric readings, gauges and lamps that follow confirmed Live or Playback data in the editor and server observer.

## Proposed approach

### Saved items and rendering

Extend the version-1 Mimic schema with seven kinds. Reuse the existing stable ID, item name, integer artboard box and layer order. Each new kind accepts one optional scalar source and an optional unit string of up to 48 UTF-8 bytes. A source-free item remains useful as labelled artwork. Existing labels, rectangles and separators keep their saved format, rendering and editing. Keep the same 256-item and 256 KiB caps. Extend the shared [Mimic validators](../src/bin/server/mimic/model.js) and [Python validator](../python/rt_sym/mimic.py) rather than adding an equipment file or a model feature. Keep the browser validator self-contained because the native companion already serves it as a dependency of the diagram model module.

Default new scales to zero and one, pump and threshold lamp settings to 0.5, and new lamps to Boolean mode. Use authored finite scales and thresholds with the following visual behavior.

| Kind | Observable behavior |
| --- | --- |
| `tank` | A vessel fills continuously from its minimum to maximum. It shows the actual reading and unit and uses an explicit out-of-scale cue beyond either bound. |
| `pump` | A fixed pump symbol indicates **Running** at or above its threshold and **Stopped** below it. Use text and a distinct glyph or outline as well as color. |
| `valve` | A valve symbol has **Closed**, **Partly open** and **Open** states at or below the minimum, between the bounds, and at or above the maximum. Show the actual opening reading. |
| `pipe` | Draw a continuous route through its waypoints. Positive and negative flow show direction through opposite arrows and a labelled cue. Zero, including negative zero, uses a stopped cue. Missing data uses neutral artwork and an explicit status. |
| `reading` | Show a numeric value and the authored unit. |
| `gauge` | A needle moves from minimum to maximum, clamping geometry at the ends. Show the actual value, unit and out-of-scale cue. |
| `lamp` | A Boolean lamp reads 0 or 1, reporting other numbers as unavailable. A threshold lamp turns on at or above its authored threshold. Use labelled states in both modes. |

Store `minimum`, `maximum` and `threshold` as decimal strings where required by the item kind. This leaves exact compact UTF-8 byte accounting independent of JavaScript and Python number serialization. Document the Python mapping convention with examples such as `"0"`, `"0.0"` and `"1e-7"`. Preserve the string on save and convert it once to binary64 for validation and render use. Accept 1–32 ASCII bytes matching the entire signed decimal form with optional fraction and exponent. Use ASCII digits 0–9, no surrounding whitespace, one or more digits after a decimal point or exponent, no leading zero on a multi-digit integer part, and an optional minus on the significand. The exponent may have either sign. Reject Unicode digits, overflow, and a nonzero significand that converts to zero. Accept finite subnormal values. Treat numerically equivalent strings as equal when checking minimum is strictly below maximum. Use an overflow-safe gauge normalization for unusually wide finite scales and compute statuses from the underlying number. Format the actual unclamped reading separately.

Give a pipe 2–64 ordered whole-unit `points`, stored relative to the item's top-left artboard box. Allow points on its bounds and require consecutive points to be distinct. Moving the pipe translates the whole route. Resizing its box preserves the local points and keeps all of them inside the envelope. Add, remove and edit points from the inspector and drag them using selected waypoint handles. Work in artboard units and reuse the existing transform, snap, cancel and one-history-entry behavior. Draw the fixed route and dynamic direction cue in the same coordinate space. A short segment or a board edge must still yield a finite reachable arrow or visible textual direction. Put a positive arrow on the final segment and reverse its orientation on the first segment for negative flow. The route is user-authored presentation geometry.

Use the same [Mimic renderer and viewport](../src/bin/server/mimic/view.js) for draft, owner and observer. Use built-in, trusted geometry and text only, with neutral draft previews and clear status cues that survive Fit and zoom. Keep waypoint handles separate from item content and visible only in authoring. Do not write telemetry values into saved metadata or redraw the artboard structure on every reading.

### Binding authoring and lifecycle

Use exact source identities. An output source contains a path array, port name, and a one-based lane for a vector. A state source contains a path array and continuous-state member name. Distinguish output and state with a saved `kind`. Reuse [qualified output resolution](../src/bin/server/panel/model.js), [placed occurrence search](../src/bin/server/editor/navigation.js) and the compiled state naming rules. Offer a searchable picker for declared outputs and continuous states from exact placed occurrences. Show the selected path, kind and lane in the inspector. Python saves the same shape. Structural validation accepts a well-formed reference, while the browser checks its availability against the model and run.

Carry known graph identity changes through the Mimic binding in the same draft edit. Use the existing grouping and exposed-port rename plans. Preflight the rewritten scene before committing the structural edit. If a grown path or identifier would exceed the schema or byte cap, report the offending Mimic binding and preserve the whole prior draft and history. Detach bindings when an occurrence, member or lane is removed or no longer resolves in the edited draft. Undo restores the source and its binding together. Recreating the old path alone leaves it unbound. A disabled occurrence keeps its binding, allowing an effective disabled boundary output to remain measurable and dormant interiors or states to report inactive.

### Live and Playback readback

Build a deduplicated plan for the visible scene. For Live use the existing confirmed owner and observer snapshot indices for outputs and states. Show the Live basis and confirmed model time. Reuse confirmed stale-state behavior, including overdue or failed running reads and uncertain run commands. For Playback use the shared [frame projection](../src/bin/server/playback/cursor.js) with the active generation and exact accepted index, including chunking under the frame limits. Display the selected recorded time and index. A visible scene resolves all readings from its current confirmed Live observation or its current complete recorded projection. Distinguish loading, unbound, inactive, uncaptured state, unavailable and stale. A held older value or color cannot appear as current for another frame. [State-bound equipment](../docs/graphical-editor.md#live-equipment-states)

Fence projections and render promotion by attachment, generation, mode, frame and visible scene. Stop Mimic-specific reads while hidden. Switching into a static-only scene adds no source query. Use the existing mode transitions and clear held graphics on Restart or new attachment. Keep the static renderer usable with older diagrams. If a new browser asset becomes a transitive dependency of the native companion, extend and exercise its actual HTTP asset chain. The native companion keeps its existing observer workflows.

## Acceptance criteria

- [x] In real Chrome and with public Python, author two similarly named bound tanks, one reading a continuous state and one a scalar output, and place every other kind. Use a pipe with three or more waypoints. Drag a waypoint at nonunit zoom and change one from the keyboard. Check snap, edge contact, whole-route move, rejected duplicate consecutive points, cancellation and one-step Undo. Compare authored positions and route after Fit, zoom and browser–Python Save/Open including at 320 CSS px.
- [x] Prove empty, intermediate, full and out-of-scale tank and gauge behavior, forward, stopped and reverse flow, independent pump and valve states, and Boolean and threshold lamp behavior. Verify actual unclamped values, units and text or shape cues. Check exact threshold equality, negative zero, a finite extreme scale spanning both signs, and consistent validation and byte caps in Python and the browser. Include `"0"`, `"0.0"`, `"1e-7"`, an ASCII subnormal, overflow, underflow, Unicode digits and trailing whitespace.
- [x] Check literal punctuation in qualified paths, repeated subsystem occurrences, a vector lane and a state with no matching output. Rename an exposed port and group a bound placement, then verify exact binding preservation and history. At the metadata cap, try a rename or grouping that lengthens its selector and check the invalid edit cannot be saved and the previous draft still works. Deleting a source detaches the binding and recreating its name leaves it unbound. Compare dormant sources and effective disabled boundary outputs.
- [x] Observe the same Mimic as owner and standalone reader at one Playback position and compare all visible indicators. In Live, a paused edit updates the confirmed reading at the same timestamp. At that time Playback still shows the prior accepted reading until a later row is selected. Exercise uncaptured state, stale reads, switching away, Restart, different runs, and delayed Live and frame replies. An older response cannot repaint a new view. Static 0081 scenes retain their appearance and need no additional source queries. Verify native companion asset loading and normal read-only observation.

## Verification

Chrome at 1,280 and 320 CSS px exercised all seven kinds, exact output and state sources, nonunit-zoom waypoint editing, and browser–Python Save/Open. Grouping and exposed-port renaming preserved exact identities, and growth beyond the compact byte cap left the prior draft intact. Deleting a source detached it through name reuse. The independent narrow-screen waypoint and readback checks passed on rerun. Narrow pipe labels can abbreviate the secondary value, with the full value in the tooltip and the direction shown separately.

Independent comparisons covered 392 equipment schema cases, 72 Live and Playback reading pairs, and 552 finite scale readings. Delayed replies, partial projections and run changes kept old values out of the current scene. Static scenes retained their appearance. The native companion served the Mimic validator dependency and displayed 2.8987432365 rad/s at 0.375 s from the C motor host.

Independent review approved the frozen implementation. The locked build, 260 Rust tests including native C and WebAssembly, 139 JavaScript tests, 80 Python tests, benchmark validation and nine matched CPU and Metal comparisons passed.
