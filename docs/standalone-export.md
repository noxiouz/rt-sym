# Standalone native export

Export a checked diagram as a native shared library with a C ABI. Your host application can load it with the platform loader, advance the simulation one step at a time and read model values. At runtime the host needs only the exported library and its usual platform dependencies. It can run without the simulation server, editor, source diagram or Python package.

The library includes the resolved schedule, effective parameters, initial state and qualified names.

You can export a diagram saved by the browser editor. The exporter uses the equations and connections whether or not the file includes a [saved layout](graphical-editor.md#saved-layout).

Version 2 files with `block_disable`, `project_variables` or `subsystem_parameters` use the same C ABI. Export resolves project variables and exposed subsystem parameters from the saved document. Disabled subsystem boundary outputs follow the configured mode. Internal signal and state names remain readable.

For a browser or Node.js host, see [Standalone WebAssembly export](wasm-export.md).

## Preview a host loop

Before exporting, use `--preview` to check how closely a proposed host loop reproduces an experiment. The commands below build the exporter from a source checkout and preview the three-reservoir station. Run them from the repository root. The preview itself needs no server, target toolchain or output directory.

The CLI reserves `--preview` as an option in either mode. Use `./--preview` for a path with that name.

```sh
cargo build --locked --bin rt-sym-export
target/debug/rt-sym-export --target native --preview \
  --solver rk4 --step 0.015625 --steps 256 \
  --experiment examples/three_reservoir_station_experiment.json \
  examples/three_reservoir_station.json
```

Choose `native` (default) or `wasm`. Supply `--solver euler` or `--solver rk4`, a finite positive interval in seconds and 1–10,000 steps. The host loop uses that same interval for each step. An actual host can choose other intervals. Live parameter edits and interactive speed settings belong to the server run.

The preview starts fresh from the saved diagram for each comparison.

1. The proposed host loop runs the embedded control logic at the requested fixed steps.
2. The event-aware run also locates supported events and advances to the host loop's final time.
3. With `--experiment`, a third run executes the plan's scheduled writes at their model times. The report identifies the writes omitted by the host. Omit this option for a two-run comparison.

The report compares outputs at matching sample times. It lists additional sample times separately. For each alarm, it checks the named signal across all runs. An initially high output differs from a recorded rise from 0 to 1. Missing or non-Boolean readings leave gaps in the evidence.

A disabled subsystem keeps its effective boundary outputs, while internal signals are unavailable. The exported library contains the diagram’s logic. The experiment plan, alarm monitor, event locator and adaptive solver stay outside the bundle.

For the [station](three-reservoir-station.md#expected-handovers-and-levels), the command above reaches 4 s. The initial sample counts as one row.

| Run | Accepted rows | First receiver high | Standby running at 1 s |
| --- | ---: | ---: | ---: |
| Proposed host loop | 257 | 2.65625 s | 0 |
| Event-aware | 258 | ≈2.651301526 s | 0 |
| Event-aware with plan | 258 | ≈3.500100504 s | 1 |

The plan changes `Station control / primary_available` to 0 at 0.5 s and restores it to 1 at 2.5 s. At the first write the combined pump flow falls to zero. It is about 1.57 m³/s at the same time without the plan. Event location alone shifts the first receiver trip by about 5 ms. Reproducing the standby sequence also requires those availability changes.

Each run is limited to 10,000 advances and 64 MiB of recorded output values. An incomplete calculation or invalid input returns a nonzero exit code. Check each run's last accepted index and time. If the host loop stops early, its recorded probe readings remain available and comparisons are skipped. If event processing fails at startup, a write at time zero may still allow the planned run to proceed.

A completed comparison can contain differences. The preview runs the Rust engine without building or loading an artifact. Check the generated library or Wasm module separately in the intended host.

## Export and run the pilot

Run the commands from the repository root. This example uses Python to save the pilot diagram and a C11 compiler to build the sample host.

The export machine needs Cargo to build the exporter and a host Rust toolchain with its standard library and platform linker. The exporter invokes `rustc` directly, without network access or dependency resolution. It uses `rustc` from `PATH` unless you set `RUSTC` to a specific executable.

```sh
work_dir=$(mktemp -d)
PYTHONPATH=python python3 - "$work_dir/pilot.json" <<'PY'
import sys
from rt_sym.pilot import build_pilot

build_pilot().save(sys.argv[1])
PY

cargo run --locked --bin rt-sym-export -- "$work_dir/pilot.json" "$work_dir/export"
```

The second argument must be a new directory under an existing parent. On success the exporter prints the library path. The bundle includes `rt_sym_model.h` plus the platform library named `librt_sym_model.dylib` on macOS, `librt_sym_model.so` on Linux, or `rt_sym_model.dll` on Windows. Export uses the build host's architecture and OS. It reports document, compilation, toolchain, and file errors with a nonzero exit status.

Compile the example and move it and the library into a separate directory. The commands below work on macOS and Linux. The C example source uses the native loader on both Unix and Windows.

```sh
mkdir "$work_dir/runtime"
case "$(uname -s)" in
  Darwin) library=librt_sym_model.dylib; set -- ;;
  Linux) library=librt_sym_model.so; set -- -ldl ;;
esac
cc -std=c11 -I "$work_dir/export" examples/native/pilot_host.c \
  -o "$work_dir/runtime/pilot_host" "$@" -lm
mv "$work_dir/export/$library" "$work_dir/runtime/"
(cd "$work_dir/runtime" && ./pilot_host "./$library")
```

The host prints time, position, the controller's integral state, and force at accepted indices 0, 250, 500, 750, and 1000. At initialization the force is 2 N. At approximately 1 s the position is 0.448273 m, within 0.001 m of the [pilot reference](pilot.md#pilot-checks).

On macOS, a host that calls the ABI symbols directly can link with `-L "$work_dir/export" -lrt_sym_model -Wl,-rpath,@loader_path`. The library uses an `@rpath` install name, so the linked executable and library can move together to a new directory.

For the sample host, append `rk4` after the library path to run the pilot with Runge–Kutta 4.

## C ABI version 1

The [C header](../src/standalone/rt_sym_model.h) defines the function signatures and status values. Resolve the symbols by name and compare `rt_sym_abi_version()` with `RT_SYM_ABI_VERSION` before use. The [sample host](../examples/native/pilot_host.c) and its [loader](../examples/native/load_model.h) show the complete sequence.

- `rt_sym_create` returns an opaque forward Euler instance at time zero, with the configured initial state and all accepted initial outputs. Call `rt_sym_create_with_solver(RT_SYM_SOLVER_RK4, &model)` for Runge–Kutta 4 or pass `RT_SYM_SOLVER_EULER` to select Euler explicitly. The solver stays with that handle. The added symbol is available in newly exported libraries under ABI version 1. A dynamic host can check for it when selecting RK4 and use `rt_sym_create` for Euler with older libraries.
- Each successful create has independent state and history. Pass each handle to `rt_sym_destroy` once, before unloading the library. Destroying a null pointer is a no-op.
- `rt_sym_step` requests one step with the handle's chosen solver. It requires a finite positive interval and an endpoint strictly later than the current time. The solver uses the representable elapsed time from that endpoint. On success it accepts the complete new endpoint and updates sampled block history. On a failed trial or endpoint evaluation it preserves the previous time, states, signals, and history.
- When the diagram contains Transport Delay, the interval requested by each `rt_sym_step` must be at most the shortest effective delay. A longer request returns `RT_SYM_INVALID_ARGUMENT`, and the host can retry from the same endpoint with a shorter interval. Successive step sizes can differ. The delay interpolates the input using actual accepted timestamps. Create a fresh handle to start a new history from the configured prehistory.
- Unit Delay advances once for each successful `rt_sym_step`, including steps of different lengths. The output is held through solver trials, and the accepted endpoint uses the preceding accepted input. A failed step preserves the capture. A fresh handle starts with its configured initial output.
- An exported Transfer Function uses the instance's effective coefficients. Read its companion states `x0`, `x1`, and so on through ordinary qualified state lookup. Both solvers step those states alongside other continuous states.
- An exported PID uses its configured gains and filter time constant. Its `integral` and `filter` states use ordinary qualified state lookup. With an active derivative branch, use a step small relative to `tau` and the plant time constants, and compare with a smaller step.
- An exported Sine uses the model time in seconds, including solver trial times. Read its accepted output through the ordinary scalar `y` signal.
- An exported Sampled Signal uses the instance's effective table and interpolation mode. It evaluates the actual time of each solver trial and accepted endpoint, including when successive `rt_sym_step` intervals differ. Read its accepted scalar `y` by qualified name. Creating a fresh handle starts again at time zero.
- `rt_sym_time` returns the current accepted model time. `rt_sym_value` returns one accepted state or output, by kind and index.
- `rt_sym_name_count`, `rt_sym_name`, and `rt_sym_name_segment` enumerate the available names. Signals include exposed aliases as well as leaf outputs. States include states with no exposed output. Indices are scoped by kind and stable within a particular artifact.
- `rt_sym_lookup` resolves a kind, an ordered array of instance segments, and a member name to its index. For example, the pilot integral state uses segments `controller` and `integral` and member `x`. A single segment containing punctuation is passed as one element. All names are length-tagged UTF-8 bytes. Treat returned bytes as immutable borrowed memory valid until the library unloads.
- Read each Mux output lane as a scalar signal member such as `y[2]`. An exposed subsystem vector uses its own port name with the same lane suffix, such as `bus[2]`. A Demux output keeps its ordinary scalar member such as `y2`.

Functions returning a status report `RT_SYM_OK`, `RT_SYM_INVALID_ARGUMENT` for invalid arguments, `RT_SYM_NOT_FOUND` for a missing name or out-of-range index, or `RT_SYM_NUMERICAL_ERROR` for creation or stepping that produces an invalid numeric result. Failed operations leave output arguments untouched. An unknown kind gives zero from `rt_sym_name_count`.

Supply live handles from the loaded library and correctly aligned, readable or writable pointers for the specified spans and values. Output pointers must not overlap each other or memory owned by the library. Empty spans may use a null pointer. Serialize calls on each handle and keep the library loaded for the lifetime of every handle and borrowed name. Separate handles can advance independently.

Run the standalone integration tests on macOS or Linux with `cargo test --locked --test standalone_export`. They invoke a C compiler (`CC` or `cc`) and test the moved library in a separate process.

## Observe a native host

On macOS and Linux, opt in by compiling the [C adapter](../examples/native/native_observation.c) into the external host. The [observed motor host](../examples/native/observed_motor_host.c) demonstrates the workflow with the same library as the [DC motor demo](dc-motor.md). Build the exporter and companion and compile the host from the repository root.

```sh
work_dir=$(mktemp -d)
cargo build --locked --bin rt-sym-export --bin rt-sym-observe-native
target/debug/rt-sym-export examples/dc_motor.json "$work_dir/export"
case "$(uname -s)" in
  Darwin) library=librt_sym_model.dylib; set -- ;;
  Linux) library=librt_sym_model.so; set -- -ldl ;;
esac
cc -std=c11 -pthread -I "$work_dir/export" examples/native/observed_motor_host.c \
  examples/native/native_observation.c examples/native/native_control.c \
  -o "$work_dir/observed_motor_host" "$@"
"$work_dir/observed_motor_host" "$work_dir/export/$library" rk4 --observe-fd 3 3>&1 1>&2 \
  | target/debug/rt-sym-observe-native
```

The inherited pipe carries snapshots from the host to the companion. The companion prints a loopback URL, a session ID, and a separate view credential. Leave the processes running while you [connect the browser](browser-observer.md#native-host-feed). The host attaches at accepted step 384 with a step size of 1/1024 s, so the observer starts at capture index 0 and time 0.375 s. Select **DC Motor / speed** to see about 2.8987432365 rad/s with RK4 or 2.9040591987 rad/s with Euler.

Press Enter in the host terminal to continue through 3 s and Enter again to stop the host. The browser retains the last received snapshot after the pipe closes. You can reconnect with the same session and credential until you stop the companion with Ctrl-C. A new companion issues a new session and credential. The host can continue if the companion exits. To choose a specific loopback address and port, pass `--listen 127.0.0.1:8081` to the companion.

### Integrate the C adapter

- The handle owner calls `rt_sym_observe_attach(fd, &reads, model)` with the already-open pipe write descriptor, the [adapter's ABI v1 read table](../examples/native/native_observation.h), and the live handle. The adapter consumes the descriptor even if attachment fails. Supply a dedicated pipe and keep the original model and library loaded until detach.
- After every successful `rt_sym_step`, the same owner calls `rt_sym_observe_capture(feed, model)` exactly once. Each capture copies accepted time, scalar signal lanes and continuous states. A return of 1 means the sample entered the 32-entry queue. A return of 0 means it was published to the separate latest-snapshot mailbox only. A return of −1 reports an observation error. The host's own step status governs execution.
- Call `rt_sym_observe_detach(feed)` before destroying or replacing the handle. The worker gives pending writes up to 200 ms to flush after it sees the detach request, then closes the pipe. Each attachment starts a new feed. The adapter needs a C11 compiler, POSIX threads and lock-free atomics on the host. Metadata and one encoded snapshot are each limited to 1 MiB. Qualified paths have at most 1024 segments.

The companion serves authenticated reads at `GET /v1/native/{session}/metadata` and `GET /v1/native/{session}/samples`. An optional `after` query parameter returns only retained rows with a greater capture index. Metadata lists exact path segments and members in slot order for signals followed by states. Each binary row contains a little-endian unsigned 64-bit index, a binary64 model time, and one binary64 value per slot. Sample responses include `X-RT-Sym-Feed` with `waiting`, `live`, or `ended`. Send the view credential as an Authorization bearer header.

## Pause and step an opted-in host

Build the exporter and C host as in the [native observation example](#observe-a-native-host). Use this launch command in place of the inherited-pipe example.

```sh
"$work_dir/observed_motor_host" "$work_dir/export/$library" rk4 \
  --observe-with "$PWD/target/debug/rt-sym-observe-native" --allow-control
```

The demo waits at host boundary 384 in local mode so you can pause at a reproducible checkpoint.

1. Connect using the printed observer URL, session ID and view credential.
2. In **Host control**, enter the separate **Control credential** and choose **Take control**.
3. Choose **Pause**. Capture index 0 remains at 0.375 s.
4. Choose **Step once**. The host advances one 1/1024 s step and stays paused at capture index 1 and time 0.3759765625 s.

The latest confirmed readings can update even while plot delivery is on hold.

In the host terminal, type `revoke` and press Enter. The browser loses control and the model remains paused. Type `grant` to issue a fresh control credential and take control again. Type `run` to resume locally and end any current grant and lease. Type `quit` to stop the host. The companion can still show the ended feed. Press Ctrl-C in the terminal to close it. With `--observe-with` alone, the launch offers read-only plotting and local `run` and `quit`.

Use `--at-step 511` with a library exported from [the overflow fixture](../tests/fixtures/dead_zone_overflow.json) to see a failed Step. After Pause, the first Step reports ABI status 3 at the unchanged time of 0.4990234375 s. In a host you integrate yourself, [the C control adapter](../examples/native/native_control.h) runs on the handle owner thread. Call its service loop both while running and while paused. Your callback chooses the interval and publishes a capture only after a successful ABI step.

The control connection uses a private inherited Unix stream separate from telemetry. The companion serves an authenticated view-only host status at `GET /v1/native/{session}/host`. The separate control credential authorizes `POST /v1/native/{session}/control/lease` with an empty JSON object, `/control/renew` with the opaque `lease`, and `/control/command` with `lease`, `request`, and `action` (`pause` or `step`). Supply credentials in the Authorization bearer header. Control responses carry the owner revision, lease and request identity, and one complete binary observation row. The same request number and action return the cached latest receipt within an active lease. The owner checks a three-second monotonic deadline and rejects expired leases even if either transport is delayed.
