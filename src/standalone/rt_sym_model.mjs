// Standalone WebAssembly host ABI. The generated module owns all simulation state.
export const WASM_ABI_VERSION = 1;

export class ModelError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = "ModelError";
    this.code = code;
  }
}

const invalid = (message) => new ModelError("invalid_argument", message);
const incompatible = (message, cause) => new ModelError("incompatible_module", message, { cause });
const kinds = new Map([["signal", 0], ["state", 1]]);
const solvers = new Map([["euler", 0], ["rk4", 1]]);
const statuses = new Map([
  [1, ["invalid_argument", "received an invalid argument"]],
  [2, ["not_found", "could not find the named value"]],
  [3, ["numerical_error", "could not produce a finite accepted result"]],
]);

function requireStatus(status, operation) {
  if (status === 0) return;
  const failure = statuses.get(status);
  if (!failure) throw incompatible(`The module returned an unknown status for ${operation}.`);
  const [code, reason] = failure;
  throw new ModelError(code, `${operation} ${reason}.`);
}

/**
 * Load a compiled model from an ArrayBuffer or view. An input view may refer
 * to just part of its underlying buffer.
 */
export async function loadModel(bytes) {
  let module;
  try {
    const source = ArrayBuffer.isView(bytes)
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : bytes;
    module = await WebAssembly.compile(source);
  } catch (error) {
    if (error instanceof TypeError) throw invalid("Expected WebAssembly bytes in an ArrayBuffer or view.");
    throw incompatible("Could not compile the WebAssembly model.", error);
  }
  if (WebAssembly.Module.imports(module).length) {
    throw incompatible("The WebAssembly model must have no imports.");
  }

  let api;
  try {
    api = new WebAssembly.Instance(module).exports;
  } catch (error) {
    throw incompatible("Could not instantiate the WebAssembly model.", error);
  }
  const required = [
    "rt_sym_wasm_abi_version", "rt_sym_wasm_scratch", "rt_sym_abi_version",
    "rt_sym_create_with_solver", "rt_sym_destroy", "rt_sym_step", "rt_sym_time",
    "rt_sym_name_count", "rt_sym_name", "rt_sym_name_segment", "rt_sym_value",
  ];
  if (!(api.memory instanceof WebAssembly.Memory) || required.some(name => typeof api[name] !== "function")) {
    throw incompatible("The WebAssembly model is missing required exports.");
  }

  let memory;
  function view() {
    const buffer = api.memory.buffer;
    if (!memory || memory.buffer !== buffer) memory = new DataView(buffer);
    return memory;
  }

  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const tables = [];
  let scratch;
  function textAt(offset) {
    const current = view();
    const start = current.getUint32(offset, true);
    const length = current.getUint32(offset + 4, true);
    return decoder.decode(new Uint8Array(current.buffer, start, length));
  }

  try {
    if (api.rt_sym_wasm_abi_version() !== WASM_ABI_VERSION || api.rt_sym_abi_version() !== 1) {
      throw incompatible("Unsupported WebAssembly model ABI version.");
    }
    scratch = api.rt_sym_wasm_scratch() >>> 0;
    if (!scratch || scratch % 8 !== 0 || scratch + 16 > view().byteLength) {
      throw incompatible("The WebAssembly model has invalid scratch storage.");
    }
    for (const kind of kinds.values()) {
      const names = [];
      const index = new Map();
      const count = api.rt_sym_name_count(kind) >>> 0;
      if (count > view().byteLength) throw incompatible("The model reports an invalid name count.");
      for (let slot = 0; slot < count; slot++) {
        requireStatus(api.rt_sym_name(kind, slot, scratch, scratch + 4), "Read name");
        const depth = view().getUint32(scratch, true);
        if (depth > view().byteLength) throw incompatible("The model reports an invalid name path length.");
        const member = textAt(scratch + 4);
        const path = [];
        for (let segment = 0; segment < depth; segment++) {
          requireStatus(api.rt_sym_name_segment(kind, slot, segment, scratch + 4), "Read path segment");
          path.push(textAt(scratch + 4));
        }
        const key = JSON.stringify([path, member]);
        if (index.has(key)) throw incompatible("The WebAssembly model repeats a qualified name.");
        names.push({ path, member });
        index.set(key, slot);
      }
      tables.push({ names, index });
    }
  } catch (error) {
    if (error instanceof ModelError && error.code === "incompatible_module") throw error;
    throw incompatible("Could not read the WebAssembly model interface.", error);
  }

  function names(kind) {
    const id = kinds.get(kind);
    if (id === undefined) throw invalid("Name kind must be 'signal' or 'state'.");
    return tables[id].names.map(({ path, member }) => ({ path: [...path], member }));
  }

  function create(solver = "euler") {
    const id = solvers.get(solver);
    if (id === undefined) throw invalid("Solver must be 'euler' or 'rk4'.");
    requireStatus(api.rt_sym_create_with_solver(id, scratch), "Create");
    let handle = view().getUint32(scratch, true);
    if (!handle) throw incompatible("The WebAssembly model did not create an instance.");

    function living() {
      if (!handle) throw new ModelError("released", "The model instance has been released.");
      return handle;
    }

    function read(kind, path, member) {
      living();
      if (!Array.isArray(path) || typeof member !== "string") {
        throw invalid("Specify a path array of strings and a member name.");
      }
      const parts = [];
      for (let segment = 0; segment < path.length; segment++) {
        const part = path[segment];
        if (typeof part !== "string") throw invalid("Every path segment must be a string.");
        parts.push(part);
      }
      const key = JSON.stringify([parts, member]);
      const slot = tables[kind].index.get(key);
      const opaque = living();
      if (slot === undefined) {
        throw new ModelError("not_found", `Unknown ${kind === 0 ? "signal" : "state"} ${key}.`);
      }
      requireStatus(api.rt_sym_value(opaque, kind, slot, scratch), "Read value");
      return view().getFloat64(scratch, true);
    }

    return Object.freeze({
      get time() {
        requireStatus(api.rt_sym_time(living(), scratch), "Read time");
        return view().getFloat64(scratch, true);
      },
      step(seconds) {
        const opaque = living();
        if (typeof seconds !== "number") throw invalid("The step interval must be a number.");
        requireStatus(api.rt_sym_step(opaque, seconds), "Step");
      },
      signal(path, member) { return read(0, path, member); },
      state(path, member) { return read(1, path, member); },
      release() {
        if (!handle) return;
        const opaque = handle;
        handle = 0;
        api.rt_sym_destroy(opaque);
      },
    });
  }

  return Object.freeze({ abiVersion: WASM_ABI_VERSION, names, create });
}
