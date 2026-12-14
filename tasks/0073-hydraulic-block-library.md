# 0073 · Add reusable hydraulic library blocks

**Status** Open

**Dependencies** [0047](0047-library-sections.md), [0051](0051-python-block-library.md), [0063](0063-subsystem-parameters.md), and [0068](0068-equation-functions.md).

## Description

Tank and pump exercises should start with recognizable reusable components instead of four new equation definitions in every document.

## Goal

Ship a small Hydraulics section with a tank, pump, adjustable valve and linear resistance that users can inspect, wire and tune.

## Proposed approach

Use ordinary editable equation templates in the shared offline catalog. This exposes the assumptions in the existing editor and Python, and reuses numeric, adaptive and standalone evaluators. Dedicated built-ins would only be warranted for physical behavior the equations cannot express. Use explicit scalar signals for head `h` in m, volume flow `q` in m³/s, surface area `area` in m² and linear hydraulic resistance `r` in s/m². Describe each port and parameter with those units in the library help or a linked guide. [Block library and model authoring](../docs/design.md#authoring-a-model)

- **Tank** stores level `h`, reports it directly, and integrates `h' = (qin - qout)/area` from an editable initial level.
- **Pump** gives `q = clamp(command,0,1) * max(0, shutoff_head - max(0,head_rise))/r`, using the new functions to write the clamp. Its linear fixed-speed curve has a forward-only outlet. The station supplies run or stop as the command.
- **Adjustable valve** gives `q = clamp(opening,0,1) * max(0,head_drop)/r` for a one-way valve.
- **Linear resistance** gives signed `q = head_drop/r`.

Use positive tank area and resistance, nonnegative shutoff head and physically meaningful initial level in the documented operating range. Defaults and examples satisfy those assumptions. The ordinary equation numerical checks apply to user edits. Keep the limitations visible, including ideal storage, no enforced empty/overflow invariant, and no automatic pressure or flow network solve. Tank storage breaks the feedback from its level to rates. An algebraic loop of direct-flow blocks still fails diagram checking. [Feedback semantics](../docs/design.md#feedback-semantics)

## Acceptance criteria

- [ ] At head rise 1, shutoff head 3, pump resistance 1 and command 1, obtain 2 m³/s. Command 0 or head rise 4 gives zero. Head drop 2, valve resistance 2 and opening 0.25 give 0.25 m³/s. A head drop of −2 across resistance 2 gives −1 m³/s.
- [ ] With area 2, `h(0)=1`, `qin=3` and `qout=1`, verify `h(0.5)=1.5 m` within 1e-12 and independent state for a second placement. A level-2 tank fed by the specified pump and drained through the fully open valve at resistance 2 remains at level 2. Reject an instantaneous loop and a zero denominator with a qualified error.
- [ ] Materialize all four starters in Chrome and the installed Python package and compare the declarations and reopened model. Check accepted readings with fixed and adaptive Rust, and fixed native C and Wasm as supported by the same declarations.
