# Task tracker

Each task has a Markdown record with its scope, status and acceptance checks.

## Model and solver

- [0001 · Agree on the pilot scope](0001-agree-pilot-scope.md)
- [0002 · Define and round-trip a block diagram](0002-model-format.md)
- [0003 · Implement the starter block library](0003-starter-blocks.md)
- [0004 · Evaluate user-defined equation blocks](0004-equation-blocks.md)
- [0005 · Compile subsystems and feedback](0005-compile-diagrams.md)
- [0006 · Advance the model with a replaceable solver](0006-solver-interface.md)

## Run the pilot

- [0007 · Control the simulation lifecycle](0007-run-lifecycle.md)
- [0008 · Expose runs through the simulation server](0008-simulation-server.md)
- [0009 · Build and run a diagram from Python](0009-python-client.md)
- [0010 · Observe a running model in the browser](0010-browser-observer.md)
- [0011 · Verify the closed-loop pilot end to end](0011-pilot-experiment.md)

## Follow-up work

- [0012 · Edit block diagrams graphically](0012-graphical-editor.md)
- [0013 · Export a standalone model](0013-standalone-export.md)
- [0014 · Measure CPU and GPU execution for one large model](0014-large-model-performance.md)
- [0015 · Show the block library above the editor workspace](0015-block-library-panel.md)
- [0016 · Plot wired signals with an oscilloscope block](0016-oscilloscope.md)
- [0017 · Retrieve selected accepted trace signals](0017-select-trace-signals.md)
- [0018 · Execute compiled diagrams using numeric slots](0018-compiled-numeric-slots.md)
- [0019 · Select fixed-step Runge–Kutta 4](0019-fixed-step-rk4.md)
- [0020 · Author equation blocks in the browser](0020-browser-equation-blocks.md)
- [0021 · Save diagram layout and restore wire routing](0021-save-diagram-layout.md)
- [0022 · Undo and redo draft edits](0022-draft-undo-redo.md)
- [0023 · Select and edit multiple blocks](0023-multiple-block-selection.md)
- [0024 · Copy and paste diagram blocks](0024-copy-paste-blocks.md)
- [0025 · Compare runs in Scope](0025-compare-scope-runs.md)
- [0026 · Zoom the Scope plot](0026-zoom-scope-plot.md)
- [0027 · Measure accepted samples in Scope](0027-scope-measurement-cursors.md)
- [0028 · Add the Saturation block](0028-saturation-block.md)
- [0029 · Add the Dead Zone block](0029-dead-zone-block.md)
- [0030 · Add the Transport Delay block](0030-transport-delay-block.md)
- [0031 · Add the Unit Delay block](0031-unit-delay-block.md)
- [0032 · Add the Transfer Function block](0032-transfer-function-block.md)
- [0033 · Add the PID controller block](0033-pid-controller-block.md)
- [0034 · Route vector wires with Mux and Demux](0034-mux-demux-vector-wires.md)
- [0035 · Add the Sine generator block](0035-sine-generator-block.md)
- [0036 · Add the Sampled Signal source](0036-sampled-signal-source.md)
- [0037 · Demonstrate cascaded DC motor control](0037-cascaded-dc-motor-demo.md)
- [0038 · Trim built-in storage and clean up a trace test](0038-trim-built-in-storage.md)
- [0039 · Make orthogonal signal wires easier to follow](0039-readable-orthogonal-wiring.md)
- [0040 · Arrange control diagrams with Auto layout](0040-feedback-aware-auto-layout.md)
- [0041 · Navigate large diagrams with pan and zoom](0041-diagram-viewport.md)
- [0042 · Show a compact diagram with symbols](0042-compact-diagram.md)
- [0043 · Find diagram instances and ports](0043-find-diagram-instances.md)
- [0044 · Pin a signal and follow it through subsystems](0044-pin-signal-path.md)
- [0045 · Show equipment symbols and tags on diagram blocks](0045-equipment-symbols.md)
- [0046 · Show live states on equipment symbols](0046-live-symbol-states.md)
- [0047 · Organize and search the block library](0047-library-sections.md)
- [0048 · Place several instances of a reusable block](0048-repeat-placement.md)
- [0049 · Disconnect or rewire one input branch](0049-edit-input-branch.md)
- [0050 · Insert a block on one input branch](0050-insert-on-branch.md)
- [0051 · Use the block library from Python](0051-python-block-library.md)
- [0052 · Import a reusable block from a saved diagram](0052-import-saved-block.md)
- [0053 · Make one subsystem placement independent](0053-independent-subsystem.md)
- [0054 · Edit exposed subsystem ports and bindings](0054-subsystem-ports.md)
- [0055 · Check a diagram before creating a run](0055-check-diagram.md)
- [0056 · Export a standalone WebAssembly model](0056-webassembly-export.md)
- [0057 · Observe a running native host in the browser](0057-observe-native-host.md)
- [0058 · Pause and single-step an opted-in native host](0058-control-native-host.md)
- [0059 · Choose a side for each block port](0059-port-sides.md)
- [0060 · Freeze a block during a run](0060-freeze-run-block.md)
- [0061 · Disable a block without deleting it](0061-disable-block.md)
- [0062 · Share adjustable project variables](0062-project-variables.md)
- [0063 · Expose reusable subsystem parameters](0063-subsystem-parameters.md)
- [0064 · Build a saved operator panel](0064-operator-panel.md)
- [0065 · Adjust a running model from the operator panel](0065-operator-controls.md)
- [0066 · Add optional adaptive integration](0066-adaptive-integration.md)
- [0067 · Plot phase portraits in Scope](0067-scope-phase-plot.md)
- [0068 · Add scalar functions to equation blocks](0068-equation-functions.md)
- [0069 · Add logic, comparison and Switch blocks](0069-logic-switch-blocks.md)
- [0070 · Add hysteresis relays, latches and timers](0070-discrete-control-blocks.md)
- [0071 · Locate threshold crossings between accepted steps](0071-localize-threshold-events.md)
- [0072 · Run until a model time or signal condition](0072-run-until.md)
- [0073 · Add reusable hydraulic library blocks](0073-hydraulic-block-library.md)
- [0074 · Schedule experimental settings and modeled faults](0074-experiment-schedule.md)
- [0075 · Show an event and alarm journal](0075-event-alarm-journal.md)
- [0076 · Demonstrate automatic standby in a pumping station](0076-pumping-station-demo.md)
- [0077 · Read an accepted frame by model time or index](0077-recorded-frames.md)
- [0078 · Play recorded model time across simulation views](0078-model-time-playback.md)
- [0079 · Pace server simulation in model seconds](0079-server-simulation-speed.md)
- [0080 · Save paused checkpoints and branch from saved history](0080-checkpoint-branches.md)
- [0081 · Author and save a separate Mimic workspace](0081-mimic-workspace.md)
- [0082 · Show process equipment and readings on the Mimic](0082-mimic-equipment.md)

## Playback and operator workspace

- [0083 · Bind Mimic presentation to recorded and live values](0083-mimic-presentation-bindings.md)
- [0084 · Use live buttons and switches on the Mimic](0084-mimic-operator-controls.md)
- [0085 · Import a restricted SVG symbol into the Mimic](0085-mimic-custom-symbols.md)
- [0086 · Model and verify a three-reservoir station](0086-three-reservoir-model.md)
- [0087 · Open and operate the three-reservoir example](0087-three-reservoir-operator-demo.md)

## Writing a task

Use the next unused numeric ID and a short English filename. Keep that ID and filename stable. List the ticket here and track its status in the file as `Open`, `In progress`, or `Done`.

Each ticket has a description, a goal, a proposed approach, and observable acceptance criteria. Link any prerequisite tickets and relevant design passages. The [architect](../.codex/agents/architect.toml) writes the approach, evaluates viable alternatives, and identifies decisions that affect implementation. The coder and reviewer use those same checks when working on the ticket.
