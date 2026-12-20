export const baselineLimit = 250_000;

export function baselineSize(count, channels) {
  return count * (1 + new Set(channels.map(({ source }) => source)).size);
}

export function captureBaseline(runId, generation, description, channels, samples) {
  if (!channels.length || !samples.length || baselineSize(samples.length, channels) > baselineLimit) {
    throw new RangeError("A baseline requires selected channels and samples within the storage limit.");
  }
  const times = new Float64Array(samples.length);
  const values = new Map();
  const series = channels.map(({ channel, name, axisName, condition, source, selector, color }) => {
    if (!values.has(source)) values.set(source, new Float64Array(samples.length));
    return { channel, name, axisName, condition, source, selector: structuredClone(selector), color };
  });
  for (const [index, sample] of samples.entries()) {
    times[index] = sample.time;
    for (const [source, column] of values) {
      const value = sample.values.get(source);
      if (!Number.isFinite(value)) throw new Error("A selected channel is missing accepted values.");
      column[index] = value;
    }
  }
  return { runId, generation, description, series, times, values };
}

export function nearestSampleIndex(count, timeAt, time) {
  if (!Number.isFinite(time) || count === 0 || time < timeAt(0) || time > timeAt(count - 1)) {
    return null;
  }
  let first = 0;
  let last = count - 1;
  while (first < last) {
    const middle = first + Math.floor((last - first) / 2);
    if (timeAt(middle) < time) first = middle + 1;
    else last = middle;
  }
  if (first > 0 && time - timeAt(first - 1) <= timeAt(first) - time) return first - 1;
  return first;
}
