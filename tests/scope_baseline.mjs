import assert from "node:assert/strict";
import test from "node:test";
import {
  baselineLimit, baselineSize, captureBaseline, nearestSampleIndex,
} from "../src/bin/server/observer/baseline.js";

const source = JSON.stringify([["branch / A", "__proto__"], "y"]);
const channel = (name) => ({
  channel: name, name: `Channel ${name}`, axisName: name, source,
  selector: {instance: ["branch / A", "__proto__"], member: "y"}, color: 2,
});
const sample = (time, value) => ({time, values: new Map([[source, value]])});

test("a baseline detaches from the projection and keeps channel labels with one shared series", () => {
  const channels = [channel("reference A"), channel("reference  A")];
  const samples = [sample(0, 4), sample(0.125, 7)];
  const baseline = captureBaseline("18", 3, "Kp = 2", channels, samples);
  channels[0].selector.instance[0] = "new path";
  channels[0].axisName = "renamed";
  channels.pop();
  samples[1].values.set(source, 19);
  samples[0].time = 1;
  samples.push(sample(0.25, 8));
  assert.equal(baseline.runId, "18");
  assert.equal(baseline.generation, 3);
  assert.equal(baseline.description, "Kp = 2");
  assert.deepEqual(baseline.series.map(({channel}) => channel), ["reference A", "reference  A"]);
  assert.equal(baseline.series[0].axisName, "reference A");
  assert.deepEqual(baseline.series[0].selector.instance, ["branch / A", "__proto__"]);
  assert.deepEqual([...baseline.times], [0, 0.125]);
  assert.equal(baseline.values.size, 1);
  assert.deepEqual([...baseline.values.get(source)], [4, 7]);
});

test("baseline size counts time and unique sources and rejects before copying values", () => {
  const repeats = [channel("a"), channel("b")];
  const count = baselineLimit / 2;
  assert.equal(baselineSize(count, repeats), baselineLimit);
  assert.equal(baselineSize(count + 1, repeats), baselineLimit + 2);
  assert.throws(() => captureBaseline("1", 0, "", repeats, {length: count + 1}), /storage limit/);
  assert.throws(() => captureBaseline("1", 0, "", [], [sample(0, 1)]), /selected channels/);
  const incomplete = {time: 0, values: new Map()};
  assert.throws(() => captureBaseline("1", 0, "", repeats, [incomplete]), /missing accepted values/);
});

test("baseline inspection returns the closest accepted index in range and breaks ties earlier", () => {
  const times = Float64Array.of(0, 0.125, 0.5, 0.625);
  const nearest = (time) => nearestSampleIndex(times.length, (index) => times[index], time);
  assert.equal(nearest(0.09375), 1);
  assert.equal(nearest(0.0625), 0);
  assert.equal(nearest(0.3125), 1);
  assert.equal(nearest(0.625), 3);
  assert.equal(nearest(0.62501), null);
  assert.equal(nearest(-0.001), null);
  assert.equal(nearest(undefined), null);
  assert.equal(nearestSampleIndex(1, () => 0, 0), 0);
});
