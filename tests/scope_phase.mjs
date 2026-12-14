import assert from "node:assert/strict";
import test from "node:test";
import { drawPhaseChart } from "../src/bin/server/observer/phase-chart.js";
import {
  buildPhaseTrace, completePhasePair, createPhaseCache, fitPhaseTraces, hasPhasePair,
  phaseGeometry, phaseInspection, phaseKey, phasePoint, phasePointLimit,
} from "../src/bin/server/observer/phase.js";

const identity = (port, lane, path, member) => ({
  channel: JSON.stringify([port, lane]),
  source: JSON.stringify([path, member]),
});
const x = identity("Measured / x", 1, ["motor / #1"], "bus[1]");
const y = identity("Measured / x", 2, ["motor / #1"], "bus[2]");
const repeated = identity("x [tap]", null, ["motor / #1"], "bus[1]");
const pair = [x, y];
const range = (timeStart, timeEnd, valueMin, valueMax) => ({ timeStart, timeEnd, valueMin, valueMax });

function dataset(rows, { series = pair, pinned = false } = {}) {
  return {
    identity: rows, count: rows.length, pinned, series,
    indexAt: (offset) => rows[offset][3] ?? offset,
    timeAt: (offset) => rows[offset][0],
    valueAt: (offset, source) => rows[offset][source === x.source ? 1 : 2],
  };
}

test("axis identities distinguish the receiving lane, source, and independent taps", () => {
  const trace = dataset([[0, 2, 4]], { series: [x, repeated, y] });
  assert.notEqual(phaseKey(repeated), phaseKey(x));
  assert.notEqual(phaseKey(y), phaseKey(x));
  assert.deepEqual(completePhasePair([null, null], trace.series), [x, repeated]);
  assert.deepEqual(completePhasePair(pair, [x, repeated]), pair);
  assert.deepEqual(completePhasePair([null, x], [x, repeated]), [repeated, x]);
  assert(hasPhasePair(trace, [x, repeated]));
  assert(!hasPhasePair(trace, [x, x]));
  assert(!hasPhasePair(dataset([[0, 2, 4]]), [x, repeated]));
  assert(!hasPhasePair(trace, [x, { ...y, source: y.source.normalize() + " " }]));
  assert.deepEqual(phasePoint(trace, [x, repeated], 0), { index: 0, time: 0, x: 2, y: 2 });
});

test("quadrature retains acceptance order and counts only actual index and pair gaps", () => {
  const trace = buildPhaseTrace(dataset([
    [0, 0, 1], [.25, 1, 0], [.5, 0, -1], [.75, -1, 0], [1, 0, 1],
    [1.01, 2, 3], [12, 3, 2], [13, 3, null], [200, 4, 5], [201, 6, 7, 10],
    [203, Infinity, 3, 11], [204, 4, 5, 12],
  ]), pair);
  assert.deepEqual(trace.points.map(({ index, run, x, y }) => [index, run, x, y]), [
    [0, 1, 0, 1], [1, 1, 1, 0], [2, 1, 0, -1], [3, 1, -1, 0], [4, 1, 0, 1],
    [5, 1, 2, 3], [6, 1, 3, 2], [8, 2, 4, 5], [10, 3, 6, 7], [12, 4, 4, 5],
  ]);
  const { segments, dots } = phaseGeometry(trace, fitPhaseTraces([trace]));
  assert.equal(segments.length, 6);
  assert.equal(dots.length, 3);
  assert(!trace.simplified);
});

test("baseline uses its own rows, accepts an earlier tie, and rejects missing identities or overlap", () => {
  const prior = dataset([[0, 2, 4], [.5, 3, 7], [1, 7, 3]], { pinned: true });
  const current = dataset([[0, 1, 1], [.75, 9, -3], [.9, 3, 5], [1.25, 4, 2]]);
  const sample = phaseInspection(current, pair, 1);
  assert.deepEqual(sample, { status: "accepted", point: { index: 1, time: .75, x: 9, y: -3 } });
  assert.deepEqual(phaseInspection(prior, pair, 1, sample.point.time),
    { status: "accepted", point: { index: 1, time: .5, x: 3, y: 7 } });
  assert.deepEqual(phaseInspection(prior, pair, 2, .9),
    { status: "accepted", point: { index: 2, time: 1, x: 7, y: 3 } });
  assert.equal(phaseInspection(prior, pair, 3, 1.25).status, "outside");
  assert.equal(phaseInspection(prior, [repeated, y], 1, .75).status, "uncaptured");
  assert.deepEqual(fitPhaseTraces([buildPhaseTrace(prior, pair), buildPhaseTrace(current, pair)]), range(1, 9, -3, 7));
});

test("clipping preserves backward direction, vertical segments, and isolated visible points", () => {
  const trace = buildPhaseTrace(dataset([[0, 2, 0], [1, -2, 0], [2, 0, -2, 4], [3, 0, 2, 5]]), pair);
  assert.deepEqual(phaseGeometry(trace, range(-1, 1, -1, 1)).segments, [
    { from: { time: 1, value: .5 }, to: { time: 0, value: .5 }, join: false },
    { from: { time: .5, value: 0 }, to: { time: .5, value: 1 }, join: false },
  ]);
  const point = buildPhaseTrace(dataset([[0, 4, 7]]), pair);
  const fitted = fitPhaseTraces([point]);
  const { dots, segments } = phaseGeometry(point, fitted);
  assert(Math.abs(dots[0].time - .5) < 1e-14);
  assert(Math.abs(dots[0].value - .5) < 1e-14);
  assert.equal(segments.length, 0);
  assert.deepEqual(phaseGeometry(trace, range(2, 3, -1, 1)).dots, [{ time: 0, value: .5 }]);
});

test("separate visits to the window retain isolated hits alongside other visible parts", () => {
  const fitted = range(0, 1, 0, 1);
  const trace = buildPhaseTrace(dataset([[0, 0, 0], [1, -1, -1], [2, -1, 1], [3, 0, 1]]), pair);
  assert.deepEqual(phaseGeometry(trace, fitted), {
    segments: [], dots: [{ time: 0, value: 0 }, { time: 0, value: 1 }],
  });
  const adjacent = buildPhaseTrace(dataset([[0, 0, 0], [1, -1, 0], [2, 0, 1]]), pair);
  assert.deepEqual(phaseGeometry(adjacent, fitted), phaseGeometry(trace, fitted));
  const line = buildPhaseTrace(dataset([[0, 0, 0], [1, -1, -1], [2, -1, .5], [3, 1, .5]]), pair);
  assert.deepEqual(phaseGeometry(line, fitted), {
    segments: [{ from: { time: 0, value: .5 }, to: { time: 1, value: .5 }, join: false }],
    dots: [{ time: 0, value: 0 }],
  });
});

test("100,000 rows retain far extrema in a bounded drawing without bridging small or large gaps", () => {
  const rows = Array.from({ length: 100_000 }, (_, index) => [
    index / 4, index / 100_000, (index % 7) - 3, index + Number(index > 58_321),
  ]);
  rows[28_121][1] = 800;
  rows[42_283][1] = -850;
  rows[61_009][2] = 700;
  rows[73_719][2] = -781;
  rows[65_315][2] = null;
  for (let index = 85_000; index < 87_000; index += 1) rows[index][1] = NaN;
  const input = dataset(rows);
  const trace = buildPhaseTrace(input, pair);
  assert(trace.simplified);
  assert(trace.points.length <= phasePointLimit);
  assert.equal(trace.points[0].index, 0);
  assert.equal(trace.points.at(-1).index, 100_000);
  assert.equal(new Set(trace.points.map(({ run }) => run)).size, 4);
  assert(trace.points.every((point, index) => index === 0 || point.index > trace.points[index - 1].index));
  const fitted = fitPhaseTraces([trace]);
  assert.deepEqual(fitted, range(-850, 800, -781, 700));
  const { segments } = phaseGeometry(trace, fitted);
  assert.equal(segments.filter(({ join }) => !join).length, 4);
  const skipped = rows.findIndex((row, index) => index > 3 && row[3] === index &&
    !trace.points.some((point) => point.index === index));
  assert(skipped > 0);
  const [time, x, y] = rows[skipped];
  assert.deepEqual(phaseInspection(input, pair, skipped).point, { index: skipped, time, x, y });
});

test("the trace cache reuses a stable projection and discards changes of rows, size, or axes", () => {
  const rows = [[0, 1, 2]];
  const cached = createPhaseCache();
  const first = cached(dataset(rows), pair);
  assert.equal(cached(dataset(rows), pair), first);
  assert.notEqual(cached(dataset(rows), [...pair].reverse()), first);
  rows.push([1, 2, 3]);
  assert.equal(cached(dataset(rows), pair).points.length, 2);
  assert.notEqual(cached(dataset([[0, 1, 2], [1, 2, 3]]), pair), first);
});

test("a visible exact marker suppresses the empty-window caption even when skipped by drawing", () => {
  const method = () => {};
  const fakeContext = () => new Proxy({}, {
    get: (obj, property) => obj[property] ?? (property === "measureText" ? () => ({ width: 34 }) : method),
  });
  const fakeCanvas = () => {
    const ctx = fakeContext();
    return { getContext: () => ctx };
  };
  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  globalThis.document = { createElement: fakeCanvas };
  globalThis.window = { devicePixelRatio: 1 };
  try {
    const rows = [[0, 0, 0], [1, 1, 0], [2, .5, .5], [3, 1, 1], [4, 0, 1]];
    for (let index = rows.length; index < 8193; index += 1) rows.push([index, 0, 1]);
    const input = dataset(rows);
    const trace = buildPhaseTrace(input, pair);
    const window = range(.45, .55, .45, .55);
    assert(!trace.points.some(({ index }) => index === 2));
    assert.equal(phaseGeometry(trace, window).segments.length, 0);
    const canvas = fakeCanvas();
    const empty = {};
    const settings = { labels: ["X", "Y"], range: window, size: { width: 320, height: 255 } };
    drawPhaseChart(canvas, empty, [trace], [phaseInspection(input, pair, 2)], settings);
    assert.equal(empty.hidden, true);
    drawPhaseChart(canvas, empty, [trace], [phaseInspection(input, pair, 1)], settings);
    assert.equal(empty.hidden, false);
    assert.equal(empty.textContent, "No trajectory in this window.");
  } finally {
    globalThis.document = previousDocument;
    globalThis.window = previousWindow;
  }
});
