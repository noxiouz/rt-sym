# 0039 · Make orthogonal signal wires easier to follow

**Status** Done

**Dependencies** [0012](0012-graphical-editor.md), [0021](0021-save-diagram-layout.md), [0022](0022-draft-undo-redo.md), [0023](0023-multiple-block-selection.md), [0034](0034-mux-demux-vector-wires.md), and [0037](0037-cascaded-dc-motor-demo.md).

## Description

The DC motor has a readable left-to-right cascade, but its feedback wires and Scope taps accumulate in the same gutters. The current router chooses bends for each connection independently. In the existing 1280 × 800 run view, the two motor angle connections run just 3 CSS px apart for about 647 px. Several different signals also run closely in parallel, and a crossing looks much like a branch.

## Goal

Make sources, returns and fan-out branches traceable at existing block positions, including on saved user diagrams and in the motor run view.

## Proposed approach

Improve routing before adding a separate Auto layout action. A placement-only change would still duplicate branches and leave ambiguous crossings on fixed or saved diagrams. A spring layout can distribute cards, but it gives little control over the direction of the forward path or the placement of feedback and Scope taps. A deterministic layered layout with feedback gutters and real port geometry is a better fit for the later placement work. This ticket uses the current block positions, including the existing fallback for missing positions.

Route from the rendered port and card geometry in diagram CSS coordinates. Plan the visible graph as source nets keyed by the exact output endpoint, including vector ports. Establish a route to a main destination and attach additional destinations to its segment tree where useful. Favor short forward paths and reserve room for return channels. Route Scope taps as branches and preserve each input's arrow. Keep a stable priority and tie order, separate from the saved connection list. Identical geometry should yield identical routes. When zoom or viewport dimensions change the available gutters, keep the wires attached to their ports.

Use a bounded search over orthogonal tracks at port approaches, obstacle edges and usable gaps. Keep the straightforward route for open connections and search more tracks when cards or existing nets block a useful path. Optimize for clear card bodies and distinguishable nets before reducing crossings, bends and length. Give different nets parallel clearance where available, including separate tracks along the long feedback spans. Limit work by geometry and graph size so a large canvas does not produce a pixel-sized search. During dragging, coalesce redraws and keep attachment responsive. For coincident or tightly constrained manual placements, use a deterministic fallback that still represents each connection.

Paint each shared segment of a source net once. Use a dot where that net branches and a small break on one wire at a disconnected crossing. Keep all drawn segments horizontal or vertical. Place each input arrowhead where it can be seen on the approach to the card, including with an opaque card and the thicker vector style. Keep the normal palette restrained. Hovering or focusing a connected port highlights its source and every destination, and the rest of the diagram stays visible. A connected port in the run view can receive focus for inspection. This must coexist with draft wiring, native touch scrolling, marquee selection and Scope opening from its block.

Routing is derived view state. Reuse existing layout history and save behavior so a completed drag is one layout action and reopens with the same routes at the same geometry. Entering or leaving the run view, focusing ports and redrawing wires create no history actions. Route from the current graph in a subsystem, using the existing named endpoints. The change applies to all diagrams through the same router.

## Acceptance criteria

- [x] Unit-check a direct chain, a return around intervening cards, a scalar or vector output with multiple destinations, and intersecting unrelated wires. When there is room, wires clear card interiors other than their own terminal attachments and enter inputs horizontally from the left. Different-source crossings have a visible break and no junction dot. A shared fan-out segment draws once, with dots only at its actual branches and an arrow at each destination. Check exact endpoint identity with punctuation and two output ports on one card. Include a near-eight-pixel passage and an overlapped manual layout that still produces finite routes for every connection. Verify deterministic geometry and bounded work on a larger graph with widely spaced coordinates.
- [x] Compare real Chrome before and after at 1280 × 800 on the checked-in motor using the same coordinates and canvas. Keep its three aligned forward connections direct and the motor voltage path traceable. The motor angle returns and measurement tap visibly share a trunk, and the speed output is visibly traceable to both the Speed Loop and the Speed Scope. Show the ordinary view with no port highlighted. Report duplicate and crowded segment lengths using the same route geometry and method in both versions. For different nets, sum the overlapping length of parallel centerlines less than 8 CSS px apart outside the terminal approaches. Reduce that length by at least one third on this fixture and keep all 14 destination arrows within the existing canvas. Capture the view again with the speed net highlighted and verify its exact source and two destinations.
- [x] At a narrow width around 390 CSS px, scroll the canvas and check that arrowheads, crossings and junctions stay attached and readable. Check a resize or zoom and a changed port position. With pointer and keyboard, trace one net in the draft and active run. Drag a block and marquee over the wire layer without intercepting normal clicks, and verify one-step Undo/Redo and Save/Open restore the expected routes and positions. Include a reused subsystem graph and a vector wire. Open Scope from its card as usual. After returning to draft and moving a block, confirm the existing motor Scope still shows index 3,072 of the same run and a model edit still invalidates it.

## Verification

- Unit and Chrome checks covered true source branches, disconnected crossings near input arrows, long card-clear returns, and distinct scalar and vector endpoint identities. Chrome retained all 1,534 tips on a 1,024-card diagram through drag and Undo. Tightly constrained manual diagrams use bounded fallback routing.
- At 1280 × 800, the motor kept its original 909 × 494 CSS px canvas, three direct forward paths, 14 arrows and six true junctions. Different-source crowding fell from 433 to 0 CSS px and same-source exact overdraw from 109.46875 to 0 CSS px, using the same 8 px terminal exclusions in both versions. The angle used one shared trunk and the highlighted speed wire reached both Speed Loop and Speed Scope.
- Real Chrome verified narrow touch scrolling, resize and zoom, nested graphs and vector fan-out, pointer and keyboard tracing, marquee, drag history and Save/Open. The motor Scope retained index 3,072 through a layout move. Replacing a connection invalidated that association.
- Strict Clippy, formatting and links passed. The locked suites passed 145 Rust tests including 18 native C host tests, 39 Python client tests, 45 JavaScript tests, three benchmark validation tests and the release 256-axis checks.
