import assert from "node:assert/strict";
import test from "node:test";
import {
  checkSampledSignalEdit, coefficientEntries, copyBlocks, emptyDocument, emptyGraph, endpoint, group, identifierLabel, initialLayout,
  keyboardPlacementY, maxLayoutCoordinate, numericText, portNames, portShapes, preparePaste, readDocument, routingDefinition,
  rectangleBetween, rectanglesOverlap,
  restoreLayouts, sampledSignalData, sampledSignalDefinition, sampledSignalRows, saveLayout, scopeDefinition, setEntry, starters, transferDefinition, wire, wirePath,
} from "../src/bin/server/editor/model.js";
import { captureDraft, DraftHistory, restoreDraft } from "../src/bin/server/editor/history.js";
import { coefficientList } from "../src/bin/server/editor/transfer.js";
import { parseSampledSignal } from "../src/bin/server/editor/sampled-signal.js";

const instance = (definition) => ({ definition, parameters: {}, initial_state: {} });
const connection = (source, destination) => ({ source, destination });

test("Sampled Signal text accepts pasted pairs and reports the physical line and field", () => {
  assert.deepEqual(parseSampledSignal("\n-0, -2\r\n .25\t 3\r1e0 -5e-324\n"), [[-0, -2], [0.25, 3], [1, -5e-324]]);
  assert.deepEqual(parseSampledSignal("0e-999\t0"), [[0, 0]]);
  for (const [text, error] of [
    ["\n  ", /at least one/],
    ["0, 2\n\n0, 3", /Line 3 time.*previous/],
    ["0, 2\n-1, 3", /Line 2 time.*previous/],
    ["1e999, 2", /Line 1 time.*finite/],
    ["0, 1e-999", /Line 1 value.*representable/],
    ["1e-999, 0", /Line 1 time.*representable/],
    ["0, ", /Line 1 value.*finite/],
    ["0, 1, 2", /Line 1.*one time and one value/],
  ]) assert.throws(() => parseSampledSignal(text), error);
});

test("Sampled Signal imports preserve numerical table order and editable numeric errors", () => {
  const draft = emptyDocument();
  const rows = Array.from({ length: 13 }, (_, index) => [index - 2, -index - 1]);
  draft.definitions.profile = sampledSignalDefinition(rows, 1);
  const parameters = draft.definitions.profile.parameters;
  draft.definitions.profile.parameters = Object.fromEntries(Object.entries(parameters).reverse());
  const parsed = readDocument(JSON.stringify(draft));
  const data = sampledSignalData(parsed.definitions.profile.parameters);
  assert.equal(data.mode, "Hold");
  assert.deepEqual([2, 10, 12].map((index) => data.rows[index]), [[0, -3], [8, -11], [10, -13]]);
  const shape = structuredClone(draft);
  delete shape.definitions.profile.parameters.v10;
  assert.throws(() => readDocument(JSON.stringify(shape)), /Row 11.*v10/);
  const invalid = structuredClone(draft);
  invalid.definitions.profile.parameters.t2 = -1;
  const reopened = readDocument(JSON.stringify(invalid)).definitions.profile;
  assert.equal(sampledSignalRows(reopened.parameters)[2][0], -1);
  assert.throws(() => sampledSignalData(reopened.parameters), /Row 3.*t2/);
  reopened.parameters.interpolation = 5;
  assert.throws(() => sampledSignalData(reopened.parameters), /Linear or Hold/);
});

test("Shared Sampled Signal edits preserve nested point and mode overrides or fail atomically", () => {
  const document = emptyDocument();
  const before = sampledSignalDefinition([[0, 2], [1, 3], [3, 4]], 0);
  document.definitions.profile = before;
  document.root.instances.source = instance("profile");
  document.definitions.pack = {
    kind: "subsystem", inputs: [], outputs: [], parameters: {}, initial_state: {},
    graph: { instances: { leaf: { ...instance("profile"), parameters: { t1: 0.75, v1: 8, interpolation: 1 } } }, connections: [] },
    bindings: { inputs: {}, outputs: {} },
  };
  const allowed = sampledSignalDefinition([[0, -2], [1, 7], [3, 4], [5, 0]], 1).parameters;
  checkSampledSignalEdit(document, "profile", before.parameters, allowed);
  const unchanged = structuredClone(document);
  for (const [rows, error] of [
    [[[0, 2], [1.25, 3], [3, 4]], /Subsystem pack, instance leaf.*row 2.*t1 override/],
    [[[0.8, 2], [1, 3], [3, 4]], /Subsystem pack, instance leaf.*effective table.*Row 2.*t1/],
    [[[0, 2]], /Subsystem pack, instance leaf.*remove.*t1/],
  ]) {
    assert.throws(() => checkSampledSignalEdit(document, "profile", before.parameters, sampledSignalDefinition(rows, 0).parameters), error);
    assert.deepEqual(document, unchanged);
  }
});

test("editor live numbers stay compact and preserve their finite extremes", () => {
  assert.equal(numericText(1 / 3), "0.33333333333");
  assert.equal(numericText(undefined), "—");
  assert.equal(numericText(Number.MAX_VALUE), String(Number.MAX_VALUE));
  assert.equal(numericText(-Number.MAX_VALUE), String(-Number.MAX_VALUE));
});

test("Sine starter persists its source ports, defaults, and independent waveform overrides", () => {
  assert.deepEqual(starters.sine, {
    kind: "built_in", operation: "sine", inputs: [], outputs: ["y"],
    parameters: { amplitude: 1, frequency: 1, phase: 0, offset: 0 }, initial_state: {},
  });
  const model = emptyDocument();
  model.definitions.sine = starters.sine;
  model.root.instances.reference = {
    ...instance("sine"), parameters: { amplitude: -3, frequency: 0, phase: Math.PI / 2, offset: 2 },
  };
  assert.deepEqual(readDocument(JSON.stringify(model)), model);
});

test("keyboard placement clears tall cards and retains ordinary card spacing and scroll anchoring", () => {
  assert.equal(keyboardPlacementY(0, []), 35);
  assert.equal(keyboardPlacementY(0, [{ y: 35, height: 98 }]), 165);
  const demux = { y: 35, height: 385 };
  const mux = { y: keyboardPlacementY(0, [demux]), height: 385 };
  assert.equal(mux.y, demux.y + demux.height + 20);
  assert.equal(keyboardPlacementY(260, [demux, mux]), mux.y + mux.height + 20);
  assert.equal(keyboardPlacementY(1000, [demux, mux]), 1035);
});

test("routing lanes retain numerical order and reject duplicate declarations on every side", () => {
  const model = emptyDocument();
  model.definitions.mux = routingDefinition("mux", 12);
  model.definitions.demux = routingDefinition("demux", 12);
  model.definitions.mux.inputs.reverse();
  model.definitions.demux.outputs.reverse();
  const parsed = readDocument(JSON.stringify(model));
  assert.deepEqual(portNames(parsed.definitions.mux, "inputs"), Array.from({length: 12}, (_, i) => `u${i + 1}`));
  assert.deepEqual(portNames(parsed.definitions.demux, "outputs"), Array.from({length: 12}, (_, i) => `y${i + 1}`));
  for (const [kind, field, port, side] of [
    ["mux", "inputs", "u1", "input"], ["mux", "outputs", "y", "output"],
    ["demux", "inputs", "u", "input"], ["demux", "outputs", "y12", "output"],
  ]) {
    const invalid = structuredClone(model);
    invalid.definitions[kind][field].push(port);
    assert.throws(() => readDocument(JSON.stringify(invalid)), new RegExp(`repeats ${side} port ${port}`));
  }
  for (const width of [0, 0.5, 1001]) assert.throws(() => routingDefinition("mux", width), /width/);
});

test("vector compatibility keeps the prior wire, tracks removed bindings and preserves grouped clipboard routes", () => {
  const model = emptyDocument();
  const { definitions, root } = model;
  definitions.mux = routingDefinition("mux", 2);
  definitions.wide = routingDefinition("mux", 3);
  definitions.demux = routingDefinition("demux", 2);
  definitions.viewer = scopeDefinition(1);
  definitions.wrapper = {
    kind: "subsystem", inputs: ["bus", "__proto__"], outputs: [], parameters: {}, initial_state: {},
    graph: {instances: {inner: instance("demux"), scope: instance("viewer"), local: instance("mux")}, connections: []},
    bindings: {inputs: {bus: [endpoint("inner", "u"), endpoint("scope", "in1")]}, outputs: {}},
  };
  root.instances = {driver: instance("mux"), wide: instance("wide"), target: instance("wrapper")};
  const sink = endpoint("target", "bus");
  assert.equal(wire(root, endpoint("driver", "y"), sink, null, definitions), "connected");
  assert.throws(() => wire(root, endpoint("wide", "y"), sink, null, definitions), /width 3.*width 2/);
  assert.deepEqual(root.connections, [connection(endpoint("driver", "y"), sink)]);
  assert.equal(portShapes(definitions)("wrapper", "inputs", "__proto__"), null);

  const wrapper = definitions.wrapper;
  wire(wrapper.graph, endpoint("local", "y"), endpoint("inner", "u"), wrapper, definitions);
  assert.equal(portShapes(definitions)("wrapper", "inputs", "bus"), null);
  wire(wrapper.graph, endpoint("inner", "y1"), endpoint("scope", "in1"), wrapper, definitions);
  assert.deepEqual(wrapper.bindings.inputs.bus, []);
  assert.equal(wire(root, endpoint("wide", "y"), sink, null, definitions), "replaced");
  wire(wrapper.graph, endpoint("local", "y"), endpoint("scope", "in1"), wrapper, definitions);
  const selected = new Set(["inner", "local", "scope"]);
  const layout = initialLayout(wrapper.graph, definitions);
  const clipboard = copyBlocks(definitions, wrapper.graph, layout, selected);
  const insertion = preparePaste(definitions, wrapper.graph, "wrapper", clipboard, {x:0,y:0}, null);
  assert.equal(insertion.connections.length, 2);
  const grouped = group(model, wrapper.graph, wrapper, selected, "inside");
  assert.equal(grouped, "inside");
  assert.equal(definitions.inside.graph.connections.length, 2);
});

test("grouping reserves actual lane aliases without renaming endpoints in either order", () => {
  for (const scalarFirst of [false, true]) {
    for (const enclosingOnly of [false, true]) {
      const model = emptyDocument();
      const { definitions, root } = model;
      definitions.mux = routingDefinition("mux", 1);
      definitions.pack = {
        kind:"subsystem", inputs:[], outputs:["bus"], parameters:{}, initial_state:{},
        graph:{instances:{mux:instance("mux")}, connections:[]},
        bindings:{inputs:{}, outputs:{bus:endpoint("mux","y")}},
      };
      definitions.scalar = { ...starters.constant, outputs:["bus[1]"] };
      definitions.scope = scopeDefinition(2);
      root.instances = {pack:instance("pack"), scalar:instance("scalar"), scope:instance("scope")};
      const bus = endpoint("pack","bus"), scalar = endpoint("scalar","bus[1]");
      const outgoing = [connection(bus,endpoint("scope","in1")), connection(scalar,endpoint("scope","in2"))];
      if (scalarFirst) outgoing.reverse();
      const enclosing = enclosingOnly ? {bindings:{inputs:{}, outputs:Object.fromEntries(
        outgoing.map(({source},index)=>[`out${index + 1}`,source]))}} : null;
      if (!enclosingOnly) root.connections = outgoing;
      group(model,root,enclosing,new Set(["pack","scalar"]),"outer");
      const output = definitions.outer.bindings.outputs;
      const wrapper = Object.entries(output);
      const [vectorName] = wrapper.find(([,source])=>source.instance==="pack");
      const [scalarName] = wrapper.find(([,source])=>source.instance==="scalar");
      assert.notEqual(`${vectorName}[1]`,scalarName);
      assert.deepEqual(output[vectorName],bus);
      assert.deepEqual(output[scalarName],scalar);
      const expected = (scalarFirst ? [scalarName,vectorName] : [vectorName,scalarName])
        .map(name=>endpoint("outer",name));
      if (enclosingOnly) {
        assert.deepEqual(enclosing.bindings.outputs,{out1:expected[0],out2:expected[1]});
      } else {
        assert.deepEqual(root.connections.map(({source})=>source),expected);
      }
    }
  }
});

test("PID starter persists its gains, filter constant, and named initial state overrides", () => {
  assert.deepEqual(starters.pid, {
    kind: "built_in", operation: "pid", inputs: ["u"], outputs: ["y"],
    parameters: { kp: 1, ki: 0, kd: 0, tau: 0.1 },
    initial_state: { integral: 0, filter: 0 },
  });
  const model = emptyDocument();
  model.definitions.pid = starters.pid;
  model.root.instances.controller = {
    ...instance("pid"), parameters: { kd: -0.5, tau: 0.5 }, initial_state: { filter: 1 },
  };
  assert.deepEqual(readDocument(JSON.stringify(model)), model);
});

test("Transfer Function forms preserve numeric exponents, leading zeros and retained state defaults", () => {
  const a = [1, 2, 0, 0, 0, 0, 0, 0, 0, 3, 0, 1];
  const b = [0, 1, 0, 0, 0, 0, 0, 0, 0, 4, 0, 2];
  const filter = transferDefinition(b, a, {x2: 2, x10: 5, x12: 7});
  assert.deepEqual(filter.inputs, ["u"]);
  assert.deepEqual(filter.outputs, ["y"]);
  assert.deepEqual(coefficientEntries(filter.parameters, "a").map(([, value]) => value), a);
  assert.deepEqual(coefficientEntries(filter.parameters, "b").map(([, value]) => value), b);
  assert.equal(filter.initial_state.x2, 2);
  assert.equal(filter.initial_state.x10, 5);
  assert.equal(filter.initial_state.x9, 0);
  assert(!Object.hasOwn(filter.initial_state, "x12"));
  assert.deepEqual(transferDefinition(b, [1, 1], filter.initial_state).initial_state, {x0: 0});
  assert.deepEqual(coefficientList("[ 0, -2, 1e-310 ]", "Numerator"), [0, -2, 1e-310]);
  for (const malformed of ["", "1,,2", "[1,]", "0x1", "1e-999", "1e999"]) {
    assert.throws(() => coefficientList(malformed, "Numerator"), /Numerator/);
  }
});

test("opening malformed Transfer Function declarations never renumbers their powers or drops states", () => {
  const model = emptyDocument();
  const filter = transferDefinition([0, 1, 4], [2, 6, 4], {x0: -2, x1: 1});
  model.definitions.filter = filter;
  assert.deepEqual(readDocument(JSON.stringify(model)).definitions.filter, filter);
  const invalidNumber = structuredClone(model);
  invalidNumber.definitions.filter.parameters.a2 = 0;
  assert.deepEqual(readDocument(JSON.stringify(invalidNumber)), invalidNumber);
  for (const [change, message] of [
    [(edit) => { delete edit.parameters.a1; }, /contiguous/],
    [(edit) => { delete edit.parameters.b1; }, /contiguous/],
    [(edit) => { edit.parameters.b01 = 1; }, /contiguous/],
    [(edit) => { delete edit.initial_state.x1; }, /continuous states/],
    [(edit) => { edit.inputs = ["u", "u"]; }, /input u and output y/],
  ]) {
    const invalid = structuredClone(model);
    change(invalid.definitions.filter);
    assert.throws(() => readDocument(JSON.stringify(invalid)), message);
  }
});

test("Unit Delay starter round-trips one input, one output, and a per-instance initial value", () => {
  assert.deepEqual(starters.unit_delay, {
    kind: "built_in", operation: "unit_delay", inputs: ["u"], outputs: ["y"],
    parameters: { initial: 0 }, initial_state: {},
  });
  const model = emptyDocument();
  model.definitions.delay = starters.unit_delay;
  model.root.instances.lag = { ...instance("delay"), parameters: { initial: -1 } };
  assert.deepEqual(readDocument(JSON.stringify(model)), model);
});

test("Transport Delay starter preserves declarations and per-instance values when reopened", () => {
  assert.deepEqual(starters.transport_delay, {
    kind: "built_in", operation: "transport_delay", inputs: ["u"], outputs: ["y"],
    parameters: { delay: 1, initial: 0 }, initial_state: {},
  });
  const model = emptyDocument();
  model.definitions.delay = starters.transport_delay;
  model.root.instances.lag = { ...instance("delay"), parameters: { delay: 0.375, initial: -1 } };
  assert.deepEqual(readDocument(JSON.stringify(model)), model);
});

test("selection rectangles are direction independent and need positive intersection area", () => {
  const a = {x: 8.5, y: 21};
  const b = {x: 60, y: 3};
  const bounds = rectangleBetween(a, b);
  assert.deepEqual(bounds, rectangleBetween(b, a));
  assert.deepEqual(bounds, {left: 8.5, right: 60, top: 3, bottom: 21});
  assert.equal(rectanglesOverlap(bounds, {left: 59, right: 80, top: 20, bottom: 24}), true);
  assert.equal(rectanglesOverlap(bounds, {left: 60, right: 80, top: 20, bottom: 24}), false);
  assert.equal(rectanglesOverlap(bounds, {left: 59, right: 80, top: 21, bottom: 24}), false);
  assert.equal(rectanglesOverlap(rectangleBetween(a, a), bounds), false);
});

test("clipboard snapshots overrides and ordered internal wires with exact instance and port names", () => {
  const source = "__proto__";
  const first = "receive / A";
  const second = "receive  A";
  const occupied = `${source} copy`;
  const definitions = {
    source: { ...starters.constant, outputs: ["signal / out"] },
    target: { ...starters.integrator, inputs: ["signal  in"] },
  };
  const graph = {
    instances: {
      [source]: { ...instance("source"), parameters: { value: 2 } },
      [first]: { ...instance("target"), initial_state: { x: 3 } },
      [second]: instance("target"),
      [occupied]: instance("source"), external: instance("target"),
    },
    connections: [second, "external", first].map((id) =>
      connection(endpoint(source, "signal / out"), endpoint(id, "signal  in"))),
  };
  const layout = new Map([[source, { x: 32.25, y: 46.5 }], [first, { x: 217.75, y: 21 }],
    [second, { x: 204, y: 101.25 }]]);
  const clip = copyBlocks(definitions, graph, layout, new Set([source, first, second]));
  graph.instances[source].parameters.value = 5;
  graph.instances[first].initial_state.x = 6;
  graph.connections[0].source.port = "changed";
  layout.get(source).x = 0;
  definitions.source.parameters = { value: 9 };

  const paste = () => preparePaste(definitions, graph, null, clip, { x: 80, y: 60 }, { right: 500, bottom: 700 });
  const insertion = paste();
  const copies = Object.fromEntries(insertion.blocks.map((block) => [block.id, block]));
  assert.deepEqual(copies[`${occupied}_2`].position, { x: 110, y: 753.5 });
  assert.deepEqual(copies[`${first} copy`].position, { x: 295.5, y: 728 });
  assert.deepEqual(copies[`${second} copy`].position, { x: 281.75, y: 808.25 });
  assert.deepEqual(insertion.connections, [second, first].map((id) =>
    connection(endpoint(`${occupied}_2`, "signal / out"), endpoint(`${id} copy`, "signal  in"))));
  assert.equal(copies[`${occupied}_2`].instance.parameters.value, 2);
  assert.equal(copies[`${first} copy`].instance.initial_state.x, 3);
  assert.equal(copies[`${first} copy`].instance.definition, "target");
  copies[`${occupied}_2`].instance.parameters.value = 12;
  assert.equal(paste().blocks[0].instance.parameters.value, 2);
  assert.equal(graph.instances[source].parameters.value, 5);
});

test("paste preserves the full layout at the origin limit or reports that it cannot fit", () => {
  const document = emptyDocument();
  document.definitions.source = starters.constant;
  document.root.instances = { a: instance("source"), b: instance("source") };
  const clip = copyBlocks(document.definitions, document.root,
    new Map([["a", { x: 0, y: 0 }], ["b", { x: 15.5, y: maxLayoutCoordinate }]]), new Set(["a", "b"]));
  const place = (occupied) => preparePaste(document.definitions, emptyGraph(), null, clip,
    { x: 700, y: 600 }, occupied).blocks.map(({ position }) => position);
  assert.deepEqual(place(null), [{ x: 30, y: 0 }, { x: 45.5, y: maxLayoutCoordinate }]);
  assert.deepEqual(place({ right: 500, bottom: 300 }),
    [{ x: 530, y: 0 }, { x: 545.5, y: maxLayoutCoordinate }]);
  assert.throws(() => place({ right: maxLayoutCoordinate - 1, bottom: 300 }), /no room/);
});

test("paste preflights live definitions, required copied ports and indirect recursion", () => {
  const source = { ...starters.constant, parameters: { value: 1 } };
  const target = { ...starters.integrator, initial_state: { x: 0 } };
  const emptySubsystem = (instances) => ({
    kind: "subsystem", inputs: [], outputs: [], parameters: {}, initial_state: {},
    graph: { instances, connections: [] }, bindings: { inputs: {}, outputs: {} },
  });
  const definitions = {
    source, target, outer: emptySubsystem({ p: instance("middle") }),
    middle: emptySubsystem({ q: instance("inner") }), inner: emptySubsystem({}),
  };
  const graph = {
    instances: {
      a: { ...instance("source"), parameters: { value: 2 } },
      b: { ...instance("target"), initial_state: { x: 3 } },
      outer: instance("outer"),
    },
    connections: [connection(endpoint("a", "y"), endpoint("b", "u"))],
  };
  const clip = copyBlocks(definitions, graph,
    new Map(Object.keys(graph.instances).map((name) => [name, { x: 35, y: 28 }])),
    new Set(Object.keys(graph.instances)));
  const destination = emptyGraph();
  const paste = (enclosing = null) =>
    preparePaste(definitions, destination, enclosing, clip, { x: 0, y: 0 }, null);
  assert.throws(() => paste("outer"), /outer would make subsystem outer recursive/);
  assert.throws(() => paste("inner"), /outer would make subsystem inner recursive/);
  delete definitions.target;
  assert.throws(() => paste(), /Cannot paste b.*target is missing/);
  definitions.target = { ...target, kind: "equation" };
  assert.throws(() => paste(), /Cannot paste b.*target has changed type/);
  definitions.target = { ...target, operation: "constant" };
  assert.throws(() => paste(), /Cannot paste b.*target has changed type/);
  definitions.target = { ...target, initial_state: {} };
  assert.throws(() => paste(), /Cannot paste b.*longer declares state x/);
  definitions.target = { ...target, inputs: [] };
  assert.throws(() => paste(), /Cannot paste b.*longer has input u/);
  definitions.target = target;
  definitions.source = { ...source, parameters: {} };
  assert.throws(() => paste(), /Cannot paste a.*longer declares parameter value/);
  definitions.source = { ...source, outputs: [] };
  assert.throws(() => paste(), /Cannot paste a.*longer has output y/);
  definitions.source = source;
  assert.deepEqual(destination, emptyGraph());
  assert.equal(paste().blocks.length, 3);
});

test("draft history restores independent layouts with their root and nested graph keys", () => {
  const model = emptyDocument();
  model.definitions.source = starters.constant;
  model.definitions["shared / PI"] = {
    kind: "subsystem", inputs: [], outputs: [], parameters: {}, initial_state: {},
    graph: {instances: {["__proto__"]: instance("source")}, connections: []},
    bindings: {inputs: {}, outputs: {}},
  };
  model.root.instances = {left: instance("shared / PI"), right: instance("shared / PI")};
  const inner = model.definitions["shared / PI"].graph;
  const rootLayout = new Map([["left", {x: 28.5, y: 31}]]);
  const innerLayout = new Map([["__proto__", {x: 58, y: 88}]]);
  const layouts = new WeakMap([[model.root, rootLayout], [inner, innerLayout]]);
  const saved = captureDraft(model, layouts);
  rootLayout.get("left").x = 99;
  innerLayout.delete("__proto__");
  delete model.root.instances.right;
  const restored = restoreDraft(saved);
  assert.deepEqual(restored.draft.root.instances.right, instance("shared / PI"));
  assert.equal(restored.layouts.has(model.root), false);
  assert.equal(restored.layouts.has(inner), false);
  assert.deepEqual(restored.layouts.get(restored.draft.root).get("left"), {x: 28.5, y: 31});
  assert.deepEqual(restored.layouts.get(restored.draft.definitions["shared / PI"].graph).get("__proto__"),
    {x: 58, y: 88});
});

test("draft history keeps the latest 50 adjacent states and clears redo after a new edit", () => {
  const history = new DraftHistory();
  for (let count = 0; count < 55; count += 1) {
    history.record({state: count, path: ["shared"], label: "move block", modelChanged: false});
  }
  let current = 55;
  let steps = 0;
  while (history.canUndo) {
    const entry = history.step("undo", current);
    assert.equal(entry.state, current - 1);
    assert.deepEqual(entry.path, ["shared"]);
    assert.equal(entry.modelChanged, false);
    current = entry.state;
    steps += 1;
  }
  assert.equal(steps, 50);
  assert.equal(current, 5);
  assert.equal(history.step("redo", current).state, 6);
  assert.equal(history.canRedo, true);
  history.record({state: 6, label: "place block", path: [], modelChanged: true});
  assert.equal(history.canRedo, false);
  assert.equal(history.step("undo", 56).modelChanged, true);
  history.clear();
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, false);
});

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
