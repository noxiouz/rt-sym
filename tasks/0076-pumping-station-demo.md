# 0076 · Demonstrate automatic standby in a pumping station

**Status** Done

**Dependencies** [0045](0045-equipment-symbols.md), [0046](0046-live-symbol-states.md), [0064](0064-operator-panel.md), [0065](0065-operator-controls.md), [0070](0070-discrete-control-blocks.md), [0071](0071-localize-threshold-events.md), [0072](0072-run-until.md), [0073](0073-hydraulic-block-library.md), [0074](0074-experiment-schedule.md), and [0075](0075-event-alarm-journal.md).

## Description

A pumping station combines storage, equipment controls and a reproducible failure. Users need one complete model they can open, operate and study.

## Goal

Show primary pump operation, loss of flow, automatic standby, demand recovery and valve adjustment using the delivered diagram tools, panel, Scope and journal.

## Proposed approach

Ship `examples/pumping_station.json`, `examples/pumping_station_experiment.json` and one guide linked from the README. `/editor?example=pumping-station` intentionally selects both assets from the matching `pumping-station.json` and `pumping-station-experiment.json` example routes. Validate them together under the existing guarded loader, then publish the draft and its visibly attached fault plan in one operation. Preserve newer edits and setting choices. A failed load reports the error without applying a partial pair. Generic **Open JSON** opens only the diagram. For manual replay, open the separate plan and use **Review attachment**. Prefill event-aware RK4 at `1/64 s` with a 512-step budget. The owner chooses **Create run**, then **Run until** 1 s and later 3.5 s. [Simulation server and clients](../docs/design.md#simulation-server-and-clients)

Use the hydraulic starters inside small wrappers. At root use `Reservoir / h`, `Primary pump / q`, `Standby pump / q` and `Outlet valve / q` as stable measurement names. Share one pump wrapper definition, with equipment tags P-101 and P-102 and Boolean `running` derived from positive delivered flow. The outlet wrapper exposes both flow and `opening`. Tag it XV-101 and bind its icon and operator knob to the actual opening and the exposed owner of the named opening Constant, respectively. Save legible root and subsystem positions, with separated command, flow and return routes and nearby Scopes for level in m and measured flows in m³/s. The panel shows accepted level, flow and pump status separately from the confirmed knob setting. [Starter block declarations](../docs/design.md#starter-block-declarations)

Model one delivery reservoir at `h(0)=0.5 m`, area 1 m², with a fixed upstream head datum and outlet resistance 2 s/m² at opening 1. Each pump has shutoff head 3 m and resistance 1 s/m². Either running pump delivers `3−h` and the valve drains `h/2` m³/s in this range. A Tank inside the reservoir wrapper integrates the two pump flows added together minus outlet flow. Feed `−h` to the demand relay with upper threshold −0.8 m and lower threshold −1.5 m. The demand starts on. Primary runs when demanded and available. Standby requires demand, primary unavailability and a 0.5 s on-delay. The same gates stop standby on recovery or end of demand. Schedule only `Station control / primary_available` at 0.5 and 2.5 s. Name the primary-loss alarm on `Station control / primary_fault` and the standby alarm on `Standby pump / running`. Explain the ideal hydraulic operating assumptions and the distinction between restoration of availability and restarting flow.

Use `python -m rt_sym.pumping_station --model … --experiment … --base-url …` from the installed package to replay the same files through public `Diagram`, `ExperimentPlan`, `Client`, samples and journal APIs. For the adaptive repeat use Dormand–Prince with initial and maximum step 0.125 s, minimum 1e-6 s and both tolerances 1e-9. Check the same physical and declared event times. Fixed native and Wasm hosts replay the saved diagram in ordinary boundary-only mode. The experiment and its localized timing belong to the server workflow.

## Acceptance criteria

- [x] With event-aware RK4 and the specified width, compare levels at 0.5, 1, 2.5 and 3.5 s against `(1.2914501709,1.0057824044,0.8909928341,1.3566422021)` m within 2e-7 m. The reference follows `h'=3−1.5h` while pumping and `h'=−0.5h` otherwise. Primary loses flow exactly at 0.5 s, standby starts exactly at 1 s and stops near 1.4582319956 s at 1.5 m. Availability returns exactly at 2.5 s with demand off. Primary resumes near 2.7154493144 s at 0.8 m and stops near 3.2990951393 s. Check localized times within 2e-7 s, alarm and journal order and absence of simultaneous pump flow at every accepted row. The adaptive repeat checks physical times without requiring fixed indices.
- [x] In actual Chrome at desktop and 320 px, open the direct example and confirm the visible attached plan and that Create, advance and stop are explicit. Check the legible saved root and inner layouts, orthogonal feedback routes and keyboard access to the operator panel, Scope and journal. At 1 s compare level and flows across all views and the read-only observer, then Jump to the primary-loss owner and use Back before continuing to 3.5 s. In a separate run, change opening to 0.5 at 1 s. The recorded flow stays near 0.5028912 m³/s, the live flow reads about 0.2514456 m³/s and the next accepted level at 1.015625 s is near 1.032749 m. Explain that Restart keeps the changed opening and use a fresh run for baseline replay.
- [x] Compare actual unedited browser downloads and Python resaves with the checked-in model and plan, including exact IDs, order, bindings and both layouts, and replay the same accepted readings. Exercise a generic Open, a delayed pair overtaken by a draft edit and a failed asset response. With the model unchanged, restore availability at 0.75 s in a copy of the plan. Primary resumes there while demand stays on, standby never starts and the level at 0.75 s is near 1.1397007757 m. Compare Rust server, C and Wasm accepted fields under Euler and RK4 in ordinary mode without the plan.

## Verification

The installed Python example replayed 227 RK4 rows and 55 Dormand–Prince rows, with 12 ordered journal records per run. Levels and localized times matched the independent reference within 6e-9 m and 6e-9 s. The short outage restored primary flow at 0.75 s and kept standby off.

Chrome at 320 and 1280 CSS px matched all 29 accepted outputs and the journal against the RK4 replay. Checks covered saved layouts, keyboard access, Jump and Back, both asset downloads and Python resaves, and guarded loading. At 1 s the half-open valve showed live outlet flow of about 0.2514456 m³/s while the accepted row stayed at 0.5028912 m³/s. Restart retained the edited opening.

Ordinary Euler and RK4 matched exactly across the server, C host and WebAssembly. Locked build, formatting, strict Clippy, 252 Rust tests, 127 JavaScript tests, 65 Python tests, three benchmark validation tests and nine CPU/Metal comparisons passed. [Pumping station walkthrough](../docs/pumping-station.md)
