export function validPlotRange({ timeStart, timeEnd, valueMin, valueMax }) {
  return [timeStart, timeEnd, valueMin, valueMax].every(Number.isFinite) &&
    timeStart < timeEnd && valueMin < valueMax;
}

export function fitAxis(low, high) {
  if (low < high) return [low, high];
  const padding = low === 0 ? 0.05 : Math.max(Number.MIN_VALUE, Math.abs(low) * 0.05);
  return [Math.max(-Number.MAX_VALUE, low - padding), Math.min(Number.MAX_VALUE, high + padding)];
}

export function axisFraction(start, end, value) {
  const span = end - start;
  const delta = value - start;
  return Number.isFinite(span) && Number.isFinite(delta) ? delta / span
    : (value / 2 - start / 2) / (end / 2 - start / 2);
}

export function axisValue(start, end, fraction) {
  if (fraction === 0) return start;
  if (fraction === 1) return end;
  const span = end - start;
  return Number.isFinite(span) ? start + span * fraction : start * (1 - fraction) + end * fraction;
}

function tickLabel(value) {
  if (value === 0) return "0";
  const magnitude = Math.abs(value);
  if (magnitude < 0.0001 || magnitude >= 1e6) {
    const short = value.toExponential(3);
    const finite = Number.isFinite(Number(short)) ? short : value.toExponential(6);
    return finite.replace(/\.?0+(?=e)/, "").replace("e+", "e");
  }
  return Number(value.toPrecision(4)).toString();
}

export function axisTicks(start, end, divisions) {
  const values = [...new Set(Array.from({ length: divisions + 1 }, (_, index) =>
    axisValue(start, end, index / divisions)))];
  let labels = values.map(tickLabel);
  const offset = new Set(labels).size === labels.length ? null : start;
  if (offset !== null) {
    const deltas = values.map((value) => value - offset);
    labels = deltas.map(tickLabel);
    if (new Set(labels).size !== labels.length) labels = deltas.map(String);
  }
  return { offset, ticks: values.map((value, index) => ({
    fraction: axisFraction(start, end, value), label: labels[index],
  })) };
}

export function plotTransform(width, height, range) {
  const left = width < 430 ? 58 : 74;
  const top = 20;
  const right = width - 18;
  const bottom = height - 52;
  if (left >= right || top >= bottom) return null;
  const pixelX = (fraction) => left + fraction * (right - left);
  const pixelY = (fraction) => bottom - fraction * (bottom - top);
  const x = (time) => pixelX(axisFraction(range.timeStart, range.timeEnd, time));
  const y = (value) => pixelY(axisFraction(range.valueMin, range.valueMax, value));
  return { left, top, right, bottom, width, height, range, x, y, pixelX, pixelY };
}

export function selectedRange({ left, right, top, bottom, range }, first, last) {
  return {
    timeStart: axisValue(range.timeStart, range.timeEnd, (Math.min(first.x, last.x) - left) / (right - left)),
    timeEnd: axisValue(range.timeStart, range.timeEnd, (Math.max(first.x, last.x) - left) / (right - left)),
    valueMin: axisValue(range.valueMin, range.valueMax, (bottom - Math.max(first.y, last.y)) / (bottom - top)),
    valueMax: axisValue(range.valueMin, range.valueMax, (bottom - Math.min(first.y, last.y)) / (bottom - top)),
  };
}

function region({ time, value }, range) {
  return (time < range.timeStart ? 1 : time > range.timeEnd ? 2 : 0) |
    (value < range.valueMin ? 4 : value > range.valueMax ? 8 : 0);
}

export const inPlot = (point, range) => region(point, range) === 0;

// Using the nearest endpoint or midpoint avoids losing a small crossing
// to cancellation when the segment spans very large positive and negative values.
function crossing(start, end, before, after, boundary) {
  const span = end - start;
  const change = after - before;
  const slope = Number.isFinite(span) && Number.isFinite(change) ? change / span
    : (after / 2 - before / 2) / (end / 2 - start / 2);
  const mid = axisValue(start, end, 0.5);
  const fromStart = Math.abs(boundary - start);
  const fromEnd = Math.abs(boundary - end);
  let origin = mid;
  let value = axisValue(before, after, 0.5);
  if (Math.min(fromStart, fromEnd) < Math.abs(boundary - mid)) {
    origin = fromStart <= fromEnd ? start : end;
    value = fromStart <= fromEnd ? before : after;
  }
  const atBoundary = value + (boundary - origin) * slope;
  if (!Number.isFinite(atBoundary) || (slope === 0 && change !== 0)) {
    return axisValue(before, after, axisFraction(start, end, boundary));
  }
  return Math.min(Math.max(before, after), Math.max(Math.min(before, after), atBoundary));
}

export function clipSegment(start, end, range) {
  const startRegion = region(start, range);
  const endRegion = region(end, range);
  if (startRegion & endRegion) return null;
  if (!startRegion && !endRegion) return [start, end];

  const atTime = (point, side) => {
    if (!(side & 3)) return point;
    const time = side & 1 ? range.timeStart : range.timeEnd;
    return { time, value: crossing(start.time, end.time, start.value, end.value, time) };
  };
  const a = atTime(start, startRegion);
  const b = atTime(end, endRegion);
  const aRegion = region(a, range);
  const bRegion = region(b, range);
  if (aRegion & bRegion) return null;
  const atValue = (point, side) => {
    if (!(side & 12)) return point;
    const value = side & 4 ? range.valueMin : range.valueMax;
    const rawTime = crossing(start.value, end.value, start.time, end.time, value);
    const time = Math.min(Math.max(a.time, b.time), Math.max(Math.min(a.time, b.time), rawTime));
    return { time, value };
  };
  return [atValue(a, aRegion), atValue(b, bRegion)];
}

const unitRange = { timeStart: 0, timeEnd: 1, valueMin: 0, valueMax: 1 };
const localCoordinateLimit = 1 / Math.sqrt(Number.EPSILON);

export function clipPlotSegment(start, end, range) {
  const timeFraction = (time) => axisFraction(range.timeStart, range.timeEnd, time);
  const valueFraction = (value) => axisFraction(range.valueMin, range.valueMax, value);
  const a = { time: timeFraction(start.time), value: valueFraction(start.value) };
  const b = { time: timeFraction(end.time), value: valueFraction(end.value) };
  const localTime = Math.max(Math.abs(a.time), Math.abs(b.time)) <= localCoordinateLimit;
  const localValue = Math.max(Math.abs(a.value), Math.abs(b.value)) <= localCoordinateLimit;
  // Clip in local coordinates to keep intersections between representable samples.
  // Large local coordinates can lose the translation of the plot origin.
  // Keep that axis in model coordinates before projecting its clipped endpoints.
  if (localTime && localValue) return clipSegment(a, b, unitRange);
  const clipped = clipSegment(
    { time: localTime ? a.time : start.time, value: localValue ? a.value : start.value },
    { time: localTime ? b.time : end.time, value: localValue ? b.value : end.value },
    {
      timeStart: localTime ? 0 : range.timeStart, timeEnd: localTime ? 1 : range.timeEnd,
      valueMin: localValue ? 0 : range.valueMin, valueMax: localValue ? 1 : range.valueMax,
    },
  );
  return clipped?.map(({ time, value }) => ({
    time: localTime ? time : timeFraction(time), value: localValue ? value : valueFraction(value),
  })) ?? null;
}
