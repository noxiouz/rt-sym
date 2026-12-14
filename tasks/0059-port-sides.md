# 0059 · Choose a side for each block port

**Status** Done

**Dependencies** [0021](0021-save-diagram-layout.md), [0022](0022-draft-undo-redo.md), [0034](0034-mux-demux-vector-wires.md), [0039](0039-readable-orthogonal-wiring.md), [0040](0040-feedback-aware-auto-layout.md), [0042](0042-compact-diagram.md), and [0054](0054-subsystem-ports.md).

## Description

Inputs always appear on the left and outputs on the right. Some panel diagrams need other approaches to keep wires readable. [Editor and routing design](../docs/design.md#simulation-server-and-clients)

## Goal

Choose left, right, top or bottom for each placed input and output independently. Keep the existing connection and the direction of signal flow.

## Proposed approach

Add **Port side** to the draft terminal actions for wired or unwired ports. Use the existing pointer and keyboard entry points and return focus to the terminal after moving it. Save sparse preferences on the placed instance under `appearance.port_sides`, keyed by input or output and exact port name. Rotating a whole block moves every terminal. A definition-wide setting couples placements whose neighbors differ. Both presentations use the same choices, with inputs on the left and outputs on the right by default.

Size each edge for its measured terminals. Keep type, direction and names accessible when labels are compact. Route from measured anchors with an outward lead perpendicular to each edge, and orient arrows into their destination edges. Extend the existing orthogonal router's crossing, junction and obstacle rules to both axes. Reserve clearance at the canvas boundary without changing saved card positions. Keep Auto layout based on measured card bounds and align horizontal flow where the chosen sides permit it.

Record each change as one appearance edit. Preserve the signal pin and retained Scope. Existing files use the default sides. Ignore malformed and stale settings. Copy and grouping preserve sides for retained placements. Rewrite exact keys on a subsystem port rename and discard removed keys so reusing a name starts at its default.

## Acceptance criteria

- [x] Check all side pairs in the router, including same-side routes, a vertical straight wire, return wiring, fan-out, crossings and boundary clearance. With room to route, leads and arrows meet the requested edges outside card interiors. Legacy default routing still passes. A large mixed-side graph has finite routes and bounded work.
- [x] In Chrome move connected and unwired ports with pointer and keyboard in Full and Compact. Include a vector fan-out, a reused subsystem with different placement choices, and a card with 12 or more ports on one edge. At narrow width and non-unit zoom verify wiring, focus, tracing, port actions and Auto layout without overlapping terminals.
- [x] Check Undo/Redo, default reset, Save/Open, Python round trip, copy, grouping, and subsystem rename/removal. Confirm the same named samples, model connections and bindings. Keep the retained Scope and pinned signal through side changes. Open a model without preferences and one with malformed preferences.

## Verification

- Router and Chrome checks covered all 16 edge pairs, boundary return legs after Fit, and legacy default routing. The 1,024-card mixed layout retained all 1,534 arrows in both presentations. At 320 and 390 CSS px, Chrome verified terminal visibility, focus, wiring and Auto layout, including a 12-port edge at 125% zoom.
- Save/Open and the Python round trip preserved per-placement choices. Chrome verified exact subsystem renames, removal and default reset, copy, grouping, Undo/Redo and malformed metadata handling. Side changes preserved the connection and binding data, retained Scope and signal pin. [Editor workflow](../docs/graphical-editor.md#build-and-save-a-diagram)
- The motor with 37 side preferences matched all 43,022 signal values and nine final states exactly in each solver. The 100 JavaScript, 159 Rust, 49 Python and three benchmark validation tests passed, along with nine matched CPU/Metal traces.
