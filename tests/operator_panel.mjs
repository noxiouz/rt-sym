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
import { groupedMimic } from "../src/bin/server/mimic/bindings.js";
import { detachedMimicControls, mimicCapabilities, mirrorSwitch, resolveMimicControl } from "../src/bin/server/mimic/controls.js";
import { validateMimic } from "../src/bin/server/mimic/model.js";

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

test("panel controls retain exact declared ownership and never retarget a reused name", async () => {
  const { controlTarget, knobGrid, isControl, validSwitch } = await import("../src/bin/server/panel/model.js");
  const model = JSON.parse(readFileSync(new URL("../examples/operator_panel.json", import.meta.url), "utf8"));
  const [command, gain] = model.operator_panel.cards;
  assert(isControl(command));
  assert.deepEqual(controlTarget(model, command.target), { value: 0 });
  assert.deepEqual(controlTarget(model, gain.target), { value: 1 });
  assert.equal(controlTarget(model, { kind: "parameter", path: ["Amplifier", "gain"], member: "gain" }), null);
  assert.deepEqual(knobGrid({ minimum: 0, increment: .5, increments: 3 }), [0, .5, 1, 1.5]);
  assert.equal(knobGrid({ minimum: 2 ** 53, increment: 1, increments: 2 }), null);
  assert.equal(knobGrid({ minimum: Number.MAX_VALUE, increment: Number.MAX_VALUE, increments: 1 }), null);
  assert(!validSwitch({ off: { label: "Drive ", value: 0 }, on: { label: "Drive", value: 2 } }));
  assert(sameInstrument({ ...gain, target: { member: "Gain", kind: "parameter", path: ["Amplifier"] } }, gain));
  const selected = new Set(["Amplifier"]);
  const wrapper = group(model, model.root, null, selected, "Process / 1");
  movePanelSources(model, model.root, selected, wrapper);
  assert.deepEqual(gain.target.path, ["Process / 1", "Amplifier"]);
  const edited = model.definitions["Process / 1"].graph.instances.Amplifier;
  model.project_variables.Other = 2;
  edited.parameter_refs = { Gain: "Other" };
  prunePanelSources(model);
  assert(!Object.hasOwn(gain, "target"));
  delete edited.parameter_refs;
  assert(!Object.hasOwn(gain, "target"));
});

test("Mimic capabilities require exact absolute meanings and move together during grouping", () => {
  const document = JSON.parse(readFileSync(new URL("../examples/operator_panel.json", import.meta.url), "utf8"));
  const card = { id: "Control / μ[2]", kind: "switch", label: "Actuator", target: document.operator_panel.cards[1].target,
    off: { label: "Lower", value: 1 }, on: { label: "Raise", value: 1.0000000000000002 } };
  const proof = mirrorSwitch(card);
  const first = { id: "a", kind: "button", position: "on", name: "Up", x: 12, y: 12, width: 100, height: 100, control: proof };
  const second = { ...first, id: "b", kind: "switch" };
  delete second.position;
  document.mimic = validateMimic({ version: 1, artboard: { width: 320, height: 240, background: "#FFFFFF" }, items: [first, second] });
  document.operator_panel.cards.push(card);
  assert.throws(() => validateMimic({ ...document.mimic, items: [{ ...first, bindings: [] }] }));
  for (const replacement of [
    [], [card, { id: card.id }], [{ ...card, on: { ...card.on, label: "raise" } }],
    [{ ...card, on: { ...card.on, value: 1.0000000000000004 } }],
    [{ ...card, off: { label: "Lower", value: -0 } }],
  ]) {
    const altered = { ...document, operator_panel: { cards: replacement } };
    assert(detachedMimicControls(altered).items.every(item => !item.control));
    assert(document.mimic.items.every(item => item.control));
  }
  const selected = new Set(["Amplifier"]);
  const saved = groupedMimic(document, document.root, selected, "Stage / A");
  const moved = group(document, document.root, null, selected, "Stage / A");
  movePanelSources(document, document.root, selected, moved);
  const capabilities = mimicCapabilities(document);
  for (const item of saved.items) {
    assert.deepEqual(item.control.target.path, ["Stage / A", "Amplifier"]);
    assert.equal(resolveMimicControl(item, capabilities)?.card.id, card.id);
  }
});

test("a Mimic command and exact retry wait for the shared owner's new readback fence", async () => {
  const { createControlClient } = await import("../src/bin/server/panel/control-client.js");
  const session = {};
  const reads = [];
  const writes = [];
  let state;
  const client = createControlClient(value => { state = value; }, () => "command");
  const update = (fence, locked = false) => client.update({
    session, generation: 0, visible: true, owner: true, snapshot: {}, fence, locked,
    read: signal => new Promise(resolve => reads.push({ signal, resolve })),
    write: async body => { writes.push(body); throw new Error("Lost reply"); },
  });
  const receive = (index, blocker) => reads[index].resolve({ generation: 0, revision: 0, controls: [{ card_id: "a", value: 1, blocker }] });
  const idle = () => new Promise(resolve => setImmediate(resolve));
  const expected = { session, generation: 0, revision: 0 };
  update(0);
  receive(0);
  await idle();
  update(1, true);
  update(2);
  assert(reads[1].signal.aborted);
  receive(1);
  await idle();
  assert.equal(state.refreshing, true);
  assert(!client.apply("a", { position: "on" }, expected));
  receive(2);
  await idle();
  assert(!client.apply("a", { position: "on" }, { ...expected, session: {} }));
  assert(client.apply("a", { position: "on" }, expected));
  await idle();
  receive(3, "Parameter unavailable");
  await idle();
  assert(!client.retry("a", { ...expected, request_id: "command" }));
  update(3);
  receive(4);
  await idle();
  assert(!client.retry("a", { ...expected, request_id: "earlier" }));
  assert(client.retry("a", { ...expected, request_id: "command" }));
  await idle();
  assert.deepEqual(writes, [writes[0], writes[0]]);
});

test("panel control client fences replies and reconciles exact retry from coherent readback", async () => {
  const { createControlClient } = await import("../src/bin/server/panel/control-client.js");
  const observations = [];
  const reads = [];
  const writes = [];
  const session = {};
  let sequence = 0;
  const client = createControlClient(state => observations.push(state), () => String(++sequence));
  const read = signal => new Promise((resolve, reject) => reads.push({ signal, resolve, reject }));
  const write = (body, signal) => new Promise((resolve, reject) => writes.push({ body, signal, resolve, reject }));
  const update = (generation, options = {}) => client.update({
    session, generation, visible: true, owner: true, locked: false, snapshot: {}, read, write, ...options,
  });
  const decode = (index, revision, value, receipt, generation = 0) => reads[index].resolve({
    generation, revision, controls: ["knob", "twin"].map(card_id => ({ card_id, value })), receipt,
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  update(0);
  decode(0, 0, 1);
  await settle();
  assert(client.apply("knob", { tick: 2 }));
  assert(!client.apply("twin", { tick: 0 }));
  const first = { ...writes[0].body, revision: 1, index: 12, time: 1.5, value: 3 };
  writes[0].resolve({ status: 200, result: first });
  await settle();
  assert(!client.apply("twin", { tick: 0 }));
  assert.equal(observations.at(-1).refreshing, true);
  decode(1, 1, 3, first);
  await settle();
  assert.deepEqual(observations.at(-1).current.controls.map(row => row.value), [3, 3]);
  assert(client.apply("twin", { tick: 9 }));
  writes[1].reject(new Error("response lost"));
  await settle();
  decode(2, 1, 3);
  await settle();
  assert.equal(observations.at(-1).pending.phase, "uncertain");
  client.retry("twin");
  assert.deepEqual(writes[2].body, writes[1].body);
  const failed = { ...writes[1].body, revision: 2, index: 13, time: 1.625, value: 3, error: "invalid tick" };
  update(0);
  decode(3, 2, 3, failed);
  await settle();
  assert.equal(observations.at(-1).pending, null);
  assert.equal(observations.at(-1).notice.text, "invalid tick");
  update(1);
  assert.equal(observations.at(-1).current, null);
  writes[2].resolve({ status: 422, result: failed });
  decode(4, 0, 3, undefined, 1);
  await settle();
  assert.equal(observations.at(-1).current.generation, 1);
  assert.equal(observations.at(-1).notice, null);
});

test("late leaf acknowledgements get one hidden confirmation and newer settings clear their receipt notice", async () => {
  const { createControlClient } = await import("../src/bin/server/panel/control-client.js");
  const reads = [];
  const writes = [];
  const confirmed = [];
  let shown;
  const session = {};
  const client = createControlClient(state => { shown = state; }, () => "hidden-leaf");
  const update = (visible, fence = 0) => client.update({
    session, generation: 0, owner: true, snapshot: {}, visible, fence, syncHidden: true,
    read: () => new Promise(resolve => reads.push(resolve)),
    write: body => new Promise(resolve => writes.push({ body, resolve })),
    confirm: state => confirmed.push(state.controls[0].value),
  });
  const receive = (index, revision, value) => reads[index]({
    generation: 0, revision, controls: [{ card_id: "leaf", value }],
  });
  const idle = () => new Promise(resolve => setImmediate(resolve));
  update(true);
  receive(0, 0, 1);
  await idle();
  assert(client.apply("leaf", { tick: 2 }));
  update(false);
  receive(1, 0, 1);
  await idle();
  for (let poll = 0; poll < 6; poll += 1) update(false);
  assert.equal(reads.length, 2);
  const sent = writes[0];
  sent.resolve({ status: 200, result: { ...sent.body, revision: 1, index: 2, time: .25, value: 3 } });
  await idle();
  assert.equal(reads.length, 3);
  receive(2, 1, 3);
  await idle();
  assert.equal(confirmed.at(-1), 3);
  update(true);
  receive(3, 2, 4.25);
  await idle();
  assert.equal(shown.notice, null);
  assert.equal(shown.current.controls[0].value, 4.25);
});
