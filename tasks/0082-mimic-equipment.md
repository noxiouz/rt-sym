# 0082 · Show process equipment and readings on the Mimic

**Status** Open

**Dependencies** [0045](0045-equipment-symbols.md), [0046](0046-live-symbol-states.md), [0064](0064-operator-panel.md), [0078](0078-model-time-playback.md), and [0081](0081-mimic-workspace.md).

## Description

A process overview needs to show physical relationships directly. The author needs to choose readings and place equipment without changing the executable graph.

## Goal

Author a process schematic with tanks, pumps, valves, pipes, readings, gauges, and lamp indicators that follow confirmed Live or Playback data.

## Proposed approach

Add built-in, reusable equipment graphics to the Mimic palette with an operator overview aesthetic. A tank shows clamped fill with a numeric level and unit when bound. A pump or valve shows its authored status mapping using visible shape and text cues as well as color. A pipe is an ordered polyline with editable waypoints. Its end arrow and status distinguish positive, zero and negative measured flow. Pipe items store artboard geometry separately from solver connections. Show the actual value outside a gauge or tank scale while clamping its geometry. Support separate text labels, numeric readings and Boolean or threshold lamps with a legible author preview.

Use the exact qualified instance, member and optional one-based lane model from [operator instruments](../docs/graphical-editor.md#build-an-operator-panel). Allow a scalar output or a continuous state where the control palette supports either. Use a searchable picker with explicit kind and concrete occurrence, plus unit and scale inputs validated in both the browser and Python. Preserve source identity under known port renames or grouping moves and make a lost source visibly unbound until repaired, even if its old name is recreated. A missing or disabled internal source is unavailable. An effective signal at a disabled boundary remains valid.

Project distinct sources together from the active session. The Live Mimic reads confirmed current signals and states and labels that basis. Playback reads the selected accepted frame and uses its recorded time. List readbacks and rendered flow indicators use the same frame per mode. Surface stale, loading and unavailable states without leaving an earlier color or value presented as current. Suspend hidden workspace projections. Keep artboard and scene stable when switching mode and preserve scene-only edits in one undo history. [State-bound equipment](../docs/graphical-editor.md#live-equipment-states)

## Acceptance criteria

- [ ] In the browser and with Python, place and link two similarly named tank occurrences, one using its output and one its continuous state, with pump, valve, bent pipe, numeric reading, gauge and lamp. Compare pointer and keyboard waypoint edits and Save/Open with the authored dimensions intact.
- [ ] Demonstrate empty, intermediate, full and out-of-scale fill, forward/stopped/reverse flow, and independent pump/valve states. Check that state cues are distinguishable by visible label or shape as well as paint. Check unavailable values, a lost binding, disabled internal and effective boundary values, and vector lane selection.
- [ ] Review the same Mimic as an owner and read-only observer at the same accepted Playback frame, then Go Live. A paused edit updates only the Live Mimic reading until a new accepted row appears. Delay an older seek or Live response and verify that it cannot repaint a newer mode, run or cursor.
