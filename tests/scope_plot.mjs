import assert from "node:assert/strict";
import test from "node:test";
import { plotLegend } from "../src/bin/server/observer/plot-tools.js";
import {
  axisFraction, axisTicks, axisValue, clipPlotSegment, clipSegment, fitAxis, plotTransform, selectedRange, validPlotRange,
} from "../src/bin/server/observer/plot.js";

const range = (timeStart, timeEnd, valueMin, valueMax) => ({timeStart, timeEnd, valueMin, valueMax});
const point = (time, value) => ({time, value});

test("the legend keeps duplicate taps distinct and reports inactive signals beyond its visible labels", () => {
  const tap = channel => ({channel, source: "plant/y", axisName: channel, name: `${channel} · plant/y`, color: 1});
  const position = tap("Position");
  const copy = tap("Position copy");
  const inactive = {...tap("Integral"), source: "controller/i", condition: "Inactive"};
  const series = [position, copy, tap("Third"), inactive];
  const legend = plotLegend(series);
  assert.deepEqual(legend.visible.map(item => item.axisName), ["Position", "Position copy", "Third"]);
  assert.equal(legend.more, 1);
  assert.equal(legend.notice, "Inactive · Integral");
  assert.equal(plotLegend([position]).notice, "");
  const axes = [{channel: "Integral", axis: "X"}, {channel: "Position", axis: "Y"}];
  assert.equal(plotLegend(series, null, axes).notice, "Inactive · Integral");
  const pinned = plotLegend([position], {series: [position, copy]});
  assert.equal(pinned.visible.length, 2);
  assert.equal(pinned.visible[1].pinned, true);
  assert.equal(pinned.visible[1].name, "Position copy · plant/y");
});

test("a plot selection fixes both axes and reverses without changing the window", () => {
  const fit = plotTransform(800, 350, range(0, 8, -4, 4));
  const middle = (plot) => [
    {x: plot.left + (plot.right - plot.left) / 4, y: plot.top + (plot.bottom - plot.top) / 4},
    {x: plot.right - (plot.right - plot.left) / 4, y: plot.bottom - (plot.bottom - plot.top) / 4},
  ];
  const [first, last] = middle(fit);
  const fixed = selectedRange(fit, first, last);
  assert.deepEqual(fixed, range(2, 6, -2, 2));
  assert.deepEqual(selectedRange(fit, last, first), fixed);
  const nested = plotTransform(800, 350, fixed);
  assert.deepEqual(selectedRange(nested, ...middle(nested)), range(3, 5, -1, 1));
});

test("point fits and selections keep both bounds finite and distinct where representable", () => {
  for (const value of [0, 3, -3, Number.MIN_VALUE, -Number.MIN_VALUE, Number.MAX_VALUE, -Number.MAX_VALUE]) {
    const [low, high] = fitAxis(value, value);
    assert(Number.isFinite(low) && Number.isFinite(high));
    assert(low < high && low <= value && value <= high);
    const plot = plotTransform(300, 280, range(low, high, low, high));
    assert(Number.isFinite(plot.x(value)) && Number.isFinite(plot.y(value)));
  }
  assert.equal(validPlotRange(range(5, 4, 0, 1)), false);
  assert.equal(validPlotRange(range(0, 1, 0, Infinity)), false);
  assert.equal(validPlotRange(range(1e16, 1e16 + 1, 0, 1)), false);
  assert.equal(validPlotRange(range(1e16, 1e16 + 2, -Number.MAX_VALUE, Number.MAX_VALUE)), true);
});

test("axes use finite coordinates and distinct labels for overflowing and adjacent windows", () => {
  const max = Number.MAX_VALUE;
  for (const [low, high] of [[-max, max], [1e16, 1e16 + 2], [0, Number.MIN_VALUE]]) {
    assert.equal(axisFraction(low, high, low), 0);
    assert.equal(axisFraction(low, high, high), 1);
    assert.equal(axisValue(low, high, 0), low);
    assert.equal(axisValue(low, high, 1), high);
    const {ticks} = axisTicks(low, high, 5);
    assert.equal(new Set(ticks.map(({label}) => label)).size, ticks.length);
    assert(ticks.every(({fraction, label}) => Number.isFinite(fraction) && Number.isFinite(Number(label))));
    assert(ticks.length >= 2);
  }
  assert.equal(axisValue(-max, max, 0.5), 0);
  assert.equal(axisFraction(-max, max, 0), 0.5);
  assert.deepEqual(axisTicks(1e16, 1e16 + 2, 5), {
    offset: 1e16, ticks: [{fraction: 0, label: "0"}, {fraction: 1, label: "2"}],
  });
});

test("segment clipping keeps crossings with no sample inside and does not extend a trace", () => {
  const zoom = range(2, 6, -2, 2);
  assert.deepEqual(clipSegment(point(0, -4), point(8, 4), zoom), [point(2, -2), point(6, 2)]);
  assert.deepEqual(clipSegment(point(2, -4), point(5, 2), zoom), [point(3, -2), point(5, 2)]);
  assert.deepEqual(clipSegment(point(0, 0), point(3, 0), zoom), [point(2, 0), point(3, 0)]);
  assert.deepEqual(clipPlotSegment(point(7, 3), point(8, 4), range(8, 9, 3, 5)),
    [point(0, 0.5), point(0, 0.5)]);
  assert.equal(clipSegment(point(2, 5), point(6, 3), zoom), null);
  const max = Number.MAX_VALUE;
  assert.deepEqual(clipSegment(point(-max, -max), point(max, max), range(-1, 1, -2, 2)),
    [point(-1, -1), point(1, 1)]);
  assert.deepEqual(clipSegment(point(0, max), point(1, -max), range(0, 1, -1, 1)),
    [point(0.5, 1), point(0.5, -1)]);
});

test("plot clipping preserves fractional crossings between adjacent model values", () => {
  const offset = 1e16;
  assert.deepEqual(clipPlotSegment(point(0, offset), point(1, offset + 2), range(0.25, 0.75, offset, offset + 2)),
    [point(0, 0.25), point(1, 0.75)]);
  const max = Number.MAX_VALUE;
  assert.deepEqual(clipPlotSegment(point(-max, offset), point(max, offset + 2), range(-0.1, 0.1, offset, offset + 2)),
    [point(0, 0.5), point(1, 0.5)]);
  assert.deepEqual(clipPlotSegment(point(0, -1e308), point(1, 1e308), range(0, 0.5, -1, 1)),
    [point(1, 0), point(1, 0.5)]);
  const upper = clipPlotSegment(point(0, -1e308), point(1, 1e308), range(0.5, 1, -1, 1));
  assert.deepEqual(upper.map(({value}) => value), [0.5, 1]);
  assert(upper.every(({time}) => time >= 0 && time < 1e-300));
  assert(Number.isFinite(axisFraction(max - 1e293, max, -max)));
});
