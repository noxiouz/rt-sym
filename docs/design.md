# Product design

rt-sym models continuous-time control systems as connected blocks. A user should be able to build a diagram with the mouse, run an experiment, and automate the same experiment in Python. The first pilot is a [closed-loop position controller](pilot.md).

## Simulation server and clients

Clients connect directly to a configurable server address. One server runs the entire simulation on its host. For a larger model, that host can be a compute machine while Python and the browser run on a laptop. The pilot exercises the same connection on one machine using a loopback address. Local clients on Unix can also use a Unix-domain socket. The server can expose both listeners for the same run, allowing a local controller to use the socket while a browser observes over TCP.

The server owns the model graph, solver, simulation clock, block states, and recorded samples. Clients send model edits and run commands. The server records time-stamped samples for every named output. Clients can retrieve all outputs or select qualified output names for a trace read. A selection can change during a run and applies to earlier accepted samples as well as new samples. The solver advances between commands independently of network round trips.

Clients can read one accepted frame by index or model time. A time selects the latest accepted row at or before it and clamps to the trace extent. The reply identifies the generation and extent that supplied the readings. Runs can also capture continuous states, with 64 MiB of state payload per run. This option is initially on in the editor and off for direct API and Python creation. Inactive slots report unavailable in a frame, while disabled boundaries retain their effective outputs. Live changes leave the recorded frame intact. [Recorded frame API](http-api.md#read-a-recorded-frame)

A controller can save a named checkpoint at a confirmed paused boundary and restore an independent server run from it. The branch continues the captured solver, sampled blocks, delay buffers, freeze and experiment histories. Its index zero contains the saved accepted row at the original model time, with current settings and Live outputs captured separately. Each branch has fresh credentials and its own trace, journal and batch scope. The bounded checkpoint archive lasts for the server process. The editor keeps its run family in the open session. [Checkpoint workflow](graphical-editor.md#save-and-branch-from-an-accepted-boundary)

A terminal script can build and run a model headlessly through the Python client. In the pilot, a browser can attach to that same run after it starts. It reads the current simulation time and block values and plots incoming samples. The browser has read-only access to that run. The server accepts run commands and parameter changes only from the controlling Python client. The [simulation HTTP API](http-api.md) specifies the run credentials, control requests, and sample cursors.

The [browser editor](graphical-editor.md) uses the same API to build diagrams and controls runs it starts itself. A saved model can include optional block positions for the root graph and each shared subsystem definition. The editor restores these positions on open and arranges blocks that have no usable saved position. Python preserves the layout through a model file round trip. The Rust execution and export paths use the executable model. [Saved diagram layout](../tasks/0021-save-diagram-layout.md)

An operator panel is an ordered set of numeric displays, needle gauges and threshold lamps in the saved model. Each card names one exact placed output, with a separate one-based lane for a vector. The editor and standalone observer share a renderer. A visible panel requests one projected row for the distinct available sources at the latest observed accepted index. It keeps accepted values separate from paused live edits, reports stale readings with their recorded time, and clears readings on a run or generation change. The observer suspends trace backfill until the user returns to the trace view.

Each editor or standalone observer can inspect the current generation in read-only Playback. The transport shows an exact accepted time and index alongside the current server status. The editor shares its cursor with the embedded monitor and following Scope windows, while other viewers keep local positions. Diagram readings, instrument measurements and journal alarm states are projected from that accepted row. Time and XY markers can use the same row before the plot loads its earlier pages. [Playback workflow](graphical-editor.md#play-back-accepted-frames)

The panel is optional presentation metadata. It leaves execution and export unchanged. Known output renames and grouping moves update the qualified binding. Deleting or otherwise losing a target leaves the card unbound across Save/Open. Draft history restores the prior card and binding together, and panel-only edits preserve retained Scope and signal pins. [Saved operator panel](../tasks/0064-operator-panel.md)

The editor routes horizontal and vertical wires from the rendered ports and shows an arrow at each input. A signal with multiple destinations shares a trunk where space allows. Dots mark branches, and gaps distinguish crossings of separate signals. Hover or focus a connected port to trace its source and destinations, including during a run. Each placement can move an individual input or output to any edge. Both presentations share these sparse side preferences. The router uses measured terminal positions, reserves a perpendicular approach at each edge, and points the arrow into the destination. The canvas leaves room for wires outside cards at its origin without changing saved positions. Auto layout aligns forward-facing horizontal pairs when space permits. [Choose port sides](../tasks/0059-port-sides.md)

Routing uses the current block positions, viewport and a bounded set of tracks around cards. During a drag the attached nets follow the moved ports while the other nets stay in place. After the move the editor routes the graph again. Wire shapes and highlighting are derived from the graph and do not enter the saved model or its history. [Orthogonal wiring task](../tasks/0039-readable-orthogonal-wiring.md)

Users can disconnect or replace the driver of one exact input while preserving the signal's other receivers. Edits inside a shared definition preview its affected occurrences before confirmation. Removing its final bound target leaves the exposed inlet and its outer wires in place. [Edit an input branch](../tasks/0049-edit-input-branch.md)

Branch insertion places a compatible one-input, one-output block between an input and its driver. The block, its position, and both connections form one edit. For a shared inlet, the editor checks all affected drivers and enclosing bindings before it can narrow the inlet's accepted shape. [Insert a block on a branch](../tasks/0050-insert-on-branch.md)

**Auto layout** arranges the current graph in layers using measured cards and ports. It keeps a forward path through feedback loops and places Scopes near their sources or a block reading the same signals. Usable saved positions anchor the arrangement when the editor fills missing positions. An explicit layout change takes one layout-only history step. [Feedback-aware auto layout](../tasks/0040-feedback-aware-auto-layout.md)

The active workspace fills the editor window. File actions, draft tools and run settings open from the app bar. **Blocks** opens the library above the diagram while the user chooses a block. A single selection can open an [Inspector](../tasks/0106-narrow-inspector.md) beside or below the diagram. Dismissing it keeps the selection. These controls affect the local view only. [Diagram workspace](../tasks/0100-diagram-workspace.md)

The editor centers a loaded graph the first time Diagram is visible. The [initial fit and Fit command](../tasks/0104-responsive-diagram-fit.md) keep the graph centered when the usable viewport changes size. While fitted, [switching between Full and Compact](../tasks/0105-fit-presentation-switch.md) centers the new layout at its own scale. Manual navigation, a different graph, or a layout or wiring edit ends the fit. Editing a project variable leaves the fit intact. The editor can center selected blocks in draft and run views. These actions change the local viewport without changing the saved positions, draft history, or Scope. Placement, wiring, and layout use diagram coordinates. Placing a block before the origin translates only the current graph and presentation to keep saved coordinates nonnegative. Undo restores the original positions and removes the block in one step. [Viewport](../tasks/0041-diagram-viewport.md)

Full and Compact show the same graph with independent block positions. Compact uses block symbols and fixed spaces for names, which can be hidden and disappear below 75% zoom. Hover or focus a block or terminal to read its full name. Shared subsystem definitions have one layout per presentation, and saved files can carry both layouts. [Compact diagram](../tasks/0042-compact-diagram.md)

**Find** searches placed occurrences and their terminals. Results carry the exact instance path, port name and direction, so shared definitions and punctuation in IDs remain distinct. A jump opens the containing graph. Diagram **Back** restores its previous selection, focus, presentation and viewport. Navigation works in draft and run views. [Instance and port navigation](../tasks/0043-find-diagram-instances.md)

A signal pin follows an exact output through subsystem aliases and bindings to its receiving inputs. It stays highlighted through navigation, including at bound terminals without a local wire. A vector is one signal, and traversal ends at each receiving block. Topology edits clear the pin. Layout, view, and parameter changes preserve it. [Pinned signal path](../tasks/0044-pin-signal-path.md)

Both Full and Compact show the equipment symbol of a shared definition. Compact can also show a short tag for each placement. Full instance IDs remain available on the diagram and through Find. The saved appearance leaves executable fields and observations intact. [Equipment symbols and tags](../tasks/0045-equipment-symbols.md)

The draft Inspector opens a [symbol gallery](../tasks/0109-symbol-gallery.md) for built-ins, equations and subsystems. It names the shared definition, marks its current symbol and previews the selected block's ordinary Compact glyph under **Default**. Choosing a tile updates all placements in one edit. Only Pump, Gate valve and Tank use state sources. Switching to a static symbol or Default retains the binding and display range for later use.

A shared equipment definition can bind a scalar output or continuous state. Each placement reads its own value from the editor's current observation, including an exposed scalar output on a subsystem. Compact draws distinct states in the existing icon space. A confirmed pause keeps the last reading. A failed read, an uncertain command outcome, or two seconds without confirmation while running marks the state stale until the next confirmed observation. [Live equipment states](../tasks/0046-live-symbol-states.md)

A Tank definition can save a display range and unit. The editor places its waterline from the exact occurrence's confirmed Live or accepted Playback reading. The diagram and Mimic share the waterline drawing and reuse their existing readings. They keep the exact value available when the drawing reaches a scale bound, and show a neutral vessel for unavailable readings. [Tank display range](graphical-editor.md#live-equipment-states)

The editor can undo and redo the last 50 completed changes to the current draft, including model edits and block movements. New and Open start a new history when they replace the draft. The history is local to the editor session. [Draft undo and redo](../tasks/0022-draft-undo-redo.md)

In a draft, users can select multiple blocks in the current graph and move, group, or delete them together. The inspector shows details for one selected block. Block toggles and a rectangle dragged on the canvas use the same selection. [Multiple block selection](../tasks/0023-multiple-block-selection.md)

The editor can copy a selection and paste it into the same draft, including between the root graph and shared subsystem graphs. Paste creates instances that share their definitions and have their own parameter and initial-value overrides. It preserves relative positions and wires between copied blocks. The clipboard stays in the open editor and clears when the document is replaced. [Copy and paste diagram blocks](../tasks/0024-copy-paste-blocks.md)

The [Scope block](../tasks/0016-oscilloscope.md) opens a separate browser tab for the accepted history of its wired inputs. The tab overlays the connected channels on one model-time axis. A Scope can live inside a subsystem, where its channels follow the selected subsystem instance. It has no outputs or simulation state. The editor keeps its schematic and run controls in the original tab.

The [Scope and observer workspaces](../tasks/0103-scope-workspace.md) keep the chart, position and compact legend in view. **Signals** identifies full channel sources and **Values** presents the selected readings. Opening a tool or resizing the chart preserves the selection and accepted history. Scope adds comparison, range, measurement and axis controls. The standalone observer offers connection settings and its own **History** controls. **Run traces** uses the editor's connection and cursor.

A Scope can pin one set of accepted channel curves as a baseline. The tab overlays the baseline and the current trace by their recorded model times, with each run, generation, and capture extent identified. The baseline survives Restart and a new run of the same executable draft. It stays in the open Scope tab and clears when the draft's executable model changes or the tab reloads. [Scope run comparison](../tasks/0025-compare-scope-runs.md)

In Scope, drag a rectangle on the plot or enter time and value limits to inspect a smaller region. The selected limits stay fixed as the traces update. **Fit** restores the full extent of the displayed curves. Playback continues to inspect the current run by accepted index or time. [Scope plot zoom](../tasks/0026-zoom-scope-plot.md)

Scope has two measurement cursors, A and B. Place a cursor on the plot or enter a model time. For each displayed trace, Scope reports the nearest accepted sample within the trace's time range, its recorded time and channel values, and the signed differences from A to B. The cursors are local to the Scope tab and independent of the playback cursor and zoom. [Scope measurement cursors](../tasks/0027-scope-measurement-cursors.md)

Scope can plot two selected channels as an XY trajectory. Each axis identifies a receiving channel and lane together with its exact qualified source. The plot joins finite pairs from the same accepted row in index order and breaks at missing readings or indices. A compatible pinned trace uses its own rows. The XY window is independent of the time window and cursors. Each trajectory draws at most 8,192 retained points, while Fit uses the full paired extent and inspection uses the original rows. [Scope phase portrait](../tasks/0067-scope-phase-plot.md)

## Authoring a model

A block declares named inputs and outputs. Depending on the block, it may also declare parameters and continuous states with default initial values. An instance can override each state's initial value by name. A connection carries a signal from an output to an input. The same output can feed a feedback path and a plot. The pilot starter library contains a constant source, a step source, a signed sum, a gain, an integrator, and a differentiator.

A saved diagram can move between clients. A user can build it in Python, edit it graphically, then reopen the edited model from a terminal script. Numerical regression tests use the same Python workflow to run a model and check its outputs.

An optional Mimic artboard stores an ordered freeform scene of artwork, process equipment, pipes and readings. It can bind exact outputs, vector lanes and continuous states to display current Live values or one accepted Playback frame. Its editor has independent navigation and shares a read-only rendering with the standalone server observer. Mimic edits enter draft history as presentation changes. The metadata has its own version and leaves model features and numerical execution unchanged. [Mimic workspace](graphical-editor.md#author-a-mimic-artboard)

The editor and observer initially fit and center the whole artboard in the available space. An open side pane changes that space. A manual zoom stays in effect as new readings arrive. The editor shows authoring tools on request. Opening a tool, resizing the view or cancelling a press sends no command. [Mimic layout](../tasks/0102-mimic-workspace.md)

Equipment cards combine exact current or accepted readings with one selected trend. The viewer requests at most 512 accepted rows through the read-only sample route and keeps the accepted endpoint separate from Live values after a paused edit. A pump with diagnostics can request a second output for its running indication. Supplemental selectors are saved with the item and follow known exact source renames and grouping edits. [Equipment cards](graphical-editor.md#inspect-equipment-cards)

Pump cards separate current conditions from the last measured stop. The command and up to five ordered permissive checks show the first known block, other check states and related readings at the confirmed position. A stop requires two consecutive accepted readings of the running output that cross from at or above its threshold to below it. Each viewer can seek independently to the measured stop or to a retained transition of an interlock. These observations establish the sequence of changes. The actual cause of a stop can require further investigation. [Pump diagnostic checks](graphical-editor.md#explain-pump-conditions)

Mimic items can also bind declarative rules for color, captions, visibility, and position. The visible scene evaluates its rules from a coherent confirmed observation. Missing readings use typed defaults and identify affected bindings, even when a rule hides the item. Pipe pulses follow the same model-time position as the readings. [Presentation bindings](graphical-editor.md#set-presentation-bindings-and-preview-a-rule)

Mimic pump impellers can use a schematic running cue or a measured cumulative turns source. Built-in and custom valve markers use an exact measured opening. The renderer derives poses from a confirmed observation or accepted frame and shares exact source projections with the other Mimic readings. Playback can reconstruct shaft orientation from the selected row alone. [Equipment motion](graphical-editor.md#show-pump-rotation-and-valve-travel)

An artboard can store a library of static symbols imported from a restricted SVG subset. The saved library contains normalized shapes and their effective paints. Each placement fits the symbol's original viewBox into its box and supplies a tint for the symbol's `currentColor` shapes. The editor and standalone observer draw the same geometry and apply the same presentation rules. [Custom Mimic symbols](graphical-editor.md#import-a-custom-mimic-symbol)

Mimic buttons and switches refer to an identical saved Operator panel switch by its exact owner and positions. Their fixed action captions and placement stay independent of presentation bindings. In Live, the editor shares the panel's revision, attempt, and confirmed setting. Observers can display the confirmed setting, and Playback hides it. Accepted signal readings remain tied to their own frame. [Mimic controls](graphical-editor.md#place-and-use-mimic-controls).

Users can define blocks with differential equations. In the pilot, the author declares each continuous state and writes one explicit first-order derivative equation for it. For the spring and damper, the author declares position `q` and velocity `v` as separate states and supplies initial values for both. The [pilot plant](pilot.md#diagram) shows the equation source. Direct higher-order equations are future work. For a derivative of a signal from another block, the pilot uses an explicit differentiator block.

A group of connected blocks can become a named, reusable subsystem with exposed inputs and outputs. A diagram can contain multiple instances of its definition. For example, two axes of a larger installation can use the same controller definition with separate measurements and commands. Each instance owns its state, including the state of any integrator inside it. The editor and Python must both be able to address signals from a particular instance.

The editor can give one subsystem placement a copy of its graph, interface and internal layouts while retaining shared child definitions. The placement keeps its identity and its parent connections. When the placement is inside a shared ancestor, the editor directs the author to make that ancestor independent first. [Make one subsystem independent](../tasks/0053-independent-subsystem.md)

The editor previews exposed port and binding edits across the occurrences of a shared subsystem. Renaming a port keeps its parent connections and enclosing bindings. The editor checks the callers in every saved graph and preserves the referenced scalar and vector contracts. A flexible inlet can narrow when all of its callers and sibling targets accept the resulting shape. [Edit exposed ports](../tasks/0054-subsystem-ports.md)

The Block library groups starters and reusable document definitions into named sections. Search looks across sections and distinguishes starters from existing definitions using their exact IDs. Section assignment is saved on the shared definition and has no effect on calculations. [Library sections and search](../tasks/0047-library-sections.md)

Repeat placement lets authors place several fresh instances of the same reusable definition. Each placement has its own position and one Undo step. The editor keeps the definition armed during panning and scrolling until the author finishes, navigates away, or makes another edit. [Repeat placement](../tasks/0048-repeat-placement.md)

Python and the editor use the same ordered starter catalog. Python can discover starters and reusable definitions in a loaded diagram and create fresh starter definitions offline. [Python block library](../tasks/0051-python-block-library.md)

Definition import copies one reusable definition and its dependencies from a saved model. The editor and Python preview differences in declarations and saved layouts, list exact placement paths and identify references in unused graphs. Matching definitions and positions reuse existing IDs. Conflicting IDs block the import by default. [Import saved definitions](../tasks/0052-import-saved-block.md)

An author can keep both revisions by mapping incoming definitions to distinct IDs. The importer checks each parent with the new child IDs, so a single change can require several new names. All additions form one edit. Existing placements keep their original references. Placing the new revision is a separate choice. [Import alongside](../tasks/0096-side-by-side-library-import.md)

A project can declare finite scalar variables by exact name. An instance can bind a declared block or subsystem parameter with `parameter_refs`. An explicit reference takes the place of a literal override. Detach converts the saved variable value to a literal. Bindings inside a shared subsystem apply to every occurrence, and deletion checks all saved graphs. Definition import requires matching destination values for the referenced variables in the selected closure.

The compiler resolves saved variable values before validating effective parameters and uses the resulting slots for CPU, native and Wasm execution. The run keeps expanded recipients for each variable. A paused edit checks every bound occurrence for freeze, stages the active slots, validates coupled rules and evaluates the accepted boundary once before committing the live values. A frozen recipient blocks the edit even when it is dormant inside a frozen ancestor. Compile-fixed rules constrain active recipients. Dormant recipients have no writable slots. A rejected edit leaves the previous values and history intact. Restart retains confirmed runtime values. [Project variables](../tasks/0062-project-variables.md)

A reusable subsystem declares named finite defaults in `parameters` and exposes them to direct children through `bindings.parameters`. Child subsystems can forward these values through their own interfaces. Each member uses one explicit source from a literal override, a project variable, or an enclosing binding. Detaching an enclosing binding restores the child's declaration default. A shared edit identifies its affected occurrences and takes one Undo step. Grouping forwards enclosing bindings through the wrapper. Independent copies retain the parameter interface. Import checks this interface and its targets throughout the selected dependency closure. [Subsystem parameters](../tasks/0063-subsystem-parameters.md)

The compiler resolves bindings from the outermost owner through its descendants before validating effective values. A paused controller can tune an individual placed subsystem parameter after confirming the current trace generation. Editing an owner uses the same atomic transaction for all of its recipients, including frozen-ancestor checks for intermediate and dormant recipients. Snapshots and completed receipts carry the confirmed values, owner paths and blockers. Native and Wasm export resolve the saved values through the same compiler.

Any saved subsystem with parameter declarations or bindings requires version 2 and the sorted `subsystem_parameters` feature, even when unused. A model using all three features lists `block_disable`, `project_variables` and `subsystem_parameters` in that order. Rust callers constructing a `SubsystemBindings` literal can supply `parameters: Default::default()` to keep the previous empty interface.

Version 2 advertises `project_variables` when the document declares a variable or uses a parameter reference. A document with both extensions lists `["block_disable", "project_variables"]` in that order. Rust callers constructing a `Document` or `Instance` literal can use `project_variables: Default::default()` and `parameter_refs: Default::default()`, respectively, for legacy behavior.

### Starter block declarations

An executable version-1 built-in definition names one of the operations below. Each operation defines its required declarations. Most signal-producing starters have one output named `y`. Scope is a sink. Definition values supply defaults, and instances can override them by name.

| Operation | Inputs | Parameters | Continuous states | Output |
| --- | --- | --- | --- | --- |
| `constant` | None | `value` | None | `value` at every time |
| `step` | None | `time`, `before`, `after` | None | `before` for times strictly earlier than `time`, then `after` |
| `sine` | None | `amplitude`, `frequency`, `phase`, `offset` | None | `offset + amplitude*sin(2π*frequency*t + phase)` |
| `sampled_signal` | None | Indexed times and values, `interpolation` | None | Table value at the supplied model time |
| `signed_sum` | One or more named inputs | A parameter of the same name for each input with a value of -1 or 1 | None | Sum of each input multiplied by its sign |
| `gain` | `u` | `gain` | None | `gain * u` |
| `saturation` | `u` | `lower`, `upper` | None | Limit `u` to the closed interval `[lower, upper]` |
| `dead_zone` | `u` | `lower`, `upper` | None | `u - lower` below `lower`, zero inside the closed interval, and `u - upper` above `upper` |
| `logic_and` | `a`, `b` | None | None | 1 when both inputs are true and 0 otherwise |
| `logic_or` | `a`, `b` | None | None | 1 when either input is true and 0 otherwise |
| `logic_not` | `u` | None | None | 1 when the input is false and 0 otherwise |
| `comparison` | `a`, `b` | `relation` | None | 1 when the relation holds and 0 otherwise |
| `switch` | `control`, `off`, `on` | None | None | `off` for false and `on` for true |
| `hysteresis_relay` | `u` | `lower`, `upper`, `initial` | None | 1 at or above `upper`, 0 at or below `lower`, or the held value between |
| `sr_latch` | `set`, `reset` | `initial` | None | 0 when reset is true, 1 when only set is true, or the held value |
| `on_delay_timer` | `u` | `duration` | None | 1 after the input has held true through its sampled deadline |
| `integrator` | `u` | None | `x` | Current state `x`, with state derivative `x' = u` |
| `differentiator` | `u` | None | None | Backward difference over accepted samples |
| `transport_delay` | `u` | `delay`, `initial` | None | Interpolate accepted inputs at model time `t - delay` |
| `unit_delay` | `u` | `initial` | None | Input at the previous accepted step, or `initial` at startup |
| `transfer_function` | `u` | Indexed denominator `a` and numerator `b` coefficients | `x0` through `x(n-1)` for denominator degree `n` | Continuous scalar response to `B(s)/A(s)` |
| `pid` | `u` | `kp`, `ki`, `kd`, `tau` | `integral`, `filter` | Sum of proportional, integral and filtered-derivative terms |
| `mux` | Scalar `u1` through `uN` | None | None | Vector `y` with lanes in numerical input order |
| `demux` | Vector `u` | None | None | Scalar `y1` through `yN` in numerical lane order |
| `scope` | One or more named inputs, each of which can be left unwired | None | None | None |

The signed sum, gain, saturation, dead zone, and differentiator declare their current-input dependencies for `y`. An integrator's output is available from the caller's state snapshot before its input is available for the derivative. Executable resolution checks the operation and its required declarations. Version-1 JSON structurally preserves other built-in operation identifiers.

The Saturation and Dead Zone starters supply `lower = -1` and `upper = 1`. Their executable defaults and each instance's effective limits must be finite with `lower <= upper`. Each paused edit checks the resulting pair against the instance's current effective limits before updating the live observation. [Saturation block](../tasks/0028-saturation-block.md)

Equal limits `c` give the constant output `c` for Saturation and the shifted signal `u - c` for Dead Zone, with zero at `u = c`. A Dead Zone subtraction that produces a non-finite output rejects the candidate evaluation. [Dead Zone block](../tasks/0029-dead-zone-block.md)

AND, OR, NOT and Switch accept 0 or 1 on Boolean ports. Either signed zero is false. AND and OR check both operands, and Switch requires and evaluates both scalar data arms. These blocks and Comparison depend on all their inputs at the current time. A failed evaluation keeps the prior accepted boundary. Disabled zero supplies zero without evaluating the block, and NOT supports the usual scalar bypass.

Comparison uses exact binary64 comparisons. Codes 0 through 5 for `relation` mean `<`, `<=`, `==`, `!=`, `>=` and `>` respectively. The default is 4. Compilation validates both the default and effective relation, including for disabled placements. An active Comparison's relation is fixed for the run even when supplied by a project variable or exposed subsystem parameter. Native and WebAssembly exports use the same scalar rules and report numerical failures through the existing ABI. [Logic and Switch](../tasks/0069-logic-switch-blocks.md)

### Sine generator

Sine evaluates the waveform at the supplied model time in seconds, including solver trial times. Amplitude and offset can have either sign. Frequency is nonnegative in Hz, and phase is in radians. All four parameters must be finite. The starter has amplitude 1, frequency 1 Hz, phase 0 and offset 0. Zero frequency holds the value set by the phase, and zero amplitude gives the offset. An exact whole turn in the rounded frequency-times-time product repeats the initial phase reading. [Sine generator task](../tasks/0035-sine-generator-block.md)

Paused edits apply at the current model time and can cause an immediate jump in the live value. Accepted samples retain their recorded values. Restart evaluates the effective parameters at time zero. Choose a step small compared with the period to resolve the waveform on the plot.

### Sampled Signal

Enter or paste one or more time/value pairs in seconds and choose Linear or Hold. Times must be finite and strictly increasing, and values must be finite. A version-1 definition stores the pairs in order as indexed `t` and `v` parameters and stores the mode in `interpolation`. The same definition can be reused. Table settings and instance overrides are set in the draft and held for the run. [Sampled Signal task](../tasks/0036-sampled-signal-source.md)

Both modes return the stored value at a knot and hold the first and last values outside the table. Between knots, Linear follows the segment and Hold uses the earlier value. The source evaluates at the model time supplied by the solver, including trial times. Fixed steps can cross knots, and Scope shows only accepted samples. Choose a step small enough to resolve the changes of interest.

### Equation block source

An equation definition stores the declared inputs, outputs, parameter defaults, and continuous-state initial values alongside its source. Write one assignment per nonblank line. Use `state' = expression` once for each state and `output = expression` once for each output. Names start with an ASCII letter or underscore and can also contain ASCII digits after the first character.

Create and edit reusable equation definitions from the browser's Block library. The server checks the declarations and source before the editor applies the change to the draft. The editor places instances from the library and saves the definition in the version-1 model. A shared edit must preserve the declarations used by existing wires, subsystem bindings, and instance overrides. [Browser equation authoring](../tasks/0020-browser-equation-blocks.md)

Expressions use input, parameter, and state names, finite decimal literals with optional exponents, parentheses, unary signs, and the binary operators `+`, `-`, `*`, and `/`. Multiplication and division take precedence over addition and subtraction. Operators of equal precedence associate to the left. The parser bounds nesting of unary signs, groups, and calls. Input, parameter, and state names must be distinct. An output can share a state name, as in `q = q`, where the right side reads the state.

The scalar functions `sin`, `sqrt`, `abs`, and `exp` take one expression. The functions `min`, `max`, and `pow` take two comma-separated expressions, evaluated in order. A function name followed by parentheses is a call. A bare name such as `sin` still reads a declared operand. Sine takes radians. Square root requires a nonnegative argument. A negative base requires an integer exponent, zero with a negative exponent fails, and either signed zero to exponent zero is 1. Sine and square root preserve negative zero, and absolute value clears its sign. For opposite signed zeros, `min` returns negative zero and `max` returns positive zero. All calls require finite results and allow finite rounding and underflow. [Scalar functions](../tasks/0068-equation-functions.md)

Compilation resolves names and records the current inputs used by each output, including every argument of a function. Instances share the compiled expressions and resolve their own parameters and initial state. An output that uses only state and parameters is available before inputs used by other outputs or derivatives. The numeric evaluator and standalone C and WebAssembly exports share the function rules. A failed evaluation leaves the previous accepted boundary in place. The source remains in the ordinary model format, and older engines reject function syntax when compiling it.

### Hydraulic equation templates

The shared Hydraulics catalog supplies an ideal tank, a linear pump curve, a one-way adjustable valve, and a signed linear resistance. They are ordinary version-1 equations with editable declarations and source. The tank publishes its stored level before its derivative reads the inlet and outlet flows. A feedback loop can use that level to drive the flow equations. Direct flow-to-flow algebraic loops still fail compilation. Positive area and resistance, nonnegative shutoff head, and a level in the tank's operating range are modeling assumptions. There is no automatic pressure network solve or enforced empty and overflow behavior. [Units and tank example](hydraulics.md) · [Hydraulic starters](../tasks/0073-hydraulic-block-library.md)

The [equipment library](../tasks/0108-hydraulic-equipment.md) shows the symbol, defaults and units before placement. New definitions carry the symbol and a reference to the starter across browser and Python edits. The editor uses physical captions only while the source, ports and declared parameter and state names match that starter. Numeric defaults and per-instance values may vary. A symbol on its own makes no claim about the equation or its units. The tank reads its level from `h`. The pump and valve expose flow and have no automatic state binding. Linear resistance has a static symbol.

### Transfer Function

Enter real numerator and denominator coefficients in descending powers of `s`, for example numerator `[1]` and denominator `[1, 1]` for `1/(s + 1)`. The denominator must have a nonzero leading coefficient. The numerator can be zero or have degree up to the denominator's degree. The version-1 definition stores the entered coefficients as scalar parameters indexed by exponent, such as `a1 = 1`, `a0 = 1` and `b0 = 1` in this example. [Transfer Function block](../tasks/0032-transfer-function-block.md)

Compilation realizes the effective coefficients as first-order state equations, with `n` states for denominator degree `n` and zero initial values by default. Each instance can override declared coefficients and initial values in the draft. A strictly proper output reads only state, and an effective equal-degree numerator contributes a direct input term. Coefficients are fixed for a run.

### PID controller

PID takes the error at `u` and returns the command at `y`. It sums `kp*u`, `ki*z`, and `kd*((u-f)/tau)`, where `z` is the integrated error and `f` is the filtered error. An active integral branch uses `z' = u`. An active derivative branch uses `f' = (u-f)/tau`. Each branch holds its state and contributes zero when its gain is zero. The starter is a proportional controller with `kp = 1`, `ki = kd = 0`, `tau = 0.1 s`, and zero initial states. [PID controller block](../tasks/0033-pid-controller-block.md)

Tune finite gains and a positive finite filter time constant while paused. Edits use the retained integral and filter states immediately and leave accepted samples intact. Restart restores the configured states with the effective parameters. With active filtering, use a step small relative to `tau` and the other time constants in the loop, and check convergence with a smaller step.

### Mux and Demux

Mux combines ordered scalar signals onto one vector wire. Demux takes a vector of the same width and returns its scalars in lane order. Choose the width before placing each starter. Width is fixed by the numbered ports in the version-1 definition. A width-one vector still uses a vector port. A wire can fan out to multiple compatible inputs. Subsystem bindings carry the shapes of their bound ports, and an exposed input can drive multiple targets whose concrete shapes agree. Scope and unused exposed inputs accept either shape, including through nested bindings. [Mux and Demux task](../tasks/0034-mux-demux-vector-wires.md)

Compilation pairs each Mux input and Demux output with the corresponding vector lane and schedules those dependencies individually. Each lane is evaluated as a scalar at the same model time. Vector output lanes use scalar observation members such as `y[2]` on the existing qualified instance path. Conflicting output names on that path are rejected. The inspector shows individual lane values, and a wired Scope can plot the lanes from a vector wire or scalar outputs from Demux. Python, Observer and standalone hosts use the existing scalar signal reads.

### Differentiator

The differentiator outputs zero at startup and restart. At that timestamp it seeds its sample history with the current input. For a new candidate timestamp `t_n`, its output depends on the current candidate input `u_n` through the backward difference `(u_n - u_prev) / (t_n - t_prev)`. Here `u_prev` is the input at the most recent accepted timestamp strictly before `t_n`.

Accepting a timestamp commits its input sample and freezes the differentiator output for that timestamp. Repeated reads return that output. Rejected candidate evaluations leave the committed sample unchanged. Pause and continuation retain the committed input and output. A parameter edit can affect other blocks immediately, while the differentiator uses the edited input when evaluating a later candidate timestamp.

For a ramp of slope 3, the first output is 0 and later outputs are 3 within numerical tolerance. For a unit step that jumps at an accepted sample after startup with step size `h`, the output is `1/h` at the jump and returns to 0 at the next sample. Restart outputs 0 and seeds the history with the input at time zero.

For example, pause on the accepted sample at 1 s with a constant input of 0, then edit the constant to 1. Reads of the differentiator at 1 s still give 0. With a 0.25 s step, the accepted output at 1.25 s is 4 on every read, and the output at 1.50 s is 0. Restart with the edited constant seeds the history with input 1 and gives output 0 both initially and at the next sample.

### Transport Delay

Transport Delay returns the configured `initial` value when the delayed lookup time `t - delay` falls before the run start. Starting at the run start plus `delay`, it reads its accepted input samples at the delayed model time, interpolating linearly between them. The starter uses a delay of 1 s and initial value 0. The delay must be finite and positive. Fixed solvers require it to be at least the requested step. Adaptive runs require an enabled delay to be at least their minimum step and use active, unheld delays to cap proposals. These bounds let the solvers use accepted history throughout the step, including in feedback paths. Both parameters are fixed for a run. Return to the draft to change them. [Transport Delay block](../tasks/0030-transport-delay-block.md)

The block records its input after the full graph accepts a sample, and restart seeds a fresh history. Trial evaluations and failed steps leave committed history intact. Retain the samples in the trailing delay interval and an earlier sample when needed to bracket the next query.

### Unit Delay

Unit Delay outputs its configured `initial` value at startup and restart, and then the input from the preceding accepted sample. Its output is held through every solver rate trial of a step, including the RK4 trial at the endpoint. The final accepted endpoint publishes the next output and captures the input for the following step. The starter uses `initial = 0`. The initial value is fixed for the run. [Unit Delay block](../tasks/0031-unit-delay-block.md)

### Sampled control blocks

Hysteresis relay defaults to `lower = 0`, `upper = 1` and `initial = 0`. Its finite thresholds require `lower < upper`. Set/reset latch defaults to `initial = 0` and gives reset priority over set. Both initial values and the latch inputs are Boolean. On-delay timer starts off. A sampled true input arms it for `duration` local seconds, with a default duration of 1 s. A sampled false input clears it even at the deadline. A positive finite duration must produce a finite deadline strictly later than the arming time.

Each placement holds its own private memory. In the default mode, at startup and later candidate endpoints, the compiler's input schedule reads the sampled controls against their previous outputs, with the configured initial outputs used before the first sample. The final graph sees the simultaneous transitions and uses them to record the accepted outputs and capture the usual delay histories. A new value from one of these controls can affect a second control at its next accepted boundary. Unit Delay supplies its usual next-output preview before capturing the final input. Rate trials, live edits, freeze and thaw preserve sampled memory. Freeze also holds the local clock, and Restart starts with fresh memory.

The parameters stay fixed during the run, including when supplied through exposed or project parameter bindings. A failed transition or final evaluation preserves the prior accepted boundary. C and WebAssembly use the same rules and ordinary numerical error status. [Sampled control blocks](../tasks/0070-discrete-control-blocks.md)

## Running an experiment

| Action | Observable behavior |
| --- | --- |
| Run | Start at the configured initial state and advance simulation time. Show current block values and plot selected signals as samples arrive. |
| Pause | Keep the current time, state, and recorded samples available for inspection. |
| Edit and continue | Accept parameter changes at the pause time and advance from the retained state. Append samples to the existing traces. |
| Restart | Start a fresh trace generation at time zero with the current parameter settings and configured initial values. The core run preserves its running or paused mode. A successful HTTP restart cancels its batch and leaves it paused. |

Several traces can share a time axis, for example the commanded and measured positions. The server advances simulation time according to the integration step. A client can redraw the incoming samples at its own refresh rate.

The editor shows the active run, time and pause action alongside each workspace. The [run controls](../tasks/0107-run-strip.md) share one row with the clock when space permits. In Live the pace controls the server. History exposes a separate recorded cursor and local Playback speed. Closing Run traces suspends the embedded observer. Reopening it on the same run keeps its channels. A different run starts with an empty selection. [Run workspace](../tasks/0101-run-workspace.md)

The run controller advances synchronously by one accepted step at a time. A paused edit addresses an individual leaf instance by its qualified path and updates the live observation after successful evaluation at the paused time and state. Recorded samples keep their original values, including the sample at the paused timestamp. Continuation appends one sample at each later accepted timestamp. The HTTP restart and its pause take effect together at an accepted boundary, and a failed restart preserves the run and its outstanding batch.

Hosted runs start at Max. The editor and Python can set a target rate from ×0.01 to ×10 or a fixed interval of 1 to 60,000 whole milliseconds between step starts. At ×2.5, a step covering 0.125 model seconds takes 50 ms of the wall-time budget. At 500 ms per step, every accepted step gets half a second, even when an event shortens it. Solver work counts toward the target. Computation and scheduling can slow the run even at ×1.

Pacing leaves the solver's integration policy intact. A paced batch exposes its final accepted row during the last wait. Completion publishes the observation captured at acceptance, including the speed at that boundary. Only the controller can change the live speed, including while paused or during a final wait. Each viewer controls Playback independently. [Live speed API](http-api.md#pace-live-simulation)

The controller can freeze a placed executable block or subsystem at the current accepted boundary. Freeze holds physical outputs, continuous states, and sampled histories for that occurrence while other blocks advance. Subsystem aliases and vector lanes read the same held output slots. A frozen leaf's local clock stops. After unfreezing, each shifted leaf uses its own representable endpoints and elapsed interval. Solver trials still evaluate the same dependency schedule and share the step stage. Only a successful whole step accepts new states, local times, and history. Unfreezing refreshes live values without adding a sample. A successful restart clears all holds and local clock shifts. [Freeze a block](../tasks/0060-freeze-run-block.md)

An owner can bound a batch by an absolute time or one scalar signal condition. Time stops can shorten the final step to an exact representable timestamp while respecting earlier model events, active clocks and Transport Delay bounds. An event-aware signal condition can locate a directional bracket from trial values. A speculative endpoint that settles to a false condition is discarded before histories or clocks advance. The run uses the ordinary or registered boundary in that case. The completed receipt records the reason and the live or accepted observation used to decide it. The default step-count batch and standalone host loop use the existing stepping policy. [Run-to-target API](http-api.md#run-to-a-target)

Experiment schedules are separate run settings for exact parameter owners. An event-aware proposal can end at a scheduled time. It integrates with the old settings, stages the group's writes together and settles controls against the new values before recording one sample. A rejection preserves the previous boundary and keeps the group pending. The run retains a compact stamp of its last applied group and exposes it with progress on the existing read APIs. Restart restores uploaded values only for scheduled owners before applying the time-zero group. [Schedule an experiment](experiments.md)

A [saved scenario](scenarios.md) groups a diagram, solver settings, a common end time, named plans and checks on accepted outputs. Each case starts from the saved initial conditions and runs at Max. The server evaluates the recorded rows after the batch. The report distinguishes a violation, incomplete evidence and a condition that never arose. It gives exact selectors and row indices for the first violation of each check. Normal evaluation releases each private run. Explicit inspection replays one case and retains it as a paused run with its own credentials.

The [editor](experiments.md#compare-cases-in-the-editor) submits all cases in order from one snapshot of the draft. It saves input files and reports separately. On inspection, it compares the replay with the chosen result before linking evidence to the recorded generation. A link selects an output in Diagram and moves the local Playback cursor to its accepted row. Editing tested inputs clears the results. Manually controlling a retained run leaves the saved inputs unchanged.

Hosted runs retain an event journal for the current generation. Accepted and live transactions publish committed schedule groups and discrete control modes, followed by alarm edges from exact scalar outputs. An unavailable alarm preserves its last valid Boolean. A terminal batch failure records its last accepted boundary and the attempted endpoint when available. Ordinary runs without discrete controls or alarms need no journal scan of signals or histories. The read-only journal has its own bounded cursor and reports eviction. The editor and observer read it only while visible. [Event journal API](http-api.md#read-the-event-journal)

The operator panel can save rotary knobs and two-position switches for exact parameter owners. A controller uses the saved grid or switch values to request an absolute setting at an accepted boundary. The host applies the same transactional validation as a paused parameter edit while preserving the run mode and batch budget. A setting can update the live observation immediately and takes effect in later accepted samples. Controls display confirmed settings separately from the accepted measurement row.

Each admitted attempt advances the panel revision and keeps one receipt, including on numerical rejection. A retry of that exact latest attempt reads the same receipt. A successful Restart advances the generation and clears that receipt. The observer can read current settings and blockers with its read-only credential. Only the run controller sees its receipt or can issue a write. [Operator controls](../tasks/0065-operator-controls.md)

### DC motor demonstration

The DC motor example uses nested position, speed and winding-current feedback. Each loop takes a reference and measurement, and the three Scope tabs show their pairs separately in rad, rad/s and A. A ramped position command and a later opposing load show both tracking and disturbance recovery. The motor equation includes winding inductance, resistance, back EMF, torque and viscous friction. [DC motor demonstration task](../tasks/0037-cascaded-dc-motor-demo.md)

Open the checked-in model through Open JSON or the dedicated DC motor demo link. The link loads the same model as an editable draft with suggested run settings. Create a run and advance 3,072 steps at 1/1024 s with RK4. Pin the recorded position curve to compare a restarted run after tuning the position gain.

### Pumping station demonstration

The pumping-station example combines hydraulic starter equations with a demand relay, standby timer and independent pump placements. The direct editor preset opens the checked-in diagram together with its separate fault plan. The run owner chooses when to advance, uses the panel for confirmed valve settings and accepted readings, and uses Scope and the journal to inspect the handover. The model also executes in standalone boundary-only mode with its saved settings. [Pumping station demonstration](pumping-station.md)

The three-reservoir preset opens a Mimic with the associated fault plan. Operators can follow the pump handover, inspect a latched receiving-level trip, and compare a checkpoint branch at half transfer opening. The standalone observer follows the selected run independently and the Python replay checks both traces against a water-balance reference. [Three-reservoir operator demonstration](three-reservoir-station.md)

## Numerical execution

A proposed implementation translates the connected model into equations for the solver. For the pilot plant, using position `q` and velocity `v` as states gives a small matrix equation for their derivatives.

```text
[1  0] [q']   [v              ]
[0  m] [v'] = [F - b*v - k*q]
```

Here `m` is the mass, `b` is the damping coefficient, `k` is the spring stiffness, and `F` is the applied force. The matrix is diagonal. For positive mass the evaluator reads `q' = v` and obtains `v'` by dividing the net force by `m`. The assembled equations stay in the numerical core. The pilot UI exposes block values and plots.

For a later extension that requires solving a small, dense, nonsingular linear system, LU factorization with partial pivoting is a candidate. The factors can be reused for different right-hand sides while the coefficient matrix stays constant. [LAPACK factorization](https://netlib.org/lapack/explore-html/db/d04/group__getrf_gaea332d65e208d833716b405ea2a1ab69.html) and [solve](https://netlib.org/lapack/explore-html/df/d36/group__getrs_gaacd7a8465c8cc0e4e8b88ba4b453630c.html)

Fixed-step forward Euler is the default. It evaluates derivatives at the current time and continuous state before updating the state. A run can select classical fixed-step Runge–Kutta 4 at creation. Its four rate evaluations use the current time, two midpoint trials, and the floating-point endpoint. Both methods use the elapsed time represented by that endpoint and accept one final state per step. The solver is run configuration independent of the saved diagram. [Solver selection and verification](../tasks/0019-fixed-step-rk4.md)

Server runs can select adaptive Dormand–Prince 5(4) with an initial step, minimum and maximum widths, and absolute and relative tolerances. The embedded fourth-order estimate controls the local error of the fifth-order state for each active continuous state. The requested width can vary between accepted rows. Trace readers use each row's recorded time, and a batch budget counts accepted steps even when its end time cannot be predicted from its count.

All trials use the same accepted history, including both endpoint stages before acceptance. An unheld Transport Delay caps the requested width. The solver uses the realized width of each active clock for its corresponding state and freezes held clocks and histories. A rejected trial leaves the accepted row unchanged and may retry a shorter width within the bounds. Only a successful endpoint commits sampled history. Restart resets the proposed width and counters after successful initialization. By default, the solver takes no extra steps at discontinuities. Standalone native and Wasm hosts continue to use the fixed methods. [Adaptive integration](../tasks/0066-adaptive-integration.md)

The caller initializes sampled history by restarting the compiled diagram at its chosen initial time and state. On each successful step, the caller receives the accepted time, continuous state, and diagram snapshot. The solver commits sampled history only after the endpoint evaluates successfully. A failed step leaves the prior accepted time, state, and history available for retry.

Each Runge–Kutta trial reads the same accepted differentiator history. In the default mode, a Step reads its configured after value at and after the switch time, including when a trial falls exactly on the switch. The fixed interval and accepted sample times follow the run's requested step size.

#### Event-aware server runs

An opt-in **Locate events** run splits proposals at known Step and Hold-table jumps, armed timer deadlines, and bracketed directional relay crossings. The exact represented event time is an accepted endpoint. Distinct known times remain distinct even when separated by one floating-point increment. Trial stages at a closing source jump use its left-hand value. The endpoint observes the right-hand value.

Relay localization bisects from the last accepted state and sampled history to an endpoint where the guard is satisfied, to within 1 ns or adjacent representable times. The method can miss an excursion whose endpoints do not bracket the guard. Comparison and arbitrary signal discontinuities have no separate event detector. A fixed solver resumes its nominal step from the new boundary. An event fragment can be below the usual adaptive minimum and must still pass error control, maximum-width and causal delay checks.

Startup, endpoint and live refresh settle sampled controls in synchronous rounds from the same prior memory. Each round sees the latest provisional outputs, including right-hand inputs and the normal Unit Delay preview at an accepted endpoint. An invalid input or nonsettling chain leaves state and sampled history unchanged. A live edit or thaw may update current control outputs without rewriting the recorded trace or capturing new delay or differentiator samples. Held clocks neither schedule nor sample events. A step allows at most 64 trial solves, including localization and at most 16 adaptive attempts, and each settling boundary allows at most 32 rounds. Only accepted boundaries consume the batch's step budget. [Locate threshold crossings](../tasks/0071-localize-threshold-events.md)

The performance priority after the pilot is one run of a large control diagram. For the measured 256-axis coupled chain on Apple M6, use CPU execution. The matched compact CPU run delivered the same accepted trace faster than the Metal prototype, including setup and result delivery. GPU execution remains open for workloads with different opportunities for parallelism. [Large-model benchmark and results](large-model-performance.md)

### Feedback semantics

In the pilot, the load's position output reads its current state. At each step the controller uses that position to compute a force. The force determines the state derivative, and the solver uses that derivative to advance the state. This feedback path can be evaluated at the current timestamp.

A cycle of outputs that depend on current inputs creates simultaneous equations. With a sum `e = r - y` and a gain `y = 2*e`, the same-time values at `r = 3` are `e = 1` and `y = 2`. The pilot detects this cycle when compiling the diagram and reports the sum and gain before integration starts.

A Unit Delay can break an instantaneous dependency in a feedback loop by passing the previous accepted input. Inserting it into the sum and gain loop gives a recurrence that advances at each accepted step. Transport Delay describes a lag in model seconds and can also break the instantaneous dependency.

A disabled placement keeps its configuration and connections. Zero mode supplies zero at every output. Bypass mode forwards the current input, including ordered vector lanes, through one input and one output of the same concrete shape. A bypass can create an instantaneous cycle in a loop that normally crosses a delay.

The compiler validates the original structure and schedules only the effective dependencies. A disabled subsystem owns separate boundary output slots. Its descendants retain their qualified names, with zero signal placeholders and their configured initial continuous states. Dormant blocks perform no body evaluation or sampled capture and impose no transport delay step bound. Freezing an active ancestor also holds effective bypass outputs. CPU execution and both standalone exports use these assignments.

A document containing any disabled placement writes version 2 with `block_disable` in its `required_features`. The feature set covers the root and all saved definitions, including unused subsystems. Clients check the source header before a definition import and derive the destination header from the actual copies. Removing the last mode restores version 1 on save when the document uses no other executable extension. Existing version 1 files are unchanged. Rust callers constructing an `Instance` literal can supply `disabled: None` to keep the default enabled behavior. [Disable a block](../tasks/0061-disable-block.md)

### Compiled diagrams

Compilation resolves subsystem connections to their internal blocks and preserves exposed output names as aliases. Each signal and continuous-state name has a sequence of instance identifiers and a separate member name. Continuous state belongs to the internal block instances. Exposed subsystem parameters provide per-placement settings for those instances.

**Check diagram** runs the compiler on the draft and links to an unwired required input or the outputs in an instantaneous loop. Checking leaves startup evaluation, solver settings, and sample acceptance to run creation. [Check diagram](../tasks/0055-check-diagram.md)

The CPU evaluator compiles built-in operations and equation operands to numeric slots before stepping. It uses qualified names for model validation, parameter edits, diagnostics, and observation. The server records accepted output values by slot and uses the compiled names when serving full or selected trace reads. [Compiled evaluator task](../tasks/0018-compiled-numeric-slots.md)

At a supplied time and state snapshot, the compiled diagram computes outputs in dependency order, then computes all state derivatives from that same snapshot. Candidate evaluation leaves sampled history unchanged. Accepting a sample commits differentiator and delay history after the entire graph succeeds. Restart uses fresh sampled history and commits it after the same checks.

## Standalone execution

The [first standalone target](../tasks/0013-standalone-export.md) is a native shared library with a versioned C ABI. A host initializes and advances independent model instances and reads time, qualified signals, and continuous states through the library. The existing constructor selects forward Euler, and a host can explicitly select either fixed-step method when creating a model handle. The library contains the compiled model and runs without the simulation server or its clients.

The WebAssembly export bundles the same compiled evaluator and solvers with a versioned JavaScript host interface for browsers and Node.js. It exposes independent model instances, variable step intervals, and accepted state and signal reads through exact qualified names. The artifacts run locally without the source diagram or simulation server. [WebAssembly export guide](wasm-export.md)

The [export preview](standalone-export.md#preview-a-host-loop) compares a proposed series of equal host steps with event-aware execution of the saved model. An explicit experiment adds a third run. The report separates differences in accepted times from output differences at shared times and probes each alarm signal in all runs. The preview uses the Rust engine. Testing an exported bundle still requires a host.

On macOS and Linux, the native handle's owner can publish accepted snapshots to a [local browser observer](standalone-export.md#observe-a-native-host). The C adapter copies ABI v1 names on attachment and samples the current boundary as capture index zero. The owner publishes later boundaries to a preallocated, lock-free queue and a separate latest-snapshot mailbox. A worker sends complete snapshots over a private inherited pipe. The worker and loopback companion operate on copied bytes. The companion and browser each retain up to 512 snapshots and 1 MiB of sample payload, preserve exact qualified names, and mark missing indices. The companion gives each feed its own read-only session credential.

A cooperating host can opt in to browser Pause and one-step requests over a second inherited connection. The companion issues a fresh control credential for each owner grant. At most one browser holds a renewable lease. The owner checks its monotonic deadline and the current session, grant, and lease before a command can start. The owner selects the step interval and solver and keeps the model paused after a step attempt. Receipts preserve the accepted boundary and command identity for retries. Plot history and confirmed control mode advance independently. Local Resume relinquishes browser authority. [Control a native host](../tasks/0058-control-native-host.md)
