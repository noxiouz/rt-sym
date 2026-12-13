import assert from "node:assert/strict";
import test from "node:test";
import { compactNumber, difference, exactNumber, measureDataset, readingPair } from "../src/bin/server/observer/measurements.js";

const channels = [
  {name: "Channel x · integrator / y", source: "x", color: 0},
  {name: "Channel y · second / y", source: "y", color: 1},
];

function dataset(step, count, series = channels) {
  return {
    count, series,
    timeAt: (index) => index * step,
    valueAt: (index, source) => source === "x" ? 1 + 2 * index * step : 3 - index * step,
  };
}

function differences({a, b, channels}) {
  return [difference(a?.time, b?.time, " s"), ...channels.map(({a, b}) => difference(a, b))];
}

test("measurements use each trace's nearest accepted times, including the earlier tie", () => {
  const anchors = {A: 0.125, B: 0.76};
  const current = measureDataset(dataset(0.125, 11), anchors);
  const baseline = measureDataset(dataset(0.25, 5), anchors);
  assert.deepEqual([current.a, current.b], [{index: 1, time: 0.125}, {index: 6, time: 0.75}]);
  assert.deepEqual([baseline.a, baseline.b], [{index: 0, time: 0}, {index: 3, time: 0.75}]);
  assert.deepEqual(current.channels.map(({a, b}) => [a, b]), [[1.25, 2.5], [2.875, 2.25]]);
  assert.deepEqual(baseline.channels.map(({a, b}) => [a, b]), [[1, 2.5], [3, 2.25]]);
  assert.deepEqual(differences(current), ["+0.625 s", "+1.25", "-0.625"]);
  assert.deepEqual(differences(baseline), ["+0.75 s", "+1.5", "-0.75"]);
  assert.deepEqual(differences(measureDataset(dataset(0.25, 5), {A: 0.76, B: 0.125})),
    ["-0.75 s", "-1.5", "+0.75"]);
  assert.deepEqual(differences(measureDataset(dataset(0.25, 5), {A: 0.76, B: 0.76})),
    ["0 s", "0", "0"]);
});

test("committed history alone determines availability, including repeated and missing channels", () => {
  const anchors = {A: 0.125, B: 1.125};
  const repeat = {name: "Channel x mirror · integrator / y", source: "x", color: 0};
  const projection = dataset(0.125, 0, [channels[0], repeat]);
  assert.deepEqual(differences(measureDataset(projection, anchors)), ["—", "—", "—"]);
  projection.count = 7;
  const partial = measureDataset(projection, anchors);
  assert.equal(partial.a.index, 1);
  assert.equal(partial.b, null);
  assert.deepEqual(differences(partial), ["—", "—", "—"]);
  projection.count = 11;
  const complete = measureDataset(projection, anchors);
  assert.equal(complete.b.index, 9);
  assert.deepEqual(complete.channels.map(({name}) => name), [channels[0].name, repeat.name]);
  assert.deepEqual(differences(complete), ["+1 s", "+2", "+2"]);
  projection.valueAt = (index) => index === 1 ? 1.25 : undefined;
  assert.deepEqual(differences(measureDataset(projection, anchors)), ["+1 s", "—", "—"]);
});

test("measurements preserve adjacent values, report overflow, and search without reading the full trace", () => {
  const offset = 1e16;
  const count = 1_000_001;
  let timeReads = 0;
  const source = dataset(1, count, channels.slice(0, 1));
  source.timeAt = (index) => { timeReads += 1; return offset + 2 * index; };
  source.valueAt = (index) => offset + 2 * index;
  const measured = measureDataset(source, {A: offset + 2, B: offset + 4});
  assert(timeReads < 60);
  assert.equal(exactNumber(measured.a.time), "10000000000000002");
  assert.equal(exactNumber(measured.channels[0].b), "10000000000000004");
  assert.deepEqual(differences(measured), ["+2 s", "+2"]);
  assert.equal(difference(-Number.MAX_VALUE, Number.MAX_VALUE), "Out of range");
  assert.equal(difference(Number.MAX_VALUE, -Number.MAX_VALUE), "Out of range");
  assert.equal(exactNumber(-0), "-0");
  assert.equal(compactNumber(0.35000000000000026), "0.35");
  assert.deepEqual(readingPair(1, 1 + Number.EPSILON), ["1", "1.0000000000000002"]);
  assert.deepEqual(readingPair(offset, offset + 2), ["10000000000000000", "10000000000000002"]);
});
