import { nearestSampleIndex } from "./baseline.js";
import { axisFraction, clipPlotSegment, fitAxis, inPlot } from "./plot.js";

export const phasePointLimit = 8192;

// The selector is deduplicated for transport. The receiving channel (which
// includes its lane) still identifies a distinct axis and baseline column.
export const phaseKey = ({ channel, source }) => JSON.stringify([channel, source]);

export function completePhasePair(pair, channels) {
  const next = [...pair];
  for (const axis of [0, 1]) {
    if (next[axis]) continue;
    const other = next[1 - axis];
    next[axis] = channels.find((channel) => !other || phaseKey(channel) !== phaseKey(other)) ?? null;
  }
  return next;
}

export function hasPhasePair(dataset, pair) {
  return pair.every(Boolean) && phaseKey(pair[0]) !== phaseKey(pair[1]) &&
    pair.every((choice) => dataset.series.some((channel) => phaseKey(channel) === phaseKey(choice)));
}

export function phasePoint(dataset, pair, offset) {
  if (!dataset || offset === null || offset < 0 || offset >= dataset.count) return null;
  const index = dataset.indexAt ? dataset.indexAt(offset) : offset;
  const time = dataset.timeAt(offset);
  const x = dataset.valueAt(offset, pair[0].source);
  const y = dataset.valueAt(offset, pair[1].source);
  if (!Number.isFinite(time) || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { index, time, x, y };
}

export function phaseInspection(dataset, pair, offset, matchTime) {
  if (!dataset) return { status: "waiting" };
  if (!hasPhasePair(dataset, pair)) return { status: "uncaptured" };
  if (dataset.pinned) {
    if (!Number.isFinite(matchTime)) return { status: "waiting" };
    offset = nearestSampleIndex(dataset.count, dataset.timeAt, matchTime);
    if (offset === null) return { status: "outside" };
  }
  const point = phasePoint(dataset, pair, offset);
  return point ? { status: "accepted", point } : { status: "missing" };
}

export function buildPhaseTrace(dataset, pair) {
  if (!hasPhasePair(dataset, pair)) return null;
  const points = [];
  const simplified = dataset.count > phasePointLimit;
  // Each consecutive bin can contribute at most six points. Keep each
  // point's continuity ID, including gaps that do not survive simplification.
  const stride = simplified ? Math.ceil(dataset.count / Math.floor(phasePointLimit / 6)) : 1;
  let extent = null;
  let previous = null;
  let run = 0;
  let bin = null;

  function flush() {
    if (bin) {
      const ordered = [...new Set([bin.first, bin.lowX, bin.highX, bin.lowY, bin.highY, bin.last])];
      points.push(...ordered.sort((a, b) => a.index - b.index));
      bin = null;
    }
  }

  for (let offset = 0; offset < dataset.count; offset += 1) {
    if (simplified && offset % stride === 0) flush();
    const point = phasePoint(dataset, pair, offset);
    if (!point) {
      previous = null;
      continue;
    }
    if (previous === null || point.index !== previous + 1) run += 1;
    previous = point.index;
    point.run = run;
    if (!extent) extent = { lowX: point.x, highX: point.x, lowY: point.y, highY: point.y };
    else {
      extent.lowX = Math.min(extent.lowX, point.x);
      extent.highX = Math.max(extent.highX, point.x);
      extent.lowY = Math.min(extent.lowY, point.y);
      extent.highY = Math.max(extent.highY, point.y);
    }
    if (!simplified) points.push(point);
    else if (!bin) bin = { first: point, last: point, lowX: point, highX: point, lowY: point, highY: point };
    else {
      bin.last = point;
      if (point.x < bin.lowX.x) bin.lowX = point;
      if (point.x > bin.highX.x) bin.highX = point;
      if (point.y < bin.lowY.y) bin.lowY = point;
      if (point.y > bin.highY.y) bin.highY = point;
    }
  }
  flush();
  return { points, extent, simplified, pinned: Boolean(dataset.pinned) };
}

export function fitPhaseTraces(traces) {
  const extents = traces.flatMap(({ extent }) => extent ? [extent] : []);
  if (!extents.length) return null;
  const [timeStart, timeEnd] = fitAxis(Math.min(...extents.map((e) => e.lowX)), Math.max(...extents.map((e) => e.highX)));
  const [valueMin, valueMax] = fitAxis(Math.min(...extents.map((e) => e.lowY)), Math.max(...extents.map((e) => e.highY)));
  return { timeStart, timeEnd, valueMin, valueMax };
}

export function createPhaseCache() {
  const cached = new WeakMap();
  return (dataset, pair) => {
    const key = JSON.stringify(pair.map(phaseKey));
    const { identity, count } = dataset;
    const previous = cached.get(identity);
    if (previous?.key === key && previous.count === count) return previous.trace;
    const trace = buildPhaseTrace(dataset, pair);
    cached.set(identity, { key, count, trace });
    return trace;
  };
}

const samePoint = (a, b) => a?.time === b.time && a.value === b.value;

export function phaseGeometry(trace, range) {
  const segments = [];
  const dots = [];
  let previous = null;
  let previousRun = null;
  let previousInside = false;
  let part = null;

  function finishPart() {
    if (part && !part.hasSpan) dots.push(part.end);
    part = null;
  }

  for (const { x, y, run } of trace.points) {
    const point = { time: x, value: y };
    const inside = inPlot(point, range);
    if (run !== previousRun) {
      finishPart();
      previous = null;
    }
    if (previous) {
      const clipped = clipPlotSegment(previous, point, range);
      if (clipped) {
        const [from, to] = clipped;
        if (!previousInside || !samePoint(part?.end, from)) finishPart();
        const hasSpan = !samePoint(from, to);
        if (hasSpan) segments.push({ from, to, join: part?.hasSpan ?? false });
        part = { end: to, hasSpan: hasSpan || part?.hasSpan };
      } else finishPart();
    } else if (inside) {
      part = {
        end: {
          time: axisFraction(range.timeStart, range.timeEnd, x),
          value: axisFraction(range.valueMin, range.valueMax, y),
        },
        hasSpan: false,
      };
    }
    if (!inside) finishPart();
    previous = point;
    previousRun = run;
    previousInside = inside;
  }
  finishPart();
  return { segments, dots };
}
