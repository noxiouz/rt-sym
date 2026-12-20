# Standalone WebAssembly export

Run an exported model in a browser or Node.js. The bundle contains a version-1 WebAssembly module and a small JavaScript ES module. Once you have those files, you can run the model without the source diagram, simulation server or Rust toolchain.

The exporter embeds the compiled model, parameters, initial state and names. It resolves project variables and exposed subsystem parameters from the saved document and preserves the JavaScript ABI.

To [preview a host loop](standalone-export.md#preview-a-host-loop), use `--target wasm --preview` with a solver, interval, step count and optional experiment. The preview runs locally through the Rust engine. Building the portable bundle below is a separate step.

## Build a portable bundle

To build the bundle from source, you need the rt-sym checkout and a `rustc` compiler with the `wasm32-unknown-unknown` target. If you use rustup, install the target once.

```sh
rustup target add wasm32-unknown-unknown
```

From the repository root, export the DC motor, move the bundle to a new directory and copy the sample host into it.

```sh
work_dir=$(mktemp -d /tmp/rt-sym-wasm.XXXXXX)
cargo run --locked --bin rt-sym-export -- \
  --target wasm examples/dc_motor.json "$work_dir/export"
mv "$work_dir/export" "$work_dir/motor"
cp examples/wasm/motor_host.mjs "$work_dir/motor/"
```

The exporter prints the path to `rt_sym_model.wasm`. Keep `rt_sym_model.wasm` and `rt_sym_model.mjs` together when moving the bundle. Specify `--target wasm` because the default target is [native](standalone-export.md). Set `RUSTC` to choose a particular compiler.

Choose a new directory under an existing parent. The exporter stages both files in the same parent, then renames the directory. It checks the destination before compilation and again before the final rename. Another process can still create the destination during that rename.

## Run the moved motor example

In the same shell, run the example with Node.js from its new location.

```sh
(
  cd "$work_dir/motor"
  node --input-type=module <<'JS'
import { readFile } from "node:fs/promises";
import { runMotor } from "./motor_host.mjs";

const bytes = await readFile("./rt_sym_model.wasm");
console.table(await runMotor(bytes, "rk4"));
JS
)
```

The sample uses a 1/1024 s interval and reports indices 0, 384, 1536, and
3072. Use `"euler"` to run with forward Euler. [DC motor example](dc-motor.md)

A browser can use the same sample host. Save this as `index.html` alongside
the two artifacts and `motor_host.mjs`.

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Standalone motor</title>
<pre id="readings"></pre>
<script type="module">
  import { runMotor } from "./motor_host.mjs";
  const response = await fetch("./rt_sym_model.wasm");
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const readings = await runMotor(await response.arrayBuffer(), "rk4");
  document.getElementById("readings").textContent = JSON.stringify(readings, null, 2);
</script>
</html>
```

Serve the folder as static files, for example with
`python3 -m http.server --bind 127.0.0.1 --directory "$work_dir/motor" 8081`,
and open it in a browser at `http://127.0.0.1:8081/`. The browser runs the
simulation locally. The static server only delivers the files.

## JavaScript ABI version 1

Import `loadModel(bytes)` from `rt_sym_model.mjs`. Pass an
`ArrayBuffer` or view containing the module bytes. A view can select a
byte range within a larger buffer. Loading checks the ABI version and
requires a self-contained module with zero imports.

- `bundle.abiVersion` is the supported ABI version. `bundle.names("signal")`
  and `bundle.names("state")` return detached arrays of `{path, member}`.
  Paths are arrays of exact UTF-8 instance names. Signals include aliases
  and vector lanes such as `bus[2]`.
- `bundle.create()` creates an independent Euler instance at time zero.
  Pass `"rk4"` to use Runge–Kutta 4.
- `model.time` is the accepted time. Read a scalar output with
  `model.signal(["DC Motor"], "speed")` or a state with
  `model.state(["DC Motor"], "angle")`. Use separate path segments for
  nested instances.
- `model.step(seconds)` advances one interval. Intervals can vary, and
  Transport Delay limits the maximum interval. A rejected step preserves
  accepted time, states, outputs, and sampled history.
- `model.release()` frees the instance. It can be called again safely.
  Subsequent model reads and steps report `released`.

`ModelError.code` distinguishes `invalid_argument`, `not_found`,
`numerical_error`, `released`, and `incompatible_module`. Startup can
return a numerical failure even when export compiled successfully.

To run the optional real-artifact integration test, install the Wasm target
and have Node.js and a native C compiler available.

```sh
cargo test --locked --test standalone_export wasm_target -- --ignored
```
