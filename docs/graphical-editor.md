# Graphical editor

Use the graphical editor to connect blocks, run the model and inspect its signals. If you have a running rt-sym server, append `/editor` to its HTTP address. The default local URL is `http://127.0.0.1:8080/editor`.

To start a local server from a source checkout, run this command from the repository root.

```sh
cargo run --locked --bin rt-sym-server -- --listen 127.0.0.1:8080
```

## Build and save a diagram

Start with a constant input feeding an integrator.

1. On an empty diagram, choose **Blocks** to open the library across the top. Choose **Constant**. The library closes. Click the canvas to place the block.
2. Open **Blocks** again, choose **Integrator** and place it to the right of the constant.
3. Select the Constant output `y`, then the Integrator input `u`. Drag either header to adjust the position of the block.

With the keyboard, press Enter or Space on a library item, then Enter on the diagram. Escape cancels placement. Use **Find** for blocks already on the diagram.

Choose **File → Save JSON** to save the draft, including block positions in the root diagram and shared subsystems. **File → Open JSON** restores those positions and arranges any blocks without a usable position. The editor centers the graph the first time you view it. To start an empty diagram, choose **File → New**.

| To do this | Open |
| --- | --- |
| Browse, import or define a block | **Blocks** |
| Configure the solver, step, event location and state recording | **Run settings** |
| Check the diagram, set project variables, attach a plan or compare scenarios | **Tools** |
| Arrange, copy, group or delete selected blocks | **Edit** |
| Inspect another workspace | **Operator panel** or **Mimic** |

On narrow screens, choose the current workspace name to switch views. Open **View and find** for Find, Full, Compact and Names when they no longer fit on the toolbar. On phones, **File** also contains Undo and Redo. Press Escape to close an open tool and return to its button. Clicking the drawing to dismiss a tool leaves the selection and wiring alone.

In **Blocks**, use **Section** to browse **Basic**, **Logic**, **Electrical**, **Hydraulics**, **Servers**, **Document definitions** and any custom sections in the file. Basic, Logic and Hydraulics contain starters.

**Search blocks** matches names across all sections, ignoring case. Each result shows its section and whether it is a starter or an existing definition. Press Down Arrow or Enter in the search field to focus the first result. If a filter hides the block you were about to place, the editor cancels placement. On phones, the commands to create or import a definition appear below the results.

Place a starter to create a new definition. Place a document definition to reuse its existing parameters, source or subsystem graph.

Use **Section** beside a definition to assign it to an existing section or type a new one, even if the definition has no instances. Section names fit on one line and can contain up to 48 characters after trimming. A blank section or **Document definitions** clears the assignment. Python preserves the optional `library_section` field when loading and saving. Changing the section takes one Undo step and preserves the retained Scope and pinned signals.

The [Python block library](python-client.md#browse-the-block-library) uses the same starters, defaults, and channel and lane limits.

The equation, Transfer Function, and Sampled Signal authoring buttons stay available while browsing or searching. **Scope channels** and **Mux and Demux width** appear above the results whenever their matching starters are shown. Press Tab from search to reach these settings.

### Import a saved definition

Choose **Import definition** in the Block library, pick a local saved diagram, and select the exact definition. The preview shows its inputs, outputs, and which definitions will be added or reused. A conflict identifies the definition and whether its declaration, Full layout, or Compact layout differs. Choose **Import** to add the definitions to the library, then place them normally. For an example, import **Speed control** from the [DC motor model](../examples/dc_motor.json).

The import copies the selected subsystem and its dependencies, including their internal wiring, instance overrides, appearance, and saved positions. The resulting diagram is independent of the source file. Import takes one Undo step and preserves the current diagram view, retained Scope, and pinned signal. Cancelling, encountering a conflict, or selecting a set of definitions already present leaves draft history intact.

### Keep two revisions of a subsystem

Suppose you have placed **Pump assembly** twice from the [three-reservoir station](../examples/three_reservoir_station.json). You have another file where only the **Pump** equation changed. **Make independent** can give one assembly its own wiring, but both assemblies still refer to the same **Pump** through the child named **Pump curve**.

1. Choose **Import definition**, open the revised file and select **Pump assembly**. Inspect the old and incoming equation and the two paths to **Pump curve**. References inside unused definitions appear separately. The same placement paths are available when editing the shared equation.
2. Select **Import alongside** and enter `Pump v2` as the destination ID for **Pump**. The assembly now refers to a different child, so it also needs a new ID.
3. Enter `Pump assembly v2` for **Pump assembly**. Leave the other fields blank. Check that the preview adds two definitions, reuses three and changes no existing placements. Confirm the import.
4. Search the Block library for `Pump assembly v2` and place it. Both the Full and Compact layouts use the new assembly ID. The internal block is still named **Pump curve**. Its definition is now **Pump v2**.

Repeating the same mapping reuses all five definitions. [Preview and import from Python](python-client.md#import-a-definition-from-another-diagram)

### Place several copies of a definition

Choose **Repeat** beside a saved definition. Click blank space for each placement, or press Enter with the canvas focused to place the next block below the existing cards. The toolbar shows which definition is armed. You can scroll or hold Space and drag to pan between placements. Choose **Done** or press Escape when finished. During a pan, Escape first cancels the pan.

Each placement uses the shared definition and starts with its defaults and no instance tag. Every placement has its own Undo step. Ending the mode before placing leaves draft history and any retained Scope intact. Use Copy and Paste to carry an existing placement's overrides and internal wiring.

Open **Edit** and choose **Auto layout** to arrange the current draft from left to right, with room for feedback and Scopes near the signals they observe. Inside a subsystem, it arranges that shared definition. **Undo** restores the previous positions in one step. Close **Inspector** to recover the space while keeping the current selection. Open it again from the right end of the diagram toolbar. In a narrow window, select a block and choose **Inspector**. The properties open below the drawing or beside it in a short, wide window. Scroll the properties to reach more fields. Reopening the same block keeps your place. Selecting another block starts at its heading. In a wide bottom pane, Tab follows pairs of fields from left to right. Press Escape to close the pane and return to its button.

Choose an output and then an input to connect them. You can also drag from an output to an input. Connecting to an already driven input replaces its previous driver. Wires use right-angle turns and an arrow into each input. A dot marks where a signal branches. A small gap at a crossing identifies separate signals. Hover over any connected port or focus it with Tab to highlight that signal's output and all of its inputs. Tracing also works during a run.

Right-click a port or focus it and press Shift+F10 to open **Port actions**. In a draft, choose a **Port side** and select **Apply side**. Inputs default to the left and outputs to the right. Choose **Default** to restore that edge. Each placed terminal has its own choice, which Full and Compact share. Moving a port keeps its wire, signal direction, pin, and retained Scope. One Undo reverses the move.

To remove one branch, activate its driven input with no output selected. The port actions show its immediate driver. Choose **Disconnect input**. The signal's other receivers keep their wires. Activating a Scope input for branch editing leaves its plot closed.

When an edit changes a shared subsystem, the confirmation shows the exact input and any inlet it will detach. Filter the affected occurrences or choose **Show more** to inspect them. **Apply to all occurrences** updates the shared definition. A detached inlet keeps its other targets and outer wires. The inlet remains in the interface when its final target is removed.

One Undo reverses a successful branch edit. Escape, **Cancel**, and an unchanged connection preserve Undo, Redo, any pinned signal, and any retained Scope. Input edits are available in draft view.

Choose **Insert block** from a driven input's port actions to split that branch. The chooser shows compatible starters and saved definitions with one input and one output. Choose a block, then use the suggested position or click a free spot on the diagram. The existing cards stay in place. In a shared definition, confirm the affected occurrences before the block and its two connections are added. The editor checks incoming drivers and sibling bindings throughout the saved document. The complete insertion takes one Undo step.

Starter block symbols appear next to their type names. Select a block header to inspect and edit its numeric parameters or initial state. The inspector shows definition defaults separately from instance overrides. Clear an override to use its definition's value.

Choose **Sine** in the Block library for a periodic reference or disturbance. Wire `y` to another block or a Scope. The starter uses amplitude 1, frequency 1 Hz, phase 0 radians, and offset 0. The effective frequency must be nonnegative. Amplitude and offset can have either sign. Frequency zero gives a constant determined by the phase, and amplitude zero gives the offset. The waveform uses model time. Choose a step substantially smaller than its period to see the curve clearly in Scope. Paused edits change the live output at the current time and preserve recorded samples. Restart evaluates the effective parameters at time zero.

Choose **Sampled Signal** in the Block library, give the definition a name, and enter or paste one time/value pair per line. Separate the columns with a comma, spaces, or a tab. The starting table is a triangle with points `0, 0`, `0.5, 1`, and `1, 0`. Use **Linear** to connect the points with ramps or **Hold** to keep each value until the next point. Select **Save definition**, place it from **Document definitions**, and wire `y` to a block or Scope. Both modes use the endpoint values before and after the table. Choose a fixed step that resolves the shortest changes you need to see. Scope plots accepted times, so an off-grid point may not appear.

Use **Edit definition** in the library or inspector to reopen the table. One **Undo** reverses the shared edit. Overrides from Python or saved JSON remain in force, including on instances inside subsystems. Keep the default time at each overridden row and keep every instance's effective times increasing. The inspector shows the effective mode, point count, time span, and override count. Table settings stay fixed during a run.

For the small integration check, place a constant and an integrator, wire `constant / y` to `integrator / u`, set the source value to 2 and the integrator initial value to 0, and choose **Save JSON**. The downloaded file is a complete version-1 model. **Open JSON** accepts models saved by [Python](python-client.md), including equation source and shared subsystem definitions.

Use **Saturation** to limit a signal to a fixed interval. Wire the signal to `u` and use `y` for the limited output. The starter uses `lower = -1` and `upper = 1`. Set new limits in the inspector's definition defaults or instance overrides. **Create run** identifies the instance if its limits are inverted. Equal limits are valid. In a paused run, each limit edit must keep the interval ordered. To move an interval upward beyond its old limits, raise the upper limit first.

Use **Dead Zone** to ignore a band of input values and return the excursion beyond the nearer limit. The starter uses `lower = -1` and `upper = 1`. For an asymmetric example, set `lower` to −2 and leave `upper` at 1. With an input of −3, 0, or 3 on `u`, the output on `y` is −1, 0, or 2 respectively. The same inspector fields and paused edit rules apply.

Choose **Transport Delay** in the Block library and place it on the schematic. Wire the signal to `u` and connect `y` to the next block or a Scope. The starter uses a `delay` of 1 model second and an `initial` output of 0. Set effective values in the draft inspector. With a fixed solver, choose a step no greater than the shortest enabled delay. With Dormand–Prince, set the minimum at or below that delay. The solver shortens proposals to fit active, unheld delays. The output stays at `initial` until the delay first reaches the run start. It then follows the accepted input history, with linear interpolation between samples. Both fields are read-only during the run. Use **Return to draft** to change them. **Restart** starts a fresh history with the same settings and samples the current input at time zero.

Choose **Unit Delay** (`z⁻¹`) to pass the input from the preceding accepted step. Wire the signal to `u` and use `y` in a feedback loop or a Scope. The starter outputs `initial = 0` at startup and restart. To change that value, set a definition default or an instance override in the draft inspector. The field is read-only during the run. When you edit an upstream parameter while paused, the value already captured at that timestamp still feeds the next output.

Choose **Transfer Function** in the Block library. Enter a definition ID and comma-separated numerator and denominator coefficients in descending powers of `s`. For `1/(s + 1)`, enter `1` and `1, 1`. Choose **Save definition**, then select its library entry and click the diagram or press Enter to place it. Wire the input to `u` and use `y` as the output. The inspector shows the coefficients by exponent and the continuous states `x0`, `x1`, and so on. An instance can override declared coefficients and state defaults in the draft. Coefficients are read-only in a run.

Use **Edit definition** in the library or inspector to reopen the list editor. The change applies to all instances that share the definition, including those in subsystems. The validator checks effective overrides even when the diagram still has unwired inputs. If shortening a list or lowering the order would remove a declaration with an override, clear that override before saving. Retained state defaults keep their values, and new states start at zero. One **Undo** reverses a saved definition edit.

**Open JSON** checks that a Transfer Function declares `u` and `y`, contiguous coefficient exponents, and the states for its denominator order. A file with malformed declarations leaves the open draft in place. A file with correct declarations and an invalid coefficient value, such as a zero leading denominator coefficient, can still be opened and corrected in the list editor.

Choose **PID** in the Block library. Wire an error signal, such as setpoint minus measurement from a Signed Sum, to `u`. Use `y` as the command. The starter has `kp = 1`, `ki = kd = 0`, `tau = 0.1` s, and two zero initial states named `integral` and `filter`. Set definition defaults or instance overrides in the draft inspector. Setting the initial filter state to the initial error makes the startup derivative term zero. When the derivative is active, choose a step small relative to `tau` and the plant time constants. Compare with a smaller step to check accuracy.

Pause before tuning the PID gains or `tau` in the inspector. Gain edits use the current integral and filter states and leave accepted Scope samples intact. Setting `ki` or `kd` to zero holds that state until its branch is re-enabled. Restart restores the configured initial states and uses the run's effective gains and filter constant.

Set **Mux and Demux width** before selecting either starter. Mux collects the numbered scalar inputs `u1`, `u2`, and so on onto the vector output `y`. Demux takes that vector on `u` and sends each lane to the numbered scalar output with the same index. The editor uses square vector ports, a width label, and a thicker wire for the entire vector. The same pointer and keyboard gestures work for both types of wire. A vector connects to a vector of equal width, even for width one. Place another starter with a new width to use a different definition.

Wire a vector directly to a Scope to see each lane, or wire individual scalar Demux outputs to Scope ports. Live inspection shows the vector lanes in numerical order. Grouping, copying and saving keep a vector connection as one wire, including through subsystem ports. An exposed input can fan out to concrete targets of the same shape. Scope and exposed inputs without bound targets can accept a scalar or a vector.

To check a downloaded integrator model through the same server, run this script from the repository root. Replace the path with the location of the downloaded file.

```sh
PYTHONPATH=python python3 - <<'PY'
from rt_sym import Client, Diagram

client = Client(base_url="http://127.0.0.1:8080")
run = client.create_run(Diagram.load("/tmp/diagram.json"), step_size=0.001)
run.advance(3000)
sample = run.sample(3000)
assert abs(sample.time - 3) < 1e-6
assert abs(sample.signal("integrator", "y") - 6) < 1e-6
print(sample.time, sample.signal("integrator", "y"))
PY
```

## Navigate a large diagram

Use **−** and **+** on the canvas to zoom between 25% and 200%. Click the current percentage to reset to 100%. **Fit diagram** centers the current graph in the available space up to 100%. If the graph is too large to fit at 25%, scroll to reach the rest. **Focus selection** centers the selected blocks at the current scale.

After opening a saved diagram or choosing **Fit**, switch between **Full** and **Compact** to see each layout centered at its own scale. Resizing the window or opening Inspector fits the diagram to the remaining space. Changing a project variable keeps the fit.

Pan, scroll, choose a zoom level or jump to a block to take control of the view. Switching presentations then keeps your zoom level. Changing the layout, editing a connection or moving to another graph also ends automatic fitting. Choose **Fit** to resume it.

Focus the canvas, then hold Space and drag from an empty area with the mouse to pan. Press Escape during the drag to return to its starting point. You can also use the scrollbars or scroll by touch. Dragging from an empty area without Space still selects blocks.

The controls work in both draft and run views. Pan, zoom, fit and focus leave saved positions, Undo and Redo, and Scope samples intact.

You can place a block in the space above or to the left of a centered graph. If the new position would be negative, the editor shifts the saved coordinates of the active layout together and keeps the existing blocks in place on screen. Undo reverses both changes at once. The other presentation and other graphs keep their coordinates.

Choose **Compact** to work with smaller block symbols. Use **Names** to show or hide short instance names. Names also hide below 75% diagram zoom. Hover over a symbol or terminal, or focus it with Tab, to read its full name. Squares mark vector ports and circles mark scalar ports. Filled marks identify outputs.

Full and Compact have separate positions. **Edit → Auto layout** and block movement apply to the current presentation. Switching presentation leaves Undo, Redo, the active run, and its Scope available. New blocks get positions in the other presentation when you first show it.

Choose **Find** and type an instance name, qualified path, or port. Results show the occurrence and, for ports, the input or output name. Use Down Arrow to move into the results, then Enter to jump. Within a subsystem, turn on **Current subtree** to narrow the search. The dialog tells you when the result limit is reached.

Inside a subsystem, open **Diagram path** to jump to an ancestor. Use the diagram's **Back** to restore the previous selection, focus, presentation, zoom and scroll position. Finding a Scope selects its card. Activate that card to open its plot. Find and Back are available during a run and leave the accepted samples and draft history intact.

Right-click an output or a driven input and choose **Pin signal**. From the keyboard, focus the terminal and press Shift+F10 to open the same action. Open **Pinned signal** on the diagram to revisit a trace. Use the pinned source, receiver, and subsystem port links to follow the signal. **Back** restores your previous view with the signal still highlighted. **Show more** continues a long trace. **Clear pin** returns to ordinary hover and focus highlighting.

The pin follows the whole vector on a vector wire and stops at each receiving block. A bound terminal can be highlighted even when the current diagram has no local wire. Pinning a signal leaves the run and Scope baseline in place. Model topology changes clear the pin.

## Equipment symbols and tags

Select a block in the draft, open **Inspector** and click the preview under **Appearance → Equipment symbol**. The **Choose symbol** window names the shared definition. A check marks its current symbol. Click a tile to apply it to every placement of that definition. With the keyboard, use Tab or Shift+Tab to browse, Enter or Space to choose, and Escape to leave the drawing unchanged.

**Default** previews the ordinary Compact icon for this block. It removes the symbol override. To restore a hydraulic starter's artwork, choose its equipment symbol again. Changing a symbol keeps any saved state source and tank range. Only Pump, Gate valve and Tank use these settings.

Enter an optional **Equipment tag**, such as `P-101` or `XV-12`, for this placement. Tags have one line and up to 24 characters after trimming. A tag on a block inside a shared subsystem appears in each use of that subsystem.

Compact shows the equipment symbol and uses the tag in place of the short instance name when **Names** is on and zoom is at least 75%. Hover or focus the card or one of its ports to see the full identity and tag. **Find** accepts tags without matching case and lists a separate path for each matching placement. During a run, the inspector shows the saved symbol and tag.

Grouping carries the tags on the moved blocks. Pasted blocks use their existing shared definitions and start without a tag on the new placement. Tags on blocks inside a referenced subsystem still appear. Changing a symbol or tag takes one Undo step and preserves the current zoom mode, retained Scopes and pinned signals.

**Save JSON** stores the optional symbol as `appearance.symbol` on the definition and the tag as `appearance.tag` on the placement. Python preserves this metadata with the diagram. Open ignores invalid symbols and tags. These fields leave block names, connections and calculations intact.

| Gallery tile | Saved symbol | Display |
| --- | --- | --- |
| Default | Omitted | Ordinary block glyph |
| Pump | `pump` | Running or stopped with a bound source |
| Gate valve | `gate_valve` | Opening with a bound source |
| Tank | `tank` | Level with a bound source and range |
| Linear resistance | `hydraulic_resistance` | Static |
| Motor | `motor` | Static |
| Fan | `fan` | Static |
| Sensor | `sensor` | Static |
| Filter | `filter` | Static |
| Heat exchanger | `heat_exchanger` | Static |

### Live equipment states

Choose **Tank**, **Pump** or **Gate valve** and use **State source** in the draft inspector to bind it to a scalar output or continuous state on the shared definition. A subsystem can use one of its exposed scalar outputs. Each placement displays its own reading. For example, bind a valve to an opening state between 0 and 1. Its symbol shows **Closed** at 0, **Open** at 1, and **Partly open** between them. A pump shows **Stopped** at 0 and **Running** at 1.

A draft or an unbound pump or valve shows the symbol without a state mark. During a run, bound pumps and valves show different marks and colors for each state in Compact. Hover or focus the card or its ports, or select the card and read **Equipment state** in the inspector, even with **Names** off. For pumps and valves, **Unknown** covers drafts, missing or unbound properties, and readings outside the symbol's range. A confirmed pause keeps its reading. After a failed read, an uncertain command acknowledgement, or two seconds without confirmation while running, the symbol shows **Stale** until the next confirmed observation.

The definition saves this choice as `appearance.binding` with `kind` (`output` or `state`) and the exact `member` name. Bindings survive a Python round trip and ordinary definition edits. Removing a member leaves its binding available to inspect and change. Binding edits can be undone and leave the retained Scope and its baseline available.

Choose **Tank** to show a blue water surface in Full and Compact. Set **State source**, then enter the shared **Tank display range** and choose **Save range**. The minimum and maximum are finite decimal strings, with the maximum greater than the minimum. The optional unit is one line of up to 48 UTF-8 bytes. **Clear range** returns the vessel to an unset scale. Changing the source clears the scale and unit in the same Undo step. A known port rename carries the source and scale together. The definition stores the range as `appearance.tank_scale`. New hydraulic Tank starters set it to `0` through `3` m on output `h`.

The water rises from the bottom in proportion to the reading. Hover or focus the Tank card, or use **Equipment state** in the inspector, to read the exact value and unit. Below- and above-scale readings keep their measured values while the drawing stops at the range bounds. A dash in the vessel indicates an unavailable level, including unrecorded states in Playback. Live uses the confirmed reading and Playback uses the selected accepted frame. The display range leaves integration and fluid limits unchanged.

## Share parameters with project variables

In the draft, open **Tools** and choose **Project variables**. Enter an exact name and a finite number, then choose **Add variable**. Use **Apply** next to a variable to change its saved value. Choose **Delete** after detaching every reference, including those in unused saved definitions.

Select a block and expand **Project variable bindings** in its inspector. Choose a parameter and a variable, then choose **Bind**. Binding replaces the instance's literal override. Inside a shared subsystem, that edit applies to every occurrence. The inspector shows each bound parameter's variable name. **Detach** keeps the current saved value as a literal override. Clear that override to use the definition default.

In a paused run, open **Project variables** in the run toolbar. **Apply** adjusts all active bindings at the same accepted model time. A frozen recipient or an active compile-fixed recipient prevents the edit and the dialog names the affected parameter. A dormant recipient inside a frozen ancestor also blocks the edit. Bound values in the block inspector are read-only. Accepted samples stay intact, including the sample at the paused time. Restart retains confirmed runtime variable values. **Return to draft** restores the saved variable editor.

Each draft change takes one Undo step and clears retained Scope while preserving the signal pin. Saving a project variable or reference uses version 2. Importing a definition that uses project variables requires matching declarations in the destination first.

## Build an operator panel

Choose **Operator panel** above the workspace, then **Add instrument**. Enter a label and optional units. Pick **Numeric display**, **Needle gauge**, or **Threshold lamp**. Search for an output by instance path or physical port name, then choose it from **Matching outputs**. If the port carries a vector, enter a one-based lane. The source label shows the exact occurrence, port, and lane.

Set both limits for a gauge. A reading outside the scale moves the needle to the nearest end and keeps the actual number visible. A lamp shows **On** at or above its threshold and **Off** below it. Choose **Edit** to change a card, clear its source, or remove it. The earlier and later arrow buttons reorder the cards and work with the keyboard. **Undo** and **Redo** apply to each saved edit. Choose **Diagram** to return to the previous canvas view.

Use the usual run controls while the panel is open. The panel displays the latest observed accepted index and its recorded model time. A paused edit can update live diagram readings while the panel's accepted values stay the same. A paused or completed run keeps its most recent confirmed row. An unavailable or overdue read marks retained values **Stale**. Restart clears them until the new generation supplies a row. Inactive outputs inside disabled subsystems are unavailable. The effective zero or bypass output on a disabled subsystem boundary is still measurable.

Save and open the panel with the diagram JSON. Renaming an exposed port or grouping its source updates the binding. Deleting its source leaves the card **Unbound**, even if the same name is used again later. Use **Edit** to bind it again. Panel-only edits preserve Scope baselines and signal pins.

### Adjust a run from the panel

In the draft, choose **Rotary knob** or **Two-position switch** when adding an instrument. Select the exact parameter owner, either a project variable or an unbound parameter on a placed block or subsystem. A knob uses a finite minimum, a positive increment, and 1 to 1,000 increments. A switch uses two named positions with distinct finite values. A control stays unbound if its target is deleted or becomes bound to another owner. Reopen **Edit** to choose the new owner.

A knob previews a setting while you drag. Release to apply it. With the keyboard, focus the knob, use the arrow keys or Home and End, then press Enter or Space to apply. Escape discards the preview. Select either named switch position to apply its absolute value. **Applying setting** marks a pending write. If readback cannot confirm the outcome, **Retry setting** submits the same request. A confirmed custom value, such as one set by another client outside the knob's grid, remains visible until you choose a new setting.

During a run, the server applies a valid setting at an accepted boundary and keeps the current batch running. While paused, the new confirmed setting appears immediately. The panel's accepted measurements update after another accepted sample. Frozen targets and compile-fixed parameters report a blocker. The regular parameter editors still require a paused run.

For a hands-on check, open the [operator panel example](http://127.0.0.1:8080/editor?example=operator-panel). Choose **Create run**, choose **Drive**, then select **Start / continue** with **Steps** set to 1. The output moves from 0 to 2 V. Set the gain knob to 3 and continue one step. The output reaches 6 V and the lamp turns on. To see the three accepted rows together, choose **Diagram** and open **Command and output**. The same model is available to download from the editor or open from the repository. [Example model](../examples/operator_panel.json)

## Undo and redo draft edits

Use **Undo** and **Redo** by the document controls. On macOS, use Command+Z to undo and Command+Shift+Z to redo. On other platforms, use Ctrl+Z to undo and Ctrl+Shift+Z or Ctrl+Y to redo. Text fields and the equation editor use the browser's text-editing shortcuts.

The editor keeps the latest 50 completed draft edits for the current document. Each drag, automatic layout, placement, connection change, deletion, grouping, committed numeric field change, or saved equation definition takes one step. Undo or Redo returns to the affected diagram, including edits inside a subsystem. A new edit clears Redo. Escape cancels a block drag and restores its starting position.

History is available in draft view, including after **Return to draft**. Run controls and runtime parameter changes belong to the server run. Undoing or redoing a layout move keeps the retained Scope available. An executable draft edit, including its undo or redo, clears that Scope association. A successful **New** or **Open JSON** begins a fresh history. **Save JSON** writes the current model and layout.

## Saved layout

A model file can include a top-level `layout` member alongside its executable fields.

```json
{
  "layout": {
    "root": {
      "plant": {"x": 256.5, "y": 164}
    },
    "subsystems": {
      "pi/loop": {
        "integral.part": {"x": 52, "y": 63}
      }
    }
  }
}
```

The keys in `root` are exact root instance IDs. In `subsystems`, each outer key is a definition ID and its inner keys are local instance IDs. All instances of that definition share its internal positions. Each point uses two finite JSON numbers from 0 through 1,000,000 in CSS pixels from the corresponding diagram surface origin. Compact positions use the same maps under optional `layout.compact`. The editor opens files in Full and restores Compact positions when you select Compact. An editor save keeps existing positions, including saved layouts for subsystem definitions you have yet to open. Missing or unusable points use the editor's automatic arrangement.

The editor rebuilds wire routes from the connections, block positions, rendered ports, and viewport. At the same viewing geometry, the routes reopen in the same shape. Changes in viewport size or port placement can change the bends while wires follow their named endpoints. A placement records its nondefault sides in `appearance.port_sides`, using separate `inputs` and `outputs` maps keyed by exact port name. The editor ignores unknown sides and missing port names. Copying or grouping a block preserves its side choices.

Python preserves layout metadata through [model file edits](python-client.md#author-a-model). The [HTTP API](http-api.md#create-a-run) can return it with the uploaded model. The typed Rust `Document` reads and writes the executable fields, which also drive [native export](standalone-export.md).

## Switch between two signals

Open **Logic** in the Block library for **Comparison**, **AND**, **OR**, **NOT** and **Switch**. Comparison reads `a` and `b` and emits 0 or 1. Set the definition relation or the instance override in the draft inspector. **Use default** clears the override. The diagram shows the effective operator, and the run inspector shows it read-only.

To switch between two values at a threshold, wire a **Step** to Comparison's `a` and a **Constant** of 1 to its `b`. Keep the default `a ≥ b` relation. Set the Step's time to 0.5 s with values 0 before and 1 after. Wire Comparison `y` to Switch `control`, and connect constants −3 and 7 to `off` and `on`. Wire Switch `y` to Scope. With a 0.25 s fixed step, the first four accepted readings are −3, −3, 7 and 7 at 0, 0.25, 0.5 and 0.75 s.

Switch always requires both data inputs. A Boolean input must be 0 or 1. Use Comparison to turn a continuous value into a decision before wiring it to a Boolean port. [Logic and comparison rules](design.md#starter-block-declarations)

## Hold a decision or delay a start

Choose **Hysteresis relay**, **Set/reset latch**, or **On-delay timer** in the **Logic** section. Set their thresholds, initial values, or duration in the draft inspector. Relay thresholds must be ordered, and the timer duration is positive and measured in local model seconds. A latch or timer input uses 0 or 1. Reset wins over set, and a false timer input cancels its wait. Return to the draft to edit these settings after creating a run.

Wire a Step to a relay's `u`, the relay to a latch's `set`, and a constant 0 to the latch's `reset`. Wire the latch output to the timer's `u`. Set the Step to change from 0 to 1 at 0.25 s and the timer duration to 0.5 s. With quarter-second steps and the default relay and latch settings, the relay turns on at 0.25 s, the latch at 0.5 s, and the timer at 1.25 s. Each control samples the previously accepted output of another control. Scope joins successive accepted samples with lines. Use Playback and the Scope table to read the exact accepted boundary of each Boolean change.

By default, pausing and editing another block changes its live value without sampling the controls. On the next accepted boundary the controls sample again. **Freeze** holds their values and stops the local timer clock until you unfreeze. **Restart** restores the configured initial state and samples against the current inputs. [Sampled control rules](design.md#sampled-control-blocks)

### Locate switching events

Create an equation block with output `y`, state `x` initially 0, and equations `x' = 1` and `y = x`. Wire `y` to a **Hysteresis relay** set to lower −1 and upper 0.375. Wire the relay to an **Integrator** and connect all three outputs to a three-channel **Scope**. With **Runge–Kutta 4**, a 1 s step and **Locate events** checked, create a run and advance two steps. Inspect index 1 in Scope to see the relay turn on at 0.375 s while the integral is still 0. Index 2 is at 1.375 s with an integral of 1. A run created with the box unchecked first samples the crossing at 1 s.

Known Step and Hold-table changes and timer deadlines also get their own boundary. The solver can locate a relay crossing only when its trial endpoints bracket the threshold. If the input crosses and returns between those endpoints, choose a shorter nominal step or adaptive maximum. Fixed steps resume at their configured size after a split. Scope shows the actual accepted times, and **Restart** keeps the run option while starting a new trace at time zero. [Event-aware integration](design.md#event-aware-server-runs)

## Use hydraulic blocks

For a connected example, open `/editor?example=pump-tank` on the same server. Choose **Create run** and **Start / continue**. Open **Level (m)** to plot the tank level. [Expected readings and parameter changes](hydraulics.md#fill-and-drain-a-tank)

In **Blocks**, set **Section** to **Hydraulics**. Choose **Tank**, **Pump**, **Adjustable valve** or **Linear resistance** by symbol and default values. Each starter creates a new definition. To share one definition across placements, pick its entry under **Document definitions**. Both Full and Compact show the selected symbol. In Compact, generated IDs use short captions such as `Pump` and `Pump 2` until you set a tag.

Select the placed block and open **Inspector** to adjust its physical parameters. For example, set a tank’s surface area and initial level. Editing a number keeps the unit captions. Editing the equation or its interface can remove those captions until the equation matches the starter again. Use **Edit definition** to inspect the source. The Tank has its own level state for every placement. Wire its level to Pump and Adjustable valve and send their flows back to the two Tank inputs to try a fill and drain loop. [Port units, operating limits and walkthrough](hydraulics.md)

## Author an equation block

In the **Block library**, choose **New equation block**. Enter a unique definition ID, then add the inputs, outputs, parameter defaults, and continuous-state initial values the block needs. **Add input**, **Add output**, **Add parameter**, and **Add state** focus the new row. Write one assignment per output and one derivative assignment per state in **Equation source**.

For the [pilot plant](pilot.md#diagram), use input `F`, outputs `q` and `v`, parameters `m = 1`, `b = 3`, and `k = 1`, and states `q` and `v` with initial value 0.

```text
q' = v
v' = (F - b*v - k*q) / m
q = q
v = v
```

Choose **Save definition** to check the declarations and source on the server. Correct any reported error in the dialog and save again. Once validated, the new definition is listed under **Document definitions**. Choose its placement button, then click the diagram or press Enter to place it. In the pilot, wire `force / y` to `plant / F` and `plant / q` to `error / q`. For a second plant, place the same definition again and wire it to the same force. Set `m` to 2 in its instance inspector.

Use functions in either an output or a derivative. For example, `y = min(2, abs(u))` limits the magnitude of an input to 2. Write full expressions as arguments, separated by commas. The source help lists the supported functions. The server points to syntax errors when saving and reports invalid inputs or nonfinite results when running. A failed step or paused parameter edit preserves accepted samples. [Scalar function rules](design.md#equation-block-source)

Use **Edit definition** beside the library entry or in an equation instance's inspector. The edit applies to every instance that shares the definition, including ones inside subsystems. Keep declarations that existing wires, bindings, or instance overrides reference. Use the diagram and inspector to update those references before removing the declaration. **Cancel** or Escape closes the dialog. Use **Save JSON** to save the diagram and its equation definitions for the editor, server, or Python client.

## Select and edit blocks

In a draft, click a block header to select it. Open **Inspector** if it is closed. Clicking a Scope header also opens its plot.

- To add or remove a block from the selection, Shift-click its header, Command-click on macOS or Ctrl-click elsewhere. You can also toggle the block’s checkbox with Space. These actions select a Scope without opening the plot.
- To select every block in the current diagram, choose **Edit → Select all** or press Command+A or Ctrl+A with the diagram focused.
- To clear the selection, click the blank canvas or press Escape. On a narrow screen, Escape may close the open panel first.

Drag a selection rectangle on blank canvas with the mouse. Hold Shift when starting the drag to add the intersecting cards to the selection. Escape cancels the rectangle. Drag a selected header to move the selected blocks together, or drag an unselected header to move that block alone. A completed move takes one Undo step.

Open **Edit** to see the selection count. Choose **Group** to create a named subsystem, or **Delete** to remove the selected blocks and their connections. Their definitions remain in the library. If a selected block participates in an exposed subsystem binding, **Delete** identifies that block and leaves the entire selection in place.

## Copy and paste blocks

Finish or cancel placement or wiring before copying or pasting. Select one or more blocks and choose **Edit → Copy**. Choose **Edit → Paste** in the same diagram or another graph in the same draft.

With focus on a diagram control, use Command+C and Command+V on macOS or Ctrl+C and Ctrl+V elsewhere. Text fields keep their usual clipboard shortcuts.

Paste selects fresh instances with their own parameter and initial-value overrides. They share the current definitions with the originals. Their relative positions and wires between copied blocks are preserved. Wires to other blocks and exposed bindings of the source graph stay with the originals. Use **Undo** once to remove the entire paste.

The editor remembers the copied selection while you navigate, save, undo, or return to the draft from a run. **New** and **Open JSON** clear it when they replace the draft. Reloading the editor also clears it. If the destination would make a subsystem recursive or a copied block depends on a declaration that has been removed, Paste reports the conflict and keeps the copied selection available.

## Group blocks and reuse a definition

Select the blocks to reuse. Choose **Edit → Group** and name the subsystem. The new block takes the group’s top-left position. Inside the subsystem, the blocks keep their relative positions.

If one source feeds several internal inputs, the subsystem exposes a shared input. Each internal output used outside the group has one exposed port, which can drive several destinations.

Select the subsystem and choose **Open subsystem** to edit its shared definition. Grouping inside that graph also updates its exposed bindings.

To place another instance, choose the saved definition in **Blocks**. The editor reuses that definition, including imported equations and built-ins. Each instance has its own continuous state during a run. Choosing a starter creates a new definition. Inside a subsystem, the library omits definitions that would create recursive nesting.

### Make a subsystem placement independent

Select one subsystem in the draft and choose **Make independent** beside **Open subsystem**. Check the placement path and enter a new definition ID. The placement keeps its name, parent wires, and position. Its new definition has its own internal graph, interface, and Full and Compact positions. Internal blocks keep their existing definitions, so edits to those shared definitions still affect other placements.

If the placement is inside a shared ancestor, choose **Go to shared ancestor** and make that placement independent before retrying. A reference in a saved library definition can make an ancestor shared even when that definition has no placement. Cancel or Escape leaves the draft intact.

One Undo reverses the change. Making a placement independent invalidates the retained Scope and clears a pinned signal. Pasting uses the definition referenced when you copied the selection, so copy again to reuse the new definition.

### Edit exposed subsystem ports

Select a subsystem in the draft and choose **Edit ports**. Name the exposed inputs and outputs and select their internal terminals. An input can feed zero or more internal inputs, and an output has one internal source. Edit related names and targets together, then choose **Review changes** to see the affected occurrences and any unplaced parent definitions. **Apply to all occurrences** makes the change in one Undo step. To edit a single station, make its subsystem placement independent first.

Renaming a port updates its wires, any enclosing binding that uses it, its side on each placement, and the subsystem's equipment state source. A removed port's side is cleared, so a later port with that name starts on its default edge. An enclosing alias keeps its own name. Disconnect the callers before removing a port they still use. If only the equipment state source uses an output, the review warns that removing it will clear the binding and the symbol will show **Unknown**.

### Expose subsystem parameters

Select a subsystem and choose **Edit subsystem parameters** beside **Edit ports**. Choose **Add parameter** to declare a name and a finite default. Choose a child and one of its declared parameters, then choose **Bind child**. A child subsystem can forward the value to its own children. To replace a literal override or project variable binding, tick the checkbox that names the existing source before binding the child.

Choose **Review changes** to inspect the affected occurrences, then **Apply to all occurrences**. **Detach** shows the child default that will take effect after confirmation. Remove existing targets, overrides and references before deleting a declaration. Each confirmed shared edit takes one Undo step and clears retained Scope while preserving the pinned signal.

Use **Instance parameters** to give each placement a different override. A blank field uses the shared default. **Project variable bindings** can bind either an ordinary block parameter or an exposed subsystem parameter. Bound fields show their source and effective value. Grouping forwards enclosing bindings through the new wrapper. To copy a child with an incoming parameter binding, copy the owning subsystem or detach the binding first. **Make independent** copies the interface and its internal bindings along with the graph.

During a paused run, select the owning placement and change its **Runtime parameters**. Forwarded fields are read-only and show the owning placement or project variable. The owner field names any frozen recipient or active compile-fixed member preventing the edit. A successful edit updates live values together and preserves accepted samples. Restart uses the confirmed runtime values. **Return to draft** restores the saved settings.

Keep connected scalar and fixed-width vector ports the same shape. A flexible inlet can bind to a scalar input if every caller, including unplaced ones, supplies a scalar and the enclosing bindings remain compatible. For example, a Scope-only inlet can switch to a different Scope input while accepting both scalar and vector callers. To bind it to a scalar gain input, first change any vector callers.

Cancel, Escape, and invalid or unchanged forms preserve Undo, Redo, the retained Scope, and the signal pin. Applying a change invalidates the retained Scope and clears the pin. Use **Create run** to check executable behavior, including instantaneous loops.

## Author a Mimic artboard

Choose **Mimic** and **Create artboard**. The editor fits the whole drawing in the window. Use **Add** to place a rectangle for a process area, a separator for a boundary or a label for a name. Open **Artboard** to set the dimensions and background or enable **Grid and snap**.

Select artwork directly or open **Layers** to choose it by name. Drag the artwork to move it. Drag its corner handle to resize it. **Grid and snap** shows a 10-unit grid and snaps dragged positions and edges. Open **Properties** to enter exact whole-unit positions and sizes. Arrow keys nudge a focused item one unit. Hold Shift to move ten units. Use **Find item** to filter the layer list and **Center item** to bring the selection into view at the current scale. Home and End move to the first and last listed item. Page Up and Page Down move one list entry at a time.

Use **Duplicate**, **Delete item**, **Bring forward**, and **Send backward** to edit the layer stack. The list shows the front layer first. **Fit** centers the artboard and adjusts its scale when a side pane opens or the window changes size. The zoom buttons and **Pan** adjust only the view. At small widths these actions are under **View**. Press Escape or switch workspaces to cancel an unfinished gesture. Each finished edit takes one Undo step, including a drag or resize. **Remove artboard** removes the saved scene and can be undone.

Save the diagram to keep its artboard with the model. A saved empty artboard retains its dimensions and background. During a run, the artwork layout is fixed and the simulation controls and Playback remain available. The observer has its own [Mimic view](browser-observer.md#view-a-mimic).

### Bind process equipment and readings

Add a **Tank**, **Pump**, **Valve**, **Pipe**, **Reading**, **Gauge**, or **Lamp** from **Add**. Select the item and open **Reading source** in **Properties**. Choose **Output** or **Continuous state**, search by a placed instance or member, then choose **Bind source**. The result includes the full instance path. To find a particular vector output lane, add a phrase such as `lane 2` to the search. **Clear source** keeps the item as neutral artwork.

Set a unit and the scale or threshold where available. A Tank shows a blue surface at the measured fraction, with a dash when the reading is unavailable. Tanks and gauges clamp their fill or needle at the configured bounds and report values beyond the scale. Pumps use their threshold to show **Running** or **Stopped**. Valves use their bounds to show **Closed**, **Partly open**, or **Open**. A Boolean lamp expects 0 or 1. Switch it to threshold mode to turn it on at or above a chosen value. A displayed number can be shortened to fit. Hover over a Tank or focus it in a run to read its exact value and unit.

A pipe's **Waypoints** list gives each point's exact X and Y relative to its top-left box. Edit the fields or drag a waypoint handle in the artboard. Use **Add waypoint** and **Remove** to adjust the route. Moving the box translates the entire pipe. Resizing keeps its points at their authored local coordinates. Enable **Grid and snap** for 10-unit snapping while dragging. The flow cue reads **Forward**, **Stopped**, or **Reverse**. An arrow indicates direction along the pipe when there is room.

Live values use the current confirmed observation, including a paused edit at the same model time. Playback uses the accepted values at its selected index. Open **Readings** (the information icon) to check the time and any presentation fallbacks. Equipment marks loading, inactive, unrecorded, unavailable and stale readings. Grouping a placement or renaming an exposed port carries its known bindings forward. Deleting a source clears the binding, and Undo restores both together. [Edit a Mimic in Python](python-client.md#add-a-mimic-artboard)

### Inspect equipment cards

During a run, click a bound Tank, Pump, Valve, or a custom symbol with readings. You can also choose it under **Equipment** and activate **Inspect**. The card opens beside the artboard. On narrow screens it opens over part of the drawing. Scroll inside the card to see the trend and diagnostic checks. **Close** or Escape returns focus to the opening control. The card stays open while you seek or choose **Go Live**, and it closes when you leave the Mimic or switch runs.

The top of the card shows the exact reading, unit and its Live time or accepted frame. **Accepted trend** selects one reading and shows up to 512 accepted values ending at the current trace head or the selected Playback frame. The axes use model seconds and the selected reading's unit. The endpoint shows its own accepted index, time and value. A paused edit can change the Live value at the same time while the accepted endpoint stays fixed. A continuous state can be read in Playback if recorded. Choose an output for its trend. Use Scope to compare multiple accepted curves together.

To configure a card, select the item in the draft Mimic, open **Properties** and expand **Equipment card**. Choose **New reading**, enter the label and optional unit, and search for an exact output, vector lane or continuous state. Select a result, choose **Use selected source**, then **Save reading**. Add up to three supplemental readings. A Tank, Pump or Valve also shows its regular process reading. Custom symbols use the supplemental readings, independently of their presentation bindings. A deleted target leaves its caption **Unbound**, and Undo restores its saved source.

### Explain pump conditions

Open a pump card with configured diagnostics. **Current conditions** shows the command and measured operation in Live or at the selected Playback frame. When the pump is stopped and the command is off, the summary shows the first confirmed block in check order. If an earlier check is unavailable, the summary labels the result **Reported block**. Expand **Permissive checks** for each check's exact output, value and any contextual reading.

**Last measured stop** uses the pump's running output even when the trend shows a different quantity. **Seek to stop** opens the first accepted sample below the running threshold after a sample at or above it. Compare the preceding sample and the checks at both positions. An interlock active now may have changed later than the measured stop.

The search covers up to 512 accepted rows of this run through the confirmed Live head or Playback position. A branch starts with its own first row. A paused Live edit changes no accepted rows. A complete window with no falling edge only rules out a measured stop between the rows shown. Incomplete readings, an inactive or missing output and a state-only running source can leave the evidence unavailable.

In a draft, select a Pump, open **Properties** and expand **Pump diagnostics**. Choose **Add check**, enter its label and optional **Blocked summary**, and set **Pass at** to 0 or 1. Under **Bind output for**, choose **Pump command** or **Check**. Search for the exact output or vector lane, select a result, then choose **Use selected source**. A check can also have a **Prerequisite** with a required value or a **Contextual reading** with its own label and unit. Only exact 0 and 1 confirm the command, check or prerequisite. Use **Move up** and **Move down** to set the check order, then choose **Save diagnostics**. You can save up to five checks. A deleted source leaves its check visible and unbound.

Use **View source** in the editor to jump to its Diagram occurrence at the same cursor position. On a blocked sampled controller, **Seek to recorded transition** looks for a matching retained transition at or before the current position and seeks to its accepted frame. Both the editor and standalone observer can seek independently. When a transition is missing, the card still shows the current checks. [Station example](three-reservoir-station.md#inspect-pump-permissives)

### Show pump rotation and valve travel

Select a Pump on the draft Mimic and open **Motion** in **Properties**. **Static** keeps the original glyph. **Running cue** turns the impeller by 0.75 display turns per model second while the pump reports Running. This schematic cue leaves the measured flow in its original units. **Shaft turns** uses a cumulative signed turns signal. Set **Rated RPM** between `0.01` and `1000000`, choose the exact turns source, and choose **Save motion**. The impeller makes 0.75 display turns per model second at the rated speed. A missing shaft reading leaves the pump status visible and shows the source quality.

To build a shaft signal, connect the measured RPM output to a Gain and enter `0.016666666666666666` (1/60). Connect the Gain output to an Integrator with initial state zero. In the Pump's **Motion** section, bind **Shaft turns** to the Integrator output. Keep the Pump's regular running-status binding. To inspect RPM, configure a separate equipment-card reading from the original measured output and label its unit `RPM`. At rated 1440 RPM, use 720, 1440, 0 and −360 RPM for successive half-second intervals. The Integrator should show 6, 18, 18 and 15 turns at the four accepted boundaries. [Runnable Python shaft example](python-client.md#show-measured-pump-motion)

Built-in Valves show the measured opening as a marker between the ends of the stem guide. For a custom symbol, open **Motion**, enable **Show valve travel**, and enter its measured opening source and numeric range. **Track X**, **Closed Y**, and **Open Y** are whole percentages from 5 to 95 of the original drawing. Y increases downwards and the two ends can be in either order. The marker follows the original drawing through resizing and letterboxing. **Save motion** keeps the guide and source together. The saved tint and equipment card use their own bindings.

Mimic motion uses the confirmed Live or accepted Playback reading. The pose holds on a pause and reappears when you seek back to a recorded frame. A valve can change position immediately after a paused Live edit, with its accepted position still available in Playback. A value beyond the range clamps the position and keeps its exact reading. Unavailable measurements use a neutral guide. The browser's reduced-motion preference keeps the impeller stationary while still showing the measured valve position.

### Import a custom Mimic symbol

Create an artboard in **Mimic** and open **Add**. Under **Symbols**, choose **Import SVG** and open the [sample actuated valve](../examples/mimic-actuated-valve.svg). The editor names the symbol from the file, adds it to the library, and shows its preview. Use **Place symbol** twice to reuse the drawing. Move and resize each placement with the usual item tools. The drawing keeps its proportions and its original viewBox origin within each box.

Set each placement's **Tint** to a six-digit hex color. The sample's valve body uses the tint. Its pipe, actuator, outlines and fixed highlights keep their original colors. To drive the tint from the pumping station, bind **Color** to the exact `Outlet valve / opening` output. Set a neutral gray default, add an amber band with **To** set to `0.5`, and add a green band with **From** set to `0.5`. The colors show values below and at or above the threshold. A missing reading uses the gray default. The same binding uses current readings in Live and the chosen accepted frame in Playback.

The library shows how many items use the selected symbol. Delete its placements before choosing **Remove symbol**. Import, placement and removal each support Undo. Saving the model carries the library and its placements to another browser or to Python. The supported SVG subset and file limits are described in the [symbol format](python-client.md#import-a-mimic-symbol).

### Set presentation bindings and preview a rule

Select an item, open **Properties** and expand **Presentation bindings**. Choose a property, then **Add binding**. A rule starts with the item's equipment source when one exists. Open **Rule source** to select an exact output, vector lane, or continuous state and choose **Use source**. A rule's source is independent of the equipment reading and of the other rules.

To color a valve red when closed and green when fully open, choose **Color** and **Ranges**. Set the default to red and add a green band with **From** at the opening threshold. Leave **To** blank. The valve's state and measured value stay visible. A range includes **From** and excludes **To**. Leave one endpoint blank for an open end. A gap uses the default.

For a fault banner, bind **Visibility** and set the default to **Hidden**. Add a band from the fault threshold with **Band value** set to **Shown**. You can add a **Text** rule to change the message and an offset rule to move it. The **Formatted number** text mode sets the fractional digits and a unit. Horizontal and vertical offsets map a bounded input range to two whole-unit offsets. **Start offset** can be greater than **End offset**. The rendered item stays inside the artboard and the saved base box stays fixed.

Use **Preview default** or enter a **Trial reading** and choose **Preview reading**. Rules on that item sharing the trial source use the reading together. A hidden result remains selectable in the list, and the preview keeps its base outline and handles. **End preview** restores the authored position. **Apply binding** saves the staged change as one Undo step. **Cancel** discards it. [Presentation rule format](python-client.md#bind-mimic-presentation)

A lost or unavailable rule source uses the rule's default. Open **Readings** and expand **Presentation fallbacks** to find the affected items and properties, including hidden items. During Live or Playback, a pipe with confirmed flow shows a pulse moving along the route. It follows model time and holds at a paused position.

### Place and use Mimic controls

Add a **Button** for one absolute action or a **Switch** for both positions of a saved Operator panel switch. Open **Properties** and **Control assignment**. Choose a **Saved switch** and **Attach switch**, or choose **Create switch**. The switch editor lets you pick a project variable, a direct parameter, or an exposed subsystem parameter and set two distinct position names and values. Creating and attaching a switch takes one Undo step. For two buttons that open and close a valve, attach the same switch to both and choose the corresponding **Button position** for each. **Clear assignment** keeps the artwork and the saved switch. The captions, placement and availability of these controls cannot use presentation rules.

In Live, use a mouse or touch, or press Enter or Space on a focused action. At small widths, choose the placement beside **Control** and select **Zoom to control**. Turn off **Pan** before operating. Press Escape to cancel a held press. If the window changes size during a press, release and press again. Each action shows the saved position name and exact value. The qualified owner and confirmed setting appear below it. A switch highlights the confirmed position. A setting between or beyond the named values appears as **Confirmed custom**.

The Mimic and Operator panel share the same pending write, receipt and setting. An acknowledgement names the position and gives the accepted index and time of the command. If an outcome is uncertain, **Retry** repeats that same action. A setting change on a paused run can update Live readings immediately. The accepted frame keeps its previous values until the next step. In Playback, the action captions and owner stay visible and the Live setting is hidden. Choose **Go Live** and wait for a confirmed setting to operate again.

An assignment detaches when the saved switch is removed or its owner or position changes. Undo restores the earlier switch and its affected placements together. Grouping a placement carries a matching switch and assignment to the new qualified owner path. Deleting a Mimic item leaves the shared switch available to other placements. [Save a Mimic command from Python](python-client.md#save-a-mimic-command).

## Run from a draft

Open **Tools** and choose **Check diagram** to validate and compile the draft. If a required input is unwired or the diagram has an instantaneous loop, use the links in the result to select the reported ports. For vector ports, a link names the physical port and its lane. **Back** restores the previous diagram view. Checking keeps the current selection, Undo, Redo, signal pin, and retained Scope available. The result clears when the draft changes or you try to create a run.

A successful check confirms that the draft compiles. **Create run** also checks the requested step and evaluates the initial state, where a numerical failure can still occur.

1. Open **Run settings** and choose a step size and **Solver**. The empty editor initially selects **Forward Euler**. Choose **Runge–Kutta 4** for the classical four-stage fixed-step solver.
2. Choose **Create run**. The server accepts the draft at time zero. Select the run number to open **Run details** and check the solver and generation. The solver stays with the run across continuation and restart. Saving the diagram saves its model configuration.
3. Choose **Steps** to adjust the step budget. Use **Start / continue** to request that many steps, or set a **Run until** condition and choose **Advance to target**. Time, pace and **Pause run** remain visible during the batch. In narrow windows, the clock moves above the buttons.

Select a block to see its live inputs, outputs and continuous states in the inspector. Open a subsystem to inspect one instance. The inspector shows each block’s full instance path, so two controllers can use the same state name without ambiguity. Return to the draft to use the block library again.

**Record continuous states** is checked by default. It saves each accepted continuous-state row for the [frame API](http-api.md#read-a-recorded-frame), with a 64 MiB state limit per run. For a large run, clear the checkbox to record outputs only. The editor keeps this choice when you switch drafts or open an example.

Choose **Dormand–Prince 5(4)** to let the solver vary the width of accepted steps. Enter an **Initial step** within the minimum and maximum, a positive **Absolute tolerance**, and a nonnegative **Relative tolerance**. **Steps** counts accepted steps. The elapsed model time for that count can vary. The editor, observer and Scope show the last accepted width and the rejected-step count. Use Playback to see the exact recorded time at each selected frame. [Run the DC motor with adaptive steps](dc-motor.md#run-with-adaptive-steps)

From Diagram, open **Run traces**. Choose **Signals** to plot outputs and **Values** to compare accepted samples with Python using the zero-based sample index. The panel uses the read-only observer. Closing it suspends trace reads. Reopening it for the same run keeps the selected signals and follows the editor's current position. Changing the run, including restoring a branch, clears the selection.

Pause before editing a runtime parameter on the selected block. The change applies to that qualified instance for this run and preserves the accepted trace. If the edit response is lost, the field is unconfirmed. Enter the desired value while paused to confirm it. In **Run details**, **Restart** starts a new generation at time zero with the run's effective parameters and configured initial state.

Choose **Return to draft** in **Run details** to pause the run at an acknowledged boundary. The server retains its state and trace. Make topology or initial-value changes in the draft and choose **Create run** again to launch a separate run. For a Python-controlled run, open the separate [read-only observer](browser-observer.md) and use its observer credential.

### Set the live simulation speed

In Live, select the confirmed pace to open **Simulation speed** while paused or during a batch. New runs start at **Max**, which runs without pacing. Selecting **Max**, **×0.1**, **×1 (real time)** or **×10** changes the server setting immediately.

- **Custom rate** sets model seconds per wall second. Move the **Rate (×)** slider or type an exact value from 0.01 through 10. At ×2.5, accepted steps of 0.125 and 0.375 model seconds take 50 and 150 ms on the pacing clock.
- **Step interval** sets wall time per accepted step. Enter 1 through 60,000 whole milliseconds in **Interval (ms)**. At 500 ms/step, the target is two steps per second regardless of their model widths. Computation counts toward the interval.

Use **Apply** or Enter to send the preview. **Cancel** or Escape restores the confirmed setting. The confirmed value stays visible while the server processes a change. Solver cost and scheduling can slow execution even at ×1. The displayed rates are targets.

The first step can start immediately. During **Final pacing wait**, the last accepted row is readable and the batch is still running. **Pause run** interrupts the wait and retains the row. In **History**, **Playback speed** controls the local cursor. To change the server pace from Playback, choose **Go Live** and open **Simulation speed**. [Live speed API](http-api.md#pace-live-simulation)

### Save and branch from an accepted boundary

Pause the run in Live and open **Checkpoints**. Enter a label and choose **Save checkpoint** to capture the current accepted boundary and its current settings. A numbered marker identifies the exact frame. Select the marker to inspect it in Playback, or choose **Restore branch** in the checkpoint list to continue in a new run. The branch opens paused and Live at the saved time with its own accepted index zero. Open **History** and choose **Beginning** to inspect that row. It can differ from the branch's initial Live observations when the source settings changed after the row was accepted.

Use **Run family** to switch to the source or another branch. Switching leaves other runs in their current modes. Following Scope windows switch with the editor and independently attached observers keep their own runs. The branch identity shows the source run, time and label. A confirmed Restart clears the current trace and starts at zero. Earlier checkpoints stay in the list and can still be restored.

If opening a branch is unconfirmed, choose **Retry restore** to recover the same attempt. Choose **Delete checkpoint** to free a saved entry. Existing branches remain available. Checkpoints last until deletion or server shutdown. **Return to draft** pauses the selected run and closes the run family in this editor. Reloading also closes the family. Model files store the draft and its layout. [Checkpoint HTTP API](http-api.md#save-and-restore-checkpoints)

### Schedule settings and modeled faults

In the draft, choose **Tools → Experiment plan** to schedule parameter changes or open a plan file. Choose **Review attachment**, check the exact owners and choose **Attach to draft**. The editor selects **Locate events**.

Starting a new diagram or opening another one detaches the plan. Changes in parameter ownership require another review, even after **Undo** or **Redo**. Numeric and layout edits keep the attachment. See the [experiment walkthrough](experiments.md).

### Check several cases

In the draft, choose **Tools** and **Scenarios** to compare several experiment plans against the same checks. **Run all cases** evaluates the saved inputs at Max. **Inspect case** replays one case and keeps a paused run. Select the run number to open **Run details**. Choose an evidence button to inspect its exact output and accepted index in Playback. Save the scenario JSON separately from its text report for a repeatable test. [Author cases, inspect a violation and replay the file from Python](experiments.md#compare-cases-in-the-editor)

### Play back accepted frames

Open **History** to see the recorded time range. Opening or closing History leaves the run and the selected frame alone. Seek to a model time to enter **Playback**. Click the scrubber, enter the time in seconds and choose **Seek**, or focus the scrubber and step with the arrow keys. **Beginning**, **End**, Home and End select the exact first or last frame. The run strip shows the accepted index and a short time reading. Open History to see the exact time, the recorded extent and the current server mode and time.

**Play** starts at the first frame from Live or continues from the selected frame in Playback. Choose ×0.1, ×1 or ×10 for the playback speed. At ×1 each elapsed second advances the target by one model second. The cursor stays at the accepted frame at or before the target and pauses at the end that was available when you pressed Play. If the run has grown, press Play again or seek to the new end. **Pause playback** holds the selection. **Go Live** returns to current observations and enables server controls.

Diagram, Operator panel, Mimic, Event journal, Run traces and following Scope tabs use the same accepted frame. The inspector reads the selected block's recorded outputs, wired inputs and available state. A state binding displays its availability when capture was off or the block was inactive. The panel shows recorded measurements and the journal shows alarms and retained records through the chosen index. Use **Seek to event** to change the frame or **Jump to** to navigate to its model owner at the current position. Diagram **Back** preserves that position. Start, Pause run, Restart, Run until and setting edits are available in Live.

For an active **Comparison**, Full, Compact and the inspector keep showing the operator fixed for the run. The inspector reads `a`, `b` and `y` from the selected frame. If the block or an enclosing subsystem was disabled, Playback shows the operator as unavailable because its setting could change during the run.

### Run until a time or condition

While paused, choose **Run until** in the run toolbar. Set **Steps** to the maximum number of new accepted samples. Choose an absolute **Model time** or a **Signal condition**, then select **Advance to target**. The same toolbar works while viewing the Diagram or Operator panel. **Start / continue** uses the Steps budget without a stop target.

At a paced rate, the target row can be visible before the batch completes. If you choose **Pause run** during its final wait, Run until reports the interruption and the accepted position.

For a signal condition, search by path or output name and choose the exact output or vector lane. Set **At least** or **At most** and enter the threshold. The run checks the live value at admission and then each accepted row. If you created it with **Locate events**, enable **Locate crossing** to stop at a bracketed crossing between ordinary steps. The run still settles all controls before checking the final value. An unbracketed excursion can pass unseen.

With a constant input of 2 driving an Integrator starting at zero, a 0.25 s Runge–Kutta 4 run reaches 0.625 s with an integral of 1.25. Set **Run until** to 0.625 s and inspect the final Scope sample. A subsequent ordinary step reaches 0.875 s. With a threshold of at least 0.75 instead, the accepted-row condition stops at 0.5 s, while **Locate crossing** stops near 0.375 s. The toolbar reports the stop reason, exact time and selected reading from the batch receipt. A target already satisfied at admission reports the live boundary and adds no sample. [Run-to-target API](http-api.md#run-to-a-target)

### Freeze a block

Select an executable block or subsystem in the running editor and choose **Freeze** in the inspector. The hold takes effect at the acknowledged accepted time while other blocks continue. The card shows a pause mark. Inside a frozen subsystem, the inspector shows which ancestor holds the child. Release that ancestor before changing a child's freeze or editing its runtime parameters.

Choose **Unfreeze** on the held placement to resume its local clock. Live outputs may change immediately as the block evaluates its current inputs. Scope keeps its accepted trace and any pinned baseline. The next accepted sample records the released block's new values. A failed unfreeze keeps the existing hold. Pausing the run preserves freezes. A successful **Restart** clears them. Saved diagrams and draft history contain the model and layout.

### Disable a block in the draft

Select a block or subsystem and choose **Disable** in the inspector. **Zero outputs** is the default. Choose **Bypass** in **Disabled behavior** to forward the current input through a single input and output of the same concrete shape. A width-one vector is distinct from a scalar. A flexible input cannot be bypassed. Use **Check diagram** to find an unwired bypass or an instantaneous loop it introduces.

A dashed card and slashed mark identify disabled placements. Inside a disabled subsystem the inspector shows which ancestor disabled it. It reports internal outputs as inactive zero placeholders and continuous states at their configured initial values. A Scope inside the subtree labels its channels inactive. Outside the subtree, Scope can plot the effective boundary outputs. A disabled placement cannot be frozen or tuned during a run. An active ancestor can still hold its bypass outputs with **Freeze**.

Choose **Re-enable** in the draft to restore execution from the configured initial values on the next run. Each mode change keeps the positions, overrides and wiring, takes one Undo step and clears the retained Scope and signal pin. **Save JSON** writes version 2 as long as any saved subsystem or the root contains a disabled placement. Saving a draft without executable extensions writes version 1 again. Older releases require a mode-free file.

## Plot signals with Scope

To compare two signals, open **Blocks**, choose **Scope** and place it on the diagram. It starts with inputs `in1` and `in2`. For a different number of inputs, set **Scope channels** before choosing the starter. A saved Scope definition keeps its existing ports. You can leave any input unwired.

Wire the signals you want to compare, then click the Scope block title or activate it with Enter or Space. A separate browser tab opens with the connected channels selected. Click the same Scope again to return to its existing tab. If the browser blocks the new tab, allow pop-ups for the editor and try again.

The plot fills the tab. Its legend shows short channel names. Open **Signals** to see each input, qualified source and vector lane. Type part of a name to filter the list. Press Down to focus the first match and Space to toggle it. Two inputs wired to the same output can be selected independently and share one source in each accepted trace request. Open **Values** to inspect the selected sample. Press Escape to close a tool and return focus to its button.

The tab follows the editor by default. Clear **Follow editor** and use **History** to inspect a local playback position. Check **Follow editor** again to rejoin the editor. The trace includes samples before you opened the Scope. Restart begins a fresh trace generation. The editor stays open with its run controls and general trace selection.

After **Return to draft**, the Scope tab can still inspect the last paused run. The trace belongs to the draft you ran. Moving blocks keeps it available. Rewiring, changing a draft value, or opening a document clears existing Scope tabs. Creating a run attaches open Scope tabs for the unchanged draft. A Scope tab that is already connected can keep observing its run after you close the editor.

Open this instrumented pilot in the editor, create a run, and advance 1000 steps. The Scope shows the reference at 1 and position at about 0.4483 m at accepted index 1000.

```sh
PYTHONPATH=python python3 - <<'PYTHON'
from rt_sym.pilot import build_pilot

diagram = build_pilot()
diagram.add_builtin("position_scope", "scope", inputs=["reference", "position"], outputs=[])
diagram.root.add_instance("position_scope", "position_scope")
diagram.root.connect(("reference", "y"), ("position_scope", "reference"))
diagram.root.connect(("plant", "q"), ("position_scope", "position"))
diagram.save("/tmp/pilot-with-scope.json")
PYTHON
```

### Compare the pilot with a pinned run

Use Forward Euler with a step of 0.001 s. After 1,000 steps, open the Scope and wait for all 1,001 accepted samples to load. Leave both channels selected. Open **Compare**, enter `Kp = 2` in **Baseline description**, and choose **Pin baseline**. In the editor, select `controller / proportional` in the live run and change its paused gain to 3. Choose **Restart**, advance 1,000 steps, and return to the same Scope. The solid curves show the current generation and the dashed curves show the pinned generation. At index 1,000, the reference is 1 and the position is about 0.593689424 m in the current run and 0.448272831 m in the baseline.

Compare by model time when the runs use different step sizes. In Playback, open **Values** to inspect the current accepted sample. The baseline table shows the nearest recorded baseline sample with its own index and time. It uses the earlier sample when two are equally near. Outside the captured time range the table reports that there is no matching sample. Selecting current channels leaves the pinned channels available.

The baseline stays in that Scope tab through Restart, Return to draft, layout moves, and a new run of the same executable draft. Changes to the executable draft and reloading the Scope clear it. Open **Compare** and choose **Remove baseline** to pin another trace. Each baseline can store up to 250,000 numbers across recorded times and the unique sources of the selected channels. Select fewer sources or pin a shorter run if the trace exceeds the limit.

### Inspect a smaller plot range

Drag a rectangle inside the Scope axes to fix both the model time and value limits. Drag again to narrow that window further. Press Escape during a drag to cancel it. Resizing the plot also cancels an unfinished rectangle. For exact limits, open **Plot range**, edit the four bounds, and choose **Apply range**. Use **Fit** to show the full extent of the displayed traces.

Both traces use the same fixed limits, and the window stays in place while the run advances or restarts, while you choose channels, and when you run the same draft again. Each Scope tab has its own window. Reloading the tab or changing the executable draft clears it. Playback can select any accepted position, including samples outside the fixed window. Scope reports an out-of-window selection without changing the plot limits.

### Measure between two times

In **Time**, open **Measurements** and click two points on the plot to place A and B. The tool stays open while you use the plot. To set either cursor by keyboard or touch, choose A or B, enter its **Anchor time (s)**, and choose **Set cursor**. You can enter a time covered by the current trace or the baseline even when it is outside the zoom window. Dragging a rectangle still zooms the plot, and the playback position moves independently.

Each trace reports its own nearest accepted sample at A and B. Its table lists the accepted indices, recorded times, channel values, and signed differences from A to B. The earlier sample wins an exact tie. A trace that has yet to reach an anchor shows that reading as unavailable. Rounded readings provide the exact values in their tooltips and to screen readers.

Closing **Measurements** hides the guides and tables. Restart and new runs of the same draft keep the anchors. **Clear cursors**, reloading the Scope, or changing the executable draft removes both anchors.

### Plot a phase portrait

Open `/editor?example=phase-portrait` at the server's HTTP address, or use **Open JSON** with the [damped oscillator model](../examples/phase_portrait.json). The example URL fills in **Runge–Kutta 4**, a step of **0.03125 s**, and **512** steps. Enter those settings when opening the file manually. Choose **Create run** and **Start / continue**, then open **Phase portrait** and select **XY**.

Open **Axes** and choose **Position (m)** for X and **Velocity (m/s)** for Y. The pickers use the checked Scope channels and identify their sources, including vector lanes and repeated taps. **Swap axes** switches X and Y. The trajectory starts at the right, at position 1 m and velocity 0 m/s, and spirals clockwise inward as the oscillator loses energy. Turn off **Follow editor**, open **History** and seek to 1 s. Open **Values** to read both coordinates. Index 32 shows about 0.575709 m and −0.744674 m/s. Index 512 is at 16 s.

The arrow shows the order of the accepted samples. A pinned baseline appears dashed when it captured the same two channels and sources. The baseline marker uses the nearest recorded time within its capture, with the earlier sample winning a tie. Each marker and readout comes from its own accepted row. The comparison reports when a matching row or channel is unavailable.

Drag to zoom, enter X and Y limits in **Plot range**, or choose **Fit** for the full extent of both trajectories. Changing an axis fits the new pair. Switching back to **Time** restores its window and measurement cursors and keeps the inspected index. Long trajectories may show a simplified drawing. Playback draws the selected pair even while earlier chart pages are loading. Exact coordinates are available in the reading tooltips and to screen readers.

## Check the pilot round trip

Save a full PI model with a nonzero disturbance from Python.

```sh
PYTHONPATH=python python3 - <<'PY'
from rt_sym.pilot import build_pilot
build_pilot(disturbance=1).save("/tmp/pilot.json")
PY
```

Open the model in the editor. Place a gain in the disturbance path, connect the disturbance to its input, and connect its output to `force / b`. Set its gain to 3 and save. Use the downloaded file in the following check.

```sh
PYTHONPATH=python python3 - <<'PY'
from rt_sym import Client, Diagram

client = Client(base_url="http://127.0.0.1:8080")
run = client.create_run(Diagram.load("/tmp/downloaded-pilot.json"), step_size=0.001)
assert run.sample(0).signal("force", "y") == 5
run.advance(1000)
sample = run.sample(1000)
assert abs(sample.signal("error", "y") - (1 - sample.signal("plant", "q"))) < 1e-9
print(sample.time, sample.signal("plant", "q"))
PY
```

With a zero-disturbance pilot, compare editor and Python traces at the same accepted index. Pause, edit `controller / proportional`, and continue. Restart after changing the proportional gain to 3 and compare with a fresh Python run built with `build_pilot(kp=3)`.

Run the editor's model and routing regression tests with Node.js 24.

```sh
node --test tests/editor_model.mjs tests/scope_baseline.mjs tests/scope_plot.mjs tests/scope_measurements.mjs
```


## Inspect the event journal

Choose **Event journal** during a run to read scheduled settings, timer and other discrete-control transitions, alarm raises and clears, and failed batches. Records show their model time and accepted index. A live event belongs to that boundary and leaves the accepted sample intact. **Jump to** selects the exact placement or its output, and diagram **Back** returns to the journal. [Pump availability walkthrough](experiments.md#read-the-event-and-alarm-journal)
