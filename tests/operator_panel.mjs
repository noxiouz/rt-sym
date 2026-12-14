import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { group, readDocument } from "../src/bin/server/editor/model.js";
import { findOutputs } from "../src/bin/server/editor/navigation.js";
import {
  availableSelectors, decodePanelRow, gaugeFraction, movePanelSources, panelPlan,
  prunePanelSources, renamePanelOutputs, sameInstrument,
} from "../src/bin/server/panel/model.js";
import { createPanelReadback } from "../src/bin/server/panel/readback.js";

const leaf = (operation, inputs, outputs) => ({ kind: "built_in", operation, inputs, outputs, parameters: {}, initial_state: {} });
const placed = definition => ({ definition, parameters: {}, initial_state: {} });
const graph = (instances) => ({ instances, connections: [] });
const output = (path, port, lane) => ({ path, port, ...(lane === undefined ? {} : { lane }) });
const card = (id, source) => ({ id, kind: "numeric", label: id, source });
const signal = (instance, member, value) => ({ instance, member, value });

function vectorPanel() {
  const port = "axis / β[7]";
  const mux = { ...leaf("mux", ["u1"], ["y"]) };
  const enclosure = {
    kind: "subsystem", inputs: [], outputs: [port], parameters: {}, initial_state: {},
    graph: graph({ mux: placed("pack") }),
    bindings: { inputs: {}, outputs: { [port]: { instance: "mux", port: "y" } } },
  };
  const opaque = { id: "extension", kind: "spark-line", settings: { interval: 2 } };
  return {
    version: 1, definitions: { pack: mux, enclosure },
    root: graph({ "first / axis": placed("enclosure"), second: placed("enclosure") }),
    operator_panel: {
      extra: ["opaque"],
      cards: [
        card("first", output(["first / axis"], port, 1)),
        card("second", output(["second"], port, 1)),
        card("interior", output(["second", "mux"], "y", 1)),
        card("nonexistent", output(["second"], port, 2)),
        card("scalar-guess", output(["second"], port)),
        opaque,
      ],
    },
  };
}

test("typed outputs distinguish one-lane vectors, aliases and reused occurrences", () => {
  const document = vectorPanel();
  const plan = panelPlan(document);
  const port = "axis / β[7]";
  const names = findOutputs(document, "second β").found.map(({ source }) => source);
  assert.deepEqual(names, [output(["second"], port)]);
  const first = signal(["first / axis"], port + "[1]", 11);
  const second = signal(["second"], port + "[1]", 0);
  const interior = signal(["second", "mux"], "y[1]", 0);
  const { sources, quality } = availableSelectors(plan.concat(plan[0]), {
    signals: [first, second, interior],
    disabled_paths: [{ path: ["second"], mode: "zero" }],
  });
  assert.deepEqual(quality, [null, null, "Inactive source", "Unknown source", "Unknown source", null]);
  assert.deepEqual([...sources.values()], [first, second].map(({ instance, member }) => ({ instance, member })));
});

test("qualified rename and grouping follow sources, while deletion is sticky and opaque cards survive", () => {
  const document = vectorPanel();
  const priorOpaque = structuredClone(document.operator_panel.cards.at(-1));
  const port = "axis / β[7]";
  const renamed = "renamed / bus";
  prunePanelSources(document);
  renamePanelOutputs(document, "enclosure", new Map([[port, renamed]]));
  const definition = document.definitions.enclosure;
  definition.outputs = [renamed];
  definition.bindings.outputs = { [renamed]: { instance: "mux", port: "y" } };
  const ids = new Set(["mux"]);
  const wrapper = group(document, definition.graph, definition, ids, "nested");
  movePanelSources(document, definition.graph, ids, wrapper);
  const index = document.operator_panel.cards;
  assert.deepEqual(index[0].source, output(["first / axis"], renamed, 1));
  assert.deepEqual(index[1].source, output(["second"], renamed, 1));
  assert.deepEqual(index[2].source, output(["second", "nested", "mux"], "y", 1));
  assert(index.every(row => row.source || row.id === "nonexistent" || row.id === "scalar-guess" || row.kind === "spark-line"));
  const placement = document.root.instances.second;
  delete document.root.instances.second;
  prunePanelSources(document);
  document.root.instances.second = placement;
  assert(!Object.hasOwn(index[1], "source"));
  assert(!Object.hasOwn(index[2], "source"));
  assert.deepEqual(index.at(-1), priorOpaque);
  assert.deepEqual(document.operator_panel.extra, ["opaque"]);
});

test("the saved panel is presentation metadata and incompatible projections are rejected", () => {
  const document = JSON.parse(readFileSync(new URL("../examples/dc_motor.json", import.meta.url), "utf8"));
  document.operator_panel = { cards: [card("angle", output(["DC Motor"], "angle")), { kind: "future", data: [1] }] };
  const loaded = readDocument(JSON.stringify(document));
  assert.equal(loaded.version, 1);
  assert.deepEqual(loaded.operator_panel, document.operator_panel);
  assert(sameInstrument(card("angle", output(["DC Motor"], "angle")), { ...loaded.operator_panel.cards[0], future: true }));
  assert(sameInstrument({ id: "speed", kind: "gauge", label: "Speed", minimum: 0, maximum: 2 },
    { kind: "gauge", maximum: 2, id: "speed", minimum: 0, label: "Speed" }));
  const { sources } = availableSelectors(panelPlan(loaded), { signals: [signal(["DC Motor"], "angle", 3)] });
  const request = { generation: 2, index: 384 };
  const row = { index: 384, time: 0.375, signals: [signal(["DC Motor"], "angle", 3)] };
  const page = { generation: 2, next_index: 385, samples: [row] };
  assert.equal(decodePanelRow(page, request, sources).time, 0.375);
  assert.equal(decodePanelRow({ generation: 3, reset: true }, request, sources), null);
  assert.throws(() => decodePanelRow({ ...page, next_index: 386 }, request, sources), /inconsistent/);
  assert.throws(() => decodePanelRow({ ...page, samples: [{ ...row, signals: [] }] }, request, sources), /incomplete/);
  assert.equal(gaugeFraction(-3, -2, 2), 0);
  assert.equal(gaugeFraction(3, -2, 2), 1);
  assert.equal(gaugeFraction(0, -Number.MAX_VALUE, Number.MAX_VALUE), 0.5);
});

test("panel readback coalesces moving heads, fences old replies, and recovers a stale paused row", async () => {
  const plan = panelPlan(vectorPanel()).slice(0, 1);
  const selector = plan[0].selector;
  const session = {};
  const requests = [];
  const shown = [];
  const timers = new Set();
  const reader = createPanelReadback(state => shown.push(state), {
    schedule(callback) { timers.add(callback); return callback; },
    cancel(callback) { timers.delete(callback); },
  });
  const read = (query, abort) => new Promise((resolve, reject) => requests.push({ query, abort, resolve, reject }));
  const update = (index, options = {}) => reader.update({
    session, plan, read, visible: true,
    snapshot: { generation: 0, sample_count: index + 1, mode: "paused", signals: [{ ...selector, value: 999 }] },
    ...options,
  });
  const reply = (index, step, value, generation = 0) => requests[index].resolve({
    generation, next_index: step + 1, samples: [{ index: step, time: step * .125, signals: [{ ...selector, value }] }],
  });
  update(0);
  for (let index = 1; index <= 200; index += 1) update(index);
  assert.equal(requests.length, 1);
  reply(0, 0, 0);
  await Promise.resolve();
  assert.equal(requests[1].query.index, 200);
  assert.equal(requests[1].query.limit, 1);
  assert.equal(shown.at(-1).row.index, 0);
  for (const markOverdue of [...timers]) markOverdue();
  assert.equal(shown.at(-1).stale, true);
  reply(1, 200, 2);
  await Promise.resolve();
  update(200);
  assert.equal(requests.length, 2);
  assert.deepEqual([...shown.at(-1).row.values.values()], [2]);
  reader.unavailable();
  assert.equal(shown.at(-1).stale, true);
  update(200);
  assert.equal(shown.at(-1).stale, false);
  assert.equal(requests.length, 2);

  update(201);
  update(201, { visible: false });
  assert.equal(requests[2].abort.aborted, true);
  reply(2, 201, 555);
  await Promise.resolve();
  const snapshot = { generation: 1, sample_count: 1, mode: "paused", signals: [{ ...selector, value: 999 }] };
  update(0, { snapshot });
  assert.equal(shown.at(-1).row, null);
  assert.equal(requests[3].query.generation, 1);
  const newSession = {};
  update(0, { snapshot, session: newSession });
  assert.equal(requests[3].abort.aborted, true);
  reply(3, 0, 555, 1);
  await Promise.resolve();
  assert.equal(shown.at(-1).row, null);
  reply(4, 0, 7, 1);
  await Promise.resolve();
  assert.deepEqual([...shown.at(-1).row.values.values()], [7]);
});
