import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { loadModel, WASM_ABI_VERSION } from "./rt_sym_model.mjs";
import { cases, trace } from "./wasm_cases.mjs";

const [, , name, nativeHost, nativeLibrary] = process.argv;
const wasm = await readFile(new URL("./rt_sym_model.wasm", import.meta.url));
const packed = new Uint8Array(wasm.length + 9);
packed.set(wasm, 3);
const bytes = new DataView(packed.buffer, 3, wasm.length);
assert.deepEqual(WebAssembly.Module.imports(await WebAssembly.compile(new Uint8Array(bytes.buffer, 3, wasm.length))), []);

function decoded(text) {
  const decode = hex => Buffer.from(hex, "hex").toString("utf8");
  return text.trim().split("\n").map(JSON.parse).map(row => {
    if ("time" in row) {
      for (const kind of ["signal", "state"]) {
        row[kind] = row[kind].map(([path, member, value]) => [path.map(decode), decode(member), value]);
      }
    }
    return row;
  });
}

function equalRow(expected, observed) {
  assert.equal(observed.status, expected.status);
  assert.equal(observed.time, expected.time);
  for (const kind of ["signal", "state"]) {
    if (!(kind in expected)) {
      assert(!(kind in observed));
      continue;
    }
    const sort = values => new Map(values.map(([path, member, value]) => [JSON.stringify([path, member]), value]));
    const native = sort(expected[kind]);
    const wasm = sort(observed[kind]);
    assert.deepEqual([...wasm.keys()].sort(), [...native.keys()].sort());
    for (const [key, number] of native) {
      assert(Math.abs(wasm.get(key) - number) <= 1e-12, `${key}: expected ${number}, got ${wasm.get(key)}`);
    }
  }
}

const bundle = await loadModel(bytes);
assert.equal(bundle.abiVersion, WASM_ABI_VERSION);
const schedule = cases[name];
assert(schedule, name);
const read = (row, kind, path, member) => row[kind].find(value =>
  JSON.stringify(value.slice(0, 2)) === JSON.stringify([path, member]))?.[2];
for (const solver of ["euler", "rk4"]) {
  const expected = decoded(execFileSync(nativeHost, [nativeLibrary, solver,
    ...schedule.map(([count, interval]) => `${count}:${interval}`)], { encoding: "utf8" }));
  const observed = trace(bundle, solver, schedule);
  assert.equal(observed.length, expected.length);
  for (let i = 0; i < observed.length; i++) equalRow(expected[i], observed[i]);
  if (name === "startup") assert.deepEqual(observed, [{ status: 3 }]);
  if (name === "equation_functions") {
    for (const [path, growth] of [["left / β", Math.E], ["right #2", 1]]) {
      const signal = (rows, index, member) => read(rows[index], "signal", [path], member);
      assert.equal(signal(observed, 0, "y"), -4);
      assert.equal(signal(observed, 1, "y"), -3);
      assert(Math.abs(signal(observed, 0, "peak") - 1) <= 1e-12);
      assert(Math.abs(signal(observed, 0, "growth") - growth) <= 1e-12);
      for (const rows of [expected, observed]) {
        for (const member of ["zero_sin", "zero_sqrt", "min_left", "min_right"]) {
          assert(Object.is(signal(rows, 0, member), -0), member);
        }
        for (const member of ["zero_abs", "max_left", "max_right", "tiny"]) {
          assert(Object.is(signal(rows, 0, member), 0), member);
        }
        assert.equal(signal(rows, 0, "pow_zero"), 1);
      }
    }
  }
  if (name === "equation_function_rollback") {
    assert.deepEqual(observed.map(row => row.status), [0, 3, 0]);
    assert.deepEqual({ ...observed[1], status: 0 }, observed[0]);
    assert.deepEqual([observed[0], observed[2]], trace(bundle, solver, schedule.slice(1)));
    assert.equal(observed[2].time, .25);
    const value = (kind, member) => read(observed[2], kind, ["plant / β"], member);
    assert.equal(value("signal", "y"), 0);
    assert.equal(value("state", "x"), .25);
    const z = solver === "euler" ? .125 : (.5 + Math.sqrt(2)) / 24;
    assert(Math.abs(value("state", "z") - z) <= 1e-12);
  }
  if (name === "logic_switch") {
    assert.deepEqual(observed.map(row => row.status), [0, 0, 0, 0]);
    assert.deepEqual(observed.map(row => row.time), [0, .25, .5, .75]);
    assert.deepEqual(observed.map(row => read(row, "signal", ["Choose"], "y")), [-3, -3, 7, 7]);
  }
  if (name === "logic_switch_rollback") {
    assert.deepEqual(observed.map(row => row.status), [0, 3, 0]);
    assert.deepEqual({ ...observed[1], status: 0 }, observed[0]);
    assert.deepEqual([observed[0], observed[2]], trace(bundle, solver, schedule.slice(1)));
    assert.equal(observed[2].time, .125);
    assert.equal(read(observed[2], "signal", ["Choose"], "y"), -3);
    assert(Math.abs(read(observed[2], "state", ["Memory"], "x") + .375) <= 1e-12);
  }
  if (name === "sampled_controls") {
    const readings = id => observed.map(row => read(row, "signal", [id], "y"));
    assert.deepEqual(readings("Relay"), [0, 1, 1, 0, 0, 1]);
    assert.deepEqual(readings("Other relay"), [1, 1, 1, 0, 0, 1]);
    assert.deepEqual(readings("Latch"), [0, 0, 1, 1, 1, 0]);
    assert.deepEqual(readings("Timer"), [0, 0, 0, 1, 0, 0]);
    assert(Math.abs(read(observed[4], "state", ["Integral"], "x") - .25) < 1e-12);
  }
  if (name === "sampled_controls_mixed") {
    const ids = ["Relay", "Delay", "Latch", "Timer", "Derivative", "Transport"];
    assert.deepEqual(observed.map(row => ids.map(id => read(row, "signal", [id], "y"))), [
      [1, 0, 0, 0, 0, 0], [1, 1, 1, 0, 0, 1], [1, 1, 1, 1, 0, 1],
    ]);
  }
  if (name === "sampled_controls_rollback") {
    assert.deepEqual(observed.map(row => row.status), [0, 3, 0]);
    assert.deepEqual({ ...observed[1], status: 0 }, observed[0]);
    assert.deepEqual([observed[0], observed[2]], trace(bundle, solver, schedule.slice(1)));
    assert.equal(observed[2].time, .125);
    assert.equal(read(observed[2], "signal", ["Latch"], "y"), 0);
    assert.equal(read(observed[2], "state", ["Integral"], "x"), .125);
  }
  if (name === "motor") {
    assert.deepEqual(observed.map(value => value.time), [0, 0.375, 1.5, 3]);
    const speed = read(observed[2], "signal", ["DC Motor"], "speed");
    const oracle = solver === "euler" ? 0.0036903661080902 : -0.0043737652657587;
    assert(Math.abs(speed - oracle) <= 1e-12);
  }
  if (solver === "rk4" && (name === "guard" || name === "transport")) {
    assert.deepEqual(observed.slice(1, 3).map(row => row.status), name === "guard" ? [3, 3] : [1, 3]);
    for (const failed of observed.slice(1, 3)) equalRow(observed[0], { ...failed, status: 0 });
    assert.deepEqual([observed[0], ...observed.slice(3)], trace(bundle, solver, schedule.slice(2)));
    if (name === "guard") {
      for (const [index, x, delayed] of [[3, 0.25, 2], [4, 0.5, 4], [5, 2.5, 8]]) {
        assert.equal(read(observed[index], "state", ["plant"], "x"), x);
        assert.equal(read(observed[index], "signal", ["memory"], "y"), delayed);
      }
    } else {
      assert.deepEqual(observed.slice(3).map(row => read(row, "state", ["plant"], "x")), [0, 0.5, 3.5, 6.5]);
    }
  }
}

if (name === "unicode") {
  const instance = bundle.create();
  try {
    assert.equal(instance.signal(["\ufeffbranch / A"], "\ufeffout\0 [2]"), 2);
    assert.equal(instance.signal(["\ufeffbranch / A", "source\0.1"], "y"), 2);
    assert.throws(() => instance.signal(["branch / A"], "\ufeffout\0 [2]"), { code: "not_found" });
  } finally {
    instance.release();
  }
}

if (name === "motor") {
  assert.deepEqual(Object.keys(bundle).sort(), ["abiVersion", "create", "names"]);
  const detached = bundle.names("signal");
  const original = bundle.names("signal");
  detached[0].path.splice(0, 1, "altered");
  detached[0].member = "altered";
  detached.pop();
  assert.deepEqual(bundle.names("signal"), original);
  assert.throws(() => bundle.create("bad"), { code: "invalid_argument" });
  assert.throws(() => bundle.names("bad"), { code: "invalid_argument" });

  const NativeInstance = WebAssembly.Instance;
  let memory;
  try {
    WebAssembly.Instance = function (module) {
      const real = new NativeInstance(module);
      memory = real.exports.memory;
      return real;
    };
    const tracked = await loadModel(new Uint8Array(packed.buffer, 3, wasm.length));
    const originalPageSize = memory.buffer.byteLength;
    const first = tracked.create();
    const second = tracked.create("rk4");
    const handles = [first, second];
    try {
      for (let i = 0; i < 20000 && memory.buffer.byteLength === originalPageSize; i++) handles.push(tracked.create());
      assert(memory.buffer.byteLength > originalPageSize, "expected the real module to grow memory");
      first.step(0.25);
      assert.equal(first.time, 0.25);
      assert.equal(second.time, 0);
      assert(Number.isFinite(first.signal(["DC Motor"], "speed")));
      assert.throws(() => first.step("1"), { code: "invalid_argument" });
      assert.throws(() => first.step(NaN), { code: "invalid_argument" });
      assert.throws(() => first.signal(["missing"], "y"), { code: "not_found" });
      assert.throws(() => first.signal(["DC Motor", undefined], "speed"), { code: "invalid_argument" });
      assert.throws(() => first.signal(Array(1), "speed"), { code: "invalid_argument" });
      assert.throws(() => first.state("DC Motor", "angle"), { code: "invalid_argument" });
      const reentrantPath = [];
      Object.defineProperty(reentrantPath, 0, { get() { second.release(); return "DC Motor"; } });
      assert.throws(() => second.signal(reentrantPath, "speed"), { code: "released" });
      for (const action of [() => second.time, () => second.signal(["DC Motor"], "speed"),
        () => second.state(["DC Motor"], "angle"), () => second.step(0.25)]) {
        assert.throws(action, { code: "released" });
      }
    } finally {
      handles.forEach(handle => { handle.release(); handle.release(); });
    }

    WebAssembly.Instance = function (module) {
      const real = new NativeInstance(module);
      return { exports: { ...real.exports, rt_sym_wasm_abi_version: () => 99 } };
    };
    await assert.rejects(loadModel(wasm), { code: "incompatible_module" });
  } finally {
    WebAssembly.Instance = NativeInstance;
  }
  await assert.rejects(loadModel(null), { code: "invalid_argument" });
  await assert.rejects(loadModel(packed.buffer), { code: "incompatible_module" });
  const header = [0, 97, 115, 109, 1, 0, 0, 0];
  await assert.rejects(loadModel(Uint8Array.from(header).buffer), { code: "incompatible_module" });
  const imports = Uint8Array.from([...header, 1, 4, 1, 96, 0, 0, 2, 7, 1, 1, 120, 1, 121, 0, 0]);
  assert.equal(WebAssembly.Module.imports(await WebAssembly.compile(imports)).length, 1);
  await assert.rejects(loadModel(imports), /must have no imports/);
}
