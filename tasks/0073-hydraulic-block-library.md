# 0073 · Add reusable hydraulic library blocks

**Status** Done

**Dependencies** [0047](0047-library-sections.md), [0051](0051-python-block-library.md), [0063](0063-subsystem-parameters.md), and [0068](0068-equation-functions.md).

## Description

Tank and pump exercises should start with recognizable reusable components instead of four new equation definitions in every document.

## Goal

Ship a small Hydraulics section with a tank, pump, adjustable valve and linear resistance that users can inspect, wire and tune.

## Proposed approach

Use ordinary editable equation templates in the existing **Hydraulics** section of the shared `python/rt_sym/block_library.json`. The server embeds that catalog and the Python wheel ships the same file. Set `library_section` to `Hydraulics` on the copied definitions so they remain easy to find after placement. The existing authoring and execution paths can represent all four models without dedicated built-ins. Show ports and parameters with units in a guide linked from graphical authoring and Python. Use head in m, flow in m³/s, `area` in m² and `r` in s/m². The command and opening inputs are dimensionless. [Block library and model authoring](../docs/design.md#authoring-a-model)

- **Tank**, `hydraulic_tank`, takes `qin` and `qout`, has `area=1` and initial state `h=0.5`, and exposes output `h`. Use separate source lines `h' = (qin - qout)/area` and `h = h`. The latter reads the state and publishes its level as a signal.
- **Pump**, `hydraulic_pump`, takes `command` and `head_rise` and has `shutoff_head=3` and `r=1`. Its forward-only curve is `q = min(1,max(0,command))*max(0,shutoff_head-max(0,head_rise))/r`.
- **Adjustable valve**, `hydraulic_valve`, takes `opening` and `head_drop` and has `r=2`. Use `q = min(1,max(0,opening))*max(0,head_drop)/r` for one-way flow.
- **Linear resistance**, `hydraulic_resistance`, takes `head_drop` and has `r=2`. Use `q = head_drop/r` for signed flow. All three flow templates expose `q` and have empty initial state.

Use positive tank area and resistance, nonnegative shutoff head and physically meaningful initial level. These are operating assumptions for editable equations. Ordinary finite-value and division checks apply to settings and instance overrides, including writes through existing parameter owners. State the limitations of ideal storage, with the user responsible for avoiding empty and overflow conditions. Connect explicit scalar heads and flows. Tank storage breaks feedback through the rates, while direct-flow algebraic loops fail diagram checking. [Feedback semantics](../docs/design.md#feedback-semantics)

## Acceptance criteria

- [x] At head rise 1 and command 1, the default pump gives 2 m³/s. Command 0 or head rise 4 gives zero. Negative head rise −2 and command 0.5 give 1.5 m³/s. Head drop 2, valve opening 0.25 and default resistance give 0.25 m³/s. A head drop of −2 gives zero through the valve and −1 m³/s through the signed resistance.
- [x] With area 2, `h(0)=1`, `qin=3` and `qout=1`, verify `h(0.5)=1.5 m` within 1e-12 and independent state for a second placement. Connect a tank, the default pump and a fully open default valve using the same level as head rise and drop. A level-2 tank remains at level 2. From level 1 and area 2, a single 0.5 s step gives `h=11/8` for Euler, `43013/32768` for RK4 and `68823797/52428800` for Dormand–Prince within 1e-12. For the adaptive witness set all widths to 0.5 s, `abs_tol=1e-5` and `rel_tol=0`. Reject a direct instantaneous loop and a zero denominator with a qualified error. Reject a paused zero-area edit without changing accepted state or trace.
- [x] Materialize all four starters in Chrome and an isolated installed Python wheel without authoring network requests from Python. Compare declaration fields and equation source, then edit a copied definition and reopen the browser-saved model in both clients. Check accepted readings in Rust, native C and Wasm with corresponding fixed solver widths. Python starter discovery and old diagram formats remain usable.

## Verification

The head and command checks covered clamping, forward-only flow and signed reverse flow. Euler, RK4 and Dormand–Prince matched the three one-step references. The equilibrium stayed at 2 m through 16 s. Adding signed flow `(h−3)/2` to the outlet of the area-2 tank with initial level 1 gives `h(t)=2.25−1.25exp(−t)`, and Dormand–Prince reported 1.491836675359 m at 0.5 s with both tolerances at 1e-12 and maximum step 0.1 s. Direct loops and zero denominators produced qualified errors, and a rejected zero-area edit preserved the accepted readings.

Chrome at 320 and 1280 px placed and edited the equation starters. The actual downloads reopened in an isolated Python wheel and Chrome. The offline wheel matched the catalog and all 23 earlier starters matched the baseline. Native C and Wasm reproduced fixed-step readings from the saved circuit. Passed 242 Rust checks including C and Wasm, 123 JavaScript checks, 60 Python checks, three benchmark validation tests and nine matched CPU/Metal comparisons.
