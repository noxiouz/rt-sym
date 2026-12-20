import { findOutputs as findPlanOutputs, findParameterOwners as findPlanOwners } from "../src/bin/server/editor/navigation.js";
import assert from "node:assert/strict";
import { alarmDraftSource, experimentAttachmentSignature, experimentPlan, experimentOwnerSignature,
  preparePumpingStationExperiment, prepareThreeReservoirExperiment } from "../src/bin/server/editor/experiment.js";
import { readScenario, scenarioBindings, scenarioCases, scenarioChecks, scenarioDocument, scenarioJson, scenarioReport,
  scenarioSettings, solverSettings } from "../src/bin/server/editor/scenario-model.js";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  applyDefinitionImport, branchInsertionContext, bypassUnavailable, canBindEquipment, canFreezeDefinition, checkSampledSignalEdit, coefficientEntries, commitInputEdit, commitSubsystemParameters, commitSubsystemPorts, copyBlocks, documentLibrarySection,
  comparisonReading, comparisonSymbol,
  definitionUses, draftDisabledMembership, draftParameterReading, effectiveParameters, emptyDocument, emptyGraph, endpoint,
  equipmentBinding, equipmentReading, equipmentSymbol, equipmentSymbols, equipmentTag, equipmentTagValue, group, identifierLabel, supportsEquipmentState,
  indexObservation, inputDriver, observationKey,
  keyboardPlacementPoint, keyboardPlacementY, librarySectionName, matchLibrary, maxLayoutCoordinate, modelWithFeatures, numericText, parameterOwner, portEdge, portNames, portShapes, prepareBranchInsertion, prepareInputEdit, preparePaste,
  prepareDefinitionImport, prepareSubsystemParameters, prepareSubsystemPorts, readDocument as parseDocument, readImportSource, readLibrarySections, sameSubsystemPortUses,
  rectangleBetween, rectanglesOverlap,
  parseTankScale, removeParameterTargets, restoreLayouts, sampledSignalData, sampledSignalDefinition, sampledSignalRows, saveLayout, setAppearance, setEquipmentBinding, setEntry, setParameterReference, setPortEdge, subsystemParameterRows, subsystemPortRows, tankScale, transferDefinition, updatePlacedPortSides, variableReference, wire,
} from "../src/bin/server/editor/model.js";
import { compactCaption, matchingStarter, materializeStarter, starterSummary } from "../src/bin/server/editor/library.js";
import catalog from "../python/rt_sym/block_library.json" with { type: "json" };
import { captureDraft, DraftHistory, restoreDraft } from "../src/bin/server/editor/history.js";
import { arrangeGraph, insertionFits, suggestInsertion } from "../src/bin/server/editor/layout.js";
import { coefficientList } from "../src/bin/server/editor/transfer.js";
import { parseSampledSignal } from "../src/bin/server/editor/sampled-signal.js";
import { arrowPoints, routeNets, wireSegments } from "../src/bin/server/editor/wiring.js";
import { boundsCenter, centeredScroll, diagramPoint, fitChange, fitMargin, fitRoutingWidth, fitZoom, focusPadding,
  panScroll, planPlacement, stepZoom } from "../src/bin/server/editor/viewport.js";
import { commitSubsystemFork, diagramDiagnosticTargets, findTargets, occurrenceLabel, prepareSubsystemFork, resolveTarget,
  revalidateView, sharedOccurrences, subsystemForkTarget } from "../src/bin/server/editor/navigation.js";
import { advanceSignal, localSignalTrace, signalKey, signalTrace } from "../src/bin/server/editor/signal-path.js";
import { createFrameProjection, createPlayback, frameKey } from "../src/bin/server/playback/cursor.js";
import { simulationSpeedLabel, simulationSpeedTarget } from "../src/bin/server/playback/transport.js";
import { speedChoice, speedPreview } from "../src/bin/server/editor/simulation-speed.js";
import { interruptedNotice } from "../src/bin/server/editor/run-until.js";
import { runReadout } from "../src/bin/server/editor/run-strip.js";
import { equipmentReadings, validateMimic, validateMimicBinding, validateMimicSymbol } from "../src/bin/server/mimic/model.js";
import { mimicItemGeometry } from "../src/bin/server/mimic/editor.js";
import { findMimicSources, groupedMimic, mimicSource, pruneMimicSources, renamedMimic } from "../src/bin/server/mimic/bindings.js";
import { flowPulse, processVisual, showTankLevel } from "../src/bin/server/mimic/equipment.js";
import { evaluateMimicBinding, presentedMimicItem } from "../src/bin/server/mimic/presentation.js";
import { createMimicReadback } from "../src/bin/server/mimic/readings.js";
import { pumpPhase, travelPosition, travelTrack } from "../src/bin/server/mimic/motion.js";
import { evaluatePumpDiagnostics, findRecordedTransition, planPumpDiagnostics } from "../src/bin/server/mimic/pump-diagnostics.js";

test("Mimic pump checks retain exact selectors and detached rows through topology edits", () => {
  const document = emptyDocument();
  document.definitions.relay = starters.constant;
  document.root.instances["Relay / β"] = instance("relay");
  const source = { kind: "output", path: ["Relay / β"], port: "y" };
  const check = { label: "Permit", block_text: "Interlock", pass_value: 1, source,
    when: { value: 0, source }, context: { label: "Depth", source, unit: "m" } };
  const diagnostics = { command: source, checks: [check] };
  const pump = { kind: "pump", id: "pump", name: "Pump", x: 0, y: 0, width: 180, height: 100, threshold: "0.5", diagnostics };
  const scene = { version: 1, artboard: { width: 320, height: 240, background: "#ffffff" }, items: [pump] };
  document.mimic = validateMimic(scene);
  assert.deepEqual(document.mimic, scene);
  const moved = groupedMimic(document, document.root, new Set(["Relay / β"]), "Bay");
  const movedCheck = moved.items[0].diagnostics.checks[0];
  for (const value of [moved.items[0].diagnostics.command, movedCheck.source, movedCheck.when.source, movedCheck.context.source]) {
    assert.deepEqual(value.path, ["Bay", "Relay / β"]);
  }
  document.mimic = renamedMimic(document, "relay", new Map([["y", "local output"]]));
  const undo = captureDraft(document, restoreLayouts(document));
  assert.equal(document.mimic.items[0].diagnostics.checks[0].context.source.port, "local output");
  pruneMimicSources(document);
  assert.deepEqual(document.mimic.items[0].diagnostics, { checks: [
    { label: "Permit", block_text: "Interlock", pass_value: 1, when: { value: 0 }, context: { label: "Depth", unit: "m" } },
  ] });
  assert.equal(restoreDraft(undo).draft.mimic.items[0].diagnostics.command.port, "local output");
  const badRow = values => ({ ...diagnostics, checks: [{ ...check, ...values }] });
  for (const invalid of [null, { checks: [] }, { checks: Array(6).fill(check) }, { ...diagnostics, inferred: true },
    badRow({ pass_value: true }), badRow({ pass_value: "1" }), badRow({ when: { value: 2 } }),
    badRow({ source: { kind: "state", path: ["Relay / β"], member: "x" } }),
    badRow({ context: { label: "🌊".repeat(25) } }), badRow({ block_text: "\u0085" })]) {
    assert.throws(() => validateMimic({ ...scene, items: [{ ...pump, diagnostics: invalid }] }));
  }
  assert.throws(() => validateMimic({ ...scene, items: [{ ...pump, kind: "label", text: "Pump", color: "#ffffff" }] }));
});

test("Pump diagnostics distinguish measured threshold, exact Boolean checks and disabled boundaries", () => {
  const runningSource = { kind: "output", path: ["Bank", "Pump"], port: "running" };
  const plan = planPumpDiagnostics(emptyDocument(), {
    source: runningSource, threshold: "0.5",
    diagnostics: { checks: [
      { label: "Permit", pass_value: 1 },
      { label: "High", block_text: "Receiver high interlock", pass_value: 0, context: { label: "Depth", unit: "m" } },
      { label: "Delay", pass_value: 1, when: { value: 1 } },
    ] },
  });
  const current = value => ({ status: "current", value });
  const reading = new Map(Object.entries({
    primary: current(.5), command: current(0), "check-0": current(.75), "check-1": current(1),
    "check-2": current(0), "when-2": current(0), "context-1": current(1.6303464002),
  }));
  const evaluate = (disabled = [], confirmed = true, next = plan) =>
    evaluatePumpDiagnostics(next, reading, disabled, confirmed);
  assert.equal(evaluate().summary, "Pump running");
  reading.set("command", current(1));
  assert.equal(evaluate([], true, { ...plan, runningThreshold: 2 }).summary, "Command on, pump stopped");
  reading.set("command", current(0));
  reading.set("primary", current(0));
  let result = evaluate();
  assert.equal(result.summary, "Reported block · Receiver high interlock");
  assert.equal(result.context, "Depth 1.63035 m");
  assert.deepEqual(result.checks.map(check => check.state), ["Unavailable", "Block", "Not applicable"]);
  reading.set("check-0", current(1));
  assert.equal(evaluate().summary, "Receiver high interlock");
  reading.set("check-1", current(0));
  assert.equal(evaluate().summary, "Pump stopped · No active block");
  assert.equal(evaluate([{ path: ["Bank"], mode: "zero" }]).context, "Bank · zero");
  assert.equal(evaluate([{ path: ["Bank", "Pump"], mode: "bypass" }]).context, "Bank / Pump · bypass · Effective output 0");
  result = evaluate([], false);
  assert.equal(result.summary, "Waiting for confirmed readings");
  assert(result.checks.every(check => check.state === "Unavailable"));
});

const relaySource = { kind: "output", path: ["Control / 1", "Relay"], port: "y" };
const relayOperation = "hysteresis_relay";
const relayEvent = (sequence, index, basis = "accepted", mode = "on") => ({
  sequence, index, time: index / 64, basis, kind: "control_transition", operation: relayOperation, current: { mode },
  targets: [{ instance: relaySource.path, member: relaySource.port }],
});

test("Recorded pump evidence is bounded to the observed condition, captured head and exact source", async () => {
  const target = { source: relaySource, operation: relayOperation };
  const position = { generation: 3, index: 257, historical: true };
  const first = relayEvent(3, 225);
  const scan = async (events, { actual = 1, basis = position, pageSize = 128, append = [], ...options } = {}) => {
    const offsets = [];
    const oldest = events[0]?.sequence ?? 0;
    const read = async query => {
      assert.equal(query.get("limit"), "128");
      const request = Number(query.get("sequence"));
      const start = Math.max(oldest, request);
      const records = (offsets.length ? [...events, ...append] : events).slice(start - oldest, start - oldest + pageSize);
      offsets.push(request);
      return { reset: false, generation: 3, oldest_sequence: oldest, next_sequence: start + records.length,
        head_sequence: oldest + events.length + (offsets.length > 1 ? append.length : 0), records, ...options };
    };
    return [await findRecordedTransition(read, basis, target, actual), offsets];
  };
  const unrelated = { ...relayEvent(4, 245), targets: [{ instance: ["Control", "1 / Relay"], member: "y" }] };
  const sameIndex = relayEvent(5, 257, "live", "off");
  const omitted = { ...sameIndex, omitted_details: true, targets: [] };
  assert.deepEqual(await scan([first, unrelated, sameIndex], { pageSize: 1 }), [first, [0, 4, 5]]);
  assert.equal((await scan([first, unrelated, sameIndex], { basis: { ...position, historical: false } }))[0], null);
  assert.equal((await scan([first, unrelated, { ...sameIndex, index: 256, current: { mode: "on" } }]))[0], null);
  assert.equal((await scan([first, unrelated, omitted]))[0], first);
  assert.equal((await scan([first, unrelated, { ...omitted, index: 256 }]))[0], null);
  assert.equal((await scan([first, { ...omitted, sequence: 4, index: 240 }, relayEvent(5, 256)]))[0].index, 256);
  assert.equal((await scan([first, relayEvent(4, 296, "accepted", "off"), relayEvent(5, 399)]))[0], first);
  assert.equal((await scan([first, relayEvent(4, 260)], { actual: 0 }))[0], null);
  assert.equal((await scan([first, unrelated], { reset: true }))[0], null);
  assert.deepEqual(await scan([first, unrelated, relayEvent(5, 400), relayEvent(6, 401), relayEvent(7, 402)], { pageSize: 1 }),
    [null, [0, 4, 5, 6]]);
  assert.deepEqual(await scan([first, unrelated], { pageSize: 1, append: [relayEvent(5, 250, "live", "off")] }),
    [first, [0, 4]]);
});

test("Selected pump diagnostics share exact frame projections and abort obsolete journal reads", async () => {
  const document = emptyDocument();
  document.definitions.relay = materializeStarter(catalog, relayOperation);
  const source = { ...relaySource, path: ["Relay"] };
  const selector = { instance: source.path, member: "y" };
  document.root.instances.Relay = instance("relay");
  const pump = { id: "pump", kind: "pump", threshold: "2", source,
    diagnostics: { command: source, checks: [{ label: "High", source, pass_value: 0,
      when: { source, value: 1 }, context: { source, label: "Level" } }] } };
  const scene = { items: [pump] };
  const session = {};
  const frame = { generation: 3, index: 257, time: 4 };
  const snapshot = { generation: 3, time: 4, sample_count: 258, signals: [{ ...selector, value: 1 }], state: [] };
  const context = { scene, document, session, snapshot, visible: true, view: { mode: "live", session } };
  const frames = [];
  const received = [];
  const seeks = [];
  let result, release;
  const readback = createMimicReadback({
    read: (_, body) => {
      frames.push(body);
      return Promise.resolve({ ...frame, signals: snapshot.signals, states: [] });
    },
    readJournal: (_, query, signal) => {
      received.push(signal);
      return new Promise(resolve => { release = resolve; });
    },
    seek: (...args) => seeks.push(args),
    publish: () => {},
    publishCard: (_, __, diagnostics) => { result = diagnostics; },
  });
  readback.update(context);
  readback.select({ item: "pump", reading: "primary" });
  assert.equal(result.summary, "Command on, pump stopped");
  assert.equal(result.checks[0].state, "Block");
  assert.equal(received.length, 0);
  const transition = () => ({ reset: false, generation: 3, oldest_sequence: 0, head_sequence: 1, next_sequence: 1,
    records: [{ ...relayEvent(0, 225), targets: [selector] }] });
  let pending = readback.seekTransition(0);
  readback.select(null);
  assert(received[0].aborted);
  release(transition());
  await pending;
  assert.deepEqual(seeks, []);
  readback.update({ ...context, view: { mode: "playback", frame, session } });
  assert.deepEqual(frames, [{ generation: 3, index: 257, signals: [selector], states: [] }]);
  readback.select({ item: "pump", reading: "primary" });
  assert.equal(result.confirmed, false);
  await new Promise(setImmediate);
  assert.equal(result.checks[0].actual, 1);
  assert.equal(frames.length, 1);
  pending = readback.seekTransition(0);
  readback.update({ ...context, view: { mode: "playback", frame, session, pending: { index: 257 } } });
  assert(received[1].aborted);
  release(transition());
  await pending;
  assert.deepEqual(seeks, []);
  readback.update({ ...context, snapshot: { ...snapshot, disabled_paths: [{ path: source.path, mode: "zero" }] } });
  assert.equal(result.summary, "Running source disabled");
  assert.equal(result.checks[0].state, "Unavailable");
});

test("Mimic motion is a deterministic bounded pose for clock, signed shaft and valve readings", () => {
  const running = { mode: "running" };
  assert.deepEqual([0, .25, .5, 1, 2, 4, Number.MAX_VALUE].map(time => pumpPhase(running, time)),
    [0, .1875, .375, .75, .5, 0, 0]);
  assert.equal(pumpPhase(running, null, 6), null);
  const shaft = { mode: "shaft_turns", rated_rpm: "1440" };
  assert.deepEqual([6, 18, 18, 15, -17, -32].map(turns => pumpPhase(shaft, 9, turns)),
    [.1875, .5625, .5625, .46875, .46875, 0]);
  for (const rated_rpm of ["0.01", "1000000"]) {
    for (const turns of [-Number.MAX_VALUE, Number.MAX_VALUE, -Number.MIN_VALUE]) {
      const phase = pumpPhase({ ...shaft, rated_rpm }, 0, turns);
      assert(phase >= 0 && phase < 1);
    }
  }
  assert.equal(pumpPhase(shaft, 5, Infinity), null);
  assert.equal(pumpPhase({ ...shaft, rated_rpm: "0" }, 5, 6), null);

  const travel = { minimum: "-1e308", maximum: "1e308", track: { x: 30, closed_y: 20, open_y: 60 } };
  assert.deepEqual(travelPosition(travel, { status: "current", value: 0 }),
    { fraction: .5, value: 0, cue: "Partly open", status: "current" });
  assert.deepEqual(travelPosition(travel, { status: "current", value: -1.1e308 }),
    { fraction: 0, value: -1.1e308, cue: "Below scale", status: "current" });
  assert.equal(travelPosition(travel, { status: "stale", value: 0 }).fraction, null);
  const box = { x: -20, y: -10, width: 100, height: 50 };
  assert.deepEqual(travelTrack(box, travel.track, .5), { x: 10, closed: 0, open: 20, y: 10, size: 50 });
});

test("Mimic accepts only typed motion and carries or detaches exact sources", () => {
  const document = emptyDocument();
  document.definitions.level = starters.constant;
  document.root.instances["Measured / α"] = instance("level");
  const source = { kind: "output", path: ["Measured / α"], port: "y" };
  const pump = { id: "pump", kind: "pump", name: "Pump", x: 2, y: 3, width: 100, height: 110,
    threshold: "0.5", rotation: { mode: "shaft_turns", rated_rpm: "1.440e3", source } };
  const valve = { id: "valve", kind: "symbol", symbol_id: "valve", name: "Valve", x: 160, y: 3,
    width: 100, height: 110, tint: "#16343F", travel: { minimum: "0", maximum: "1",
      track: { x: 5, closed_y: 20, open_y: 95 }, source } };
  const scene = { version: 1, artboard: { width: 320, height: 240, background: "#FFFFFF" }, items: [pump, valve],
    symbols: [{ id: "valve", name: "Valved stem", view_box: ["-20", "-10", "100", "50"], shapes: [{ kind: "line",
      x1: "0", x2: "1", y1: "0", y2: "1", fill: "none", stroke: "currentColor", stroke_width: "1", fill_rule: "nonzero" }] }] };
  document.mimic = validateMimic(scene);
  assert.deepEqual(document.mimic, scene);
  const moved = groupedMimic(document, document.root, new Set(["Measured / α"]), "Wrapper");
  assert.deepEqual(moved.items.map(item => (item.rotation ?? item.travel).source.path),
    [["Wrapper", "Measured / α"], ["Wrapper", "Measured / α"]]);
  document.mimic = renamedMimic(document, "level", new Map([["y", "open port"]]));
  assert.equal(document.mimic.items[1].travel.source.port, "open port");
  const history = captureDraft(document, restoreLayouts(document));
  pruneMimicSources(document);
  assert.deepEqual(document.mimic.items[0].rotation, { mode: "shaft_turns", rated_rpm: "1.440e3" });
  assert.deepEqual(document.mimic.items[1].travel, { minimum: "0", maximum: "1", track: valve.travel.track });
  assert.equal(restoreDraft(history).draft.mimic.items[0].rotation.source.port, "open port");
  for (const rotation of [{ mode: "Static" }, { mode: "running", source },
    { ...pump.rotation, rated_rpm: "0.0099" }, { ...pump.rotation, rated_rpm: "1000001" },
    { ...pump.rotation, rated_rpm: 1440 }, { ...pump.rotation, rated_rpm: "1e309" }]) {
    assert.throws(() => validateMimic({ ...scene, items: [{ ...pump, rotation }] }));
  }
  for (const travel of [{ ...valve.travel, minimum: "2" }, { ...valve.travel, source: null },
    ...[{ x: "5" }, { x: 4 }, { x: 96 }, { open_y: 20 }, { transform: "rotate(45)" }]
      .map(edit => ({ ...valve.travel, track: { ...valve.travel.track, ...edit } }))]) {
    assert.throws(() => validateMimic({ ...scene, items: [{ ...valve, travel }] }));
  }
});

test("Mimic motion shares qualified Playback sources with artwork and cards", async () => {
  const model = emptyDocument();
  model.definitions.motor = starters.constant;
  model.root.instances.Motor = instance("motor");
  const source = { kind: "output", path: ["Motor"], port: "y" };
  const selector = { instance: ["Motor"], member: "y" };
  const frame = { generation: 0, index: 0, time: 0 };
  const session = {};
  const scene = { items: [{ id: "motor", kind: "pump", source,
    rotation: { mode: "shaft_turns", rated_rpm: "1440", source }, details: [{ label: "Turns", source }] },
    { id: "other", kind: "symbol", travel: { minimum: "0", maximum: "1", source } }] };
  const requests = [];
  let motions, readings;
  const readback = createMimicReadback({
    read(_, body) {
      requests.push(body);
      return Promise.resolve({ ...frame, signals: [{ ...selector, value: .5 }], states: [] });
    },
    publish(_, __, ___, ____, motion) { motions = motion; },
    publishCard(values) { readings = values; },
  });
  const snapshot = { generation: 0, time: 0, signals: [], state: [], disabled_paths: [] };
  const context = { scene, document: model, snapshot, session, visible: true, view: { mode: "playback", frame, session } };
  readback.update(context);
  readback.select({ item: "motor", reading: "detail-0" });
  await new Promise(setImmediate);
  assert.deepEqual(requests, [{ generation: 0, index: 0, signals: [selector], states: [] }]);
  for (const value of [motions.get("motor"), motions.get("other"), readings.get("detail-0")]) {
    assert.deepEqual(value, { status: "current", value: .5 });
  }
  readback.update({ ...context, view: { ...context.view, pending: { time: 2, automatic: false } } });
  assert.deepEqual(motions.get("motor"), { status: "loading" });
  readback.update({ ...context, visible: false });
  assert.equal(motions, undefined);
  assert.equal(requests.length, 1);
});
import { createEquipmentHistory, equipmentHistoryPage, lastMeasuredStop } from "../src/bin/server/mimic/equipment-history.js";

test("Measured pump stops use the last consecutive threshold fall on the exact running lane", () => {
  const running = { instance: ["Line / 1", "Pump"], member: "y[2]" };
  const trend = { ...running, member: "y[1]" };
  const body = { generation: 2, index: 188, limit: 512, signals: [trend, running] };
  const samples = Array.from({ length: body.limit }, (_, i) => ({
    index: body.index + i, time: 4 + i ** 2 / 4096,
    signals: [
      { ...running, instance: ["Line", "1 / Pump"], value: 1 },
      { ...running, value: 0 }, { ...trend, value: i === 510 ? 1 : 0 },
    ],
  }));
  const page = { reset: false, generation: 2, next_index: 700, samples };
  const scan = () => lastMeasuredStop(equipmentHistoryPage(page, body, running), .75);
  assert.deepEqual(scan(), { status: "none", first: 188, last: 699 });
  samples[0].signals[1].value = .75;
  assert.deepEqual(scan(), { status: "found", index: 189, time: samples[1].time });
  samples[420].signals[1].value = .75;
  samples[421].signals[1].value = .75;
  samples[422].signals[1].value = .749;
  samples[420].signals.pop(); // A gap in the chart does not hide a measured stop.
  samples[15].signals.splice(1, 1);
  assert.deepEqual(scan(), { status: "found", index: 610, time: samples[422].time });
  samples[499].signals.splice(1, 1);
  assert.equal(scan(), null);
  samples[500].index += 1;
  assert.throws(scan, /inconsistent history positions/);
});

test("A station pump seeks separately to the measured stop and the blocked relay, regardless of trend", async t => {
  const document = stationScenario().model;
  const scene = document.mimic;
  const item = scene.items.find(item => item.id === "standby-pump");
  item.details.push({ label: "Depth", source: { kind: "state", path: ["Receiving reservoir", "Tank"], member: "h" } });
  const running = { instance: ["Standby pump"], member: "running" };
  const flow = { ...running, member: "q" };
  const relay = { instance: ["Station control", "Receiver high relay"], member: "y" };
  const session = {};
  const snapshot = { generation: 3, time: 4, sample_count: 258, state: [], signals: [
    { ...running, value: 0 }, { ...relay, value: 1 }, { instance: ["Station control"], member: "standby_run", value: 0 },
    { instance: ["Station control"], member: "enabled", value: 1 },
  ] };
  const context = { session, scene, document, snapshot, visible: true, view: { mode: "live", session } };
  const trip = 3.5001005036756396;
  const requests = [], seeks = [];
  let result, chart, clock = 0, journals = 0, paints = 0;
  t.mock.method(performance, "now", () => clock);
  const readback = createMimicReadback({
    publish() { paints += 1; },
    publishCard: (_, __, diagnostics) => { result = diagnostics; },
    publishHistory: rows => { chart = rows; },
    seek: (...args) => seeks.push(args),
    read: (_, body) => ({ ...body, time: 1, signals: [{ ...running, value: 1 }], states: [] }),
    readHistory(_, body) {
      requests.push(body);
      return { generation: 3, reset: false, next_index: body.limit, samples: Array.from({ length: body.limit }, (_, i) => ({
        index: i, time: i < 225 ? i / 64 : i === 257 ? 4 : trip + (i - 225) / 64,
        signals: body.signals.map(signal => ({ ...signal, value: signal.member === "q" ? 2 : Number(i >= 64 && i < 160) })),
      })) };
    },
    readJournal() {
      journals += 1;
      return { generation: 3, reset: false, oldest_sequence: 0, next_sequence: 1, head_sequence: 1,
        records: [{ ...relayEvent(0, 225), time: trip, targets: [relay] }] };
    },
  });
  const stop = { status: "found", index: 160, time: 2.5 };
  readback.update(context);
  for (const [reading, signals] of [["detail-0", [flow, running]], ["primary", [running]], ["detail-1", [running]]]) {
    clock += 250;
    readback.select({ item: item.id, reading });
    const beforeHistory = paints;
    await new Promise(setImmediate);
    assert.equal(paints, beforeHistory);
    assert.deepEqual(requests.at(-1), { generation: 3, index: 0, limit: 258, signals });
    assert.equal(result.summary, "Receiver high interlock");
    assert.deepEqual(result.stop, stop);
    assert.equal(chart?.at(-1).value, reading === "detail-0" ? 2 : reading === "primary" ? 0 : undefined);
  }
  assert.equal(requests.length, 3);
  readback.seekStop();
  assert.equal(journals, 0);
  await readback.seekTransition(1);
  assert.deepEqual(seeks, [[session, 3, 160], [session, 3, 225]]);
  clock += 250;
  readback.update({ ...context, snapshot: { ...snapshot, sample_count: 259 } });
  assert.equal(result.stop.status, "pending");
  readback.seekStop();
  readback.update({ ...context, stale: true });
  assert.equal(result.stop, null);
  readback.seekStop();
  clock += 250;
  const view = { mode: "playback", session, frame: { generation: 3, time: 1, index: 64 } };
  readback.update({ ...context, view: { ...view, pending: { index: 64 } } });
  readback.seekStop();
  readback.update({ ...context, view });
  await new Promise(setImmediate);
  assert.equal(requests.at(-1).limit, 65);
  assert.deepEqual(result.stop, { status: "none", first: 0, last: 64 });
  readback.update({ ...context, snapshot: null });
  readback.seekStop();
  assert.equal(result.stop, null);
  assert.equal(seeks.length, 2);
});

test("Pump cards discard delayed histories across cards and runs, and never append a paused edit", async t => {
  const document = emptyDocument();
  document.definitions.motor = { kind: "equation", inputs: [], outputs: ["y"], initial_state: { x: 0 },
    parameters: {}, source: "x' = 0\ny = x" };
  document.root.instances.motor = instance("motor");
  const source = { kind: "output", path: ["motor"], port: "y" };
  const selector = { instance: source.path, member: "y" };
  const state = { kind: "state", path: source.path, member: "x" };
  const pump = { id: "a", kind: "pump", source, threshold: "0.5",
    diagnostics: { checks: [{ label: "Permit", source, pass_value: 1 }] } };
  const scene = { items: [pump, { ...pump, id: "b" }, { ...pump, id: "state", source: state },
    { ...pump, id: "missing", source: { ...source, port: "missing" } }, { ...pump, id: "unbound", source: undefined }] };
  const snapshot = { generation: 0, time: 4, sample_count: 2, signals: [{ ...selector, value: 1 }], state: [] };
  const context = { session: {}, scene, document, snapshot, visible: true, view: { mode: "live" } };
  let result, clock = 0;
  const starts = [], seeks = [];
  t.mock.method(performance, "now", () => clock);
  const readback = createMimicReadback({
    publish() {},
    publishCard: (_, __, diagnostics) => { result = diagnostics; },
    seek: (...args) => seeks.push(args),
    readHistory: (session, body, signal) => new Promise(resolve => {
      starts.push({ session, body, signal, complete: values => resolve({
        generation: body.generation, reset: false, next_index: values.length,
        samples: values.map((value, index) => ({ index, time: 4 + index + 1 - values.length,
          signals: [{ ...selector, value }] })),
      }) });
    }),
  });
  const turn = async () => { await new Promise(setImmediate); clock += 250; };
  readback.update(context);
  readback.select({ item: "a", reading: "primary" });
  await turn();
  readback.select({ item: "b", reading: "primary" });
  assert(starts[0].signal.aborted);
  starts[0].complete([1, 0]);
  await turn();
  assert.equal(result.stop.status, "pending");
  readback.seekStop();
  starts[1].complete([1, 1]);
  await turn();
  readback.update({ ...context, snapshot: { ...snapshot, signals: [{ ...selector, value: 0 }] } });
  assert.equal(result.running, 0);
  assert.deepEqual(result.stop, { status: "none", first: 0, last: 1 });
  assert.equal(starts.length, 2);
  readback.update({ ...context, snapshot: { ...snapshot, generation: 1 } });
  await turn();
  const branch = { ...context, session: {}, snapshot: { ...snapshot, generation: 1, sample_count: 1 } };
  readback.update(branch);
  assert(starts[2].signal.aborted);
  starts[2].complete([1, 0]);
  await turn();
  readback.seekStop();
  assert.equal(starts[3].session, branch.session);
  starts[3].complete([0]);
  await turn();
  assert.deepEqual(result.stop, { status: "none", first: 0, last: 0 });
  readback.update({ ...branch, snapshot: { ...branch.snapshot, disabled_paths: [{ path: source.path, mode: "zero" }] } });
  await turn();
  starts[4].complete([0]); // An effective boundary output may still supply a trend.
  await turn();
  assert.equal(result.stop, null);
  readback.update(branch);
  for (const item of ["state", "missing", "unbound"]) {
    readback.select({ item, reading: "primary" });
    await turn();
    assert.equal(result.stop, null);
    readback.seekStop();
  }
  assert.equal(starts.length, 5);
  assert.deepEqual(seeks, []);
});

test("Mimic equipment cards carry supplemental selectors through grouping, rename and detach", () => {
  const document = emptyDocument();
  document.definitions.basin = { kind: "equation", inputs: [], outputs: ["depth", "depth / outer"],
    parameters: {}, initial_state: { h: 1 }, source: "h' = 0\ndepth = h\ndepth / outer = h" };
  document.root.instances["Unit / 1"] = instance("basin");
  const source = { kind: "output", path: ["Unit / 1"], port: "depth" };
  const item = { id: "receiver", name: "Receiver", kind: "tank", x: 10, y: 30, width: 150, height: 160,
    minimum: "0", maximum: "2", source, unit: "m", details: [
      { label: "Depth exact", source }, { label: "State", source: { kind: "state", path: source.path, member: "h" } },
      { label: "Retired", unit: "m" },
    ] };
  const scene = { version: 1, artboard: { width: 320, height: 240, background: "#FFFFFF" }, items: [item] };
  document.mimic = validateMimic(scene);
  assert.deepEqual(document.mimic, scene);
  assert.deepEqual(equipmentReadings(item).map(row => row.label), ["Level", "Depth exact", "State", "Retired"]);
  assert.deepEqual(groupedMimic(document, document.root, new Set(["Unit / 1"]), "Group").items[0].details[1].source.path,
    ["Group", "Unit / 1"]);
  document.mimic = renamedMimic(document, "basin", new Map([["depth", "local depth"]]));
  assert.equal(document.mimic.items[0].details[0].source.port, "local depth");
  const before = captureDraft(document, restoreLayouts(document));
  pruneMimicSources(document);
  assert.deepEqual(document.mimic.items[0].details[0], { label: "Depth exact" });
  document.definitions.basin.outputs.push("local depth");
  pruneMimicSources(document);
  assert.deepEqual(document.mimic.items[0].details[0], { label: "Depth exact" });
  assert.equal(restoreDraft(before).draft.mimic.items[0].details[0].source.port, "local depth");
  for (const details of [null, [...item.details, { label: "Fourth" }], [{ label: "\u0085" }],
    [{ label: "🔧".repeat(25) }], [{ label: "Unit", unit: "🔧".repeat(13) }],
    [{ label: "Null", source: null }], [{ label: "Unknown", inferred: true }]]) {
    assert.throws(() => validateMimic({ ...scene, items: [{ ...item, details }] }));
  }
  assert.throws(() => validateMimic({ ...scene, items: [{ ...item, kind: "gauge" }] }));
});

test("Mimic equipment history coalesces requests, preserves real times and discards incompatible pages", async () => {
  const starts = [];
  const publications = [];
  let scheduled = null;
  let clock = 0;
  const signal = { instance: ["Line / 1", "tank"], member: "h[2]" };
  const session = {};
  const history = createEquipmentHistory({
    read(session, body, signal) {
      return new Promise(resolve => starts.push({ at: clock, body, signal, resolve }));
    },
    publish: (...args) => publications.push(args), now: () => clock,
    schedule(callback, wait) { scheduled = { callback, wait }; return scheduled; },
    cancel() { scheduled = null; },
  });
  const target = { session, selector: signal, generation: 3, index: 699, key: "tank level" };
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const page = ({ body }) => ({ generation: body.generation, reset: false,
    next_index: body.index + body.limit, samples: Array.from({ length: body.limit }, (_, offset) => ({
      index: body.index + offset, time: .75 + offset ** 2 / 4096,
      signals: offset === 2 ? [] : [{ ...signal, value: -offset }],
    })) });
  history.update(target);
  await turn();
  assert.deepEqual(starts[0].body, { generation: 3, index: 188, limit: 512, signals: [signal] });
  history.update({ ...target, index: 701 });
  await turn();
  assert.equal(starts.length, 1);
  const accepted = page(starts[0]);
  starts[0].resolve(accepted);
  await turn();
  const [rows, pending] = publications.at(-1);
  assert.equal(pending, true);
  assert.equal(rows.at(-1).index, 699);
  assert.equal(rows[0].time, .75);
  assert.equal(rows[2].value, null);
  assert.throws(() => equipmentHistoryPage({ ...accepted, next_index: 0 }, starts[0].body));
  assert.equal(scheduled.wait, 250);
  clock = 250;
  scheduled.callback();
  await turn();
  assert.equal(starts.length, 2);
  history.update(null);
  history.update({ ...target, generation: 4, index: 0 });
  assert.equal(starts[1].signal.aborted, true);
  starts[1].resolve(page(starts[1]));
  await turn();
  assert.equal(publications.at(-1)[0], null);
  assert.equal(scheduled.wait, 250);
  clock = 500;
  scheduled.callback();
  await turn();
  assert.deepEqual(starts[2].body, { generation: 4, index: 0, limit: 1, signals: [signal] });
  starts[2].resolve(page(starts[2]));
  await turn();
  assert.equal(publications.at(-1)[0][0].index, 0);
});

test("saved Mimic symbols admit only bounded static geometry and count expanded placements", () => {
  const leaf = { kind: "path", fill: "currentColor", stroke: "#12ABCD", stroke_width: "1", fill_rule: "evenodd",
    commands: [["M", "0", "0"], ["S", "0", "1", "1", "1"], ["a", "0", "2", "0", "0", "1", "1", "0"]] };
  const symbol = { id: "instrument / 🔧", name: "Actuated valve", view_box: ["-20", "-10", "100", "50"], shapes: [leaf] };
  assert.deepEqual(validateMimicSymbol(symbol), symbol);
  for (const invalid of [
    { ...leaf, href: "https://invalid.example/" }, { ...leaf, fill: "url(#hidden)" },
    { ...leaf, commands: [leaf.commands[0], ["ſ", "0", "1", "1", "1"]] },
    { ...leaf, commands: [leaf.commands[0], ["A", "1", "1", "0", "01", "0", "1", "1"]] },
    { ...leaf, commands: [["M", "0e-8", "0"], ["A", "-1", "1", "0", "0", "0", "1", "1"]] },
    { ...leaf, commands: [["M", "1e-900", "0"]] },
  ]) assert.throws(() => validateMimicSymbol({ ...symbol, shapes: [invalid] }));

  const placement = { kind: "symbol", id: "one", name: "One", symbol_id: symbol.id, tint: "#AB0205",
    x: 0, y: 0, width: 100, height: 100, bindings: [{ property: "visible", mode: "ranges",
      default: false, bands: [{ from: "0", value: false }] }] };
  const scene = { version: 1, artboard: { width: 320, height: 240, background: "#FFFFFF" }, items: [placement], symbols: [symbol] };
  assert.deepEqual(validateMimic(scene), scene);
  assert.throws(() => validateMimic({ ...scene, symbols: [] }), /missing Mimic symbol/);
  assert.throws(() => validateMimic({ ...scene, symbols: [symbol, symbol] }), /Duplicate/);
  const points = { ...leaf, kind: "polyline", points: Array.from({ length: 128 }, (_, i) => [String(i), "0"]) };
  delete points.commands;
  const items = Array.from({ length: 129 }, (_, i) => ({ ...placement, id: String(i) }));
  const expanded = { ...scene, symbols: [{ ...symbol, shapes: [points] }], items };
  assert.equal(validateMimic({ ...expanded, items: items.slice(1) }).items.length, 128);
  assert.throws(() => validateMimic(expanded), /16,384/);
  const leaves = { ...scene, symbols: [{ ...symbol, shapes: Array(64).fill(leaf) }], items: items.slice(0, 65) };
  assert.equal(validateMimic({ ...leaves, items: leaves.items.slice(1) }).items.length, 64);
  assert.throws(() => validateMimic(leaves), /4,096/);
});

const instance = (definition) => ({ definition, parameters: {}, initial_state: {} });
const connection = (source, destination) => ({ source, destination });
const starters = Object.fromEntries(catalog.starters.map(({ id }) => [id, materializeStarter(catalog, id)]));
const routingDefinition = (id, width) => materializeStarter(catalog, id, { width });
const scopeDefinition = (channels) => materializeStarter(catalog, "scope", { channels });
const readDocument = (text) => parseDocument(text, catalog.sections);

test("Mimic uses typed interval rules and distinguishes gaps from unconfirmed input", () => {
  const source = { kind: "output", path: ["Test / μ"], port: "state[2]", lane: 1 };
  const color = { property: "color", mode: "ranges", default: "#903030", source,
    bands: [{ to: "-1.0", value: "#cc0055" }, { from: "0", to: "0.5", value: "#cc8700" },
      { from: "0.5", value: "#008855" }] };
  const saved = validateMimicBinding(color, "valve");
  assert.deepEqual(saved, color);
  for (const [value, expected] of [[-2, "#cc0055"], [-1, "#903030"], [-0, "#cc8700"], [0.5, "#008855"]]) {
    assert.deepEqual(evaluateMimicBinding(saved, { status: "current", value }), { value: expected, status: "current" });
  }
  assert.deepEqual(evaluateMimicBinding(saved, { status: "stale", value: 1 }), { value: "#903030", status: "stale" });
  for (const bad of [{ default: "var(--paint)" }, { default: "url(https://example.com)" },
    { bands: [{ to: "5e-324", value: "#cc0055" }, { from: "4.9e-324", to: "1", value: "#008855" },
      { from: "0.9", value: "#cc0055" }] },
    { bands: [{ from: "0", to: "-0.0", value: "#cc0055" }] },
    { bands: [{ value: "#cc0055" }] }]) {
    assert.throws(() => validateMimicBinding({ ...color, ...bad }, "valve"));
  }
  assert.throws(() => validateMimicBinding({ property: "text", mode: "number", default: "—", precision: 0 }, "separator"));
  assert.throws(() => validateMimicBinding({ property: "visible", mode: "ranges", default: 0,
    bands: [{ from: "0", value: true }] }, "pipe"));
});

test("Mimic formats literal readings and clamps reverse motion on the artboard", () => {
  const literal = "<img src=x> · Δ💧";
  const number = validateMimicBinding({ property: "text", mode: "number", default: literal, precision: 3, unit: "m³/s" }, "label");
  assert.equal(evaluateMimicBinding(number, null).value, literal);
  assert.equal(evaluateMimicBinding(number, { status: "current", value: -0 }).value, "-0.000 m³/s");
  assert.equal(evaluateMimicBinding(number, { status: "current", value: 5.25e200 }).value, "5.250e+200 m³/s");
  assert.equal(evaluateMimicBinding(number, { status: "current", value: -1.25 }).value, "-1.250 m³/s");
  const x = validateMimicBinding({ property: "offset_x", mode: "linear", minimum: "-1e308",
    maximum: "1e308", start: 4096, end: -4096, default: 100 }, "pipe");
  assert.equal(evaluateMimicBinding(x, { status: "current", value: 0 }).value, 0);
  const item = { kind: "pipe", x: 200, y: 20, width: 100, height: 100, bindings: [x] };
  const artboard = { width: 320, height: 240 };
  assert.equal(presentedMimicItem(item, artboard, () => ({ status: "current", value: -1e308 })).x, 220);
  assert.equal(presentedMimicItem(item, artboard, () => ({ status: "current", value: 1e308 })).x, 0);
  assert.equal(presentedMimicItem(item, artboard, () => ({ status: "loading" })).x, 220);
  assert.equal(item.x, 200);
});

test("Mimic pipe phase follows route length, reverses and withholds stationary or missing flow", () => {
  const route = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];
  assert.deepEqual(flowPulse(route, 1, 0.25), { x: 50, y: 0 });
  assert.deepEqual(flowPulse(route, 1, 401.75), { x: 100, y: 50 });
  assert.deepEqual(flowPulse(route, -3, 0.25), { x: 100, y: 50 });
  assert.deepEqual(flowPulse(route, -3, 0.75), { x: 50, y: 0 });
  assert.deepEqual(flowPulse(route, 2, 1), { x: 0, y: 0 });
  assert.deepEqual(flowPulse(route, -2, 1), { x: 100, y: 100 });
  assert.equal(flowPulse(route, -0, 0.25), null);
  assert.equal(flowPulse(route, null, 0.25), null);
  assert.equal(flowPulse(route, 1, null), null);
});

test("grouping and deleting a property source preserves its evaluator and never revives it", () => {
  const document = emptyDocument();
  document.definitions.source = starters.constant;
  document.root.instances.Source = instance("source");
  const source = { kind: "output", path: ["Source"], port: "y" };
  const binding = { property: "text", mode: "ranges", default: "Unavailable",
    source, bands: [{ from: "1", value: "Warning" }] };
  document.mimic = { version: 1, artboard: { width: 320, height: 240, background: "#ffffff" },
    items: [{ id: "banner", name: "Banner", kind: "label", x: 0, y: 0, width: 40, height: 30,
      text: "Default", color: "#123456", font_size: 12, alignment: "left", weight: "semibold", bindings: [binding] }] };
  const selected = new Set(["Source"]);
  assert.throws(() => groupedMimic(document, document.root, selected, "x".repeat(262144)), /Banner/);
  const rewritten = groupedMimic(document, document.root, selected, "Bay");
  assert.deepEqual(rewritten.items[0].bindings[0].source.path, ["Bay", "Source"]);
  assert.deepEqual(document.mimic.items[0].bindings[0], binding);
  delete document.root.instances.Source;
  pruneMimicSources(document);
  document.root.instances.Source = instance("source");
  const { source: unused, ...detached } = binding;
  assert.deepEqual(document.mimic.items[0].bindings[0], detached);
});

test("Mimic publishes one exact projection for shared readings and fences delayed frame replies", async () => {
  const document = emptyDocument();
  document.definitions.source = starters.constant;
  document.root.instances["Feed / μ"] = instance("source");
  const source = { kind: "output", path: ["Feed / μ"], port: "y" };
  const rule = { property: "text", mode: "number", default: "Waiting", precision: 1, source };
  const scene = { items: [
    { id: "pipe", source, bindings: [rule] },
    { id: "banner", bindings: [rule] },
  ] };
  const session = {};
  const frame = { generation: 0, index: 1, time: 0.25 };
  const selector = { instance: source.path, member: source.port };
  const snapshot = { generation: 0, time: 0.25, state: [], signals: [{ ...selector, value: 7 }], disabled_paths: [] };
  let released;
  let result;
  const requests = [];
  const client = createMimicReadback({
    read: (_, request, signal) => {
      requests.push({ request, signal });
      return new Promise(resolve => { released = resolve; });
    },
    publish: (values, basis, rules, time) => { result = { values, basis, rules, time }; },
  });
  const context = { document, scene, session, snapshot, visible: true };
  client.update({ ...context, view: { session, mode: "playback", frame } });
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].request, { generation: 0, index: 1, signals: [selector], states: [] });
  assert.equal(result.rules.get("banner").get("text").status, "loading");
  client.update({ ...context, view: { session, mode: "live" } });
  assert(requests[0].signal.aborted);
  assert.deepEqual(result.values.get("pipe"), { status: "current", value: 7 });
  assert.deepEqual(result.rules.get("banner").get("text"), { status: "current", value: 7 });
  released({ ...frame, signals: [{ ...selector, value: 3 }], states: [] });
  await new Promise(setImmediate);
  assert.equal(result.rules.get("banner").get("text").value, 7);
  assert.equal(result.time, 0.25);
  client.update({ ...context, visible: false, view: { session, mode: "playback", frame } });
  assert.equal(requests.length, 1);
  assert.equal(result.rules.size, 0);
});

test("Mimic process schema preserves decimal spelling and exact source and waypoint identities", () => {
  const item = { id: "tank", name: "Tank", kind: "tank", x: 10, y: 10, width: 160, height: 170,
    source: { kind: "state", path: ["Plant / μ"], member: "level" }, minimum: "-0.0", maximum: "1e-7", unit: "m³" };
  const model = { version: 1, artboard: { width: 320, height: 240, background: "#FFeedd" }, items: [item] };
  assert.deepEqual(validateMimic(model), model);
  for (const maximum of ["5e-324", "1e308", "1.0", "1e+00"]) {
    assert.equal(validateMimic({ ...model, items: [{ ...item, maximum }] }).items[0].maximum, maximum);
  }
  for (const maximum of ["0", "0.0", "+1", "01", ".1", "1.", "1e", "1e309", "1e-999", "١", "1\n", 1]) {
    assert.throws(() => validateMimic({ ...model, items: [{ ...item, maximum }] }));
  }
  const { minimum, maximum, ...base } = item;
  const pipe = { ...base, kind: "pipe", points: [{ x: 0, y: 0 }, { x: 73, y: 16 }, { x: 160, y: 170 }] };
  assert.deepEqual(validateMimic({ ...model, items: [pipe] }).items[0], pipe);
  assert.throws(() => validateMimic({ ...model, items: [{ ...pipe, points: [pipe.points[0], pipe.points[0]] }] }));
  assert.deepEqual(mimicItemGeometry(pipe, model.artboard, 40, -30, { snap: true, point: 1 }).points[1], { x: 110, y: 0 });
  assert.equal(mimicItemGeometry(pipe, model.artboard, -30, -30, { snap: true, resize: true }).width, 160);
});

test("Mimic shows unclamped actual values and uses underlying thresholds at finite extremes", () => {
  const visual = (kind, value, extra = {}) => processVisual({ kind, minimum: "0", maximum: "1e308",
    threshold: "0.5", unit: "m³/s", ...extra }, { status: "current", value });
  assert.equal(visual("valve", 1e-100).cue, "Partly open");
  assert.equal(visual("valve", 0.9999999999999999, { minimum: "-1", maximum: "1" }).cue, "Partly open");
  assert.equal(visual("pump", 0.5).cue, "Running");
  assert.equal(visual("pipe", -0).cue, "Stopped");
  assert.equal(visual("pipe", -1).cue, "Reverse");
  assert.equal(visual("pipe", 1).cue, "Forward");
  assert.equal(visual("lamp", 0.5, { mode: "boolean" }).status, "unavailable");
  assert.equal(visual("lamp", 0.5, { mode: "threshold" }).cue, "On");
  assert.equal(visual("gauge", 0, { minimum: "-1e308" }).fraction, 0.5);
  assert.equal(visual("tank", 1.0057824033322802, { maximum: "1" }).actual, "1.0057824033322802 m³/s");
  assert.equal(visual("tank", 1.0057824033322802, { maximum: "1" }).cue, "Above scale");
});

test("Tank fill and waterline agree at the clamped surface and clear for unavailable readings", () => {
  const attributes = new Map();
  const interior = {
    toggleAttribute: (key, present) => attributes.set(key, present),
    querySelector: selector => ({ setAttribute: (key, value) => attributes.set(`${selector} ${key}`, value) }),
  };
  const drawing = { querySelector: () => interior };
  const tank = { kind: "tank", minimum: "0", maximum: "3", unit: "m" };
  for (const [status, value, fraction, cue] of [
    ["current", -1, 0, "Below scale"], ["current", 0, 0, ""], ["current", 1.5, .5, ""],
    ["current", 3, 1, ""], ["current", 7, 1, "Above scale"], ["unavailable", undefined, undefined, "Unavailable"],
  ]) {
    const visual = processVisual(tank, { status, value });
    assert.equal(visual.fraction, fraction);
    assert.equal(visual.cue, cue);
    assert.equal(visual.actual, value === undefined ? "" : `${value} m`);
    showTankLevel(drawing, visual.fraction);
    const height = 100 * (fraction ?? 0);
    assert.equal(attributes.get("data-level-known"), fraction !== undefined);
    assert.equal(attributes.get(".tank-water height"), height);
    for (const boundary of [".tank-water y", ".tank-waterline y1", ".tank-waterline y2"]) {
      assert.equal(attributes.get(boundary), 100 - height);
    }
  }
});

test("Mimic search separates vector lanes and distinct exact occurrences and preflights grouping", () => {
  const document = emptyDocument();
  document.definitions.mux = routingDefinition("mux", 2);
  document.definitions.plant = { kind: "equation", inputs: [], outputs: ["y"], parameters: {},
    initial_state: { "x.μ": 0 }, source: "x'=1\ny=x" };
  document.root.instances["Pack / A"] = instance("mux");
  document.root.instances["Plant / μ"] = instance("plant");
  document.root.instances["Plant.μ"] = instance("plant");
  const output = findMimicSources(document, "Pack / A lane 2", "output")[0].source;
  assert.deepEqual(output, { kind: "output", path: ["Pack / A"], port: "y", lane: 2 });
  assert.deepEqual(mimicSource(document, output), { instance: ["Pack / A"], member: "y[2]" });
  const states = findMimicSources(document, "x.μ", "state").map(({ source }) => source);
  assert.deepEqual(states.map(source => source.path), [["Plant / μ"], ["Plant.μ"]]);
  assert.deepEqual(mimicSource(document, states[0]), { instance: ["Plant / μ"], member: "x.μ" });
  const artboard = { width: 320, height: 240, background: "#FFFFFF" };
  document.mimic = { version: 1, artboard, items: [{
    id: "reading", name: "Exact reading", kind: "reading", x: 0, y: 0, width: 50, height: 20, source: states[0],
  }] };
  const selection = new Set(["Plant / μ"]);
  const moved = groupedMimic(document, document.root, selection, "Area.α");
  assert.deepEqual(moved.items[0].source.path, ["Area.α", "Plant / μ"]);
  assert.throws(() => groupedMimic(document, document.root, selection, "x".repeat(256 * 1024)), /Exact reading/);
  assert.deepEqual(document.mimic.items[0].source, states[0]);
  delete document.root.instances["Plant / μ"];
  pruneMimicSources(document);
  assert(!Object.hasOwn(document.mimic.items[0], "source"));
});

test("Mimic normalizes exact scalar metadata without changing executable model features", () => {
  const item = { kind: "label", id: "🚩.a", name: " Title ", x: -0, y: 239, width: 320, height: 1,
    text: "💧 \" \\ \u2028", color: "#ABcdef", font_size: 96, alignment: "right", weight: "semibold" };
  const mimic = { version: 1.0, artboard: { width: 320, height: 240, background: "#c0ffEE" }, items: [item] };
  const data = readDocument(JSON.stringify({ ...emptyDocument(), mimic }));
  assert.equal(modelWithFeatures(data).version, 1);
  assert(!Object.hasOwn(modelWithFeatures(data), "required_features"));
  assert.deepEqual(data.mimic.items[0], { ...item, x: 0 });
  assert(!Object.is(validateMimic(mimic).items[0].x, -0));
  assert.deepEqual(validateMimic({ ...mimic, items: [] }).artboard, mimic.artboard);
  for (const values of [{ width: true }, { x: 0.2 }, { y: 240 }, { color: "#FFFFF0\n" }, { font_size: 97 },
    { name: "\u0085\u2028" }, { id: "\ud800" }, { text: "\udfff" }, { alignment: "justify" }, { binding: "output" }]) {
    assert.throws(() => validateMimic({ ...mimic, items: [{ ...item, ...values }] }));
  }
  assert.throws(() => validateMimic({ ...mimic, items: [item, item] }));
  assert.throws(() => validateMimic({ ...mimic, version: 2 }));
  assert.throws(() => readDocument(JSON.stringify({ ...emptyDocument(), mimic: null })));
});

test("Mimic counts normalized compact UTF-8 bytes at both caps", () => {
  const shape = { kind: "label", name: "💧", x: 0, y: 0, width: 1, height: 1,
    text: "", color: "#abcDEF", font_size: 10, alignment: "left", weight: "normal" };
  const items = Array.from({ length: 256 }, (_, index) => ({ id: String(index), ...shape }));
  items[0].text = "\"\\\u2028";
  const scene = { version: 1, artboard: { width: 4096, height: 4096, background: "#123456" }, items };
  let remaining = 256 * 1024 - Buffer.byteLength(JSON.stringify(scene));
  for (const item of items) {
    if (item.text) continue;
    const count = Math.min(1024, remaining);
    item.text = "💧".repeat(Math.floor(count / 4)) + "x".repeat(count % 4);
    remaining -= count;
  }
  assert.equal(remaining, 0);
  assert.equal(Buffer.byteLength(JSON.stringify(validateMimic(scene))), 256 * 1024);
  items.at(-1).text = "x";
  assert.throws(() => validateMimic(scene), /256 KiB/);
  items.at(-1).text = "";
  assert.throws(() => validateMimic({ ...scene, items: [...items, { ...shape, id: "257" }] }), /256 items/);
});

test("presentation history retrieves just the replaced metadata from the current draft", () => {
  const history = new DraftHistory();
  history.record({ presentation: "mimic", state: { items: [] }, label: "add Mimic item" });
  const change = history.step("undo", entry => {
    assert.equal(entry.presentation, "mimic");
    return { items: ["A"] };
  });
  assert.deepEqual(change.state, { items: [] });
  assert.deepEqual(history.step("redo", change.state).state, { items: ["A"] });
});

test("Mimic snaps only changed axes and keeps an off-grid collision at the exact edge", () => {
  const item = { x: 390, y: 55, width: 113, height: 185 };
  const board = { width: 503, height: 240 };
  for (const resize of [true, false]) {
    assert.deepEqual(mimicItemGeometry(item, board, 0, 0, { snap: true, resize }), item);
    assert.deepEqual(mimicItemGeometry(item, board, 50, 50, { snap: true, resize }), item);
  }
  assert.deepEqual(mimicItemGeometry(item, board, -37, 0, { snap: true, resize: false }),
    { ...item, x: 350 });
  assert.deepEqual(mimicItemGeometry(item, board, 0, -23, { snap: true, resize: true }),
    { ...item, height: 165 });
});

test("the run strip distinguishes the accepted frame from a pending seek and the server clock", () => {
  const snapshot = { mode: "running", sample_count: 1246, time: 1.2449999999999737, pace_pending: true };
  assert.deepEqual(runReadout({ snapshot, mode: "live" }), {
    status: "Running · Final pacing wait", position: "Index 1245 · 1.245 s", serverTime: null,
  });
  const replay = { snapshot, mode: "playback", pending: { time: 1.2 } };
  assert.equal(runReadout(replay).position, null);
  assert.deepEqual(runReadout({ ...replay, frame: { index: 1, time: 1e-12 } }), {
    status: "Server running · Final pacing wait", position: "Index 1 · 1e-12 s", serverTime: "1.245 s",
  });
  assert.deepEqual(runReadout({ mode: "live", snapshot: { mode: "paused", sample_count: 1, time: 1 } }), {
    status: "Paused", position: "Index 0 · 1 s", serverTime: null,
  });
});

test("a viewer can inherit a recorded position before its server snapshot arrives", () => {
  assert.deepEqual(runReadout({ mode: "live", snapshot: null }), {
    status: "Waiting for server", position: null, serverTime: null,
  });
  assert.deepEqual(runReadout({ mode: "playback", snapshot: null, frame: { index: 32, time: 1 } }), {
    status: "Waiting for server", position: "Index 32 · 1 s", serverTime: null,
  });
});

test("run-until interruption reports only the accepted boundary from its receipt", () => {
  const interrupted = { generation: 0, index: 1, time: 0.25 };
  const newerSnapshot = { generation: 0, sample_count: 4, time: 0.75, mode: "paused" };
  assert.equal(interruptedNotice(interrupted, 0), "Run until interrupted at 0.25 s · accepted sample 1.");
  for (const invalid of [undefined, null, { ...interrupted, generation: 1 }, newerSnapshot,
    { ...interrupted, index: -1 }, { ...interrupted, time: Infinity }]) {
    assert.equal(interruptedNotice(invalid, 0), "Run until was interrupted.");
  }
});

test("diagram check targets use actual declared ports and exact paths independently of lanes", () => {
  const model = emptyDocument();
  const inner = { kind: "subsystem", inputs: [], outputs: [], parameters: {}, initial_state: {},
    graph: { instances: { "split.with.dot": instance("demux"), "literal [A]": instance("literal") }, connections: [] },
    bindings: { inputs: {}, outputs: {} } };
  model.definitions = { branch: inner, demux: routingDefinition("demux", 2),
    literal: { ...starters.signed_sum, inputs: ["u[1]"] } };
  model.root.instances["Device / 1"] = instance("branch");
  const routed = { path: ["Device / 1", "split.with.dot"], side: "inputs", port: "u", lane: 1 };
  const literal = { path: ["Device / 1", "literal [A]"], side: "inputs", port: "u[1]" };
  assert.deepEqual(diagramDiagnosticTargets(model, { kind: "missing_input", target: routed }), [routed]);
  assert.deepEqual(diagramDiagnosticTargets(model, { kind: "missing_input", target: literal }), [{ ...literal, lane: undefined }]);
  const physical = { ...routed, side: "outputs", port: "y2", lane: undefined };
  const invalid = [
    null, { ...routed, port: "u[1]" }, { ...routed, lane: 0 }, { ...routed, side: "outputs" },
    { ...routed, path: ["Device / 1 / split.with.dot"] },
    { ...routed, path: ["Device / 1"], kind: "graph" },
  ];
  for (const target of invalid) assert.deepEqual(diagramDiagnosticTargets(model, { kind: "missing_input", target }), []);
  assert.deepEqual(diagramDiagnosticTargets(model, { kind: "instantaneous_cycle", targets: [physical, literal] }),
    [physical]);
  delete inner.graph.instances["split.with.dot"];
  assert.deepEqual(diagramDiagnosticTargets(model, { kind: "missing_input", target: routed }), []);
});

const subsystem = (instances, inputs, outputs, connections = []) => ({
  kind: "subsystem", inputs: Object.keys(inputs), outputs: Object.keys(outputs), parameters: {}, initial_state: {},
  graph: { instances, connections }, bindings: { inputs, outputs },
});
const link = (from, port, to, target) => connection(endpoint(from, port), endpoint(to, target));

test("subsystem port swaps follow original row and direction in all callers while preserving layout graph keys", () => {
  const document = emptyDocument();
  const original = subsystem({ "first / gain": instance("gain"), "second.gain": instance("gain") }, {
    left: [endpoint("first / gain", "u")], right: [endpoint("second.gain", "u")],
  }, { left: endpoint("first / gain", "y"), right: endpoint("second.gain", "y") });
  original.appearance = { symbol: "pump", binding: { kind: "output", member: "left", extension: true } };
  const saved = subsystem({ local: instance("D") }, {
    "outside inlet": [endpoint("local", "left")],
  }, { "unchanged alias": endpoint("local", "right") });
  document.definitions = { source: starters.constant, gain: starters.gain, scope: scopeDefinition(2), D: original, saved };
  document.root.instances = { a: instance("source"), b: instance("source"), d: instance("D"), trace: instance("scope") };
  setPortEdge(document.root.instances.d, original, "inputs", "left", "bottom");
  setPortEdge(document.root.instances.d, original, "inputs", "right", "right");
  setPortEdge(document.root.instances.d, original, "outputs", "left", "left");
  setPortEdge(saved.graph.instances.local, original, "outputs", "right", "top");
  document.root.connections = [
    link("a", "y", "d", "left"), link("b", "y", "d", "right"), link("d", "left", "trace", "in1"), link("d", "right", "trace", "in2"),
  ];
  const layouts = restoreLayouts(document);
  layouts.full.set(original.graph, new Map([["first / gain", { x: 45, y: 87 }]]));
  const savedGraph = saved.graph;
  const originalGraph = original.graph;
  const before = captureDraft(document, layouts);
  const rows = subsystemPortRows(original);
  for (const side of ["inputs", "outputs"]) [rows[side][0].name, rows[side][1].name] = ["right", "left"];
  const plan = prepareSubsystemPorts(document, "D", rows);
  assert.deepEqual(plan.unused, ["saved"]);
  assert.deepEqual(captureDraft(document, layouts), before);
  document.root.instances.extra = instance("D");
  assert.equal(sameSubsystemPortUses(plan, prepareSubsystemPorts(document, "D", rows)), false);
  delete document.root.instances.extra;
  commitSubsystemPorts(document, plan);
  assert.deepEqual(document.root.connections, [
    link("a", "y", "d", "right"), link("b", "y", "d", "left"), link("d", "right", "trace", "in1"), link("d", "left", "trace", "in2"),
  ]);
  assert.deepEqual(original.bindings.inputs.right, [endpoint("first / gain", "u")]);
  assert.deepEqual(saved.bindings.inputs["outside inlet"], [endpoint("local", "right")]);
  assert.deepEqual(saved.bindings.outputs["unchanged alias"], endpoint("local", "left"));
  assert.deepEqual(original.appearance.binding, { kind: "output", member: "right", extension: true });
  assert.deepEqual(document.root.instances.d.appearance.port_sides, {
    inputs: { right: "bottom", left: "right" }, outputs: { right: "left" },
  });
  assert.deepEqual(saved.graph.instances.local.appearance.port_sides, { outputs: { left: "top" } });
  assert.equal(saved.graph, savedGraph);
  assert.equal(original.graph, originalGraph);
  assert.equal(layouts.full.get(originalGraph).get("first / gain").x, 45);
  assert.equal(prepareSubsystemPorts(document, "D", subsystemPortRows(original)).changed, false);
});

test("subsystem port edits keep taps, reject removed or changed fixed shapes, and protect equipment state", () => {
  const document = emptyDocument();
  const block = subsystem({ a: instance("mux"), b: instance("mux"), scalar: instance("constant") },
    {}, { bus: endpoint("a", "y"), flag: endpoint("scalar", "y") });
  block.appearance = { symbol: "gate_valve", binding: { kind: "output", member: "flag" } };
  document.definitions = { D: block, constant: starters.constant, mux: routingDefinition("mux", 1),
    scope: scopeDefinition(2), wider: routingDefinition("mux", 2) };
  block.graph.instances.wide = instance("wider");
  document.root.instances = { d: instance("D"), trace: instance("scope"), other: instance("scope") };
  document.root.connections = [link("d", "bus", "trace", "in1"), link("d", "bus", "other", "in2")];
  const rows = subsystemPortRows(block);
  rows.outputs[0].source = endpoint("wide", "y");
  assert.throws(() => prepareSubsystemPorts(document, "D", rows), /must stay vector width 1/);
  rows.outputs[0].source = endpoint("scalar", "y");
  assert.throws(() => prepareSubsystemPorts(document, "D", rows), /must stay vector width 1/);
  rows.outputs[0].source = endpoint("b", "y");
  rows.outputs.pop();
  const taps = structuredClone(document.root.connections);
  const plan = prepareSubsystemPorts(document, "D", rows);
  assert.equal(plan.cleared, "flag");
  commitSubsystemPorts(document, plan);
  assert.deepEqual(document.root.connections, taps);
  assert.deepEqual(block.appearance, { symbol: "gate_valve" });
  assert.deepEqual(block.bindings.outputs.bus, endpoint("b", "y"));
  assert.throws(() => prepareSubsystemPorts(document, "D", { inputs: [], outputs: [] }), /Cannot remove output bus/);
  rows.outputs.push({ original: null, name: "bus[1]", source: endpoint("scalar", "y") });
  assert.throws(() => prepareSubsystemPorts(document, "D", rows), /generated vector lane/);
  rows.outputs[1].name = "flag";
  commitSubsystemPorts(document, prepareSubsystemPorts(document, "D", rows));
  block.appearance.binding = { kind: "output", member: "flag" };
  const bound = subsystemPortRows(block);
  bound.outputs[1].source = endpoint("wide", "y");
  assert.throws(() => prepareSubsystemPorts(document, "D", bound), /Equipment state source flag.*must stay scalar/);
});

test("subsystem ports refuse ambiguous legacy declarations without repairing them incidentally", () => {
  for (const side of ["inputs", "outputs"]) {
    const original = subsystem({ gain: instance("gain") }, { x: [endpoint("gain", "u")] }, { y: endpoint("gain", "y") });
    original[side].push(original[side][0]);
    const model = readDocument(JSON.stringify({ ...emptyDocument(), definitions: { original, gain: starters.gain } }));
    const before = structuredClone(model);
    assert.throws(() => prepareSubsystemPorts(model, "original", subsystemPortRows(model.definitions.original)),
      /declared more than once in the saved interface/);
    assert.deepEqual(model, before);
  }
});

test("flexible subsystem input narrowing checks every transitive and unplaced caller and sibling", () => {
  const document = emptyDocument();
  const sink = subsystem({ view: instance("scope"), gain: instance("gain") },
    { feed: [endpoint("view", "in1")] }, {});
  const middle = subsystem({ sink: instance("sink") }, { forwarded: [endpoint("sink", "feed")] }, {});
  const outer = subsystem({ relay: instance("middle") }, { upstream: [endpoint("relay", "forwarded")] }, {});
  const hidden = subsystem({ relay: instance("outer"), pack: instance("mux"), source: instance("constant") },
    {}, {}, [link("pack", "y", "relay", "upstream")]);
  document.definitions = { sink, middle, outer, hidden, gain: starters.gain, constant: starters.constant,
    mux: routingDefinition("mux", 2), scope: scopeDefinition(2) };
  document.root.instances = { source: instance("constant"), visible: instance("outer") };
  document.root.connections = [link("source", "y", "visible", "upstream")];
  const rows = subsystemPortRows(sink);
  rows.inputs[0].targets = [endpoint("view", "in2")];
  commitSubsystemPorts(document, prepareSubsystemPorts(document, "sink", rows));
  rows.inputs[0].targets = [endpoint("gain", "u")];
  assert.throws(() => prepareSubsystemPorts(document, "sink", rows), /vector width 2.*scalar.*definition hidden/);
  middle.graph.instances.route = instance("demux");
  document.definitions.demux = routingDefinition("demux", 2);
  middle.bindings.inputs.forwarded.push(endpoint("route", "u"));
  assert.throws(() => prepareSubsystemPorts(document, "sink", rows), /conflicting binding shapes/);
  middle.bindings.inputs.forwarded.pop();
  hidden.graph.connections = [link("source", "y", "relay", "upstream")];
  commitSubsystemPorts(document, prepareSubsystemPorts(document, "sink", rows));
  assert.equal(portShapes(document.definitions)("outer", "inputs", "upstream"), "scalar");
  const duplicate = subsystemPortRows(sink);
  duplicate.inputs.push({ original: null, name: "alternate", targets: [endpoint("gain", "u")] });
  assert.throws(() => prepareSubsystemPorts(document, "sink", duplicate), /more than one driver/);
  duplicate.inputs[0].targets = [];
  assert.throws(() => prepareSubsystemPorts(document, "sink", duplicate), /must stay scalar/);
});

function forkFixture() {
  const document = emptyDocument();
  const graph = (instances, connections = []) => ({ instances, connections });
  const wrap = (graph, input, output) => ({
    kind: "subsystem", inputs: ["in"], outputs: ["out"], parameters: {}, initial_state: {}, graph,
    bindings: { inputs: { in: [input] }, outputs: { out: output } },
  });
  const child = wrap(graph({ "adjust / gain": {
    ...instance("gain"), parameters: { gain: 2 }, appearance: { tag: "REG 1", note: ["keep"] },
  } }), endpoint("adjust / gain", "u"), endpoint("adjust / gain", "y"));
  child.appearance = { symbol: "pump", binding: { kind: "output", member: "out" }, extra: { parts: [1] } };
  child.library_section = "Hydraulics";
  const outer = wrap(graph({ "child.with.dot": instance("child") }),
    endpoint("child.with.dot", "in"), endpoint("child.with.dot", "out"));
  document.definitions = { gain: starters.gain, constant: starters.constant, child, "outer / drive": outer };
  document.root = graph({
    source: instance("constant"),
    "Drive / A": { ...instance("outer / drive"), appearance: { tag: "A" } },
  }, [connection(endpoint("source", "y"), endpoint("Drive / A", "in"))]);
  return document;
}

test("independence checks every saved graph, reports the first shared ancestor, and permits a shared target", () => {
  const document = forkFixture();
  const original = document.definitions["outer / drive"];
  document.definitions.unused = { ...original, graph: {
    instances: { latent: instance("outer / drive") }, connections: [],
  } };
  document.root.instances.spare = instance("child");
  const nested = ["Drive / A", "child.with.dot"];
  const parent = ["Drive / A"];
  const layouts = restoreLayouts(document);
  assert.equal(subsystemForkTarget(document, nested).sharedAncestor.definitionId, "outer / drive");
  assert.deepEqual(subsystemForkTarget(document, nested).sharedAncestor.path, parent);
  assert.throws(() => prepareSubsystemFork(document, layouts, subsystemForkTarget(document, nested), "child copy"),
    /independent first/);
  const outer = subsystemForkTarget(document, parent);
  commitSubsystemFork(document, layouts, outer, prepareSubsystemFork(document, layouts, outer, "outer / A"));
  assert.equal(subsystemForkTarget(document, nested).sharedAncestor, null);
  const target = subsystemForkTarget(document, nested);
  const oldParentBindings = structuredClone(document.definitions["outer / A"].bindings);
  const independent = prepareSubsystemFork(document, layouts, target, "  child copy.1  ");
  commitSubsystemFork(document, layouts, target, independent);
  assert.equal(document.definitions["outer / A"].graph.instances["child.with.dot"].definition, "  child copy.1  ");
  assert.deepEqual(document.definitions["outer / A"].bindings, oldParentBindings);
  assert.equal(original.graph.instances["child.with.dot"].definition, "child");
  assert.equal(document.root.instances.spare.definition, "child");
});

test("independence copies metadata and sparse layouts, preserves parent data and gives history exact references", () => {
  const document = forkFixture();
  const original = document.definitions.child;
  const graph = document.definitions["outer / drive"].graph;
  const layouts = restoreLayouts(document);
  layouts.full.set(original.graph, new Map([["adjust / gain", { x: 12.25, y: 51 }]]));
  layouts.compact.set(graph, new Map([["child.with.dot", { x: 77, y: 99 }]]));
  const locator = ["Drive / A", "child.with.dot"];
  const target = subsystemForkTarget(document, locator);
  const selected = new Set(["child.with.dot"]);
  const oldClipboard = copyBlocks(document.definitions, graph, layouts.compact.get(graph), selected);
  const parentPlacement = target.instance;
  const before = captureDraft(document, layouts);
  const history = new DraftHistory();
  assert.throws(() => prepareSubsystemFork(document, layouts, target, "  "), /Enter a new/);
  assert.throws(() => prepareSubsystemFork(document, layouts, target, "child"), /already exists/);
  assert.deepEqual(captureDraft(document, layouts), before);
  const plan = prepareSubsystemFork(document, layouts, target, "__proto__");
  commitSubsystemFork(document, layouts, target, plan);
  history.record({ state: before, label: "make subsystem independent", path: target.scope,
    modelChanged: true, topologyChanged: true });
  assert.equal(Object.hasOwn(document.definitions, "__proto__"), true);
  assert.equal(graph.instances["child.with.dot"], parentPlacement);
  assert.equal(parentPlacement.definition, "__proto__");
  assert.deepEqual(document.definitions["__proto__"], original);
  assert.equal(document.definitions["__proto__"].graph.instances["adjust / gain"].definition, "gain");
  assert.notEqual(document.definitions["__proto__"].appearance.extra, original.appearance.extra);
  const after = captureDraft(document, layouts);
  const newClipboard = copyBlocks(document.definitions, graph, layouts.compact.get(graph), selected);
  assert.equal(oldClipboard.blocks[0].instance.definition, "child");
  assert.equal(newClipboard.blocks[0].instance.definition, "__proto__");
  assert.deepEqual(layouts.full.get(plan.definition.graph), layouts.full.get(original.graph));
  assert.notEqual(layouts.full.get(plan.definition.graph).get("adjust / gain"),
    layouts.full.get(original.graph).get("adjust / gain"));
  assert.equal(layouts.compact.has(plan.definition.graph), false);
  assert.deepEqual(layouts.compact.get(graph).get("child.with.dot"), { x: 77, y: 99 });
  const undone = restoreDraft(history.step("undo", after).state);
  const prior = subsystemForkTarget(undone.draft, locator);
  assert.equal(prior.definitionId, "child");
  assert.throws(() => preparePaste(undone.draft.definitions, prior.graph, "outer / drive",
    newClipboard, { x: 0, y: 0 }, null), /Definition __proto__ is missing/);
  assert.deepEqual(captureDraft(undone.draft, undone.layouts), before);
  const redone = restoreDraft(history.step("redo", before).state);
  assert.deepEqual(captureDraft(redone.draft, redone.layouts), after);
});

function importFixture() {
  const model = JSON.parse(readFileSync(new URL("../examples/dc_motor.json", import.meta.url), "utf8"));
  const speed = model.definitions["Speed control"];
  model.definitions.ignored = { kind: "subsystem", graph: { instances: { bad: instance("missing") } },
    ignoredNumber: Infinity };
  model.root.instances.ignored = instance("missing");
  speed.appearance = { symbol: "pump", binding: { kind: "output", member: "amps ref" }, custom: [true, 2] };
  speed.library_section = "  hYDRAULICS ";
  const kept = { Error: { x: 13.25, y: 9 }, PID: { x: 40, y: 68 } };
  model.layout = {
    root: { "Speed Loop": { x: 1, y: 1 } },
    subsystems: { "Speed control": { ...kept, missing: { x: 1, y: 2 } } },
    compact: { subsystems: { "Speed control": { Error: { x: 5, y: 8 }, PID: { x: true, y: 5 } } } },
  };
  return model;
}

const importPlan = (source, destination, layouts, id = "Speed control", rename) =>
  prepareDefinitionImport(source, id, destination.definitions, layouts, catalog.sections,
    destination.project_variables, rename, destination.root);
const decisions = (plan) => plan.map(({ id, status }) => [id, status]);

test("selected definition import preflights just its closure and copies both position maps by exact ID", () => {
  const raw = importFixture();
  const source = readImportSource(JSON.stringify(raw));
  const destination = emptyDocument();
  const layouts = restoreLayouts(destination);
  const plan = importPlan(source, destination, layouts);
  assert.deepEqual(decisions(plan), ["Difference", "PID", "Speed control"].map(id => [id, "add"]));
  assert.deepEqual(destination, emptyDocument());
  applyDefinitionImport(plan, destination.definitions, layouts);
  assert.deepEqual(destination.root, emptyGraph());
  const speed = destination.definitions["Speed control"];
  assert.equal(speed.library_section, "Hydraulics");
  assert.deepEqual(speed.appearance, raw.definitions["Speed control"].appearance);
  assert.deepEqual(speed.bindings, raw.definitions["Speed control"].bindings);
  assert.deepEqual(saveLayout(destination, layouts), {
    root: {}, subsystems: { "Speed control": { Error: { x: 13.25, y: 9 }, PID: { x: 40, y: 68 } } },
    compact: { root: {}, subsystems: { "Speed control": { Error: { x: 5, y: 8 } } } },
  });
  const reordered = Object.fromEntries(Object.entries(raw.definitions["Speed control"]).reverse());
  raw.definitions["Speed control"] = reordered;
  assert.deepEqual(decisions(importPlan(raw, destination, layouts)),
    ["Difference", "PID", "Speed control"].map(id => [id, "reuse"]));
  source.definitions["Speed control"].appearance.custom[0] = false;
  assert.equal(speed.appearance.custom[0], true);
  assert.throws(() => importPlan(source, destination, layouts, "speed control"), /missing/);
});

test("definition conflicts distinguish metadata types, order, dependency definitions and live positions", () => {
  const source = importFixture();
  const destination = emptyDocument();
  const layouts = restoreLayouts(destination);
  applyDefinitionImport(importPlan(source, destination, layouts), destination.definitions, layouts);
  for (const custom of [[1, 2], [2, true]]) {
    const changed = structuredClone(source);
    changed.definitions["Speed control"].appearance.custom = custom;
    assert.equal(importPlan(changed, destination, layouts).at(-1).status, "definition conflict");
  }
  const layout = layouts.compact.get(destination.definitions["Speed control"].graph);
  layout.get("Error").x += 1;
  assert.equal(importPlan(source, destination, layouts).at(-1).status, "compact layout conflict");
  layout.get("Error").x -= 1;
  const changed = structuredClone(source);
  changed.definitions.PID.parameters.kp += 1;
  const plan = importPlan(changed, destination, layouts);
  assert.deepEqual(decisions(plan), [["Difference", "reuse"], ["PID", "definition conflict"], ["Speed control", "reuse"]]);
  const before = captureDraft(destination, layouts);
  assert.throws(() => applyDefinitionImport(plan, destination.definitions, layouts), /conflicts/);
  assert.deepEqual(captureDraft(destination, layouts), before);
});

test("import alongside keeps both existing Pump curves and maps the new assembly and both layouts in one step", () => {
  const source = readImportSource(readFileSync(new URL("../examples/three_reservoir_station.json", import.meta.url), "utf8"));
  const document = emptyDocument();
  const layouts = restoreLayouts(document);
  const assembly = "Pump assembly";
  const revision = " Pump / B[2].β ";
  const rename = new Map();
  const prepare = () => importPlan(source, document, layouts, assembly, rename);
  applyDefinitionImport(prepare(), document.definitions, layouts);
  document.root.instances = { "A / 1": instance(assembly), "B.2": instance(assembly) };
  const second = subsystemForkTarget(document, ["B.2"]);
  commitSubsystemFork(document, layouts, second, prepareSubsystemFork(document, layouts, second, "Independent"));
  document.definitions["Spare / 1"] = structuredClone(document.definitions[assembly]);
  const original = document.definitions.Pump.source;
  source.definitions.Pump.source += " * 0.9";
  const incoming = structuredClone(source);
  const before = captureDraft(document, layouts);
  const uses = [["A / 1", "Pump curve"], ["B.2", "Pump curve"]];
  const unplaced = [["Spare / 1", "Pump curve"]];
  const changes = [{ id: "Pump", path: ["source", 0], old: original, new: source.definitions.Pump.source }];
  const strict = prepare();
  const pump = strict.find(item => item.id === "Pump");
  assert.equal(pump.status, "definition conflict");
  assert.deepEqual(pump.changes, changes);
  assert.deepEqual(pump.uses, uses);
  assert.deepEqual(pump.unplaced, unplaced);
  assert.deepEqual(definitionUses(document, "Pump"), { uses, unplaced, truncated: false });
  assert.equal(strict.at(-1).status, "reuse");

  rename.set("Pump", "__proto__");
  const partial = prepare();
  assert.equal(partial.at(-1).status, "definition conflict");
  assert.deepEqual(partial.at(-1).changes, [{ id: assembly,
    path: ["graph", "instances", "Pump curve", "definition"], old: "Pump", new: "__proto__" }]);
  assert.throws(() => applyDefinitionImport(partial, document.definitions, layouts), /conflicts/);
  rename.set(assembly, revision);
  const plan = prepare();
  assert.deepEqual(decisions(plan), [["Constant", "reuse"], ["Head difference", "reuse"],
    ["Positive comparison", "reuse"], ["__proto__", "add"], [revision, "add"]]);
  assert.deepEqual(plan.find(item => item.source_id === "Pump").changes, changes);
  assert.deepEqual(captureDraft(document, layouts), before);
  applyDefinitionImport(plan, document.definitions, layouts);
  assert.deepEqual(source, incoming);
  assert.deepEqual(document.root, before.draft.root);
  for (const [id, definition] of Object.entries(before.draft.definitions)) assert.deepEqual(document.definitions[id], definition);
  assert.equal(document.definitions.__proto__.source, source.definitions.Pump.source);
  const revised = structuredClone(source.definitions[assembly]);
  revised.graph.instances["Pump curve"].definition = "__proto__";
  assert.deepEqual(document.definitions[revision], revised);
  const after = captureDraft(document, layouts);
  const history = new DraftHistory();
  history.record({ state: before });
  const undone = restoreDraft(history.step("undo", after).state);
  assert.deepEqual(captureDraft(undone.draft, undone.layouts), before);
  assert.equal(history.canUndo, false);
  const redone = restoreDraft(history.step("redo", before).state);
  assert.deepEqual(captureDraft(redone.draft, redone.layouts), after);

  document.root.instances.new = instance(revision);
  const saved = JSON.stringify({ ...modelWithFeatures(document), layout: saveLayout(document, layouts) });
  const reopened = readDocument(saved);
  const restored = restoreLayouts(reopened, reopened.layout);
  assert.deepEqual(reopened.definitions[revision], revised);
  assert.deepEqual(reopened.layout.subsystems[revision], source.layout.subsystems[assembly]);
  assert.deepEqual(reopened.layout.compact.subsystems[revision], source.layout.compact.subsystems[assembly]);
  assert.deepEqual(definitionUses(reopened, "Pump").uses, uses);
  const repeat = importPlan(source, reopened, restored, assembly, rename);
  assert(repeat.every(row => row.status === "reuse"));
  assert.deepEqual(repeat.find(row => row.id === "__proto__").target_uses.uses, [["new", "Pump curve"]]);
  const prior = captureDraft(reopened, restored);
  applyDefinitionImport(repeat, reopened.definitions, restored);
  assert.deepEqual(captureDraft(reopened, restored), prior);
  reopened.definitions.__proto__.source = "q = 0";
  const collision = importPlan(source, reopened, restored, assembly, rename).find(row => row.id === "__proto__");
  assert.equal(collision.status, "definition conflict");
  assert.deepEqual(collision.changes, [...changes, { id: "__proto__", path: ["source", 0],
    old: "q = 0", new: source.definitions.Pump.source }]);
});

test("import reports both layout changes, ordered declarations, bindings, overrides and missing values", () => {
  const source = importFixture();
  const document = emptyDocument();
  const layouts = restoreLayouts(document);
  const prepare = () => importPlan(source, document, layouts);
  applyDefinitionImport(prepare(), document.definitions, layouts);
  const id = "Speed control";
  source.layout.subsystems[id].Error.x = 0;
  delete source.layout.compact.subsystems[id].Error;
  const layoutChanges = [
    { id, path: ["layout", "full", "Error", "x"], old: 13.25, new: 0 },
    { id, path: ["layout", "compact", "Error"], old: { x: 5, y: 8 } },
  ];
  const layout = prepare().at(-1);
  assert.equal(layout.status, "full layout conflict");
  assert.deepEqual(layout.changes, layoutChanges);
  const speed = source.definitions[id];
  speed.inputs.push("extra");
  speed.bindings.inputs.extra = [];
  speed.graph.instances.PID.parameters.kp = 0;
  setEntry(speed.appearance, "__proto__", null);
  source.definitions.PID.parameters.kp = 2;
  const plan = prepare();
  assert.equal(plan.at(-1).status, "definition conflict");
  assert.deepEqual(plan.at(-1).changes, [
    { id, path: ["appearance", "__proto__"], new: null },
    { id, path: ["bindings", "inputs", "extra"], new: [] },
    { id, path: ["graph", "instances", "PID", "parameters", "kp"], old: 0.3, new: 0 },
    { id, path: ["inputs", 2], new: "extra" },
    ...layoutChanges,
  ]);
  assert.deepEqual(plan.find(row => row.id === "PID").changes,
    [{ id: "PID", path: ["parameters", "kp"], old: 1, new: 2 }]);
});

test("import maps child references once and rejects unknown, duplicate, unusable and stale targets atomically", () => {
  const source = forkFixture();
  const instances = source.definitions.child.graph.instances;
  setEntry(instances, "__proto__", instances["adjust / gain"]);
  const document = emptyDocument();
  const layouts = restoreLayouts(document);
  const prepare = mappings => importPlan(source, document, layouts, "outer / drive", new Map(mappings));
  for (const [mappings, error] of [
    [[["constant", "other"]], /Unknown source/],
    [[["gain", "child"]], /Duplicate destination/],
    [[["child", "same"], ["gain", "same"]], /Duplicate destination/],
    [[["child", "   "]], /nonblank/],
    [[["gain", 1]], /nonblank/],
    [[["gain", "\ud800"]], /Unicode/],
  ]) assert.throws(() => prepare(mappings), error);
  assert.deepEqual(document, emptyDocument());
  const mappings = [["gain", "child"], ["child", "outer / drive"], ["outer / drive", "A"]];
  document.root.instances.old = instance("A");
  assert.throws(() => prepare(mappings), /already referenced/);
  delete document.root.instances.old;
  const plan = prepare(mappings);
  document.definitions.A = starters.constant;
  assert.throws(() => applyDefinitionImport(plan, document.definitions, layouts), /conflicts/);
  assert.deepEqual(document.definitions, { A: starters.constant });
  delete document.definitions.A;
  applyDefinitionImport(prepare(mappings), document.definitions, layouts);
  assert.equal(document.definitions.A.graph.instances["child.with.dot"].definition, "outer / drive");
  assert.equal(document.definitions["outer / drive"].graph.instances["adjust / gain"].definition, "child");
  assert.equal(document.definitions["outer / drive"].graph.instances.__proto__.definition, "child");
  assert.deepEqual(document.definitions.child, starters.gain);
  assert(prepare(mappings).every(row => row.status === "reuse"));
});

test("a bounded occurrence preview keeps late placed graphs separate from truly unplaced references", () => {
  const document = forkFixture();
  document.definitions.unused = structuredClone(document.definitions.child);
  document.definitions.child.graph.instances.loop = instance("child");
  assert.deepEqual(definitionUses(document, "gain").uses, [["Drive / A", "child.with.dot", "adjust / gain"]]);
  // A shared binary tree exhausts the path budget before the drive is reached.
  let prior = "constant";
  for (let level = 0; level < 15; level++) {
    const name = "bank" + level;
    document.definitions[name] = { kind: "subsystem", graph: {
      instances: { left: instance(prior), right: instance(prior) }, connections: [],
    } };
    prior = name;
  }
  document.root.instances.A = instance(prior);
  assert.deepEqual(definitionUses(document, "gain"), { uses: [], truncated: true, unplaced: [["unused", "adjust / gain"]] });
  assert.equal(definitionUses(document, "constant").uses.length, 512);
  assert.deepEqual(definitionUses(document, "unused"), { uses: [], unplaced: [], truncated: false });
});

test("definition import rejects malformed references, overrides, driver duplicates and vector shapes", () => {
  const cases = [
    [(source, speed) => delete source.definitions.PID, /Missing definition PID/],
    [(source, speed) => speed.graph.instances.PID.definition = "Speed control", /Recursive dependency/],
    [(source, speed) => speed.graph.instances.PID.parameters.unknown = 1, /undeclared parameter/],
    [(source, speed) => speed.graph.instances.PID.parameters.kp = true, /Invalid block/],
    [(source, speed) => speed.appearance.custom.push({ extra: [Infinity] }), /non-finite number/],
    [(source, speed) => speed.graph.connections[0].source.port = "missing", /Unknown output/],
    [(source, speed) => speed.graph.connections.push(speed.graph.connections[0]), /more than one driver/],
    [(source, speed) => speed.bindings.inputs["speed ref"].push(speed.bindings.inputs["speed ref"][0]), /more than one driver/],
    [(source, speed) => {
      source.definitions.routing = routingDefinition("mux", 1);
      speed.graph.instances.Error = instance("routing");
      speed.bindings.inputs["speed ref"] = [endpoint("Error", "u1")];
      speed.bindings.inputs.speed = [];
    }, /vector width 1/],
    [(source, speed) => {
      source.definitions.routing = routingDefinition("demux", 1);
      speed.graph.instances.router = instance("routing");
      speed.bindings.inputs["speed ref"].push(endpoint("router", "u"));
    }, /conflicting binding shapes/],
  ];
  for (const [corrupt, expected] of cases) {
    const source = importFixture();
    corrupt(source, source.definitions["Speed control"]);
    const destination = emptyDocument();
    assert.throws(() => importPlan(source, destination, restoreLayouts(destination)), expected);
    assert.deepEqual(destination, emptyDocument());
  }
});

test("definition import accepts supplementary characters and rejects unpaired surrogates only in the selected closure", () => {
  const source = readImportSource(JSON.stringify({ ...emptyDocument(), definitions: {
    "Flow 🧪": { ...starters.constant, appearance: { extension: { "tag 🧪": ["🛠️", "\\ud800"] } } },
    "bad ID \ud800": starters.constant,
    "bad key": { ...starters.constant, appearance: { extension: { "key\udc00": 2 } } },
    "bad value": { ...starters.constant, appearance: { extension: { valid: ["value\ud800"] } } },
  } }));
  const destination = emptyDocument();
  const layouts = restoreLayouts(destination);
  for (const id of ["bad ID \ud800", "bad key", "bad value"]) {
    assert.throws(() => importPlan(source, destination, layouts, id), /invalid Unicode string/);
  }
  assert.deepEqual(destination, emptyDocument());
  applyDefinitionImport(importPlan(source, destination, layouts, "Flow 🧪"), destination.definitions, layouts);
  assert.deepEqual(destination.definitions, { "Flow 🧪": source.definitions["Flow 🧪"] });
});

test("definition import compares JSON numbers in binary64 and scopes finite metadata checks to the closure", () => {
  const template = { ...starters.constant, appearance: { extra: ["source number"] } };
  const document = { ...emptyDocument(), definitions: {
    "Pump / 配管": template, "out of range": { ...template, metadata: { huge_integer: "huge integer" } },
  } };
  const raw = JSON.stringify(document).replaceAll('"source number"', '9007199254740993')
    .replace('"huge integer"', String(10n ** 310n));
  const source = readImportSource(raw);
  const destination = emptyDocument();
  const layouts = restoreLayouts(destination);
  assert.throws(() => importPlan(source, destination, layouts, "out of range"), /non-finite number/);
  applyDefinitionImport(importPlan(source, destination, layouts, "Pump / 配管"), destination.definitions, layouts);
  assert.equal(destination.definitions["Pump / 配管"].appearance.extra[0], 9007199254740992);
  assert.deepEqual(decisions(importPlan(source, destination, layouts, "Pump / 配管")), [["Pump / 配管", "reuse"]]);
});

test("Hydraulics starters round-trip as editable v1 equations in their saved section", () => {
  const ids = ["hydraulic_tank", "hydraulic_pump", "hydraulic_valve", "hydraulic_resistance"];
  assert.deepEqual(catalog.starters.filter(entry => entry.section === "Hydraulics").map(entry => entry.id), ids);
  const document = emptyDocument();
  for (const id of ids) {
    const definition = materializeStarter(catalog, id);
    assert.equal(definition.kind, "equation");
    assert.equal(definition.library_section, "Hydraulics");
    assert(!Object.hasOwn(definition, "operation"));
    document.definitions[id] = definition;
  }
  const tank = document.definitions.hydraulic_tank;
  assert.deepEqual(tank.inputs, ["qin", "qout"]);
  assert.deepEqual(tank.outputs, ["h"]);
  assert.deepEqual(tank.parameters, { area: 1 });
  assert.deepEqual(tank.initial_state, { h: .5 });
  assert.equal(tank.source, "h' = (qin - qout) / area\nh = h");
  document.definitions.hydraulic_pump.parameters.r = 4;
  assert.deepEqual(readDocument(JSON.stringify(document)).definitions, document.definitions);
  assert.equal(materializeStarter(catalog, "hydraulic_pump").parameters.r, 1);
});

test("Hydraulic symbols travel with the equation and physical defaults stay in the catalog", () => {
  for (const [id, symbol, lines] of [
    ["hydraulic_tank", "tank", ["Surface area 1 m²", "Initial level 0.5 m"]],
    ["hydraulic_pump", "pump", ["Shutoff head 3 m", "Resistance 1 s/m²"]],
    ["hydraulic_valve", "gate_valve", ["Resistance 2 s/m²", "Forward flow only"]],
    ["hydraulic_resistance", "hydraulic_resistance", ["Resistance 2 s/m²", "Bidirectional flow"]],
  ]) {
    const definition = materializeStarter(catalog, id);
    const entry = matchingStarter(catalog, definition);
    assert.equal(entry.id, id);
    assert.equal(equipmentSymbol(definition), symbol);
    assert.equal(definition.appearance.starter, id);
    assert.equal(definition.hints, undefined);
    if (symbol !== "tank") assert.equal(equipmentBinding(definition), null);
    assert.deepEqual(starterSummary(entry), lines);
    setAppearance(definition, "symbol", "");
    assert.equal(equipmentSymbol(materializeStarter(catalog, id)), symbol);
  }
  const tank = structuredClone(matchingStarter(catalog, starters.hydraulic_tank));
  tank.definition.parameters.area = 2;
  tank.definition.initial_state.h = 1;
  assert.deepEqual(starterSummary(tank), ["Surface area 2 m²", "Initial level 1 m"]);
});

test("Hydraulic hints require a marked equation with exact source, ordered ports and matching member sets", () => {
  const pump = materializeStarter(catalog, "hydraulic_pump");
  pump.parameters = { r: 4, shutoff_head: 12 };
  pump.library_section = "Custom";
  setAppearance(pump, "symbol", "tank");
  const document = emptyDocument();
  document.definitions["Booster / A"] = pump;
  const saved = readDocument(JSON.stringify(document)).definitions["Booster / A"];
  const entry = matchingStarter(catalog, saved);
  assert.equal(entry.label, "Pump");
  assert.equal(entry.hints.parameters.r.unit, "s/m²");
  assert.equal(matchingStarter(null, pump), null);
  assert.equal(matchingStarter({ starters: [] }, pump), null);
  const incomplete = structuredClone(entry);
  delete incomplete.hints.parameters.r;
  assert.equal(matchingStarter({ starters: [incomplete] }, pump), null);
  for (const edit of [
    { appearance: undefined }, { appearance: { symbol: "pump" } }, { appearance: { starter: "unknown" } },
    { appearance: { starter: "hydraulic_valve" } }, { kind: "built_in" }, { source: pump.source + " " },
    { inputs: [...pump.inputs].reverse() }, { outputs: ["flow"] }, { outputs: ["q", "state"] },
    { parameters: { r: 1 } }, { parameters: { r: 1, head: 3 } }, { initial_state: { q: 1 } },
  ]) assert.equal(matchingStarter(catalog, { ...pump, ...edit }), null);
  const tank = materializeStarter(catalog, "hydraulic_tank");
  tank.initial_state.h = 1;
  assert.equal(matchingStarter(catalog, tank).hints.initial_state.h.label, "Initial level");
  assert.equal(matchingStarter(catalog, { ...tank, initial_state: { x: 1 } }), null);
});

test("Only generated IDs for a matching starter receive a compact equipment caption", () => {
  const entry = matchingStarter(catalog, starters.hydraulic_pump);
  assert.equal(compactCaption("hydraulic_pump", entry), "Pump");
  assert.equal(compactCaption("hydraulic_pump_2", entry), "Pump 2");
  assert.equal(compactCaption("hydraulic_pump_10", entry), "Pump 10");
  assert.equal(compactCaption("hydraulic_pump", null), "hydraulic_pump");
  for (const name of ["P-02", "hydraulic_pump_1", "hydraulic_pump_02", "hydraulic_pump_return", "hydraulic_tank"]) {
    assert.equal(compactCaption(name, entry), name);
  }
});

test("browser materializes all shipped starters and enforces counted options without mutating the catalog", () => {
  assert.deepEqual(catalog.starters.map(({ id }) => id), [
    "constant", "step", "sine", "signed_sum", "gain", "saturation", "dead_zone", "pid", "transport_delay",
    "unit_delay", "integrator", "differentiator", "mux", "demux", "scope",
    "logic_and", "logic_or", "logic_not", "comparison", "switch",
    "hysteresis_relay", "sr_latch", "on_delay_timer",
    "hydraulic_tank", "hydraulic_pump", "hydraulic_valve", "hydraulic_resistance",
  ]);
  for (const entry of catalog.starters) {
    const definition = materializeStarter(catalog, entry.id);
    assert.deepEqual(definition, entry.definition);
    definition.inputs.push("untouched");
    definition.parameters.future = 3;
    assert.deepEqual(materializeStarter(catalog, entry.id), entry.definition);
    if (!entry.count) continue;
    const { option, side, prefix } = entry.count;
    for (const n of [1, 12, 1000]) {
      const resized = materializeStarter(catalog, entry.id, { [option]: n });
      assert.deepEqual(resized[side], Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`));
    }
    for (const invalid of [0, 1001, 1.5, true, null, "12", Infinity]) {
      assert.throws(() => materializeStarter(catalog, entry.id, { [option]: invalid }), /must be an integer/);
    }
  }
  assert.throws(() => materializeStarter(catalog, "gain", { width: 2 }), /does not accept width/);
  assert.throws(() => materializeStarter(catalog, "Gain"), /Unknown starter/);
});

test("branch insertion prepares a fresh starter or exact reused definition and changes one ordered edge", () => {
  const model = emptyDocument();
  const source = endpoint("feed", "y");
  const target = endpoint("scope", "in1");
  model.definitions = { constant: starters.constant, scope: scopeDefinition(1), gain: { ...starters.gain, parameters: { gain: 2 } } };
  model.root.instances = { feed: instance("constant"), scope: instance("scope"), other: instance("scope"), gain: instance("gain") };
  const other = connection(source, endpoint("other", "in1"));
  model.root.connections = [connection(source, target), other];
  const before = structuredClone(model);
  const context = branchInsertionContext(model, model.root, null, target);
  const reused = prepareBranchInsertion(context, { kind: "definition", id: "gain" });
  assert.deepEqual(reused.instance, instance("gain"));
  assert.equal(reused.definition.parameters.gain, 2);
  assert.equal(reused.id, "gain_2");
  assert.deepEqual(reused.graph.connections, [connection(source, endpoint("gain_2", "u")),
    connection(endpoint("gain_2", "y"), target), other]);
  const starter = prepareBranchInsertion(context, { kind: "starter", id: "gain", definition: starters.gain });
  assert.equal(starter.definitionId, "gain_2");
  assert.equal(starter.definition.parameters.gain, 1);
  assert.throws(() => prepareBranchInsertion(context, { kind: "definition", id: "scope" }), /one input and one output/);
  assert.deepEqual(model, before);
});

test("inserted starter defaults are independent across insertions and documents", () => {
  const template = { ...starters.pid, parameters: { ...starters.pid.parameters }, initial_state: { ...starters.pid.initial_state },
    appearance: { symbol: "pump", binding: { kind: "state", member: "integral" }, extension: { retain: true } } };
  const fresh = () => {
    const document = emptyDocument();
    document.definitions = { constant: starters.constant, scope: scopeDefinition(1) };
    document.root.instances = { source: instance("constant"), scope: instance("scope") };
    document.root.connections = [connection(endpoint("source", "y"), endpoint("scope", "in1"))];
    return document;
  };
  const target = endpoint("scope", "in1");
  const prepare = document => prepareBranchInsertion(branchInsertionContext(document, document.root, null, target),
    { kind: "starter", id: "pid", definition: template });
  const document = fresh();
  const first = prepare(document);
  document.definitions[first.definitionId] = first.definition;
  document.root = first.graph;
  first.definition.parameters.kp = 9;
  first.definition.initial_state.integral = 42;
  first.definition.appearance.binding.member = "filter";
  first.definition.appearance.extension.retain = false;
  const second = prepare(document);
  const separate = prepare(fresh());
  for (const insertion of [second, separate]) {
    assert.deepEqual(insertion.definition, template);
    assert.equal(insertion.definition.parameters.kp, starters.pid.parameters.kp);
    assert.deepEqual(insertion.definition.initial_state, starters.pid.initial_state);
    assert.equal(insertion.definition.appearance.binding.member, "integral");
    assert.equal(insertion.definition.appearance.extension.retain, true);
  }
  second.definition.parameters.kp = 5;
  assert.equal(first.definition.parameters.kp, 9);
  assert.equal(separate.definition.parameters.kp, 1);
  assert.equal(starters.pid.parameters.kp, 1);
});

test("a bound insertion considers all inlet references past preview and through unopened saved graphs", () => {
  const model = emptyDocument();
  const signal = endpoint("scalar", "y");
  const tap = endpoint("tap", "in1");
  const subsystem = (inputs, instances, inletTargets, connections = []) => ({
    kind: "subsystem", inputs, outputs: [], initial_state: {}, parameters: {},
    graph: { instances, connections }, bindings: { inputs: inletTargets, outputs: {} },
  });
  const leaf = subsystem(["u"], { tap: instance("scope"), sibling: instance("scope") },
    { u: [tap, endpoint("sibling", "in1")] });
  const shell = subsystem(["input"], { leaf: instance("leaf") }, { input: [endpoint("leaf", "u")] });
  model.definitions = { scalar: starters.constant, scope: scopeDefinition(1), widthOne: routingDefinition("mux", 1),
    demux: routingDefinition("demux", 1), gain: starters.gain, leaf, shell };
  model.root.instances = { scalar: instance("scalar"), vector: instance("widthOne") };
  for (let i = 0; i < 550; i++) {
    const id = `axis${String(i).padStart(3,"0")}`;
    model.root.instances[id] = instance("shell");
    model.root.connections.push(connection(signal, endpoint(id, "input")));
  }
  const last = endpoint("axis549", "input");
  assert.equal(sharedOccurrences(model, "leaf").truncated, true);
  const candidate = { kind: "definition", id: "gain" };
  const prepare = () => prepareBranchInsertion(branchInsertionContext(model, leaf.graph, "leaf", tap), candidate);
  model.root.connections.at(-1).source = endpoint("vector", "y");
  assert.throws(prepare, /axis549.*scalar.*root diagram/);
  model.root.connections.at(-1).source = signal;
  const result = prepare();
  assert.deepEqual(result.targets, [endpoint("gain", "u"), endpoint("sibling", "in1")]);
  assert.deepEqual(result.graph.connections, [connection(endpoint("gain", "y"), tap)]);
  assert.deepEqual(leaf.bindings.inputs.u, [tap, endpoint("sibling","in1")]);
  assert.deepEqual(model.root.connections.at(-1), connection(signal, last));
  model.definitions.unopened = subsystem([], { source: instance("widthOne"), child: instance("shell") }, {},
    [connection(endpoint("source", "y"), endpoint("child", "input"))]);
  assert.throws(prepare, /vector width 1.*scalar.*unopened/);
  delete model.definitions.unopened;
  shell.graph.instances.sibling = instance("demux");
  shell.bindings.inputs.input.push(endpoint("sibling", "u"));
  assert.throws(prepare, /Inlet input in definition shell.*conflicting binding shapes/);
  shell.bindings.inputs.input.pop();
  model.root.connections.push(connection(signal, last));
  assert.throws(prepare, /axis549.*more than one driver/);
});

test("insertion suggestions use actual card dimensions and never accept overlap or unsavable points", () => {
  const receiver = { left: 250, top: 100, right: 444, bottom: 235 };
  const obstacle = { left: 21, top: 80, right: 243, bottom: 250 };
  const size = { width: 194, height: 99 };
  const cards = [obstacle, receiver];
  assert.deepEqual(suggestInsertion(receiver, size, cards), { x: 250, y: 259 });
  assert(!insertionFits({ x: 83, y: 81 }, size, cards));
  assert(!insertionFits({ x: maxLayoutCoordinate + 1, y: 0 }, size, cards));
  assert(insertionFits({ x: 250, y: 259 }, size, cards));
});

test("branch edits isolate one immediate driver and preserve its enclosing inlet and other wires", () => {
  const model = emptyDocument();
  const from = endpoint("source / local", "y");
  const first = endpoint("target / one", "u");
  const second = endpoint("other", "u");
  const third = endpoint("scope", "in1");
  const graph = { instances: { "source / local": instance("constant"), "target / one": instance("gain"),
    other: instance("gain"), scope: instance("scope") }, connections: [connection(from, third)] };
  const enclosing = { kind: "subsystem", inputs: ["inlet / A"], outputs: [], graph, parameters: {}, initial_state: {},
    bindings: { inputs: { "inlet / A": [first, second] }, outputs: {} } };
  model.definitions = { constant: starters.constant, gain: starters.gain, scope: scopeDefinition(1), enclosing };
  model.root.instances = { source: instance("constant"), left: instance("enclosing"), right: instance("enclosing") };
  model.root.connections = ["left", "right"].map(id => connection(endpoint("source", "y"), endpoint(id, "inlet / A")));
  const before = structuredClone(model);
  const replace = prepareInputEdit(graph, from, first, enclosing, model.definitions);
  assert.deepEqual(model, before);
  assert.deepEqual(replace.driver, { kind: "binding", index: 0, inlet: "inlet / A" });
  assert.equal(commitInputEdit(graph, enclosing, replace), "replaced");
  assert.deepEqual(graph.connections, [connection(from, third), connection(from, first)]);
  assert.deepEqual(enclosing.bindings.inputs["inlet / A"], [second]);
  const disconnect = prepareInputEdit(graph, null, second, enclosing, model.definitions);
  assert.equal(commitInputEdit(graph, enclosing, disconnect), "disconnected");
  assert.deepEqual(enclosing.bindings.inputs, { "inlet / A": [] });
  assert.deepEqual(enclosing.inputs, ["inlet / A"]);
  assert.deepEqual(model.root.connections, before.root.connections);
  assert.deepEqual(graph.connections, [connection(from, third), connection(from, first)]);
  assert.deepEqual(sharedOccurrences(model, "enclosing"), { found: [["left"], ["right"]], truncated: false });
});

test("branch preflight rejects malformed drivers before no-op and commit fences stale source or index", () => {
  const model = emptyDocument();
  const a = endpoint("a", "y");
  const b = endpoint("b", "y");
  const g = endpoint("g", "u");
  const h = endpoint("h", "u");
  model.definitions = { gain: starters.gain, constant: starters.constant, vector: routingDefinition("mux", 2) };
  model.root.instances = { a: instance("constant"), b: instance("constant"), g: instance("gain"), h: instance("gain"),
    vector: instance("vector") };
  const graph = model.root;
  graph.connections = [connection(a, g), connection(a, h)];
  const p = (source, destination = g, enclosing = null) => prepareInputEdit(graph, source, destination, enclosing, model.definitions);
  assert.equal(p(a).result, "unchanged");
  assert.throws(() => p(endpoint("g","u")), /Unknown output g \/ u/);
  assert.throws(() => p(a, endpoint("missing", "u")), /Unknown input missing/);
  assert.throws(() => p(endpoint("vector","y")), /vector width 2.*scalar/);
  const stale = p(null);
  graph.connections[0].source = b;
  assert.throws(() => commitInputEdit(graph, null, stale), /driver .* changed/);
  graph.connections.push(connection(a, g));
  assert.throws(() => p(b), /more than one driver/);
  graph.connections.pop();
  const enclosing = { inputs: ["u"], bindings: { inputs: { u: [g, g] } } };
  assert.throws(() => p(b, g, enclosing), /more than one driver/);
  assert.deepEqual(inputDriver(graph, h, enclosing), { kind: "connection", index: 1, source: a });
  assert.deepEqual(graph.connections, [connection(b, g), connection(a, h)]);
  assert.deepEqual(enclosing.bindings.inputs.u, [g, g]);
});

test("shared branch occurrence preview keeps current and neighboring exact paths within bounded work", () => {
  const model = emptyDocument();
  model.definitions.shared = { kind: "subsystem", inputs: [], outputs: [], parameters: {}, initial_state: {},
    graph: emptyGraph(), bindings: { inputs: {}, outputs: {} } };
  for (let i = 0; i < 256; i++) model.root.instances[`pi${i}`] = instance("shared");
  const exact = sharedOccurrences(model, "shared");
  assert.equal(exact.found.length, 256);
  assert(exact.found.some(path => path[0] === "pi127"));
  assert(exact.found.some(path => path[0] === "pi128"));
  assert(!exact.truncated);
  assert.deepEqual(sharedOccurrences(model, "shared", { instances: 256, results: 3 }),
    { found: [["pi0"], ["pi1"], ["pi10"]], truncated: true });
  assert.equal(sharedOccurrences(model, "inexistent", { instances: 1, results: 100 }).truncated, true);
});

test("keyboard placement uses the scrolled diagram origin, clears measured cards, and checks layout caps", () => {
  assert.deepEqual(keyboardPlacementPoint({ x: 86.25, y: 940.5 }, []), { x: 118.25, y: 975.5 });
  assert.deepEqual(keyboardPlacementPoint({ x: -90, y: -360 }, [{ y: 100, height: 294 }]), { x: 32, y: 414 });
  assert.deepEqual(keyboardPlacementPoint({ x: maxLayoutCoordinate - 5, y: 0 }, []),
    { x: maxLayoutCoordinate, y: 35 });
  assert.equal(keyboardPlacementPoint({ x: 0, y: 0 }, [{ y: maxLayoutCoordinate - 25, height: 28 }]), null);
  assert.equal(keyboardPlacementPoint({ x: 0, y: maxLayoutCoordinate }, []), null);
});

test("library sections normalize imported names, preserve extensions, and leave assignment optional", () => {
  const model = emptyDocument();
  for (const [id, name] of [
    ["first", "  Pilot drives  "], ["second", "PILOT DRIVES"], ["basic", "bAsic"],
    ["stock", "Electrical"], ["unassigned", " document definitions "], ["bad", "One\nTwo"],
    ["long", "x".repeat(49)], ["wrong", { section: "Electrical" }],
  ]) {
    model.definitions[id] = { ...starters.constant, library_section: name, future: true };
  }
  const draft = readDocument(JSON.stringify(model));
  assert.deepEqual(Object.values(draft.definitions).map(def => def.library_section),
    ["Pilot drives", "Pilot drives", "Basic", "Electrical", undefined, undefined, undefined, undefined]);
  assert(Object.values(draft.definitions).every(def => def.future));
  const sections = readLibrarySections(draft.definitions, catalog.sections);
  assert.deepEqual([...sections.values()], [...catalog.sections, "Pilot drives"]);
  assert.equal(librarySectionName(" pilot DRIVES ", sections), "Pilot drives");
  assert.equal(librarySectionName(documentLibrarySection.toUpperCase(), sections), "");
  assert.equal(librarySectionName("🛠".repeat(48)), "🛠".repeat(48));
  for (const invalid of ["🛠".repeat(49), "two\u2028lines", 1, null]) {
    assert.equal(librarySectionName(invalid), null);
  }
});

test("library search matches starter captions and preserves exact definition IDs", () => {
  const find = matchLibrary(" VolTage   Sum ");
  assert(find("Voltage / Sum"));
  assert(!find("Voltage Gain"));
  assert(matchLibrary("signed sum")("signed_sum", "Signed Sum"));
  assert(matchLibrary("HELLO / WORLD")("Hello / World", identifierLabel("Hello / World")));
  assert(matchLibrary("gain")("gain", "Gain"));
  assert(matchLibrary("gain")("Gain", "Gain"));
});

test("equipment readings use exact occurrence paths and separate state and output members", () => {
  const first = ["axis / one", "leaf"];
  const second = ["axis", "one / leaf"];
  const member = "opening \t";
  const { output, state } = indexObservation({
    signals: [{ instance: first, member, value: 1 }, { instance: second, member, value: 0 }],
    state: [{ instance: first, member, value: 0.5 }, { instance: second, member, value: null }],
  });
  assert.equal(equipmentReading("gate_valve", output.get(observationKey(first, member))), "Open");
  assert.equal(equipmentReading("gate_valve", output.get(observationKey(second, member))), "Closed");
  assert.equal(equipmentReading("gate_valve", state.get(observationKey(first, member))), "Partly open");
  assert.equal(state.has(observationKey(second, member)), false);
  assert.equal(equipmentReading("gate_valve", state.get(observationKey(second, member))), "Unknown");
  assert.deepEqual([0, 1, 0.5, -1, 2, undefined, null, NaN, Infinity].map(value => equipmentReading("pump", value)),
    ["Stopped", "Running", "Unknown", "Unknown", "Unknown", "Unknown", "Unknown", "Unknown", "Unknown"]);
  assert.deepEqual([-0.01, 1.01, undefined].map(value => equipmentReading("gate_valve", value)),
    ["Unknown", "Unknown", "Unknown"]);
});

test("Static symbols keep dormant bindings and scales without requesting values or interpreting flow", () => {
  const document = emptyDocument();
  document.definitions.storage = materializeStarter(catalog, "hydraulic_tank");
  document.root.instances.feed = { ...instance("storage"), appearance: { tag: "TK-1" } };
  for (const [symbol, label] of [
    ["hydraulic_resistance", "Linear resistance"], ["motor", "Motor"], ["fan", "Fan"],
    ["sensor", "Sensor"], ["filter", "Filter"], ["heat_exchanger", "Heat exchanger"],
  ]) {
    assert.equal(equipmentSymbols.get(symbol), label);
    setAppearance(document.definitions.storage, "symbol", symbol);
    const reopened = readDocument(JSON.stringify(document));
    const saved = reopened.definitions.storage;
    assert.equal(equipmentSymbol(saved), symbol);
    assert.equal(equipmentTag(reopened.root.instances.feed), "TK-1");
    assert.equal(matchingStarter(catalog, saved).id, "hydraulic_tank");
    assert.deepEqual(equipmentBinding(saved), { kind: "output", member: "h" });
    assert(!canBindEquipment(saved, equipmentBinding(saved), () => assert.fail("static output lookup")));
    assert(!supportsEquipmentState(symbol));
    for (const flow of [0, 1]) assert.equal(equipmentReading(symbol, flow), "");
    setAppearance(saved, "symbol", "tank");
    assert(canBindEquipment(saved, equipmentBinding(saved), () => "scalar"));
    assert.deepEqual(tankScale(saved), { minimum: 0, maximum: 3, unit: "m" });
    assert.deepEqual(saved, starters.hydraulic_tank);
  }
  for (const symbol of ["pump", "gate_valve", "tank"]) assert(supportsEquipmentState(symbol));
});

test("Default and unknown symbols leave only the symbol override unset, even on a marked starter", () => {
  const document = emptyDocument();
  document.definitions.storage = materializeStarter(catalog, "hydraulic_tank");
  for (const symbol of ["", "future", "__proto__"]) {
    setAppearance(document.definitions.storage, "symbol", symbol);
    const saved = readDocument(JSON.stringify(document)).definitions.storage;
    assert.equal(equipmentSymbol(saved), "");
    assert(!Object.hasOwn(saved.appearance, "symbol"));
    assert(!supportsEquipmentState(symbol));
    assert.equal(equipmentReading(symbol, 1), "");
    assert(!canBindEquipment(saved, equipmentBinding(saved), () => assert.fail("default output lookup")));
    setAppearance(saved, "symbol", "tank");
    assert.deepEqual(saved, starters.hydraulic_tank);
  }
});

test("equipment bindings preserve exact declared names and exclude vector outputs and missing states", () => {
  const model = emptyDocument();
  model.definitions.feed = starters.constant;
  model.definitions.mux = routingDefinition("mux", 1);
  model.definitions.wrapper = {
    kind: "subsystem", inputs: [], outputs: ["vector", "opening / actual"], parameters: {}, initial_state: {},
    graph: { instances: { feed: instance("feed"), mux: instance("mux") },
      connections: [connection(endpoint("feed", "y"), endpoint("mux", "u1"))] },
    bindings: { inputs: {}, outputs: { vector: endpoint("mux", "y"), "opening / actual": endpoint("feed", "y") } },
    appearance: { symbol: "gate_valve", binding: { kind: "output", member: "opening / actual" }, future: true },
  };
  model.definitions.valve = {
    kind: "equation", inputs: [], outputs: ["opening"], parameters: {}, initial_state: { opening: 0 },
    source: "opening' = 0",
    appearance: { symbol: "gate_valve", binding: { kind: "state", member: "missing" } },
  };
  model.definitions.invalid = {
    ...starters.constant, appearance: { symbol: "pump", binding: { kind: "input", member: "u" }, future: 12 },
  };
  const draft = readDocument(JSON.stringify(model));
  const wrapper = draft.definitions.wrapper;
  const shapes = portShapes(draft.definitions);
  const outputShape = (member) => shapes("wrapper", "outputs", member);
  assert(canBindEquipment(wrapper, equipmentBinding(wrapper), outputShape));
  assert(!canBindEquipment(wrapper, { kind: "output", member: "vector" }, outputShape));
  assert(!canBindEquipment(wrapper, { kind: "output", member: "opening" }, outputShape));
  const valve = draft.definitions.valve;
  assert.equal(equipmentBinding(valve).member, "missing");
  assert(!canBindEquipment(valve, equipmentBinding(valve), outputShape));
  assert(canBindEquipment(valve, { kind: "state", member: "opening" }, outputShape));
  assert.deepEqual(draft.definitions.invalid.appearance, { symbol: "pump", future: 12 });
});

test("equipment appearance normalizes recognized fields and preserves extensions", () => {
  assert.equal(equipmentTagValue("   P-101   "), "P-101");
  assert.equal(equipmentTagValue("🛠".repeat(24)), "🛠".repeat(24));
  for (const invalid of [null, 123, "A\nB", "A\u2028B", "🛠".repeat(25)]) {
    assert.equal(equipmentTagValue(invalid), null);
  }
  const model = emptyDocument();
  model.definitions = {
    valid: { ...starters.constant, appearance: { symbol: "pump", future: { a: 1 } } },
    invalid: { ...starters.constant, appearance: { symbol: ["pump"], future: true } },
  };
  model.root.instances = {
    good: { ...instance("valid"), appearance: { tag: "  P-101 ", future: true } },
    blank: { ...instance("valid"), appearance: { tag: "\t ", future: true } },
    bad: { ...instance("invalid"), appearance: { tag: "line\nline" } },
    malformed: { ...instance("invalid"), appearance: ["XV-12"] },
  };
  const draft = readDocument(JSON.stringify(model));
  assert.equal(equipmentSymbol(draft.definitions.valid), "pump");
  assert.deepEqual(draft.definitions.invalid.appearance, { future: true });
  assert.equal(equipmentTag(draft.root.instances.good), "P-101");
  assert.deepEqual(draft.root.instances.blank.appearance, { future: true });
  assert.equal(draft.root.instances.bad.appearance, undefined);
  assert.equal(draft.root.instances.malformed.appearance, undefined);
  setAppearance(draft.definitions.valid, "symbol", "");
  setAppearance(draft.root.instances.good, "tag", "");
  assert.deepEqual(draft.definitions.valid.appearance, { future: { a: 1 } });
  assert.deepEqual(draft.root.instances.good.appearance, { future: true });
});

test("Tank display ranges are finite, optional and independent of execution metadata", () => {
  const raw = { minimum: "-2.5e-3", maximum: "1.5", unit: "🛠".repeat(12) };
  assert.deepEqual(parseTankScale(raw), { minimum: -.0025, maximum: 1.5, unit: raw.unit });
  assert.deepEqual(parseTankScale({ minimum: "0", maximum: "3" }), { minimum: 0, maximum: 3, unit: "" });
  for (const invalid of [null, [], { ...raw, minimum: 0 }, { ...raw, maximum: "0e0\n" },
    { ...raw, minimum: "1e-999" }, { ...raw, maximum: "1e309" }, { ...raw, minimum: raw.maximum },
    { ...raw, minimum: "2" }, { ...raw, unit: "🛠".repeat(13) }, { ...raw, unit: "m\u2028s" },
    { ...raw, unit: "\ud800" }, { ...raw, unit: null }]) {
    assert.throws(() => parseTankScale(invalid), /Tank|tank/);
  }
  const document = emptyDocument();
  const appearance = { symbol: "tank", binding: { kind: "output", member: "y" },
    tank_scale: { minimum: "bad", maximum: "3" }, extension: true };
  document.definitions.tank = { ...starters.constant, appearance };
  const definition = readDocument(JSON.stringify(document)).definitions.tank;
  assert.equal(equipmentSymbol(definition), "tank");
  assert.equal(tankScale(definition), null);
  assert.deepEqual(definition.appearance, appearance);
  setEquipmentBinding(definition, null);
  assert.deepEqual(definition.appearance, { symbol: "tank", extension: true });
  assert.deepEqual(modelWithFeatures(document).features, document.features);
});

test("known Tank source renames keep the scale while source removal clears it", () => {
  const document = emptyDocument();
  const tank = subsystem({ source: instance("constant") }, {}, { level: endpoint("source", "y") });
  const scale = { minimum: "0", maximum: "4", unit: "m" };
  tank.appearance = { symbol: "tank", binding: { kind: "output", member: "level" }, tank_scale: scale, custom: true };
  document.definitions = { tank, constant: starters.constant };
  document.root.instances.basin = instance("tank");
  const rows = subsystemPortRows(tank);
  rows.outputs[0].name = "depth / local";
  commitSubsystemPorts(document, prepareSubsystemPorts(document, "tank", rows));
  assert.deepEqual(tank.appearance.binding, { kind: "output", member: "depth / local" });
  assert.deepEqual(tank.appearance.tank_scale, scale);
  commitSubsystemPorts(document, prepareSubsystemPorts(document, "tank", { inputs: [], outputs: [] }));
  assert.deepEqual(tank.appearance, { symbol: "tank", custom: true });
});

test("equipment tags find exact placed occurrences, survive grouping, and clear only on the pasted placement", () => {
  const model = emptyDocument();
  model.definitions.valve = { ...starters.gain, appearance: { symbol: "gate_valve" } };
  model.definitions.shared = {
    kind: "subsystem", inputs: [], outputs: [], parameters: {}, initial_state: {},
    graph: { instances: { child: { ...instance("valve"), appearance: { tag: "  XV-12 " } } }, connections: [] },
    bindings: { inputs: {}, outputs: {} },
  };
  model.root.instances = {
    "line / A": { ...instance("shared"), appearance: { tag: "Shell A", future: "placement" } },
    "line B": instance("shared"),
  };
  const draft = readDocument(JSON.stringify(model));
  const results = () => findTargets(draft, "xv-12").found;
  assert.deepEqual(results().map(({ target, tag }) => [target, tag]), [
    [{ path: ["line / A", "child"] }, "XV-12"], [{ path: ["line B", "child"] }, "XV-12"],
  ]);
  const copied = copyBlocks(draft.definitions, draft.root,
    new Map([["line / A", { x: 30, y: 40 }]]), new Set(["line / A"]));
  const [{ id, instance: pasted }] = preparePaste(draft.definitions, draft.root, undefined, copied, { x: 0, y: 0 }).blocks;
  assert.deepEqual(pasted.appearance, { future: "placement" });
  assert.equal(pasted.definition, "shared");
  setEntry(draft.root.instances, id, pasted);
  assert.equal(results().length, 3);
  group(draft, draft.root, null, new Set(["line / A"]), "assembly");
  assert.equal(equipmentTag(draft.root.instances.assembly), "");
  assert.equal(equipmentTag(draft.definitions.assembly.graph.instances["line / A"]), "Shell A");
  assert.equal(equipmentTag(draft.definitions.shared.graph.instances.child), "XV-12");
  assert.equal(equipmentSymbol(draft.definitions.valve), "gate_valve");
  assert.deepEqual(results()[0].target.path, ["assembly", "line / A", "child"]);
});

const signalTerminal = (path, side, port) => ({ path, side, port });

function inspectSignal(model, start, budget = 13, resultLimit = 4) {
  const iterator = signalTrace(model, start);
  const result = [];
  for (let slices = 0; slices < 2000; slices += 1) {
    const batch = advanceSignal(iterator, budget, resultLimit);
    assert(batch.work <= budget && batch.events.length <= resultLimit);
    result.push(...batch.events);
    if (batch.done) return { result, slices: slices + 1 };
  }
  assert.fail("signal trace did not terminate");
}

test("one vector trace follows both levels of aliases and bindings but stops at each receiving terminal", () => {
  const model = emptyDocument();
  const subsystem = (inputs, outputs, instances, bindings, connections = []) =>
    ({ kind: "subsystem", inputs, outputs, parameters: {}, initial_state: {},
      graph: { instances, connections }, bindings });
  model.definitions = {
    mux: routingDefinition("mux", 2), demux: routingDefinition("demux", 2),
    scope: scopeDefinition(2), gain: starters.gain,
    innerSource: subsystem([], ["a.b"], { mux: instance("mux") },
      { inputs: {}, outputs: { "a.b": endpoint("mux", "y") } }),
    outerSource: subsystem([], ["vector / out"], { "inner / source": instance("innerSource") },
      { inputs: {}, outputs: { "vector / out": endpoint("inner / source", "a.b") } }),
    innerSink: subsystem(["inner in"], [], { ["__proto__"]: instance("scope"), demux: instance("demux"),
      gain: instance("gain"), after: instance("scope") },
      { inputs: { "inner in": [endpoint("__proto__", "in1"), endpoint("__proto__", "in2"), endpoint("demux", "u")] },
        outputs: {} }, [connection(endpoint("demux", "y1"), endpoint("gain", "u")),
        connection(endpoint("gain", "y"), endpoint("after", "in1"))]),
    outerSink: subsystem(["bus"], [], { "inner.sink": instance("innerSink") },
      { inputs: { bus: [endpoint("inner.sink", "inner in")] }, outputs: {} }),
  };
  model.root.instances = { left: instance("outerSource"), right: instance("outerSink"), sibling: instance("outerSink") };
  model.root.connections = [connection(endpoint("left", "vector / out"), endpoint("right", "bus"))];
  const source = signalTerminal(["left", "inner / source", "mux"], "outputs", "y");
  const toScope = signalTerminal(["right", "inner.sink", "__proto__"], "inputs", "in2");
  const { result, slices } = inspectSignal(model, toScope);
  assert(slices > 1);
  assert.deepEqual(result[0].source, source);
  assert.deepEqual(result[0].upstream[0], toScope);
  assert.deepEqual(inspectSignal(model, source).result.slice(1), result.slice(1));
  assert.deepEqual(result.filter(row => row.role === "boundary").map(row => signalKey(row.target)), [
    signalTerminal(["left", "inner / source"], "outputs", "a.b"),
    signalTerminal(["left"], "outputs", "vector / out"),
    signalTerminal(["right"], "inputs", "bus"),
    signalTerminal(["right", "inner.sink"], "inputs", "inner in"),
  ].map(signalKey));
  assert.deepEqual(result.filter(row => row.role === "receiver").map(row => signalKey(row.target)), [
    signalTerminal(["right", "inner.sink", "__proto__"], "inputs", "in1"), toScope,
    signalTerminal(["right", "inner.sink", "demux"], "inputs", "u"),
  ].map(signalKey));
  const demuxOutput = signalTerminal(["right", "inner.sink", "demux"], "outputs", "y1");
  assert.deepEqual(inspectSignal(model, demuxOutput).result, [{ source: demuxOutput, upstream: [demuxOutput] }, {
    target: signalTerminal(["right", "inner.sink", "gain"], "inputs", "u"), role: "receiver",
  }]);
});

test("signal traversal resumes through narrow work slices, reports invalid paths, and terminates alias recursion", () => {
  const model = emptyDocument();
  model.definitions.source = starters.constant;
  model.definitions.scope = scopeDefinition(1);
  model.root.instances.feed = instance("source");
  for (let i = 0; i < 75; i++) {
    model.root.instances[i] = instance("scope");
    model.root.connections.push(connection(endpoint("feed", "y"), endpoint(String(i), "in1")));
  }
  const source = signalTerminal(["feed"], "outputs", "y");
  const result = inspectSignal(model, source, 2, 1);
  assert.equal(result.result.slice(1).length, 75);
  assert(result.slices > 24);
  assert.deepEqual(inspectSignal(model, signalTerminal(["missing"], "inputs", "in1")).result, [{ incomplete: true }]);
  model.root.connections = [connection(endpoint("feed", "y"), endpoint("not here", "in1"))];
  assert.deepEqual(inspectSignal(model, source).result, [{ source, upstream: [source] }, { incomplete: true }]);
  model.definitions.recursion = {
    kind: "subsystem", inputs: ["u"], outputs: ["y"], parameters: {}, initial_state: {},
    graph: { instances: { self: instance("recursion") }, connections: [] },
    bindings: { inputs: { u: [endpoint("self", "u")] }, outputs: { y: endpoint("self", "y") } },
  };
  model.root.instances.loop = instance("recursion");
  model.root.connections = [connection(endpoint("feed", "y"), endpoint("loop", "u"))];
  assert.equal(inspectSignal(model, source).result.at(-1).incomplete, true);
  assert.deepEqual(inspectSignal(model, signalTerminal(["loop"], "outputs", "y")).result, [{ incomplete: true }]);
});

test("local signal projection follows one exact occurrence without expanding sibling fan-out", () => {
  const model = emptyDocument();
  model.definitions = { source: starters.constant, scope: scopeDefinition(1) };
  for (let depth = 0; depth < 18; depth++) {
    const child = depth ? String(depth - 1) : "scope";
    const port = depth ? "bus" : "in1";
    model.definitions[depth] = {
      kind: "subsystem", inputs: ["bus"], outputs: [], parameters: {}, initial_state: {},
      graph: { instances: { a: instance(child), b: instance(child) }, connections: [] },
      bindings: { inputs: { bus: [endpoint("a", port), endpoint("b", port)] }, outputs: {} },
    };
  }
  model.root.instances = { feed: instance("source"), first: instance("17"), second: instance("17") };
  model.root.connections = ["first", "second"].map(to => connection(endpoint("feed", "y"), endpoint(to, "bus")));
  const source = signalTerminal(["feed"], "outputs", "y");
  const path = ["second", ...Array.from({ length: 17 }, () => "b")];
  const projected = advanceSignal(localSignalTrace(model, source, path), 512, 3);
  assert.equal(projected.done, true);
  assert.deepEqual(projected.events.map(event => event.target), ["a", "b"].map(id =>
    signalTerminal([...path, id], "inputs", "in1")));
});

test("signal traversal reports duplicate drivers from an output as well as from the receiving input", () => {
  const model = emptyDocument();
  model.definitions = { source: starters.constant, gain: starters.gain };
  model.root.instances = { alpha: instance("source"), beta: instance("source"), g: instance("gain"), h: instance("gain") };
  model.root.connections = [["alpha", "g"], ["beta", "g"], ["beta", "h"]].map(([from, to]) =>
    connection(endpoint(from, "y"), endpoint(to, "u")));
  const alpha = signalTerminal(["alpha"], "outputs", "y");
  const input = signalTerminal(["g"], "inputs", "u");
  assert.deepEqual(inspectSignal(model, alpha).result.slice(1), [{ target: input, role: "receiver", incomplete: true }]);
  assert.deepEqual(inspectSignal(model, input).result, [{ incomplete: true }]);
  assert.deepEqual(advanceSignal(localSignalTrace(model, alpha, []), 100, 5).events,
    [{ target: input, role: "receiver", incomplete: true }]);
});

test("Find keeps occurrence segments and terminal sides distinct through shared definitions", () => {
  const model = emptyDocument();
  model.definitions.leaf = { ...starters.gain, inputs: ["same.name"], outputs: ["same.name"] };
  model.definitions.shared = {
    kind: "subsystem", inputs: [], outputs: [], parameters: {}, initial_state: {},
    graph: { instances: { ["inner.name"]: instance("leaf"), ["__proto__"]: instance("leaf") }, connections: [] },
    bindings: { inputs: {}, outputs: {} },
  };
  model.root.instances = {
    "axis / A": instance("shared"), "axis B": instance("shared"), "axis B / inner.name": instance("leaf"),
  };
  const query = findTargets(model, "axis B / inner.name");
  const leaf = query.found.filter(({ target }) => !target.side);
  assert.deepEqual(leaf.map(({ target }) => target.path), [["axis B", "inner.name"], ["axis B / inner.name"]]);
  assert.notEqual(...leaf.map(({ label }) => label));
  assert.equal(leaf[0].label, occurrenceLabel(["axis B", "inner.name"]));
  const ports = findTargets(model, "same.name", ["axis / A"]).found;
  assert.deepEqual(ports.map(({ target }) => [target.path.at(-1), target.side]), [
    ["__proto__", "inputs"], ["__proto__", "outputs"], ["inner.name", "inputs"], ["inner.name", "outputs"],
  ]);
  assert.deepEqual(resolveTarget(model, {
    path: ["axis B", "inner.name"], side: "outputs", port: "same.name",
  }).scope, ["axis B"]);
  assert.equal(resolveTarget(model, { path: ["axis B", "inner.name"], side: "outputs", port: "other" }), null);
  assert.equal(resolveTarget(model, { path: ["constructor"] }), null);
  assert.equal(resolveTarget(model, { kind: "graph", path: ["axis B / inner.name"] }), null);
});

test("Find bounds repeated occurrence work, terminals and results without following recursive definitions", () => {
  const model = emptyDocument();
  model.definitions.leaf = starters.gain;
  for (let depth = 0; depth < 18; depth++) {
    const child = depth ? String(depth - 1) : "leaf";
    model.definitions[depth] = {
      kind: "subsystem", inputs: [], outputs: [], parameters: {}, initial_state: {},
      graph: { instances: { a: instance(child), b: instance(child) }, connections: [] },
      bindings: { inputs: {}, outputs: {} },
    };
  }
  model.root.instances = { plant: instance("17") };
  const budget = { instances: 300, ports: 400, results: 6 };
  const first = findTargets(model, "output y", [], budget);
  assert.equal(first.truncated, true);
  assert.equal(first.found.length, 6);
  assert.deepEqual(findTargets(model, "output y", [], budget), first);
  assert.equal(findTargets(model, "missing", [], { ...budget, ports: 1 }).truncated, true);
  assert.equal(findTargets(model, "missing", [], { ...budget, instances: 5 }).truncated, true);
  model.definitions[17].graph.instances.a = instance("17");
  delete model.definitions[17].graph.instances.b;
  assert.deepEqual(findTargets(model, "missing"), { found: [], truncated: false });
  assert.equal(resolveTarget(model, { kind: "graph", path: ["plant", "a"] }), null);
});

test("Back view validation strips vanished terminals and skips deleted occurrences before their IDs can be reused", () => {
  const model = emptyDocument();
  model.definitions.gain = starters.gain;
  model.root.instances = { a: instance("gain"), b: instance("gain") };
  const view = { path: [], selected: ["a", "b"], focus: { path: ["a"], side: "inputs", port: "u" },
    zoom: 1.5, scroll: [78, 91], presentation: "compact" };
  assert.deepEqual(revalidateView(model, view), view);
  const stale = { ...view, selected: ["a"] };
  delete model.root.instances.a;
  assert.equal(revalidateView(model, stale), null);
  const kept = revalidateView(model, view);
  model.root.instances.a = instance("gain");
  assert.deepEqual(kept, { ...view, selected: ["b"], focus: null });
  assert.deepEqual(revalidateView(model, kept), kept);
});

test("diagram zoom converts scrolled client coordinates and keeps the viewport center", () => {
  const scale = { x: 1.5, y: 1.5 };
  const scrolledRect = { left: -300, top: -150, width: 900, height: 600 };
  const center = diagramPoint({ x: 150, y: 75 }, scrolledRect, scale);
  assert.deepEqual(center, { x: 300, y: 150 });
  assert.deepEqual(centeredScroll(center, 1.5, 300, 150), { left: 300, top: 150 });
  assert.deepEqual(centeredScroll(center, 1, 300, 150), { left: 150, top: 75 });
  assert.deepEqual(diagramPoint({ x: -900, y: 700 }, scrolledRect, scale, true), { x: 0, y: 400 });
  assert.deepEqual(diagramPoint({ x: 70, y: 37 },
    { left: -80, top: -38, width: 300, height: 200 }, { x: 0.5, y: 0.5 }), center);
});

test("a fitted viewport distinguishes resize and clamping from deliberate scrolling", () => {
  const fitted = { width: 800, height: 530, left: 12.5, top: 19 };
  const viewport = { clientWidth: 800, clientHeight: 530, scrollLeft: 12.5, scrollTop: 19 };
  assert.equal(fitChange(null, viewport), null);
  assert.equal(fitChange(fitted, viewport), null);
  assert.equal(fitChange(fitted, { ...viewport, clientWidth: 0, scrollLeft: 0 }), null);
  assert.equal(fitChange(fitted, { ...viewport, clientHeight: 0, scrollTop: 0 }), null);
  assert.equal(fitChange(fitted, { ...viewport, clientWidth: 390, scrollLeft: 82 }), "resize");
  assert.equal(fitChange(fitted, { ...viewport, clientHeight: 583, scrollTop: 0 }), "resize");
  assert.equal(fitChange(fitted, { ...viewport, scrollLeft: 13 }), "scroll");
  assert.equal(fitChange(fitted, { ...viewport, scrollTop: 20 }), "scroll");
});

test("fit uses both graph dimensions without magnifying or zooming below 25 percent", () => {
  const chain = { left: 30, top: 15, right: 3840, bottom: 130 };
  assert.deepEqual(boundsCenter(chain), { x: 1935, y: 72.5 });
  assert.equal(fitZoom(chain, 1240, 420), 0.32);
  assert.equal(fitZoom(chain, 1240, 30), 0.26);
  assert.equal(fitZoom(chain, 310, 420), 0.25);
  assert.equal(fitZoom(null, 310, 420), 1);
  assert.equal(fitZoom(chain, 5000, 420), 1);
  assert.equal(stepZoom(0.32, 1), 0.33);
  assert.equal(stepZoom(0.32, -1), 0.25);
  assert.equal(stepZoom(2, 1), 2);
  assert.equal(stepZoom(0.25, -1), 0.25);
});

test("Fit reserves equal routing margins even at the diagram origin", () => {
  const bounds = { left: 0, top: 0, right: 940, bottom: 344 };
  const margin = { x: 30, y: 28 };
  assert.equal(fitZoom(bounds, 800, 500, margin), .8);
  assert.equal(fitZoom(bounds, 1100, 300, margin), .75);
  assert.equal(fitZoom(bounds, 160, 300, margin), .25);
  assert.equal(fitZoom(bounds, 1366, 660, margin), 1);
  assert.deepEqual(boundsCenter(bounds), { x: 470, y: 172 });
});

test("the motor's outer feedback track stays inside a fitted viewport", () => {
  const bounds = { left: 34, top: 35, right: 1172, bottom: 465 };
  for (const [width, expected] of [[320, .26], [780, .64], [1366, 1]]) {
    const scale = fitZoom(bounds, width, 600, fitMargin);
    assert.equal(scale, expected);
    const offset = centeredScroll(boundsCenter(bounds), scale, width, 600);
    const left = Math.ceil(Math.max(0, -offset.left));
    const surface = Math.max(bounds.right + 36, width / scale);
    const edge = fitRoutingWidth(surface, [bounds], scale, left);
    assert(edge >= bounds.right + 36);
    assert(left + (edge - 4) * scale <= width);
    assert.equal(fitRoutingWidth(surface, [bounds], scale), surface);
  }
});

test("Fit clears a bottom tool covering a card and keeps the scale for an empty corner", () => {
  const margin = { x: 30, y: 28 };
  const tools = [{ left: 598, top: 250, right: 834, bottom: 302 }];
  const bounds = { left: 32, top: 35, right: 984, bottom: 352, cards: [
    { left: 32, top: 35, right: 226, bottom: 134 },
    { left: 790, top: 253, right: 984, bottom: 352 },
  ] };
  assert.equal(fitZoom(bounds, 844, 304, margin), .81);
  assert.equal(fitZoom(bounds, 844, 304, margin, tools), .61);
  const reversed = { ...bounds, cards: [
    { left: 32, top: 253, right: 226, bottom: 352 },
    { left: 790, top: 35, right: 984, bottom: 134 },
  ] };
  assert.equal(fitZoom(reversed, 844, 304, margin, tools), .81);
  assert.equal(fitZoom(bounds, 844, 304, margin, [{ ...tools[0], top: 152, left: 422 }]), .25);
});

test("placing in Fit padding translates the active layout and origin together", () => {
  const layout = new Map([["s", { x: 10, y: 0 }], ["g", { x: 350.5, y: 155 }]]);
  const origin = { x: -350.5, y: -142 };
  const scale = .5;
  const point = diagramPoint({ x: 10, y: 5 }, { left: -origin.x * scale, top: -origin.y * scale },
    { x: scale, y: scale });
  const plan = planPlacement(point, layout);
  assert.deepEqual(plan.position, { x: 0, y: 0 });
  assert.deepEqual(plan.shift, { x: 330.5, y: 132 });
  assert.deepEqual(plan.layout.get("s"), { x: 340.5, y: 132 });
  assert.deepEqual(plan.layout.get("g"), { x: 681, y: 287 });
  assert.deepEqual(layout.get("s"), { x: 10, y: 0 });
  const next = { x: origin.x + plan.shift.x, y: origin.y + plan.shift.y };
  assert.equal((plan.position.x - next.x) * scale, 10);
  assert.equal((plan.position.y - next.y) * scale, 5);
  assert.equal((plan.layout.get("g").x - next.x) * scale, (layout.get("g").x - origin.x) * scale);
  assert.equal((plan.layout.get("g").y - next.y) * scale, (layout.get("g").y - origin.y) * scale);
});

test("placement keeps valid coordinates and refuses a shift past the saved limit without clipping", () => {
  const layout = new Map([["a", { x: 0, y: 5 }], ["b", { x: maxLayoutCoordinate, y: 10 }]]);
  const point = { x: 2.5, y: 15 };
  assert.deepEqual(planPlacement(point, layout), { position: point, layout });
  assert.equal(planPlacement({ x: -1, y: 0 }, layout), null);
  assert.equal(planPlacement({ x: 0, y: maxLayoutCoordinate + 1 }, layout), null);
  assert.deepEqual(layout.get("a"), { x: 0, y: 5 });
  const vertical = planPlacement({ x: 50, y: -20 }, layout);
  assert.deepEqual(vertical.position, { x: 50, y: 0 });
  assert.deepEqual(vertical.layout.get("b"), { x: maxLayoutCoordinate, y: 30 });
});

test("panning follows both axes and measures movement from the original scroll", () => {
  const start = { x: 200, y: 90, left: 300, top: 220 };
  assert.deepEqual(panScroll(start, { x: 239, y: 31 }, { x: 1, y: 1 }), { left: 261, top: 279 });
  assert.deepEqual(panScroll(start, { x: 160, y: 130 }, { x: 2, y: 2 }), { left: 320, top: 200 });
  assert.deepEqual(panScroll(start, start, { x: 1, y: 1 }), { left: start.left, top: start.top });
});

test("focus adds only the viewport space needed to center an edge selection", () => {
  assert.deepEqual(focusPadding({ left: 500, top: 10 }, 600, 400, 3000, 1000),
    { left: 0, top: 0, right: 0, bottom: 0 });
  assert.deepEqual(focusPadding({ left: -29.5, top: 710.5 }, 600, 400, 3000, 1000),
    { left: 30, top: 0, right: 0, bottom: 111 });
  assert.deepEqual(focusPadding({ left: 2700.5, top: -44.5 }, 600, 400, 3000, 1000),
    { left: 0, top: 45, right: 301, bottom: 0 });
  const padded = { left: 210, top: 130, right: 0, bottom: 0 };
  assert.deepEqual(focusPadding({ left: -50, top: -20 }, 600, 400, 3000, 1000, padded), padded);
});

test("points in Focus margins convert to placement coordinates and can still be clipped for marquee", () => {
  const area = { left: -300, top: -150, width: 900, height: 600 };
  const scale = { x: 1.5, y: 1.5 };
  const bottomRight = { x: 630, y: 495 };
  assert.deepEqual(diagramPoint(bottomRight, area, scale), { x: 620, y: 430 });
  assert.deepEqual(diagramPoint(bottomRight, area, scale, true), { x: 600, y: 400 });
  const topLeft = { x: -330, y: -195 };
  assert.deepEqual(diagramPoint(topLeft, area, scale), { x: -20, y: -30 });
  assert.deepEqual(diagramPoint(topLeft, area, scale, true), { x: 0, y: 0 });
});

function layoutMetrics(graph, definitions) {
  const offsets = (definition, side) => new Map(portNames(definition, side)
    .map((name, order) => [name, { order, y: 80 + 26 * order }]));
  return new Map(Object.entries(graph.instances).map(([id, block]) => {
    const definition = definitions[block.definition];
    const inputs = offsets(definition, "inputs");
    const outputs = offsets(definition, "outputs");
    return [id, {
      inputs, outputs, width: 194, height: 73 + 26 * Math.max(1, inputs.size, outputs.size),
      scope: definition.operation === "scope",
    }];
  }));
}

function assertLayoutRoom(positions, metrics, overlappingAnchors = new Set()) {
  const rectangles = [...positions].map(([id, { x, y }]) => {
    const { width, height } = metrics.get(id);
    assert(x >= 0 && x <= maxLayoutCoordinate && y >= 0 && y <= maxLayoutCoordinate);
    return { id, left: x, top: y, right: x + width, bottom: y + height };
  });
  for (const [index, a] of rectangles.entries()) {
    for (const b of rectangles.slice(index + 1)) {
      if (overlappingAnchors.has(a.id) && overlappingAnchors.has(b.id)) continue;
      assert(!rectanglesOverlap(a, b), `${a.id} and ${b.id} overlap`);
    }
  }
}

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
  assert.equal(numericText(-0), "-0");
  assert.equal(numericText(0), "0");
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
  const layout = arrangeGraph(wrapper.graph, layoutMetrics(wrapper.graph, definitions));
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

test("draft history restores both independent layouts with their root and nested graph keys", () => {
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
  const compactRoot = new Map([["right", {x: 40, y: 52}]]);
  const compactInner = new Map([["__proto__", {x: 20, y: 41.75}]]);
  const layouts = {
    full: new WeakMap([[model.root, rootLayout], [inner, innerLayout]]),
    compact: new WeakMap([[model.root, compactRoot], [inner, compactInner]]),
  };
  const saved = captureDraft(model, layouts);
  rootLayout.get("left").x = 99;
  innerLayout.delete("__proto__");
  compactRoot.delete("right");
  compactInner.get("__proto__").y = 29;
  delete model.root.instances.right;
  const restored = restoreDraft(saved);
  assert.deepEqual(restored.draft.root.instances.right, instance("shared / PI"));
  const restoredInner = restored.draft.definitions["shared / PI"].graph;
  for (const table of Object.values(restored.layouts)) {
    assert.equal(table.has(model.root), false);
    assert.equal(table.has(inner), false);
  }
  assert.deepEqual(restored.layouts.full.get(restored.draft.root).get("left"), {x: 28.5, y: 31});
  assert.deepEqual(restored.layouts.full.get(restoredInner).get("__proto__"), {x: 58, y: 88});
  assert.deepEqual(restored.layouts.compact.get(restored.draft.root).get("right"), {x: 40, y: 52});
  assert.deepEqual(restored.layouts.compact.get(restoredInner).get("__proto__"), {x: 20, y: 41.75});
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
  const ids = [
    "pump A", "pump  A", String.raw`pump\u0020\u0020A`, "pump\tA", String.raw`pump\tA`, "pump\n", "channel/1",
    "Pump / assembly", "Pump  / assembly", " Pump / assembly ", "Pump\t / assembly", String.raw`Pump\u0020/ assembly`,
  ];
  const labels = ids.map(identifierLabel);
  assert.equal(labels[0], "pump A");
  assert.equal(labels[1], String.raw`"pump\u0020\u0020A"`);
  assert.equal(labels[7], '"Pump / assembly"');
  assert.equal(labels[8], String.raw`"Pump\u0020\u0020/ assembly"`);
  assert.equal(labels[9], String.raw`"\u0020Pump / assembly\u0020"`);
  assert.equal(labels[10], String.raw`"Pump\t\u0020/ assembly"`);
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
    compact: {
      root: {
        ["__proto__"]: { x: 7, y: 1 }, fractional: { x: 90.125, y: 7 },
        huge: { x: 1_000_001, y: 60 }, removed: { x: 1, y: 2 },
      },
      subsystems: {
        "shared / definition": { "inside / block": { x: 24, y: 75 } },
        distinct: { "inside / block": ["90", 63] },
        ["__proto__"]: { ["__proto__"]: { x: 14, y: 20 } },
        deleted: { "inside / block": { x: 1, y: 2 } },
      },
    },
  };
  const layouts = restoreLayouts(model, JSON.parse(JSON.stringify(saved)));
  const root = layouts.full.get(model.root);
  assert.deepEqual(root.get("__proto__"), { x: 0, y: 1_000_000 });
  assert.deepEqual(root.get("fractional"), { x: 56.5, y: 10.25 });
  for (const id of ["huge", "negative", "nullPoint", "missing", "stringPoint"]) {
    assert.equal(root.has(id), false);
  }
  assert.equal(root.has("removed"), false);
  assert.deepEqual(layouts.full.get(shared.graph).get("inside / block"), { x: 92, y: 26 });
  assert.deepEqual(layouts.full.get(distinct.graph).get("inside / block"), { x: 150, y: 170 });
  assert.deepEqual(layouts.compact.get(shared.graph).get("inside / block"), { x: 24, y: 75 });
  assert.equal(layouts.compact.has(distinct.graph), false);
  const serialized = saveLayout(model, layouts);
  assert.deepEqual(serialized.subsystems["__proto__"]["__proto__"], { x: 200, y: 210 });
  assert.deepEqual(Object.keys(serialized.subsystems).sort(), ["__proto__", "distinct", "shared / definition"]);
  assert.deepEqual(serialized.root.fractional, { x: 56.5, y: 10.25 });
  assert.equal(Object.hasOwn(serialized.root, "removed"), false);
  assert.deepEqual(serialized.compact.root, {
    ["__proto__"]: { x: 7, y: 1 }, fractional: { x: 90.125, y: 7 },
  });
  assert.deepEqual(serialized.compact.subsystems["__proto__"]["__proto__"], { x: 14, y: 20 });
  assert.deepEqual(Object.keys(serialized.compact.subsystems).sort(), ["__proto__", "shared / definition"]);
  const completed = arrangeGraph(model.root, layoutMetrics(model.root, model.definitions), root);
  assert.equal(completed.size, Object.keys(model.root.instances).length);
  for (const [id, point] of root) assert.deepEqual(completed.get(id), point);
  for (const candidate of [undefined, null, [], { root: null, subsystems: [] }]) {
    const empty = restoreLayouts(model, candidate);
    for (const table of Object.values(empty)) {
      assert.equal(table.has(model.root), false);
      assert.equal(table.has(shared.graph), false);
    }
  }
  for (const compact of [undefined, null, "invalid", [], { root: [], subsystems: false }]) {
    const legacy = restoreLayouts(model, { ...saved, compact });
    assert.equal(legacy.compact.has(model.root), false);
    assert.deepEqual(saveLayout(model, legacy), { root: serialized.root, subsystems: serialized.subsystems });
  }
});

test("layout uses measured port heights and packs missing cards around untouched anchors", () => {
  const definitions = { source: starters.constant, gain: starters.gain, state: starters.integrator };
  const graph = {
    instances: { source: instance("source"), gain: instance("gain"), state: instance("state") },
    connections: [
      connection(endpoint("source", "y"), endpoint("gain", "u")),
      connection(endpoint("gain", "y"), endpoint("state", "u")),
    ],
  };
  const metrics = layoutMetrics(graph, definitions);
  metrics.get("gain").width = 240;
  metrics.get("gain").outputs.get("y").y = 96;
  metrics.get("state").inputs.get("u").y = 70;
  const arranged = arrangeGraph(graph, metrics);
  const [source, gain, state] = ["source", "gain", "state"].map((id) => arranged.get(id));
  assert(gain.x > source.x + metrics.get("source").width);
  assert(state.x > gain.x + metrics.get("gain").width);
  assert.equal(source.y, gain.y);
  assert.equal(gain.y + 96, state.y + 70);
  assertLayoutRoom(arranged, metrics);

  const anchors = new Map([["gain", { x: state.x + 0.25, y: state.y }], ["source", { ...state }]]);
  const filled = arrangeGraph(graph, metrics, anchors);
  for (const [id, position] of anchors) assert.deepEqual(filled.get(id), position);
  assertLayoutRoom(filled, metrics, new Set(anchors.keys()));
});

test("feedback layout follows the first receiving port, puts a matched Scope below it and moves a side source closer", () => {
  const definitions = {
    source: starters.constant, sum: starters.signed_sum, gain: starters.gain, scope: scopeDefinition(2),
  };
  const graph = {
    instances: {
      "A load": instance("source"), "Z reference": instance("source"), error: instance("sum"),
      control: instance("gain"), plant: instance("sum"), scope: instance("scope"),
    },
    connections: [
      connection(endpoint("A load", "y"), endpoint("plant", "b")),
      connection(endpoint("Z reference", "y"), endpoint("error", "a")),
      connection(endpoint("error", "y"), endpoint("control", "u")),
      connection(endpoint("control", "y"), endpoint("plant", "a")),
      connection(endpoint("plant", "y"), endpoint("error", "b")),
      connection(endpoint("plant", "y"), endpoint("scope", "in1")),
      connection(endpoint("Z reference", "y"), endpoint("scope", "in2")),
    ],
  };
  const metrics = layoutMetrics(graph, definitions);
  const arranged = arrangeGraph(graph, metrics);
  const [reference, error, control, plant, scope, load] = ["Z reference", "error", "control", "plant", "scope", "A load"]
    .map((id) => arranged.get(id));
  assert(reference.x < error.x && error.x < control.x && control.x < plant.x);
  assert.equal(scope.x, error.x);
  assert(scope.y > error.y + metrics.get("error").height);
  assert.equal(load.x, control.x);
  assert(load.y > control.y + metrics.get("control").height);
  assertLayoutRoom(arranged, metrics);
  assert.deepEqual(arrangeGraph({ ...graph, connections: graph.connections.toReversed() }, new Map([...metrics].reverse())), arranged);
});

test("layout handles source-free feedback, self-connections, and disconnected cards", () => {
  const definitions = { gain: starters.gain, sum: starters.signed_sum, source: starters.constant };
  const graph = {
    instances: { c: instance("sum"), b: instance("gain"), a: instance("gain"), isolated: instance("source") },
    connections: [
      connection(endpoint("a", "y"), endpoint("b", "u")),
      connection(endpoint("b", "y"), endpoint("c", "a")),
      connection(endpoint("c", "y"), endpoint("a", "u")),
      connection(endpoint("c", "y"), endpoint("c", "b")),
    ],
  };
  const metrics = layoutMetrics(graph, definitions);
  const arranged = arrangeGraph(graph, metrics);
  assert(arranged.get("a").x < arranged.get("b").x && arranged.get("b").x < arranged.get("c").x);
  assertLayoutRoom(arranged, metrics);
  assert.deepEqual(arrangeGraph(emptyGraph(), new Map()), new Map());
});

test("unmatched Scopes trail a terminal processing card and align its input across different channel counts", () => {
  for (const count of [1, 2]) {
    const definitions = { source: starters.sine, gain: starters.gain, scope: scopeDefinition(count) };
    const graph = {
      instances: { source: instance("source"), gain: instance("gain"), scope: instance("scope") },
      connections: [
        connection(endpoint("source", "y"), endpoint("gain", "u")),
        connection(endpoint("gain", "y"), endpoint("scope", `in${count}`)),
      ],
    };
    if (count === 2) graph.connections.push(connection(endpoint("source", "y"), endpoint("scope", "in1")));
    const metrics = layoutMetrics(graph, definitions);
    const arranged = arrangeGraph(graph, metrics);
    const { x, y } = arranged.get("gain");
    const scope = arranged.get("scope");
    assert(scope.x > x + metrics.get("gain").width);
    assert.equal(y + 80, scope.y + 80 + 26 * (count - 1));
    assertLayoutRoom(arranged, metrics);

    const second = { ...graph, instances: { ...graph.instances, another: instance("scope") },
      connections: [...graph.connections, connection(endpoint("gain", "y"), endpoint("another", `in${count}`))] };
    const moreMetrics = layoutMetrics(second, definitions);
    const more = arrangeGraph(second, moreMetrics);
    assert.equal(more.get("another").x, scope.x);
    assert.equal(more.get("another").y, scope.y);
    assertLayoutRoom(more, moreMetrics);
  }
});

test("layout keeps a large sparse chain in forward order", () => {
  const definitions = { gain: starters.gain };
  const graph = emptyGraph();
  for (let i = 0; i < 1200; i++) {
    graph.instances[i] = instance("gain");
    if (i > 0) graph.connections.push(connection(endpoint(String(i - 1), "y"), endpoint(String(i), "u")));
  }
  const metrics = layoutMetrics(graph, definitions);
  const arranged = arrangeGraph(graph, metrics);
  assert.equal(arranged.size, 1200);
  for (let i = 1; i < 1200; i++) {
    const a = arranged.get(String(i - 1)), b = arranged.get(String(i));
    assert(b.x >= a.x + 194 && b.x <= maxLayoutCoordinate);
    assert.equal(a.y, b.y);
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

const wireCard = (left, right, top, bottom) => ({ left, right, top, bottom });
const wireOutput = (card, y) => ({ card, x: card.right - 5, y });
const wireInput = (card, y) => ({ card, x: card.left + 5, y });
const wireKey = (instance, port) => JSON.stringify([instance, port]);
const routeConnection = (source, destination, from, to, { tap = false, vector = false } = {}) =>
  ({ source, destination, from, to, tap, vector });

function clearWires(nets, cards) {
  for (const net of nets) {
    for (const { vertical, at, lo, hi } of net.segments) {
      for (const { left, top, right, bottom } of cards) {
        const blocked = vertical
          ? left < at && at < right && lo < bottom && hi > top
          : top < at && at < bottom && lo < right && hi > left;
        assert(!blocked, `wire ${net.source} enters a card`);
      }
    }
    for (const { tip } of net.targets) {
      assert(net.segments.some(({ vertical, at, lo, hi }) =>
        !vertical && at === tip.y && lo < tip.x && hi === tip.x), "input has a horizontal approach from the left");
    }
  }
}

function checkBranches(net) {
  const points = new Map();
  const add = (x, y) => points.set(JSON.stringify([x, y]), { x, y });
  const horizontal = net.segments.filter(({ vertical }) => !vertical);
  const vertical = net.segments.filter(({ vertical }) => vertical);
  for (const h of horizontal) {
    add(h.lo, h.at);
    add(h.hi, h.at);
    for (const v of vertical) {
      if (h.lo <= v.at && v.at <= h.hi && v.lo <= h.at && h.at <= v.hi) add(v.at, h.at);
    }
  }
  for (const v of vertical) {
    add(v.at, v.lo);
    add(v.at, v.hi);
  }
  const leaves = [];
  const branches = [];
  for (const point of points.values()) {
    let degree = 0;
    for (const segment of net.segments) {
      const [at, along] = segment.vertical ? [point.x, point.y] : [point.y, point.x];
      if (at === segment.at && segment.lo <= along && along <= segment.hi) {
        degree += Number(segment.lo < along) + Number(along < segment.hi);
      }
    }
    if (degree === 1) leaves.push(point);
    if (degree >= 3) branches.push(point);
  }
  const ordered = (points) => [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  assert.deepEqual(ordered(leaves), ordered([net.terminal.tip, ...net.targets.map(({ tip }) => tip)]));
  assert.deepEqual(ordered(branches), ordered(net.junctions));
  // A tree with this number of terminal leaves has at most N-2 branch vertices.
  assert(branches.length <= net.targets.length - 1);
}

test("orthogonal routing keeps an aligned cascade direct and routes returns outside the cards", () => {
  const controller = wireCard(530, 724, 28, 150);
  const plant = wireCard(530, 724, 174, 295);
  const error = wireCard(275, 469, 28, 150);
  const force = wireCard(275, 469, 184, 305);
  const cards = [controller, plant, error, force];
  const picked = [
    routeConnection("error", "controller", wireOutput(error, 102), wireInput(controller, 102)),
    routeConnection("position", "feedback", wireOutput(plant, 231), wireInput(error, 128)),
    routeConnection("command", "force", wireOutput(controller, 102), wireInput(force, 258)),
  ];

  const routed = routeNets(picked, cards, 1000, 450);
  const forward = routed.find(({ source }) => source === "error");
  assert.deepEqual(forward.segments, [{ vertical: false, at: 102, lo: 469, hi: 530, gaps: [] }]);
  clearWires(routed, cards);
  for (const net of routed) checkBranches(net);
  assert.deepEqual(routeNets([...picked].reverse(), cards, 1000, 450), routed);
});

test("a Scope branch goes around its direct sibling signal when a clear path exists", () => {
  const source = wireCard(34, 228, 54, 153);
  const gain = wireCard(270, 464, 54, 153);
  const scope = wireCard(506, 700, 28, 153);
  const connections = [
    routeConnection("wave", "gain", wireOutput(source, 134), wireInput(gain, 134)),
    routeConnection("wave", "input 1", wireOutput(source, 134), wireInput(scope, 108), { tap: true }),
    routeConnection("scaled", "input 2", wireOutput(gain, 134), wireInput(scope, 134), { tap: true }),
  ];
  for (const upperTrackBlocked of [false, true]) {
    const cards = [source, gain, scope];
    if (upperTrackBlocked) cards.push(wireCard(262, 506, 0, 54));
    const nets = routeNets(connections, cards, 740, 320);
    const { segments } = nets.find(({ source }) => source === "scaled");
    assert.deepEqual(segments.map((segment) => wireSegments(segment, false)), [
      [[{ x: 464, y: 134 }, { x: 506, y: 134 }]],
    ]);
    const wave = nets.find(({ source }) => source === "wave");
    const crosses = wave.segments.some(({ at, lo, hi, vertical }) => vertical
      && 464 < at && at < 506 && lo < 134 && 134 < hi);
    assert.equal(crosses, upperTrackBlocked);
    if (!upperTrackBlocked) assert(wave.segments.some(({ at, vertical }) => !vertical && at < gain.top));
    clearWires(nets, cards);
    for (const net of nets) checkBranches(net);
  }
});

test("source identity joins vector taps once and keeps two ports on the same card separate", () => {
  const source = wireCard(120, 314, 24, 150);
  const driver = wireCard(366, 560, 24, 150);
  const scope = wireCard(120, 314, 225, 351);
  const secondScope = wireCard(378, 572, 225, 351);
  const cards = [source, driver, scope, secondScope];
  const punctuation = "motor / left.";
  const bus = wireKey(punctuation, "speed,[a]");
  const scalar = wireKey(punctuation, "speed.[a]");
  const picked = [
    routeConnection(bus, wireKey("controller", "in.[0]"), wireOutput(source, 92), wireInput(driver, 92), { vector: true }),
    routeConnection(bus, wireKey("scope A", "scope/1"), wireOutput(source, 92), wireInput(scope, 300), { vector: true, tap: true }),
    routeConnection(bus, wireKey("scope B", "scope[1]"), wireOutput(source, 92), wireInput(secondScope, 300), { vector: true, tap: true }),
    routeConnection(scalar, wireKey("controller", "in./0"), wireOutput(source, 118), wireInput(driver, 118)),
  ];
  const routed = routeNets(picked, cards, 650, 480);
  assert.equal(routed.length, 2);
  const vector = routed.find(({ source }) => source === bus);
  assert.equal(vector.targets.length, 3);
  assert.equal(vector.vector, true);
  assert.equal(vector.junctions.length, 2);
  assert.equal(vector.segments.filter(({ vertical, at, lo }) => !vertical && at === 92 && lo === source.right).length, 1);
  assert.equal(routed.find(({ source }) => source === scalar).junctions.length, 0);
  clearWires(routed, cards);
  for (const net of routed) checkBranches(net);
});

test("a disconnected crossing breaks one wire and creates no junction dot", () => {
  const left = wireCard(20, 120, 20, 120);
  const right = wireCard(350, 450, 20, 120);
  const below = wireCard(130, 230, 170, 260);
  const above = wireCard(250, 340, 5, 50);
  const cards = [left, right, below, above];
  const wires = routeNets([
    routeConnection("horizontal", "right", wireOutput(left, 70), wireInput(right, 70)),
    routeConnection("return", "above", wireOutput(below, 220), wireInput(above, 32)),
  ], cards, 480, 300);
  const interrupted = wires.flatMap(({ segments }) => segments).filter(({ gaps }) => gaps.length);
  assert.equal(interrupted.length, 1);
  assert.deepEqual(interrupted[0].gaps, [70]);
  const [[, before], [after]] = wireSegments(interrupted[0]);
  assert.equal(before.x, after.x);
  assert.equal(after.y - before.y, 6);
  assert(wires.every(({ junctions }) => junctions.length === 0));
  clearWires(wires, cards);

  const closelySpaced = routeNets([
    ...[70, 78, 86].map((y) =>
      routeConnection(`horizontal ${y}`, `right ${y}`, wireOutput(left, y), wireInput(right, y))),
    routeConnection("return", "above", wireOutput(below, 220), wireInput(above, 32)),
  ], cards, 480, 300);
  const returnNet = closelySpaced.find(({ source }) => source === "return");
  const vertical = returnNet.segments.find(({ gaps }) => gaps.length);
  assert.deepEqual(vertical.gaps, [70, 86]);
  const [, middle] = wireSegments(vertical);
  assert(middle[0].y < 78 && 78 < middle[1].y, "successive crossings leave a continuous visible middle");
  assert(closelySpaced.find(({ source }) => source === "horizontal 78").segments[0].gaps.length === 1);
});

test("nearby and aligned return wires leave a different signal's input arrow clear", () => {
  const middle = wireCard(325, 519, 39, 138);
  const right = wireCard(600, 794, 39, 138);
  for (const y of [36, 39]) {
    const left = wireCard(55, 249, y, y + 99);
    const cards = [left, middle, right];
    const forward = routeConnection("source", "right input", wireOutput(left, y + 80), wireInput(right, 119));
    const feedback = routeConnection("right", "middle input", wireOutput(right, 119), wireInput(middle, 119));
    const full = routeNets([forward, feedback], cards, 909, 462);
    const returned = full.find(({ source }) => source === "right");
    const [arrow] = returned.targets;
    const neighborhood = wireCard(arrow.approach.x - 4, arrow.tip.x, arrow.tip.y - 5, arrow.tip.y + 5);
    const rerouted = routeNets([forward], cards, 909, 462, { preview: true, reserved: [returned] });
    for (const net of [full.find(({ source }) => source === "source"), rerouted[0]]) {
      clearWires([net], [...cards, neighborhood]);
    }
    clearWires(full, cards);
    for (const net of full) checkBranches(net);
    assert(full.some(({ segments }) => segments.some(({ gaps }) => gaps.length)));
  }
});

test("unrelated orthogonal bends do not share even a short stroke", () => {
  const positions = [[50, 33], [328, 32], [620, 36], [35, 236], [325, 242]];
  const [b0, b1, b2, b3, b4] = positions.map(([x, y]) => wireCard(x, x + 194, y, y + 99));
  const cards = [b0, b1, b2, b3, b4];
  const routes = routeNets([
    routeConnection("b3", "b2", wireOutput(b3, 316), wireInput(b2, 116)),
    routeConnection("b0", "b4", wireOutput(b0, 113), wireInput(b4, 322)),
    routeConnection("b4", "b1", wireOutput(b4, 322), wireInput(b1, 112)),
  ], cards, 909, 462);
  const source = routes.find(({ source }) => source === "b3");
  const unrelated = routes.find(({ source }) => source === "b4");
  for (const a of source.segments) {
    for (const b of unrelated.segments) {
      assert(a.vertical !== b.vertical || Math.abs(a.at - b.at) >= 2
        || Math.min(a.hi, b.hi) <= Math.max(a.lo, b.lo));
    }
  }
  clearWires(routes, cards);
});

test("a fan-out trunk leaves room for its future input leads", () => {
  const positions = [[55, 51], [335, 36], [600, 54], [40, 245], [320, 245], [605, 251]];
  const [b0, b1, b2, b3, b4, b5] = positions.map(([x, y]) => wireCard(x, x + 194, y, y + 99));
  const cards = [b0, b1, b2, b3, b4, b5];
  const motor = wireOutput(b1, 116);
  const routes = routeNets([
    routeConnection("b1", "b0", motor, wireInput(b0, 131)),
    routeConnection("b1", "b3", motor, wireInput(b3, 325)),
    routeConnection("b3", "b2", wireOutput(b3, 325), wireInput(b2, 134)),
    routeConnection("b1", "b4", motor, wireInput(b4, 325)),
  ], cards, 909, 462);
  const shared = routes.find(({ source }) => source === "b1");
  assert.equal(shared.targets.length, 3);
  assert.equal(shared.junctions.length, 2);
  checkBranches(shared);
  clearWires(routes, cards);
});

test("a long return finds a clear track past offset rows of cards", () => {
  const positions = [[40, 54], [347, 30], [594, 58], [30, 204], [312, 232], [604, 232],
    [30, 382], [322, 378], [614, 402], [60, 568]];
  const cards = positions.map(([x, y]) => wireCard(x, x + 194, y, y + 99));
  const edge = routeConnection("b2", "b9", wireOutput(cards[2], 138), wireInput(cards[9], 648));
  const routed = routeNets([edge], cards, 909, 703);
  clearWires(routed, cards);
  checkBranches(routed[0]);
});

test("routing clears an eight-pixel passage and keeps finite routes for overlapped cards", () => {
  const source = wireCard(20, 214, 28, 125);
  const target = wireCard(620, 814, 28, 125);
  const edge = routeConnection("output", "input", wireOutput(source, 103), wireInput(target, 103));
  for (const [obstacle, x] of [
    [wireCard(222, 416, 61, 158), 218],
    [wireCard(418, 612, 61, 158), 616],
  ]) {
    const cards = [source, target, obstacle];
    const result = routeNets([edge], cards, 880, 400);
    assert(result[0].segments.some(({ vertical, at }) => vertical && at === x));
    clearWires(result, cards);
  }

  const overlapped = wireCard(20, 214, 35, 129);
  const cards = [source, overlapped, target];
  const first = routeConnection("near", "destination", wireOutput(source, 52), wireInput(overlapped, 76));
  const second = routeConnection("other", "far destination", wireOutput(overlapped, 93), wireInput(target, 103));
  const routed = routeNets([first, second], cards, 880, 400);
  assert.equal(routed.flatMap(({ targets }) => targets).length, 2);
  assert(routed.every(({ segments }) => segments.length && segments.every(({ at, lo, hi }) =>
    [at, lo, hi].every(Number.isFinite) && lo < hi)));
});

test("routing uses finite sparse geometry for a graph spread over a large canvas", () => {
  const cards = Array.from({ length: 180 }, (_, index) => {
    const x = 30 + index * 4900;
    const y = 30 + index % 7 * 49000;
    return wireCard(x, x + 194, y, y + 105);
  });
  const connections = cards.slice(1).map((card, index) =>
    routeConnection(`node.${index}`, `next/${index}`, wireOutput(cards[index], cards[index].top + 65),
      wireInput(card, card.top + 65)));
  const first = routeNets(connections, cards, 900000, 900000);
  assert.equal(first.length, 179);
  assert(first.every((net) => net.segments.length > 0 && net.segments.length < 30));
  clearWires(first, cards);
  assert.deepEqual(routeNets([...connections].reverse(), cards, 900000, 900000), first);
});

test("port sides use exact placement and direction, retain unrelated appearance, and reset sparsely", () => {
  const model = emptyDocument();
  const ports = { ...starters.gain, inputs: ["__proto__", "exact / inlet"], outputs: ["__proto__", "other"] };
  model.definitions = { ports };
  model.root.instances = { first: instance("ports"), second: instance("ports") };
  const first = model.root.instances.first;
  first.appearance = JSON.parse('{"tag":"Local","extension":{"keep":true},"port_sides":{"inputs":{"__proto__":"top","exact / inlet":"north","retired":"bottom"},"outputs":{"__proto__":"left","other":"right"}}}');
  const draft = readDocument(JSON.stringify(model));
  const placed = draft.root.instances.first;
  assert.deepEqual(placed.appearance,
    JSON.parse('{"tag":"Local","extension":{"keep":true},"port_sides":{"inputs":{"__proto__":"top"},"outputs":{"__proto__":"left"}}}'));
  assert.equal(portEdge(draft.root.instances.second, "inputs", "__proto__"), "left");
  assert.equal(portEdge(placed, "outputs", "constructor"), "right");
  assert.equal(setPortEdge(placed, ports, "inputs", "__proto__", "left"), true);
  assert.equal(setPortEdge(placed, ports, "inputs", "__proto__", "left"), false);
  assert.equal(setPortEdge(placed, ports, "outputs", "retired", "top"), false);
  assert.equal(setPortEdge(placed, ports, "inputs", "exact / inlet", "bottom"), true);

  const positions = new Map([["first", { x: 50, y: 60 }]]);
  const clipboard = copyBlocks(draft.definitions, draft.root, positions, new Set(["first"]));
  const copied = preparePaste(draft.definitions, draft.root, null, clipboard, { x: 0, y: 0 }, null);
  const copy = copied.blocks[0].instance;
  assert.equal(portEdge(copy, "inputs", "exact / inlet"), "bottom");
  assert.equal(portEdge(copy, "outputs", "__proto__"), "left");
  assert.deepEqual(copy.appearance.extension, { keep: true });
  assert.equal(equipmentTag(copy), "");
  const wrapper = group(draft, draft.root, null, new Set(["first"]), "wrapped");
  assert.equal(portEdge(draft.definitions[draft.root.instances[wrapper].definition].graph.instances.first,
    "inputs", "exact / inlet"), "bottom");
  const removed = { ...ports, inputs: ["__proto__"] };
  updatePlacedPortSides(draft, "ports", removed);
  const inside = draft.definitions[draft.root.instances[wrapper].definition].graph.instances.first;
  assert.deepEqual(inside.appearance.port_sides, JSON.parse('{"outputs":{"__proto__":"left"}}'));
  assert.equal(setPortEdge(inside, ports, "outputs", "__proto__", "right"), true);
  assert.deepEqual(inside.appearance, { tag: "Local", extension: { keep: true } });
});

test("removing and readding a subsystem port restores its default side", () => {
  const model = emptyDocument();
  const processor = subsystem({ inner: instance("gain") }, { spare: [], input: [endpoint("inner", "u")] },
    { output: endpoint("inner", "y") });
  model.definitions = { gain: starters.gain, processor };
  model.root.instances = { branch: instance("processor"), other: instance("processor") };
  const placement = model.root.instances.branch;
  assert(setPortEdge(placement, processor, "inputs", "spare", "top"));
  assert(setPortEdge(placement, processor, "inputs", "input", "right"));
  for (const remove of [true, false]) {
    const rows = subsystemPortRows(processor);
    if (remove) rows.inputs = rows.inputs.filter(({ name }) => name !== "spare");
    else rows.inputs.push({ original: null, name: "spare", targets: [] });
    commitSubsystemPorts(model, prepareSubsystemPorts(model, "processor", rows));
    assert.equal(portEdge(placement, "inputs", "spare"), "left");
    assert.equal(portEdge(placement, "inputs", "input"), "right");
  }
  assert.equal(portEdge(model.root.instances.other, "inputs", "input"), "left");
});

const edgeAnchor = (card, edge) => ({
  x: (card.left + card.right) / 2, y: (card.top + card.bottom) / 2, card, edge,
});
const edgeSides = ["left", "right", "top", "bottom"];

function assertBodiesClear(nets, cards) {
  for (const { source, segments } of nets) {
    for (const { vertical, at, lo, hi } of segments) {
      for (const { left, top, right, bottom } of cards) {
        assert(!(vertical ? left < at && at < right && lo < bottom && hi > top
          : top < at && at < bottom && lo < right && hi > left), `wire ${source} enters a card`);
      }
    }
  }
}

function assertLead(net, terminal, edge) {
  const { tip, approach } = terminal;
  const vertical = edge === "top" || edge === "bottom";
  const direction = edge === "bottom" || edge === "right" ? 1 : -1;
  const [along, cross] = vertical ? ["y", "x"] : ["x", "y"];
  assert.equal(tip[cross], approach[cross]);
  assert((approach[along] - tip[along]) * direction >= 4, edge);
  assert(net.segments.some(segment => segment.vertical === vertical && segment.at === tip[cross]
    && segment.lo <= Math.min(tip[along], approach[along]) && segment.hi >= Math.max(tip[along], approach[along])));
  const [point, left, right] = arrowPoints(terminal, net.vector);
  assert.equal(point, tip);
  assert.equal(left[along], approach[along]);
  assert.equal(right[along], approach[along]);
  assert(left[cross] < tip[cross] && right[cross] > tip[cross]);
}

test("all orthogonal side pairs keep both approaches and destination arrow outside the cards", () => {
  const a = wireCard(70, 194, 80, 164);
  const b = wireCard(360, 500, 253, 360);
  for (const output of edgeSides) {
    for (const input of edgeSides) {
      const edge = routeConnection("source", "destination", edgeAnchor(a, output), edgeAnchor(b, input));
      const [net] = routeNets([edge], [a, b], 620, 490);
      assertBodiesClear([net], [a, b]);
      assertLead(net, net.terminal, output);
      assertLead(net, net.targets[0], input);
      checkBranches(net);
    }
  }
});

test("vertical straight and perimeter routes preserve axis-specific crossing and fan-out geometry", () => {
  const above = wireCard(220, 340, 0, 92);
  const below = wireCard(220, 340, 285, 374);
  const left = wireCard(0, 114, 148, 224);
  const right = wireCard(480, 590, 148, 224);
  const outside = wireCard(440, 620, 0, 88);
  const cards = [above, below, left, right, outside];
  const connections = [
    routeConnection("down", "lower", edgeAnchor(above, "bottom"), edgeAnchor(below, "top")),
    routeConnection("across", "right", edgeAnchor(left, "right"), edgeAnchor(right, "left")),
    routeConnection("outside", "upper", edgeAnchor(outside, "top"), edgeAnchor(above, "top"), { vector: true }),
    routeConnection("outside", "margin", edgeAnchor(outside, "top"), edgeAnchor(left, "left"), { vector: true }),
  ];
  const nets = routeNets(connections, cards, 720, 480, { left: -24, top: -24 });
  const vertical = nets.find(({ source }) => source === "down");
  assert.deepEqual(vertical.segments, [{ vertical: true, at: 280, lo: 92, hi: 285, gaps: [186] }]);
  const returnNet = nets.find(({ source }) => source === "outside");
  assertLead(returnNet, returnNet.terminal, "top");
  const margin = returnNet.targets.find(({ destination }) => destination === "margin");
  assertLead(returnNet, margin, "left");
  assert(returnNet.segments.some(({ vertical, at }) => !vertical && at < 0 && at >= -24));
  assertBodiesClear(nets, cards);
  for (const net of nets) checkBranches(net);
});

test("large mixed-side routes stay finite when the bounded search falls back", () => {
  const cards = Array.from({ length: 280 }, (_, index) => {
    const x = 40 + 270 * (index % 20);
    const y = 40 + 220 * Math.floor(index / 20);
    return wireCard(x, x + 174, y, y + 92);
  });
  const connections = cards.slice(1).map((card, index) => routeConnection(
    `source ${index}`, `destination ${index + 1}`, edgeAnchor(cards[index], edgeSides[index % 4]),
    edgeAnchor(card, edgeSides[(index + 2) % 4])));
  const nets = routeNets(connections, cards, 5450, 3150);
  assert.equal(nets.length, connections.length);
  for (const { segments } of nets) {
    assert(segments.length > 0);
    assert(segments.every(({ at, lo, hi }) => [at, lo, hi].every(Number.isFinite)));
  }
});


test("freeze eligibility follows executable leaves in reused subsystem definitions", () => {
  const definitions = {
    scope: scopeDefinition(1),
    empty: subsystem({}, {}, {}),
    first: subsystem({ view: instance("scope"), empty: instance("empty") }, {}, {}),
    second: subsystem({ a: instance("first"), b: instance("first") }, {}, {}),
    executable: subsystem({ a: instance("second"), b: instance("gain") }, {}, {}),
    gain: starters.gain,
  };
  for (const id of ["empty", "scope", "first", "second", "__proto__"]) {
    assert.equal(canFreezeDefinition(definitions, id), false);
  }
  assert.equal(canFreezeDefinition(definitions, "executable"), true);
  assert.equal(canFreezeDefinition(definitions, "gain"), true);
});

test("disabled placement headers use every saved graph, but import writes only the selected closure", () => {
  const source = readDocument(readFileSync(new URL("./fixtures/disabled_branch.json", import.meta.url), "utf8"));
  delete source.root.instances.Shell;
  source.root.connections.length = 0;
  assert.deepEqual(modelWithFeatures(source).required_features, ["block_disable"]);

  for (const tags of [null, [], ["block_disable", "block_disable"], ["future"], "block_disable"]) {
    const malformed = { ...source, required_features: tags };
    assert.throws(() => readDocument(JSON.stringify(malformed)), /required_features/);
    assert.throws(() => readImportSource(JSON.stringify(malformed)), /required_features/);
  }
  const malformed = { ...source, version: 1 };
  delete malformed.required_features;
  assert.throws(() => readImportSource(JSON.stringify(malformed)), /required_features/);
  for (const disabled of [null, { zero: null }, true, ["zero"], "Zero"]) {
    const bad = structuredClone(source);
    bad.definitions.Assembly.graph.instances.Bypass.disabled = disabled;
    assert.throws(() => readImportSource(JSON.stringify(bad)), /Disabled mode/);
  }
  for (const graphOrPlacement of ["graph", "placement"]) {
    const bad = structuredClone(malformed);
    const assembly = bad.definitions.Assembly;
    if (graphOrPlacement === "graph") assembly.graph = [assembly.graph.instances, assembly.graph.connections];
    else assembly.graph.instances.Bypass = ["Filter", {}, {}, "bypass"];
    assert.throws(() => modelWithFeatures(bad), /requires? named/i);
    assert.throws(() => readImportSource(JSON.stringify(bad)), /requires? named/i);
  }

  source.definitions.unrelated = { kind: "subsystem", graph: { instances: { ghost: instance("missing") } } };
  const destination = emptyDocument();
  const layouts = restoreLayouts(destination);
  const add = (id) => applyDefinitionImport(prepareDefinitionImport(source, id, destination.definitions, layouts),
    destination.definitions, layouts);
  add("Filter");
  assert.equal(modelWithFeatures(destination).version, 1);
  add("Assembly");
  assert.equal(modelWithFeatures(destination).version, 2);
  assert.equal(destination.definitions.Assembly.graph.instances.Bypass.disabled, "bypass");
  delete destination.definitions.Assembly.graph.instances.Bypass.disabled;
  delete destination.definitions.Assembly.graph.instances.Delay.disabled;
  assert.equal(modelWithFeatures(destination).version, 1);
});

test("bypass options distinguish vectors, flexible inputs, and inherited inactivity", () => {
  const candidate = { inputs: ["bus / in"], outputs: ["bus[7]"] };
  assert.equal(bypassUnavailable(candidate, () => 2), "");
  assert.match(bypassUnavailable(candidate, (side) => side === "inputs" ? 1 : "scalar"), /vector width 1.*scalar/);
  assert.match(bypassUnavailable(candidate, (side) => side === "inputs" ? null : 2), /flexible shape/);
  assert.match(bypassUnavailable(candidate, (side) => side === "inputs" ? 1 : 2), /vector width 1.*vector width 2/);
  const source = readDocument(readFileSync(new URL("./fixtures/disabled_branch.json", import.meta.url), "utf8"));
  assert(canFreezeDefinition(source.definitions, "Assembly"));
  source.definitions.Assembly.graph.instances.Active.disabled = "zero";
  assert(canFreezeDefinition(source.definitions, "Assembly"));
  source.definitions.Assembly.graph.instances.Bypass.disabled = "zero";
  assert(!canFreezeDefinition(source.definitions, "Assembly"));
  source.root.instances.Shell.disabled = "bypass";
  assert.deepEqual(draftDisabledMembership(source, ["Shell", "Bypass", "Integral"]),
    { path: ["Shell"], mode: "bypass", direct: false });
  assert.equal(draftDisabledMembership(source, ["Source"]), null);
});

test("project variables preserve exact keys and replace one explicit parameter source", () => {
  const fixture = readFileSync(new URL("./fixtures/project_variables.json", import.meta.url), "utf8");
  const model = readDocument(fixture);
  const placement = model.definitions.Shared.graph.instances["scale / β[1]"];
  const variables = model.project_variables;
  assert(Object.hasOwn(variables, "__proto__"));
  assert.equal(parameterOwner(placement, "gain"), "gain/β[1]");
  assert.deepEqual(variableReference(model, "gain/β[1]"),
    { definition: "Shared", id: "scale / β[1]", member: "gain" });
  assert.equal(setParameterReference(placement, "gain", undefined, variables), true);
  assert.deepEqual(placement.parameters, { gain: 2 });
  assert(!Object.hasOwn(placement, "parameter_refs"));
  assert.equal(setParameterReference(placement, "gain", "__proto__", variables), true);
  assert.deepEqual(placement.parameters, {});
  assert.equal(effectiveParameters(placement, variables).gain, 11);
  assert.equal(setParameterReference(placement, "gain", "__proto__", variables), false);
  placement.disabled = "zero";
  assert.deepEqual(modelWithFeatures(model).required_features, ["block_disable", "project_variables"]);

  for (const change of [
    bad => { bad.project_variables = []; },
    bad => { bad.project_variables["gain/β[1]"] = true; },
    bad => { bad.required_features.push("project_variables"); },
    bad => { bad.definitions.Shared.graph.instances["scale / β[1]"].parameter_refs = []; },
  ]) {
    const bad = JSON.parse(fixture);
    change(bad);
    assert.throws(() => readDocument(JSON.stringify(bad)));
    assert.throws(() => readImportSource(JSON.stringify(bad)));
  }
  const bad = JSON.parse(fixture);
  bad.definitions.Shared.graph.instances["scale / β[1]"].parameters.gain = 2;
  assert.throws(() => readDocument(JSON.stringify(bad)), /both a literal override and reference/);
});

test("a selected import and clipboard paste check the current variable owners", () => {
  const source = readImportSource(readFileSync(new URL("./fixtures/project_variables.json", import.meta.url), "utf8"));
  const destination = emptyDocument();
  const layouts = restoreLayouts(destination);
  const prepare = values => prepareDefinitionImport(source, "Shared", destination.definitions, layouts, [], values);
  assert.throws(() => prepare({}), /no project variable/);
  assert.throws(() => prepare({ "gain/β[1]": 2.0000000000000004 }), /value conflicts/);
  assert.throws(() => importPlan(source, { ...destination, project_variables: { "gain/β[1]": 3 } }, layouts,
    "Shared", new Map([["K", "Gain 2"], ["Shared", "Shared 2"]])), /value conflicts/);
  assert.deepEqual(destination.definitions, {});
  destination.project_variables = { "gain/β[1]": 2 };
  applyDefinitionImport(prepare(destination.project_variables), destination.definitions, layouts);
  assert.deepEqual(Object.keys(destination.project_variables), ["gain/β[1]"]);
  assert(prepare(destination.project_variables).every(item => item.status === "reuse"));

  const graph = destination.definitions.Shared.graph;
  const id = "scale / β[1]";
  const clipboard = copyBlocks(destination.definitions, graph, new Map([[id,{ x: 40, y: 60 }]]), new Set([id]));
  const paste = vars => preparePaste(destination.definitions, graph, "Shared", clipboard, {x:0,y:0}, null, vars);
  assert.throws(() => paste({}), /missing project variable/);
  const plan = paste(destination.project_variables);
  assert.equal(parameterOwner(plan.blocks[0].instance, "gain"), "gain/β[1]");
  assert.deepEqual(graph.instances[id].parameter_refs, { gain:"gain/β[1]" });
});

test("Playback keeps the fixed Comparison default or override and distinguishes invalid from unavailable", () => {
  const model = emptyDocument();
  model.definitions.compare = starters.comparison;
  const block = model.root.instances.test = instance("compare");
  const run = { snapshot: {}, parameterReadings: new Map() };
  const symbol = () => comparisonSymbol(comparisonReading(model, ["test"], run, true)?.value);
  assert.equal(symbol(), "≥");
  for (const [code, expected] of ["<", "≤", "=", "≠", "≥", ">"].entries()) {
    block.parameters.relation = code;
    assert.equal(symbol(), expected);
  }
  run.restartPending = true;
  assert.equal(symbol(), "—");
  run.restartPending = false;
  run.snapshot.disabled_paths = [{ path: ["test"], mode: "zero" }];
  assert.equal(symbol(), "—");
  block.parameters.relation = 6;
  assert.equal(comparisonSymbol(comparisonReading(model, ["test"], null, false).value), "?");
});

test("Playback resolves each shared Comparison by exact path and withholds an inactive owner's later setting", () => {
  const model = emptyDocument();
  model.definitions.compare = starters.comparison;
  const shared = model.definitions.shared = subsystem({ check: instance("compare") }, {}, {});
  shared.parameters.mode = 2;
  shared.bindings.parameters = { mode: [{ instance: "check", member: "relation" }] };
  model.project_variables = { operator: 3 };
  model.root.instances.left = instance("shared");
  model.root.instances.right = { ...instance("shared"), parameter_refs: { mode: "operator" } };
  const run = { snapshot: {}, parameterReadings: new Map() };
  const left = ["left", "check"], right = ["right", "check"];
  const read = path => comparisonReading(model, path, run, true);
  assert.deepEqual(read(left), { value: 2, owner: { kind: "subsystem_parameter", instance: ["left"], member: "mode" } });
  assert.deepEqual(read(right), { value: 3, owner: { kind: "project_variable", name: "operator" } });
  const confirmed = { ...read(right), value: 0, active: true };
  run.parameterReadings.set(observationKey(right, "relation"), confirmed);
  assert.equal(read(right), confirmed);
  assert.equal(read(left).value, 2);
  confirmed.active = false;
  confirmed.value = 5;
  assert.equal(read(right), null);
  assert.equal(comparisonReading(model, right, run, false), confirmed);
  run.snapshot.disabled_paths = [{ path: ["left"], mode: "zero" }];
  assert.equal(read(left), null);
});

test("subsystem parameter editing keeps exact ownership and previews child fallback", () => {
  const model = readDocument(readFileSync(new URL("./fixtures/subsystem_parameters.json", import.meta.url), "utf8"));
  const node = "scale / β[1]";
  const member = "gain/β[1]";
  const exposure = "P / exposed Ω[2]";
  const path = ["arm","inner . #1","pair",node];
  assert.deepEqual(draftParameterReading(model, path, "gain"), { value: 5,
    owner: { kind:"subsystem_parameter",instance:["arm"],member:exposure } });
  assert.equal(draftParameterReading(model, ["arm / scale / β[1]",...path.slice(1)],"gain").owner.name, member);
  const definition = model.definitions.Pair;
  const original = subsystemParameterRows(definition);
  assert(!prepareSubsystemParameters(model,"Pair",original).changed);
  assert.throws(() => prepareSubsystemParameters(model,"Pair",[]), /Detach the child targets/);
  const rows = structuredClone(original);
  rows[0].targets = rows[0].targets.filter(target => target.instance !== "__proto__");
  const detached = prepareSubsystemParameters(model,"Pair",rows);
  assert.deepEqual(detached.detached, [{instance:"__proto__",member:"gain",value:-19}]);
  commitSubsystemParameters(definition,detached);
  assert.deepEqual(draftParameterReading(model,[...path.slice(0,-1),"__proto__"],"gain"), {value:-19,owner:null});

  definition.graph.instances["__proto__"].parameters.gain=4;
  const attach = subsystemParameterRows(definition);
  attach[0].targets.push({instance:"__proto__",member:"gain"});
  assert.throws(() => prepareSubsystemParameters(model,"Pair",attach), /Confirm replacement/);
  attach[0].targets[1].replace = true;
  commitSubsystemParameters(definition,prepareSubsystemParameters(model,"Pair",attach));
  assert.deepEqual(definition.graph.instances["__proto__"].parameters, {});
  assert.equal(draftParameterReading(model,[...path.slice(0,-1),"__proto__"],"gain").value,5);
});

test("group forwards parent parameters, copy refuses external owners, and delete unbinds only removed targets", () => {
  const model = readDocument(readFileSync(new URL("./fixtures/subsystem_parameters.json", import.meta.url), "utf8"));
  const definition = model.definitions.Pair;
  const member = "gain/β[1]";
  const node = "scale / β[1]";
  const selected = new Set([node]);
  const graph = definition.graph;
  const layout = new Map([[node,{x:10,y:10}]]);
  assert.throws(() => copyBlocks(model.definitions,graph,layout,selected,definition), /owning subsystem/);
  const newName = group(model,graph,definition,selected,"__proto__");
  assert.equal(newName,"__proto___2");
  const created = model.definitions["__proto__"];
  assert.equal(created.parameters[member],2);
  assert.deepEqual(created.bindings.parameters[member], [{instance:node,member:"gain"}]);
  assert.deepEqual(definition.bindings.parameters[member], [
    {instance:newName,member}, {instance:"__proto__",member:"gain"},
  ]);
  assert.doesNotThrow(() => readDocument(JSON.stringify(modelWithFeatures(model))));
  removeParameterTargets(definition,new Set([newName]));
  assert.deepEqual(definition.bindings.parameters[member],[{instance:"__proto__",member:"gain"}]);

  const copied = copyBlocks(model.definitions, model.root, new Map([["arm",{x:10,y:10}]]),new Set(["arm"]));
  assert.equal(copied.blocks[0].instance.parameters["P / exposed Ω[2]"],5);
});


test("experiment plan uses exact owner/time identity and structural signatures ignore values", () => {
  const target = { kind: "parameter", path: ["pump / β"], member: "rate" };
  const write = (time, value, label) => ({ time, target, value, label });
  const plan = rows => ({ kind: "rt-sym-experiment", version: 1, writes: rows });
  const stamp = experimentPlan(plan([write(0.75, 2, "Restore"), write(0.375, 0, "Lost")]));
  assert.deepEqual(stamp.writes.map(row => row.time), [0.375, 0.75]);
  const zero = experimentPlan(plan([write(-0, -0, "")])).writes[0];
  assert(Object.is(zero.time, 0));
  assert(Object.is(zero.value, 0));
  assert.throws(() => experimentPlan(plan([write(-0, 2, ""), write(0, 0, "")])), /Duplicate write/);
  assert.throws(() => experimentPlan(plan([write(0, 2, "💧".repeat(41))])), /160 bytes/);
  assert.throws(() => experimentPlan(plan([{...write(0, 2, ""), target: ["parameter", [], "rate"]}])), /exact/);

  const model = emptyDocument();
  model.definitions.rate = { ...starters.constant, parameters: { rate: 2 } };
  model.root.instances["pump / β"] = { definition: "rate", parameters: {}, initial_state: {} };
  const baseline = experimentOwnerSignature(model);
  model.definitions.rate.parameters.rate = 5;
  model.root.instances["pump / β"].parameters.rate = 7;
  model.root.instances["pump / β"].appearance = { tag: "Pump" };
  assert.equal(experimentOwnerSignature(model), baseline);
  model.project_variables = { "shared / rate": 6 };
  model.root.instances["pump / β"].parameter_refs = { rate: "shared / rate" };
  assert.notEqual(experimentOwnerSignature(model), baseline);
});

test("alarm plans preserve exact names and lane identity and detect changes to exposed aliases", () => {
  const signal = { instance: ["pump / [1]"], member: "status[2]" };
  const alarm = { name: " Alarm 💧 ", signal };
  const plan = { kind: "rt-sym-experiment", version: 1, writes: [], alarms: [alarm] };
  assert.deepEqual(experimentPlan(plan), plan);
  for (const alarms of [null, [alarm, alarm], [[alarm.name, alarm.signal]], [{ ...alarm, name: "💧".repeat(41) }],
    [{ ...alarm, signal: { ...signal, instance: [] } }]]) {
    assert.throws(() => experimentPlan({ ...plan, alarms }));
  }

  const definitions = {
    mux: { kind: "built_in", operation: "mux", inputs: ["u1", "u2"], outputs: ["y"], parameters: {}, initial_state: {} },
    literal: { kind: "equation", source: "status[2] = 1", inputs: [], outputs: ["status[2]"], parameters: {}, initial_state: {} },
    wrap: { kind: "subsystem", inputs: [], outputs: ["status"], parameters: {}, initial_state: {},
      bindings: { inputs: {}, outputs: { status: { instance: "vector", port: "y" } } },
      graph: { instances: { vector: { definition: "mux" }, other: { definition: "mux" } }, connections: [] },
    },
  };
  const model = { root: { instances: { "pump / [1]": { definition: "wrap" }, literal: { definition: "literal" } } }, definitions };
  assert.deepEqual(alarmDraftSource(model, signal), { path: signal.instance, port: "status", lane: 2 });
  assert.deepEqual(alarmDraftSource(model, { instance: ["literal"], member: "status[2]" }),
    { path: ["literal"], port: "status[2]" });
  const before = experimentAttachmentSignature(model, plan);
  definitions.wrap.graph.instances.vector.parameters = { ignored: 1 };
  assert.equal(experimentAttachmentSignature(model, plan), before);
  definitions.wrap.bindings.outputs.status.instance = "other";
  const rebound = experimentAttachmentSignature(model, plan);
  assert.notEqual(rebound, before);
  definitions.mux.inputs = ["u1"];
  assert.equal(alarmDraftSource(model, signal), null);
  assert.notEqual(experimentAttachmentSignature(model, plan), rebound);
});

test("plan search prioritizes a complete exact label beyond the capped substring results", () => {
  const placements = Object.fromEntries(Array.from({ length: 170 }, (_, i) => [`A${i}pump`, { definition: "constant" }]));
  placements.pump = { definition: "constant" };
  const draft = {
    definitions: { constant: { kind: "built_in", operation: "constant", outputs: ["y"], inputs: [], parameters: { value: 1 } } },
    root: { instances: placements },
  };
  for (const [find, member] of [[findPlanOutputs, "y"], [findPlanOwners, "value"]]) {
    const result = find(draft, `pump / ${member}`, undefined, true);
    assert.equal(result.found[0].label, `pump / ${member}`);
    assert.equal(result.found.length, 120);
    assert.equal(result.truncated, true);
  }
});

test("the pumping-station preset accepts only the declared outage and alarm pair", () => {
  const model = readFileSync(new URL("../examples/pumping_station.json", import.meta.url), "utf8");
  const plan = JSON.parse(readFileSync(new URL("../examples/pumping_station_experiment.json", import.meta.url), "utf8"));
  const draft = parseDocument(model, catalog.sections);
  assert.deepEqual(preparePumpingStationExperiment(draft, plan).plan, plan);
  const alternate = [
    { ...plan, writes: plan.writes.slice(1) },
    { ...plan, writes: plan.writes.map(write => ({ ...write,
      target: { kind: "parameter", path: ["Outlet valve"], member: "opening" },
    })) },
    { ...plan, alarms: [{ ...plan.alarms[0], signal: { instance: ["Primary pump"], member: "running" } }, plan.alarms[1]] },
    { ...plan, writes: [plan.writes[0], { ...plan.writes[1], time: 0.75 }] },
  ];
  for (const unrelated of alternate) {
    assert.deepEqual(experimentPlan(unrelated), unrelated);
    assert.throws(() => preparePumpingStationExperiment(draft, unrelated), /does not match/);
  }
  delete draft.root.instances["Standby pump"];
  assert.throws(() => preparePumpingStationExperiment(draft, plan), /alarm output .*unavailable/i);
});

test("the three-reservoir preset requires the baseline, usable alarms, and a nonempty validated artboard", () => {
  const file = name => readFileSync(new URL(`../examples/three_reservoir_station${name}.json`, import.meta.url), "utf8");
  const draft = parseDocument(file(""), catalog.sections);
  const baseline = JSON.parse(file("_experiment"));
  const short = JSON.parse(file("_short_outage"));
  assert.deepEqual(prepareThreeReservoirExperiment(draft, baseline).plan, baseline);
  assert.throws(() => prepareThreeReservoirExperiment(draft, short), /does not match/);
  assert.throws(() => prepareThreeReservoirExperiment(draft, { ...baseline, alarms: baseline.alarms.slice(0, 2) }), /does not match/);
  const missing = structuredClone(draft);
  delete missing.definitions[missing.root.instances["Station control"].definition].bindings.outputs.receiver_high;
  assert.throws(() => prepareThreeReservoirExperiment(missing, baseline), /alarm output .*unavailable/i);
  assert.throws(() => prepareThreeReservoirExperiment({ ...draft, mimic: undefined }, baseline), /nonempty Mimic/);
  assert.throws(() => prepareThreeReservoirExperiment({ ...draft, mimic: { ...draft.mimic, items: [] } }, baseline), /nonempty Mimic/);
  const damaged = JSON.parse(file(""));
  damaged.mimic.symbols[0].shapes[0].fill = "url(#unsupported)";
  assert.throws(() => parseDocument(JSON.stringify(damaged), catalog.sections), /Symbol.*fill/);
});

function stationScenario() {
  const file = suffix => JSON.parse(readFileSync(new URL(`../examples/three_reservoir_station${suffix}.json`, import.meta.url), "utf8"));
  const experiment = file("_experiment");
  return {
    kind: "rt-sym-scenario", version: 1, model: file(""),
    settings: { solver: "rk4", step_size: 1 / 64, events: true, record_states: true, end_time: 4, max_steps: 512 },
    cases: [{ name: "Baseline", experiment }],
    checks: [{ kind: "min_high", name: "Pulse", signal: { instance: ["Station control"], member: "standby_run" }, seconds: 0.1 }],
  };
}

test("scenario snapshots detach settings, both layouts, checks and each copy of the attached plan", () => {
  const data = stationScenario();
  const adaptive = { min_step: 1e-6, max_step: 0.125, abs_tol: 1e-9, rel_tol: 0 };
  Object.assign(data.settings, { solver: "dopri5", step_size: 0.125, adaptive });
  data.cases.push({ ...data.cases[0], name: "💧".repeat(40) });
  const snapshot = scenarioDocument({ ...data, results: [], controller: "private" }, catalog.sections);
  assert.deepEqual(snapshot, data);
  adaptive.min_step = 1;
  data.model.layout.root["Station control"].x = 0;
  data.model.layout.compact.root["Station control"].x = 0;
  data.model.mimic.items.length = 0;
  data.checks[0].signal.instance.length = 0;
  data.cases[0].experiment.alarms.pop();
  snapshot.cases[1].experiment.writes[1].time = 1.001;
  snapshot.cases[1].experiment.alarms.pop();
  assert.equal(snapshot.cases[0].experiment.writes[1].time, 2.5);
  assert.equal(snapshot.cases[0].experiment.alarms.length, 3);
  assert.notEqual(snapshot.model.layout.root["Station control"].x, 0);
  assert.notEqual(snapshot.model.layout.compact.root["Station control"].x, 0);
  assert(snapshot.model.mimic.items.length);
  assert.equal(snapshot.settings.adaptive.min_step, 1e-6);
  assert.deepEqual(snapshot.checks[0].signal.instance, ["Station control"]);
  assert.deepEqual(readScenario("\uFEFF" + JSON.stringify(snapshot), catalog.sections), snapshot);
});

test("scenario saves preserve the Step event from negative zero to positive zero", () => {
  const model = emptyDocument();
  model.definitions.step = starters.step;
  model.root.instances.s = { ...instance("step"), parameters: { before: -0, after: 0, time: 0.5 } };
  model.metadata = { label: "-0.0", readings: [-0, 0] };
  const scenario = scenarioDocument({
    model, settings: { solver: "rk4", step_size: 1, events: true, record_states: true, end_time: 1, max_steps: 1 },
    cases: [{ name: "Step", experiment: { kind: "rt-sym-experiment", version: 1, writes: [] } }],
    checks: [{ name: "Level", kind: "range", signal: { instance: ["s"], member: "y" }, min: -0 }],
  });
  assert.deepEqual(scenario.model, model);
  const saved = scenarioJson(scenario);
  // A decimal preserves the sign in Python too. Integer -0 would read back as 0.
  assert.match(saved, /"before":-0\.0,/);
  assert.match(saved, /"min":-0\.0}/);
  assert.deepEqual(readScenario(saved), scenario);
  assert.equal(scenarioJson(scenarioDocument(readScenario(saved))), saved);
});

test("scenario settings share solver validation and require all adaptive options only for Dopri5", () => {
  const { settings } = stationScenario();
  const adaptive = { min_step: 0.01, max_step: 0.1, abs_tol: 1e-9, rel_tol: 0 };
  assert.deepEqual(solverSettings({ solver: "euler", step_size: 1 }), { solver: "euler", step_size: 1 });
  for (const patch of [{ events: false }, { record_states: 0 }, { max_steps: 0 }, { max_steps: 1.5 },
    { max_steps: 10001 }, { end_time: -1 }, { end_time: Infinity }, { step_size: NaN }, { step_size: "0.01" },
    { solver: "unknown" }, { solver: "dopri5" }, { adaptive }, { speed: 10 }]) {
    assert.throws(() => scenarioSettings({ ...settings, ...patch }));
  }
  for (const patch of [{ min_step: 0 }, { min_step: 1 }, { max_step: 0.01 }, { max_step: Infinity },
    { abs_tol: 0 }, { rel_tol: -1 }, { rel_tol: null }, { rel_tol: "0" }, { extra: true }]) {
    assert.throws(() => scenarioSettings({ ...settings, solver: "dopri5", adaptive: { ...adaptive, ...patch } }));
  }
  delete adaptive.rel_tol;
  assert.throws(() => scenarioSettings({ ...settings, solver: "dopri5", adaptive }));
});

test("scenario import validates the full envelope and every nested case before replacement", () => {
  const { cases, checks, ...rest } = stationScenario();
  const base = { ...rest, model: emptyDocument(), cases, checks };
  const source = JSON.stringify(base);
  const badPlan = { ...cases[0].experiment, writes: [{ time: 0 }] };
  for (const patch of [{ kind: "rt-sym-experiment" }, { version: true }, { report: {} }, { run_id: 2 },
    { model: { ...base.model, root: null } }, { cases: [] }, { checks: [] }, { cases: [...cases, ...cases] },
    { checks: [...checks, ...checks] }, { cases: [...cases, { name: "Invalid", experiment: badPlan }] },
    { cases: [{ ...cases[0], extra: true }] }, { cases: [{ ...cases[0], name: " \u0085" }] },
    { cases: Array.from({ length: 17 }, (_, n) => ({ ...cases[0], name: String(n) })) },
    { checks: Array.from({ length: 33 }, (_, n) => ({ ...checks[0], name: String(n) })) }]) {
    assert.throws(() => readScenario(JSON.stringify({ ...base, ...patch })));
  }
  assert.throws(() => readScenario("Case 0 \"Baseline\"\n"));
  assert.throws(() => readScenario(source.replace('"kind":', '"k\\u0069nd":"old","kind":')), /Duplicate/);
  assert.throws(() => readScenario(source.replace('"writes":', '"writes":[],"writes":')), /Duplicate/);
  assert.throws(() => readScenario(source.replace('"version":1', '"version":1.0')), /integer/);
  assert.throws(() => readScenario(source.replace('"max_steps":512', '"max_steps":5.12e2')), /integer/);
  assert.throws(() => readScenario(source.replace('"version":1,"writes"', '"version":1.0,"writes"')), /integer/);
  assert.throws(() => readScenario(source.replace('"root":', '"extra":1e400,"root":')), /finite/);
  assert.throws(() => readScenario(source.replace('"root":', '"extra":"\\ud800","root":')), /Unicode/);
  assert.throws(() => readScenario(source.padEnd(2 * 1024 * 1024 + 1)), /2 MiB/);
  assert.throws(() => scenarioDocument({ ...base, model: { ...base.model, extra: "💧".repeat(524288) } }), /2 MiB/);
  assert.deepEqual(scenarioCases([{ name: "Empty", experiment: { ...badPlan, writes: [] } }])[0].experiment.writes, []);
});

test("scenario checks distinguish omitted bounds and zero, exact UTF-8 names, time limits and selector paths", () => {
  const { checks, ...data } = stationScenario();
  const pulse = checks[0];
  const range = { name: "Range", kind: "range", signal: pulse.signal };
  const response = { ...pulse, name: "Deadline", kind: "response", trigger: data.cases[0].experiment.alarms[0].signal, seconds: 0 };
  for (const bounds of [{ min: 0 }, { max: 0 }, { min: 0, max: 0 }]) {
    const valid = [pulse, { ...range, ...bounds }, response];
    assert.deepEqual(scenarioChecks(valid), valid);
  }
  for (const bounds of [{}, { min: null }, { max: false }, { min: Infinity }, { min: 1, max: 0 }]) {
    assert.throws(() => scenarioChecks([{ ...range, ...bounds }]));
  }
  for (const patch of [{ name: "💧".repeat(41) }, { name: "\ud800" }, { seconds: 0 }, { seconds: Infinity },
    { kind: "unknown" }, { signal: { ...pulse.signal, instance: [] } }, { signal: { ...pulse.signal, lane: 2 } },
    { kind: "response" }, { ...response, seconds: -1 }, { ...response, trigger: [[], "h"] }]) {
    assert.throws(() => scenarioChecks([{ ...pulse, ...patch }]));
  }
  const signal = { ...pulse.signal, member: "" };
  const boundary = [{ ...range, signal, min: 0 }];
  signal.member = "x".repeat(65536 - Buffer.byteLength(JSON.stringify(boundary)));
  const text = JSON.stringify({ ...data, checks: boundary }, null, 2);
  assert.deepEqual(readScenario(text).checks, boundary);
  assert.throws(() => readScenario(text.replace('"min": 0', '"min": 0.0')), /64 KiB/);
  assert.throws(() => scenarioChecks([{ ...boundary[0], min: -0 }]), /64 KiB/);
  signal.member += "x";
  assert.throws(() => scenarioChecks(boundary), /64 KiB/);
});

test("scenario bindings require review after owner, hierarchy, alias, lane or disabled-source changes", () => {
  const { model, cases, checks } = stationScenario();
  const trigger = cases[0].experiment.alarms[0].signal;
  checks.push({ ...checks[0], name: "Delay", kind: "response", trigger });
  const current = () => scenarioBindings(model, cases, checks);
  const before = current();
  for (const entry of [...before.cases, ...before.checks]) assert.equal(entry.issue, "");
  const control = model.definitions["Control assembly"];
  control.parameters.primary_available = 0;
  assert.deepEqual(current(), before);
  control.bindings.outputs.primary_fault.instance = "Primary gate";
  assert.notEqual(current().cases[0].signature, before.cases[0].signature);
  assert.equal(current().checks[0].signature, before.checks[0].signature);
  assert.notEqual(current().checks[1].signature, before.checks[1].signature);
  const old = current();
  model.definitions.copy = structuredClone(control);
  model.root.instances["Station control"].definition = "copy";
  assert.notEqual(current().checks[0].signature, old.checks[0].signature);
  delete model.definitions.copy.parameters.primary_available;
  assert.match(current().cases[0].issue, /primary_available/);
  delete model.root.instances["Station control"];
  assert.match(current().checks[0].issue, /standby_run/);
  delete model.root.instances["Standby pump"];
  assert.match(scenarioBindings(model, [{ experiment: {
    writes: [], alarms: [cases[0].experiment.alarms[1]],
  } }], []).cases[0].issue, /Standby pump/);

  const mux = { kind: "built_in", operation: "mux", inputs: ["u1", "u2"], outputs: ["y"], parameters: {}, initial_state: {} };
  const path = ["Nest", "pump / [2]"];
  model.definitions.mux = mux;
  control.graph.instances[path[1]] = instance("mux");
  model.root.instances.Nest = instance("Control assembly");
  const lane = { name: "Lane", kind: "range", min: 0, signal: { instance: path, member: "y[2]" } };
  const binding = () => scenarioBindings(model, [], [lane]).checks[0];
  assert.equal(binding().issue, "");
  const signature = binding().signature;
  mux.inputs.push("u3");
  assert.notEqual(binding().signature, signature);
  model.root.instances.Nest.disabled = "zero";
  assert.match(binding().issue, /unavailable/);
  delete model.root.instances.Nest.disabled;
  control.graph.instances[path[1]].disabled = "zero";
  assert.equal(binding().issue, "");
  mux.inputs = ["u1"];
  assert.match(binding().issue, /unavailable/);
});

function scenarioFailure(scenario) {
  const { settings, cases: [{ name }], checks: [check] } = scenario;
  const row = (index, time, value, signal) => ({ case: name, check: check.name, index, time, value, signal });
  const first_violation = check.kind === "response"
    ? { origin: row(32, 0.5, 1, check.trigger), failure: row(48, 0.75, 0, check.signal), deadline: 0.75 }
    : { origin: row(64, 1, 1, check.signal), failure: row(65, 1.001, 0, check.signal), duration: 1.001 - 1 };
  return structuredClone({
    case_index: 0, name, settings, sample_count: 258, end_time: 4, complete: true, stop_reason: "time_reached",
    checks: [{ check, status: "fail", activations: 1, violations: 1, first_violation }], text: "Case 0\n",
  });
}

test("scenario reports reject superseded inputs, contradictory outcomes and mismatched inspection evidence", () => {
  const scenario = stationScenario();
  scenario.cases[0].experiment.writes[1].time = 1.001;
  const report = scenarioFailure(scenario);
  const created = { run_id: 1, observer: "observe", controller: "control" };
  assert.deepEqual(scenarioReport({ report }, scenario, 0), report);
  assert.throws(() => scenarioReport({ report, created }, scenario, 0));
  assert.throws(() => scenarioReport({ report }, scenario, 0, report));
  assert.throws(() => scenarioReport({ report, created: {} }, scenario, 0, report));
  const replay = structuredClone(report);
  replay.settings = Object.fromEntries(Object.entries(replay.settings).reverse());
  const inspect = () => scenarioReport({ report: replay, created }, scenario, 0, report);
  assert.deepEqual(inspect(), report);
  replay.checks[0].first_violation.failure.value = 1;
  assert.throws(inspect, /differs/);
  for (const patch of [{ name: "other" }, { case_index: 1 }, { sample_count: 514 }, { sample_count: 65 },
    { complete: false }, { end_time: 3 }, { text: "partial" }, { checks: [] }, { controller: "unexpected" }]) {
    assert.throws(() => scenarioReport({ report: { ...report, ...patch } }, scenario, 0));
  }
  const [result] = report.checks;
  for (const patch of [{ status: "pass" }, { activations: 0 }, { activations: 3.5 }, { violations: 0 },
    { violations: 2 }, { reason: "" }, { first_violation: null }, { first_violation: { ...result.first_violation, duration: NaN } }]) {
    assert.throws(() => scenarioReport({ report: { ...report, checks: [{ ...result, ...patch }] } }, scenario, 0));
  }
  scenario.settings.end_time = 5;
  assert.throws(() => scenarioReport({ report }, scenario, 0), /different case or settings/);
  scenario.settings.end_time = 4;
  scenario.checks[0].seconds = 0.25;
  assert.throws(() => scenarioReport({ report }, scenario, 0), /Unexpected check/);
});

test("scenario reports compare zero signs in settings, limits and replay evidence", () => {
  const scenario = stationScenario();
  Object.assign(scenario.settings, { solver: "dopri5", adaptive: { min_step: 1e-6, max_step: 1, abs_tol: 1e-9, rel_tol: -0 } });
  const report = scenarioFailure(scenario);
  report.checks[0].first_violation.failure.value = -0;
  const replay = JSON.parse(scenarioJson(report));
  const created = { run_id: 1, controller: "control", observer: "observe" };
  const inspect = () => scenarioReport({ report: replay, created }, scenario, 0, report);
  assert.deepEqual(inspect(), report);
  replay.settings.adaptive.rel_tol = 0;
  assert.throws(inspect, /different case or settings/);
  replay.settings.adaptive.rel_tol = -0;
  replay.checks[0].first_violation.failure.value = 0;
  assert.throws(inspect, /differs/);
  const check = { kind: "range", name: "Level", signal: scenario.checks[0].signal, min: -0 };
  scenario.checks = [check];
  report.checks = [{ check: { ...check, min: 0 }, status: "pass", activations: report.sample_count, violations: 0 }];
  assert.throws(() => scenarioReport({ report }, scenario, 0), /Unexpected check/);
});

test("scenario reports allow an excursion at row zero and require the previous row for a later range failure", () => {
  const scenario = stationScenario();
  const report = scenarioFailure(scenario);
  const check = { name: "Level", signal: { instance: ["Source reservoir"], member: "h" }, kind: "range", min: 0 };
  scenario.checks = [check];
  const row = { case: report.name, check: check.name, signal: check.signal, index: 0, time: 0, value: -1 };
  const first_violation = { failure: row };
  const result = { check, status: "fail", activations: report.sample_count, violations: 1, first_violation };
  report.checks = [result];
  const verify = () => scenarioReport({ report }, scenario, 0);
  assert.deepEqual(verify(), report);
  first_violation.failure = { ...row, index: 1, time: 1 / 64 };
  assert.throws(verify, /order/);
  first_violation.origin = { ...row, value: 1 };
  assert.deepEqual(verify(), report);
  result.activations = 2;
  assert.throws(verify, /coverage/);
  result.reason = "signal unavailable at row 2";
  assert.deepEqual(verify(), report);
});

test("scenario inspection preserves unfinished cases and verifies trigger and response selectors separately", () => {
  const scenario = stationScenario();
  const [check] = scenario.checks;
  Object.assign(check, { kind: "response", trigger: scenario.cases[0].experiment.alarms[0].signal, seconds: 0.25 });
  scenario.settings.max_steps = 48;
  const report = { ...scenarioFailure(scenario), stop_reason: "step_limit", complete: false, reason: "budget",
    sample_count: 49, end_time: 0.75 };
  const [result] = report.checks;
  assert.throws(() => scenarioReport({ report }, scenario, 0));
  result.reason = "step_limit";
  const expected = scenarioReport({ report }, scenario, 0);
  const payload = { report: structuredClone(report), created: { run_id: 2, controller: "control", observer: "observe" } };
  assert.deepEqual(scenarioReport(payload, scenario, 0, expected), expected);
  const { origin, failure } = payload.report.checks[0].first_violation;
  origin.signal = failure.signal;
  assert.throws(() => scenarioReport(payload, scenario, 0, expected), /Evidence/);
  origin.signal = check.trigger;
  failure.signal = check.trigger;
  assert.throws(() => scenarioReport(payload, scenario, 0, expected), /Evidence/);
  report.sample_count--;
  assert.throws(() => scenarioReport({ report }, scenario, 0));
  Object.assign(report, { stop_reason: "failed", reason: "solver failure", sample_count: 1, end_time: 0 });
  report.checks = [{ check, status: "inconclusive", activations: 0, violations: 0, reason: "failed" }];
  assert.deepEqual(scenarioReport({ report }, scenario, 0), report);
  report.checks[0].status = "not_exercised";
  assert.throws(() => scenarioReport({ report }, scenario, 0));
});

function recordedRows(times, generation = 0) {
  return query => {
    const index = query.index ?? Math.max(0, times.findLastIndex(time => time <= query.time));
    return { generation, index, time: times[index], first_index: 0, first_time: 0,
      last_index: times.length - 1, last_time: times.at(-1) };
  };
}

test("live speed choices preserve exact rates and distinguish targets from measured speed", () => {
  for (const speed of [undefined, "max"]) {
    assert.equal(speedChoice(speed), "max");
    assert.equal(simulationSpeedTarget(speed), "Max");
  }
  for (const speed of [0.1, 1, 10]) assert.equal(speedChoice(speed), String(speed));
  for (const speed of [0.01, 2, 2.3456, 10]) {
    assert.equal(speedPreview("custom", speed).speed, speed);
    assert.equal(simulationSpeedTarget(speed), `×${speed} target`);
  }
  assert.equal(speedChoice(2.3456), "custom");
  assert.equal(simulationSpeedLabel(2.3456), "×2.3456");
  for (const value of [NaN, Infinity, "1", true, 0.0099, 10.0001]) {
    assert.match(speedPreview("custom", value).error, /0.01 to 10/);
  }
});

test("step interval previews use whole wall milliseconds per accepted step", () => {
  for (const [ms, target] of [[1, "1000 steps/s"], [500, "2 steps/s"], [1000, "1 step/s"], [60000, "0.01667 steps/s"]]) {
    const preview = speedPreview("interval", ms);
    assert.deepEqual(preview.speed, { step_interval_ms: ms });
    assert.equal(speedChoice(preview.speed), "interval");
    assert.equal(simulationSpeedLabel(preview.speed), `${ms} ms/step`);
    assert.equal(preview.target, `${ms} ms/step · ${target} target`);
    assert.equal(preview.target, simulationSpeedTarget(preview.speed));
  }
  for (const value of [NaN, Infinity, "1", true, 0, 1.5, 60001]) {
    assert.match(speedPreview("interval", value).error, /whole milliseconds/);
  }
});

test("playback follows elapsed model time and stops at the end captured at Play", async () => {
  const times = [0, 0.25, 0.25000000000000006, 0.7, 1, 1.5];
  let now = 0;
  let tick = null;
  let count = 5;
  const session = {};
  const requested = [];
  const playback = createPlayback({
    change() {},
    now: () => now,
    schedule: cb => { tick = cb; return 1; },
    cancel: () => { tick = null; },
    read: async (_, _signal, query) => {
      requested.push(query);
      return recordedRows(times.slice(0, count))(query);
    },
  });
  playback.observe(session, { generation: 0, time: 1, sample_count: count });
  playback.setSpeed(0.1);
  await playback.play();
  assert.equal(playback.view.frame.index, 0);
  now = 2500;
  await tick();
  assert.equal(playback.view.frame.index, 1);
  playback.setSpeed(1);
  count += 1;
  playback.observe(session, { generation: 0, time: 1.5, sample_count: count });
  now = 2600;
  await tick();
  assert.equal(playback.view.frame.index, 2);
  assert.equal(requested.at(-1).time, 0.35);
  playback.setSpeed(10);
  now = 2675;
  await tick();
  assert.deepEqual(requested.at(-1), { generation: 0, index: 4 });
  assert.equal(playback.view.frame.index, 4);
  assert.equal(playback.view.mode, "playback");
  assert.equal(playback.view.playing, false);
  assert.equal(tick, null);
  await playback.step("End");
  assert.equal(playback.view.frame.index, 5);
  await playback.seek({ time: times[2] });
  assert.equal(playback.view.frame.index, 2);
  await playback.step("ArrowLeft");
  assert.equal(playback.view.frame.index, 1);
});

test("manual seeks, Go Live, inherited cursors and generation changes fence delayed reads", async () => {
  const old = {}, fresh = {};
  const waiting = [];
  const jumped = [];
  const playback = createPlayback({
    change() {},
    generationChanged: (session, generation) => jumped.push([session, generation]),
    read: (session, signal, query) => new Promise((resolve, reject) => waiting.push({ session, signal, query, resolve, reject })),
  });
  playback.observe(old, { generation: 0, time: 1, sample_count: 3 });
  const staleSeek = playback.seek({ index: 1 });
  const latest = playback.seek({ index: 2 });
  assert.equal(waiting[0].signal.aborted, true);
  waiting[1].resolve(recordedRows([0, 0.5, 1])(waiting[1].query));
  await latest;
  waiting[0].resolve(recordedRows([0, 0.5, 1])(waiting[0].query));
  await staleSeek;
  assert.equal(playback.view.frame.index, 2);

  const pending = playback.seek({ index: 1 });
  playback.goLive();
  waiting[2].reject(Object.assign(new Error("late generation"), { status: 409, generation: 1 }));
  await pending;
  assert.equal(playback.view.mode, "live");
  assert.deepEqual(jumped, []);
  playback.inherit({ generation: 0, mode: "playback", frame: { generation: 0, index: 1, time: 0.5 } });
  assert.equal(playback.view.following, true);
  assert.equal(playback.seek({ index: 0 }), undefined);
  playback.inherit(null);
  assert.equal(playback.view.frame.index, 1);
  const nowStale = playback.seek({ index: 2 });
  waiting[3].reject(Object.assign(new Error("generation"), { status: 409, generation: 1 }));
  await nowStale;
  assert.deepEqual(jumped, [[old, 1]]);
  assert.equal(playback.view.extent, null);
  playback.observe(old, { generation: 0, time: 1, sample_count: 3 });
  assert.equal(playback.view.generation, 1);
  playback.observe(fresh, { generation: 0, time: 3, sample_count: 4 });
  assert.equal(playback.view.session, fresh);
  assert.equal(playback.view.mode, "live");
  assert.equal(playback.view.frame, null);
});

test("recorded projections split limits, isolate unavailable names and discard replaced work", async () => {
  const frame = { generation: 2, index: 8, time: 2.1 };
  const session = {};
  const selectors = Array.from({ length: 515 }, (_, index) => ({ instance: [`Axis /${index}`], member: "y[2]" }));
  const invalid = { instance: ["bad"], member: "x" };
  const oversized = { instance: ["x".repeat(128 * 1024)], member: "x" };
  const requests = [];
  const paints = [];
  let received;
  const done = new Promise(resolve => { received = resolve; });
  const projection = createFrameProjection({
    read: async (_, body) => {
      requests.push(body);
      if (body.signals.some(({ instance }) => instance[0] === "bad")) {
        throw Object.assign(new Error("unknown"), { status: 400 });
      }
      return { ...frame, signals: body.signals.map(selector => ({ ...selector, value: 4 })),
        states: body.states.map(selector => ({ ...selector, value: undefined, unavailable: "state_not_recorded" })) };
    },
    change(row) {
      paints.push(row);
      if (row) received(row);
    },
  });
  projection.update(session, frame, "aborted", { signals: [selectors[0]] });
  projection.update(session, frame, "active", { signals: [...selectors, invalid, selectors[3]], states: [oversized, selectors[1]] });
  const row = await done;
  assert.equal(paints.filter(Boolean).length, 1);
  assert(requests.every(query => query.signals.length + query.states.length <= 512 && query.index === 8));
  assert.equal(row.signals.size, 516);
  assert.equal(row.signals.get(frameKey(invalid)).unavailable, "unavailable");
  assert.equal(row.states.get(frameKey(oversized)).unavailable, "unavailable");
  assert.equal(row.states.get(frameKey(selectors[1])).unavailable, "state_not_recorded");
});

test("a held first frame still counts elapsed playback time and live confirmation clears it", async () => {
  let now = 0;
  let release;
  let requested;
  const session = {};
  const rows = recordedRows([0, 0.3, 0.6, 1.0]);
  const playback = createPlayback({
    now: () => now, schedule: () => 1, cancel() {}, change() {},
    async read(_, _signal, query) {
      if (query.index === 0) return new Promise(resolve => { release = () => resolve(rows(query)); });
      requested = query.time;
      return rows(query);
    },
  });
  playback.observe(session, { generation: 0, time: 1, sample_count: 4 });
  const playing = playback.play();
  now = 500;
  playback.setSpeed(0.1);
  now = 1750;
  release();
  await playing;
  assert.equal(requested, 0.625);
  assert.equal(playback.view.frame.index, 2);
  playback.withhold(session);
  assert.equal(playback.view.frame, null);
  assert.equal(playback.view.extent, null);
  assert.equal(playback.view.snapshot, null);
  assert.equal(playback.view.mode, "live");
  assert.equal(playback.view.playing, false);
  playback.observe(session, { generation: 0, time: 1, sample_count: 4 });
  assert.equal(playback.view.extent.last_index, 3);
});
