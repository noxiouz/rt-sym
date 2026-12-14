# 0076 · Demonstrate automatic standby in a pumping station

**Status** Open

**Dependencies** [0045](0045-equipment-symbols.md), [0064](0064-operator-panel.md), [0065](0065-operator-controls.md), and [0070](0070-discrete-control-blocks.md) through [0075](0075-event-alarm-journal.md).

## Description

A pumping station combines storage, equipment controls and a reproducible failure. Users need one complete model they can open, operate and study.

## Goal

Show primary pump operation, loss of flow, automatic standby, demand recovery and valve adjustment using the delivered diagram tools, panel, Scope and journal.

## Proposed approach

Ship one legible saved diagram and one experiment plan, a linked guide and a reproducible Python check using the public client. Use the existing guarded example loader for `/editor?example=pumping-station`, prefill event-aware RK4 with nominal width `1/64 s`, and give a short Create run and Run until 3.5 s walkthrough. Leave the example paused until the owner starts it. Keep ordinary Open JSON plus Open experiment usable. Save root and subsystem layouts around reusable library definitions. Use one pump definition with separate instances and equipment tags. Keep the command path and the measured head and flow visible in Scope and show accepted level, flow and pump status in the panel. A named Constant wired to the valve opening gives its operator knob an adjustable owner. [Simulation server and clients](../docs/design.md#simulation-server-and-clients)

Model one delivery reservoir at `h(0)=0.5 m`, area 1 m², with a fixed upstream head datum and a drain valve at resistance 2 s/m² and opening 1. Each pump has shutoff head 3 m and resistance 1 s/m². With the level in the demo range, either running pump delivers `3−h` m³/s and the fully open valve drains `h/2` m³/s. Feed `−h` to the demand relay, with upper threshold −0.8 m and lower threshold −1.5 m. The primary runs when demanded and available. The standby runs only during demanded primary unavailability after 0.5 s of sustained loss. Gate actual commands to prevent simultaneous flow and to stop standby immediately when demand clears or availability returns. Schedule only primary availability at 0.5 and 2.5 s. Bind a named primary-loss alarm to the exact negated availability output. The controller decides which pump runs. Show the simplified hydraulic assumptions and limits in the guide. [Starter block declarations](../docs/design.md#starter-block-declarations)

## Acceptance criteria

- [ ] With event-aware RK4 and the specified width, compare level at 0.5 s, 1 s and 2.5 s against `1.2914501709`, `1.0057824044`, and `0.8909928341` m within 2e-7 m. The reference follows `h'=3−1.5h` when pumping and `h'=−0.5h` otherwise. Primary loses flow at 0.5 s, standby starts at exactly 1 s, then stops near 1.4582319956 s at 1.5 m. At restoration demand remains off. The primary resumes near 2.7154493144 s at 0.8 m. Check localized times within 2e-7 s, correct alarm and journal order, and no simultaneous flow at any accepted row.
- [ ] In actual Chrome at desktop and 320 px, run the direct example to 1 s, compare the panel and Scope, jump from the primary-loss journal entry and Back, then continue to 3.5 s. In a separate run, pause at 1 s and change opening from 1 to 0.5. The confirmed setting changes immediately, while the recorded valve flow remains about 0.5028912 m³/s. The live inspector reads about 0.2514456 m³/s and the next accepted readings reflect the new opening. Verify layout and both saved artifacts round-trip.
- [ ] Replay from the public Python workflow and compare Chrome's unedited model and plan with the checked-in files and their accepted sequence. An adaptive repeat exhibits the same controller chronology within reported numerical tolerance. With the model unchanged, shorten the outage to `[0.5,0.75)` s in the plan. The primary resumes at 0.75 s with demand still on, and the standby never starts. Verify fixed native C and Wasm agree with the server in ordinary boundary-only mode without the separate experiment. Document which results require the event-aware server.
