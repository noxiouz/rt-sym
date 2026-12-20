import { readFile } from "node:fs/promises";
import { loadModel } from "./rt_sym_model.mjs";
import { trace } from "./wasm_cases.mjs";

const [, , solver, step, steps] = process.argv;
const bundle = await loadModel(await readFile("./rt_sym_model.wasm"));
const schedule = Array.from({ length: Number(steps) }, () => [1, Number(step)]);
for (const row of trace(bundle, solver, schedule)) console.log(JSON.stringify(row));
