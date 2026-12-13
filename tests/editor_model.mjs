import assert from "node:assert/strict";
import test from "node:test";
import {
  emptyDocument, emptyGraph, endpoint, group, identifierLabel, initialLayout, readDocument,
  restoreLayouts, saveLayout, scopeDefinition, setEntry, starters, wire, wirePath,
} from "../src/bin/server/editor/model.js";

const instance = (definition) => ({ definition, parameters: {}, initial_state: {} });
const connection = (source, destination) => ({ source, destination });

test("visible qualified names distinguish whitespace, controls and literal escapes", () => {
  const ids = ["pump A", "pump  A", String.raw`pump\u0020\u0020A`, "pump\tA", String.raw`pump\tA`, "pump\n", "channel/1"];
  const labels = ids.map(identifierLabel);
  assert.equal(labels[0], "pump A");
  assert.equal(labels[1], String.raw`"pump\u0020\u0020A"`);
  assert.equal(new Set(labels).size, ids.length);
  for (const [index, label] of labels.entries()) {
    assert.equal(label.startsWith('"') ? JSON.parse(label) : label, ids[index]);
  }
});

test("grouping a Scope preserves shared source fan-out and optional channels", () => {
  const model = emptyDocument();
  model.definitions.source = starters.constant;
  model.definitions.scope = scopeDefinition(3);
  model.root.instances = { source: instance("source"), scope: instance("scope") };
  for (const port of ["in1", "in2"]) {
    assert.equal(wire(model.root, endpoint("source", "y"), endpoint("scope", port)), "connected");
  }
  const existing = model.root.connections[0];
  assert.equal(wire(model.root, endpoint("source", "y"), endpoint("scope", "in1")), "unchanged");
  assert.equal(model.root.connections[0], existing);
  group(model, model.root, null, new Set(["scope"]), "measurement");
  const grouped = model.definitions.measurement;
  assert.deepEqual(grouped.outputs, []);
  assert.equal(grouped.inputs.length, 1);
  assert.deepEqual(grouped.bindings.inputs[grouped.inputs[0]], [
    endpoint("scope", "in1"), endpoint("scope", "in2"),
  ]);
  assert.deepEqual(readDocument(JSON.stringify(model)), model);
});

test("v1 imports preserve duplicate declaration arrays and reject undefined ports", () => {
  const model = emptyDocument();
  model.definitions.source = { ...starters.constant, outputs: ["y", "y"] };
  model.definitions.integrator = { ...starters.integrator, inputs: ["u", "u"] };
  model.definitions.sub = {
    kind: "subsystem", inputs: ["u", "u"], outputs: ["y", "y"], parameters: {}, initial_state: {},
    graph: { instances: { integral: instance("integrator") }, connections: [] },
    bindings: { inputs: { u: [endpoint("integral", "u")] }, outputs: { y: endpoint("integral", "y") } },
  };
  model.root.instances = { source: instance("source"), sub: instance("sub") };
  model.root.connections.push(connection(endpoint("source", "y"), endpoint("sub", "u")));
  assert.deepEqual(readDocument(JSON.stringify(model)), model);
  model.root.connections[0].destination.port = "missing";
  assert.throws(() => readDocument(JSON.stringify(model)), /Unknown input port/);
});

test("valid saved positions overlay deterministic fallbacks for exact graph-local keys", () => {
  const model = emptyDocument();
  model.definitions.source = starters.constant;
  const subsystem = (localId) => ({
    kind: "subsystem", inputs: [], outputs: [], parameters: {}, initial_state: {},
    graph: { instances: { [localId]: instance("source") }, connections: [] },
    bindings: { inputs: {}, outputs: {} },
  });
  const shared = subsystem("inside / block");
  const distinct = subsystem("inside / block");
  const ownKey = subsystem("__proto__");
  setEntry(model.definitions, "shared / definition", shared);
  setEntry(model.definitions, "distinct", distinct);
  setEntry(model.definitions, "__proto__", ownKey);
  model.root.instances = {
    ["__proto__"]: instance("source"), fractional: instance("source"),
    huge: instance("source"), negative: instance("source"), nullPoint: instance("source"),
    missing: instance("source"), stringPoint: instance("source"),
    left: instance("shared / definition"), right: instance("shared / definition"),
  };
  const saved = {
    root: {
      ["__proto__"]: { x: 0, y: 1_000_000 }, fractional: { x: 56.5, y: 10.25 },
      huge: { x: 1_000_001, y: 60 }, negative: { x: 0, y: -1 }, nullPoint: { x: 20, y: null },
      stringPoint: { x: "6", y: 2 }, removed: { x: 15, y: 21 },
    },
    subsystems: {
      "shared / definition": { "inside / block": { x: 92, y: 26 } },
      distinct: { "inside / block": { x: 150, y: 170 } },
      ["__proto__"]: { ["__proto__"]: { x: 200, y: 210 } },
      deleted: { "inside / block": { x: 1, y: 2 } },
      source: { "inside / block": { x: 2, y: 3 } },
    },
  };
  const layouts = restoreLayouts(model, JSON.parse(JSON.stringify(saved)));
  const fallback = initialLayout(model.root, model.definitions);
  const root = layouts.get(model.root);
  assert.deepEqual(root.get("__proto__"), { x: 0, y: 1_000_000 });
  assert.deepEqual(root.get("fractional"), { x: 56.5, y: 10.25 });
  for (const id of ["huge", "negative", "nullPoint", "missing", "stringPoint"]) {
    assert.deepEqual(root.get(id), fallback.get(id));
  }
  assert.equal(root.has("removed"), false);
  assert.deepEqual(layouts.get(shared.graph).get("inside / block"), { x: 92, y: 26 });
  assert.deepEqual(layouts.get(distinct.graph).get("inside / block"), { x: 150, y: 170 });
  const serialized = saveLayout(model, layouts);
  assert.deepEqual(serialized.subsystems["__proto__"]["__proto__"], { x: 200, y: 210 });
  assert.deepEqual(Object.keys(serialized.subsystems).sort(), ["__proto__", "distinct", "shared / definition"]);
  assert.deepEqual(serialized.root.fractional, { x: 56.5, y: 10.25 });
  assert.equal(Object.hasOwn(serialized.root, "removed"), false);
  for (const candidate of [undefined, null, [], { root: null, subsystems: [] }]) {
    const empty = restoreLayouts(model, candidate);
    assert.equal(empty.has(model.root), false);
    assert.equal(empty.has(shared.graph), false);
  }
});

test("grouping preserves the enclosing binding and both internal and external fan-out", () => {
  const model = emptyDocument();
  Object.assign(model.definitions, {
    gain: starters.gain, integrator: starters.integrator, sum: starters.signed_sum,
  });
  const graph = emptyGraph();
  for (const name of ["gain", "side", "left", "right"]) graph.instances[name] = instance("gain");
  graph.instances.integrator = instance("integrator");
  graph.instances.sum = instance("sum");
  for (const [source, destination] of [
    [endpoint("gain", "y"), endpoint("sum", "a")],
    [endpoint("integrator", "y"), endpoint("sum", "b")],
    [endpoint("sum", "y"), endpoint("left", "u")],
    [endpoint("sum", "y"), endpoint("right", "u")],
  ]) graph.connections.push(connection(source, destination));
  const enclosing = {
    kind: "subsystem", inputs: ["u"], outputs: ["y"], parameters: {}, initial_state: {}, graph,
    bindings: {
      inputs: { u: [endpoint("gain", "u"), endpoint("integrator", "u"), endpoint("side", "u")] },
      outputs: { y: endpoint("sum", "y") },
    },
  };
  model.definitions.outer = enclosing;
  group(model, graph, enclosing, new Set(["gain", "integrator", "sum"]), "pi");
  const grouped = model.definitions.pi;
  assert.deepEqual(grouped.bindings.inputs.u, [endpoint("gain", "u"), endpoint("integrator", "u")]);
  assert.deepEqual(grouped.bindings.outputs, { y: endpoint("sum", "y") });
  assert.equal(grouped.graph.connections.length, 2);
  assert.deepEqual(enclosing.bindings.inputs.u, [endpoint("pi", "u"), endpoint("side", "u")]);
  assert.deepEqual(enclosing.bindings.outputs.y, endpoint("pi", "y"));
  assert.deepEqual(graph.connections.map(({ source }) => source), [endpoint("pi", "y"), endpoint("pi", "y")]);
  assert.equal(wire(graph, endpoint("pi", "y"), endpoint("side", "u"), enclosing), "replaced");
  assert.deepEqual(enclosing.bindings.inputs.u, [endpoint("pi", "u")]);
  assert.deepEqual(readDocument(JSON.stringify(model)), model);
});

test("orthogonal wires remain outside cards and avoid shared feedback gutters", () => {
  const controller = { left: 530, right: 724, top: 28, bottom: 124 };
  const plant = { left: 530, right: 724, top: 157, bottom: 278 };
  const error = { left: 275, right: 469, top: 28, bottom: 150 };
  const force = { left: 275, right: 469, top: 184, bottom: 305 };
  const cards = [controller, plant, error, force];
  const from = (card, y) => ({ card, x: card.right - 5, y });
  const to = (card, y) => ({ card, x: card.left + 5, y });

  const forward = wirePath(from(error, 102), to(controller, 102), cards, 1000, 450, []);
  assert.match(forward.path, /^M .* H /);
  const first = wirePath(from(plant, 231), to(error, 128), cards, 1000, 450, []);
  const second = wirePath(from(controller, 102), to(force, 258), cards, 1000, 450, first.segments);
  assert.match(first.path, / L /);
  assert.match(second.path, / L /);
  assert.notEqual(first.segments[2][0].y, second.segments[2][0].y);
  for (const route of [forward, first, second]) {
    for (const [index, [a, b]] of route.segments.entries()) {
      assert(a.x === b.x || a.y === b.y);
      if (index === 0 || index === route.segments.length - 1) continue;
      const length = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
      for (let offset = 0; offset < length; offset += 1) {
        const x = a.x + (b.x - a.x) * (offset / length);
        const y = a.y + (b.y - a.y) * (offset / length);
        assert(!cards.some((card) => x > card.left && x < card.right && y > card.top && y < card.bottom));
      }
    }
  }
});

test("a nearby unrelated card leaves a usable eight-pixel gutter at either end", () => {
  const source = { left: 20, right: 214, top: 28, bottom: 125 };
  const target = { left: 620, right: 814, top: 28, bottom: 125 };
  const from = { x: source.right - 5, y: 103, card: source };
  const to = { x: target.left + 5, y: 103, card: target };
  for (const [left, right, stubIndex, gutterX] of [
    [222, 416, 1, 218],
    [418, 612, 3, 616],
  ]) {
    const nearby = { left, right, top: 61, bottom: 158 };
    const result = wirePath(from, to, [source, target, nearby], 880, 400, []);
    assert.equal(result.segments[stubIndex][0].x, gutterX);
    for (const [a, b] of result.segments) {
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      for (let offset = 0; offset < length; offset += 0.5) {
        const x = a.x + (b.x - a.x) * offset / length;
        const y = a.y + (b.y - a.y) * offset / length;
        assert(x <= left || x >= right || y <= nearby.top || y >= nearby.bottom);
      }
    }
  }
});
