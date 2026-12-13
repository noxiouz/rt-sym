import assert from "node:assert/strict";
import test from "node:test";
import {
  appendSamples, breakBefore, missingRanges, payloadLimit, rowLimit, sampleValue,
} from "../src/bin/observe_native/samples.js";

function payload(size, indices) {
  const buffer = new ArrayBuffer(size * indices.length);
  const view = new DataView(buffer);
  indices.forEach((index, position) => {
    const offset = position * size;
    view.setBigUint64(offset, BigInt(index), true);
    view.setFloat64(offset + 8, 0.375 + index / 1024, true);
    if (size >= 24) view.setFloat64(offset + 16, index * 2, true);
  });
  return buffer;
}

test("accepts exact indices and flags gaps independently of the slider position", () => {
  const rows = [];
  appendSamples(rows, payload(24, [0, 1, 4]), 24);
  appendSamples(rows, payload(24, [5, 1000]), 24);
  assert.deepEqual(rows.map(({ index }) => index), [0, 1, 4, 5, 1000]);
  assert.deepEqual(rows.map((_, position) => breakBefore(rows, position)), [false, false, true, false, true]);
  assert.deepEqual(missingRanges(rows), [[2, 3], [6, 999]]);
  assert.equal(rows.at(-1).time, 1.3515625);
  assert.equal(sampleValue(rows.at(-1), 0), 2000);
});

test("limits the browser window by both sample count and payload bytes", () => {
  const sequence = (first, count) => Array.from({ length: count }, (_, i) => i + first);
  for (const size of [16, 32_768]) {
    const rows = [], budget = Math.min(rowLimit, Math.floor(payloadLimit / size));
    appendSamples(rows, payload(size, sequence(0, budget)), size);
    appendSamples(rows, payload(size, [budget]), size);
    assert.equal(rows.length, budget);
    assert.equal(rows.at(-1).index, budget);
    assert.deepEqual(missingRanges(rows), [[0, 0]]);
    assert.notEqual(rows[0].view.buffer, rows[1].view.buffer);
  }
});

test("a rejected payload cannot partially append or evict any earlier samples", () => {
  const rows = [];
  appendSamples(rows, payload(24, [1, 2]), 24);
  const nonfinite = payload(24, [3, 4]);
  new DataView(nonfinite).setFloat64(40, Infinity, true);
  for (const buffer of [
    payload(24, [3, 3]), payload(24, [3, 2 ** 53]), payload(24, [2, 3]),
    new ArrayBuffer(payloadLimit + 24), new ArrayBuffer(23), nonfinite,
  ]) {
    assert.throws(() => appendSamples(rows, buffer, 24));
    assert.deepEqual(rows.map(({ index }) => index), [1, 2]);
  }
});

test("shared plot draws a line only between adjacent captures and marks isolated readings", async () => {
  const { colors, drawObservationChart } = await import("../src/bin/server/observer/chart.js");
  const rows = [];
  appendSamples(rows, payload(24, [0, 1, 1000]), 24);
  const recorded = [];
  let points = [];
  const ctx = {
    scale() {}, save() {}, restore() {}, clip() {}, rect() {},
    setLineDash() {}, fillText() {}, measureText: () => ({ width: 12 }),
    beginPath() { points = []; },
    moveTo(x, y) { points.push(["move", x, y]); },
    lineTo(x, y) { points.push(["line", x, y]); },
    arc(x, y) { points.push(["mark", x, y]); },
    stroke() { if (this.strokeStyle === colors[0]) recorded.push(...points); },
    fill() { if (this.fillStyle === colors[0]) recorded.push(...points); },
  };
  globalThis.window = { devicePixelRatio: 1 };
  const canvas = {
    getContext: () => ctx,
    getBoundingClientRect: () => ({ width: 800, height: 250 }),
    width: 0, height: 0,
  };
  const series = [{ source: 0, color: 0 }];
  const empty = {};
  drawObservationChart(canvas, empty, [{
    count: rows.length, series,
    timeAt: (position) => rows[position].time,
    valueAt: (position, slot) => sampleValue(rows[position], slot),
    breakBefore: (position) => breakBefore(rows, position),
  }], series);
  assert.equal(empty.hidden, true);
  assert.deepEqual(recorded.map(([kind]) => kind), ["move", "line", "mark"]);
  assert.ok(recorded[1][1] - recorded[0][1] < 2);
  assert.ok(recorded[2][1] - recorded[1][1] > 500);
});

test("owner revision orders authority even at an unchanged accepted capture", async () => {
  const { mergeAuthority } = await import("../src/bin/observe_native/samples.js");
  const old = { revision: 3, link: "live", granted: true, leased: true, mode: "paused", leaseRevision: 1 };
  const revoked = { ...old, revision: 4, granted: false, leased: false, leaseRevision: 0 };
  assert.deepEqual(mergeAuthority(old, revoked), revoked);
  assert.deepEqual(mergeAuthority(revoked, old), revoked);
  const resumed = { ...revoked, revision: 5, mode: "running" };
  assert.deepEqual(mergeAuthority(resumed, revoked), resumed);
  const closed = { ...resumed, link: "lost" };
  assert.deepEqual(mergeAuthority(resumed, closed), closed);
  assert.deepEqual(mergeAuthority(closed, resumed), closed);
});
