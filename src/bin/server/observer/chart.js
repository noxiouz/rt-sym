import { axisTicks, clipPlotSegment, fitAxis, inPlot, plotTransform } from "./plot.js";

export const colors = ["#0c7771", "#9a471a", "#5555a0", "#a33164", "#356326", "#30618f"];
const uniqueSeries = (series) => [...new Map(series.map((info) => [info.source, info])).values()];

export function drawAxes(ctx, { width, left, right, top, bottom, range }, labels = ["Model time (s)", "Value"]) {
  const time = axisTicks(range.timeStart, range.timeEnd, width < 430 ? 3 : 5);
  const value = axisTicks(range.valueMin, range.valueMax, 4);
  ctx.font = "12px system-ui";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#4a5d6b";
  ctx.strokeStyle = "#d6e0e3";
  ctx.lineWidth = 1;
  ctx.textAlign = "right";
  for (const { fraction, label } of value.ticks) {
    const pixel = bottom - fraction * (bottom - top);
    ctx.beginPath();
    ctx.moveTo(left, pixel);
    ctx.lineTo(right, pixel);
    ctx.stroke();
    ctx.fillText(label, left - 7, pixel, left - 9);
  }
  const labelWidth = Math.max(1, Math.min(135, (right - left - 8) / 2));
  const labelPositions = time.ticks.map(({ fraction, label }) => {
    const pixel = left + (right - left) * fraction;
    const textWidth = Math.min(labelWidth, ctx.measureText(label).width);
    const start = fraction === 0 ? pixel : fraction === 1 ? pixel - textWidth : pixel - textWidth / 2;
    return { fraction, label, pixel, start, end: start + textWidth };
  });
  const shown = [labelPositions[0], labelPositions.at(-1)];
  for (const tick of labelPositions.slice(1, -1)) {
    if (shown.every((label) => tick.end + 6 <= label.start || tick.start >= label.end + 6)) shown.push(tick);
  }
  for (const { fraction, label, pixel } of shown) {
    ctx.textAlign = fraction === 0 ? "left" : fraction === 1 ? "right" : "center";
    ctx.fillText(label, pixel, bottom + 16, labelWidth);
  }
  ctx.textAlign = "center";
  ctx.fillText(time.offset === null ? labels[0] : `${labels[0]} · offset ${time.offset}`,
    (left + right) / 2, bottom + 39, right - left);
  ctx.textAlign = "left";
  ctx.fillText(value.offset === null ? labels[1] : `${labels[1]} · offset ${value.offset}`, left, 7, right - left);
}

function drawTrace(ctx, trace, { range, x, y, pixelX, pixelY }) {
  let visible = false;
  ctx.lineJoin = "round";
  for (const { source, color } of trace.series) {
    ctx.setLineDash(trace.pinned ? [7, 5] : []);
    ctx.beginPath();
    let previous = null;
    let pathEnd = null;
    let hasSpan = false;
    const points = [];
    const isolated = [];
    for (let index = 0; index < trace.count; index += 1) {
      const time = trace.timeAt(index);
      const value = trace.valueAt(index, source);
      if (!Number.isFinite(time) || !Number.isFinite(value)) {
        previous = null;
        pathEnd = null;
        continue;
      }
      const point = { time, value };
      if (trace.breakBefore?.(index)) {
        previous = null;
        pathEnd = null;
      }
      if (trace.breakBefore && !previous &&
          (index === trace.count - 1 || trace.breakBefore(index + 1)) && inPlot(point, range)) {
        isolated.push({ x: x(time), y: y(value) });
      }
      if (previous) {
        const segment = clipPlotSegment(previous, point, range);
        if (segment) {
          const [a, b] = segment;
          const ax = pixelX(a.time), ay = pixelY(a.value);
          const bx = pixelX(b.time), by = pixelY(b.value);
          if (ax === bx && ay === by) {
            const last = points.at(-1);
            if (last?.x !== ax || last.y !== ay) points.push({ x: ax, y: ay });
          } else {
            if (pathEnd?.time !== a.time || pathEnd.value !== a.value) ctx.moveTo(ax, ay);
            ctx.lineTo(bx, by);
            pathEnd = b;
            hasSpan = true;
          }
        } else {
          pathEnd = null;
        }
      }
      previous = point;
    }
    if (trace.pinned) {
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 5;
      ctx.stroke();
    }
    ctx.strokeStyle = ctx.fillStyle = colors[color];
    ctx.lineWidth = 2;
    // Keep the dashed segments visible when the two curves coincide.
    if (trace.pinned) ctx.globalAlpha = 0.75;
    ctx.stroke();
    ctx.globalAlpha = 1;
    if (!trace.breakBefore && trace.count === 1 && previous && inPlot(previous, range)) {
      points.push({ x: x(previous.time), y: y(previous.value) });
    }
    const markers = hasSpan ? isolated : points.concat(isolated);
    if (markers.length) {
      ctx.setLineDash([]);
      for (const point of markers) {
        ctx.beginPath();
        ctx.arc(point.x, point.y, trace.pinned ? 5 : 3.5, 0, Math.PI * 2);
        if (trace.pinned) ctx.stroke();
        else ctx.fill();
      }
    }
    visible ||= hasSpan || markers.length > 0;
  }
  return visible;
}

export function drawObservationChart(canvas, empty, datasets, series, inspected, {
  size = canvas.getBoundingClientRect(),
  range = null,
  overlay = null,
  playback = false,
  labels,
} = {}) {
  const { width, height } = size;
  if (width === 0 || height === 0) {
    overlay?.(null, null);
    return { transform: null, drawable: false };
  }
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  ctx.scale(canvas.width / width, canvas.height / height);

  const traces = datasets.filter(({ count }) => count > 0).map((trace) => ({
    ...trace, series: uniqueSeries(trace.series),
  }));
  let lower = Infinity;
  let upper = -Infinity;
  let first = Infinity;
  let last = -Infinity;
  for (const trace of traces) {
    first = Math.min(first, trace.timeAt(0));
    last = Math.max(last, trace.timeAt(trace.count - 1));
    for (const { source } of trace.series) {
      for (let index = 0; index < trace.count; index += 1) {
        const value = trace.valueAt(index, source);
        if (!Number.isFinite(value)) continue;
        lower = Math.min(lower, value);
        upper = Math.max(upper, value);
      }
    }
  }
  if (playback && inspected) {
    first = Math.min(first, inspected.time);
    last = Math.max(last, inspected.time);
    for (const value of inspected.values.values()) {
      if (!Number.isFinite(value)) continue;
      lower = Math.min(lower, value);
      upper = Math.max(upper, value);
    }
    if (!Number.isFinite(lower)) [lower, upper] = [0, 1];
  }
  const drawable = [lower, upper, first, last].every(Number.isFinite);
  empty.hidden = drawable;
  empty.textContent = traces.length ? "The selected signals have no accepted values."
    : series.length ? "Waiting for accepted samples." : "Select a signal to plot its accepted samples.";
  if (!range && drawable) {
    const [timeStart, timeEnd] = fitAxis(first, last);
    const [valueMin, valueMax] = fitAxis(lower, upper);
    range = { timeStart, timeEnd, valueMin, valueMax };
  }
  const transform = range ? plotTransform(width, height, range) : null;
  if (!transform) {
    overlay?.(null, null);
    return { transform, drawable };
  }
  drawAxes(ctx, transform, labels);

  const { left, right, top, bottom, x, y } = transform;
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, right - left, bottom - top);
  ctx.clip();
  const inspectTime = drawable && inspected && inspected.time >= range.timeStart && inspected.time <= range.timeEnd;
  if (inspectTime) {
    ctx.strokeStyle = playback ? "#394f92" : "#7b8d98";
    ctx.lineWidth = playback ? 2 : 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(x(inspected.time), top);
    ctx.lineTo(x(inspected.time), bottom);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  let visible = playback && inspectTime;
  for (const trace of traces) {
    if (drawTrace(ctx, trace, transform)) visible = true;
  }
  if (inspectTime && (playback || (datasets[0]?.kind === "Current" && datasets[0].count > 1))) {
    for (const { source, color } of uniqueSeries(series)) {
      const value = inspected.values.get(source);
      if (!Number.isFinite(value) || !inPlot({ time: inspected.time, value }, range)) continue;
      ctx.fillStyle = colors[color];
      ctx.beginPath();
      ctx.arc(x(inspected.time), y(value), playback ? 5 : 3.5, 0, Math.PI * 2);
      ctx.fill();
      if (playback) {
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#fff";
        ctx.stroke();
      }
      visible = true;
    }
  }
  overlay?.(ctx, transform);
  ctx.restore();
  if (drawable && !visible) {
    empty.hidden = false;
    empty.textContent = "No curves in this window.";
  }
  return { transform, drawable };
}
