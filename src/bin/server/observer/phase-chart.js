import { drawAxes } from "./chart.js";
import { fitPhaseTraces, phaseGeometry } from "./phase.js";
import { inPlot, plotTransform } from "./plot.js";

const phaseColors = { current: "#0c7771", pinned: "#8c4f23" };
const staticPhasePlots = new WeakMap();

function phaseDot(ctx, x, y, pinned, inspection = false) {
  ctx.strokeStyle = phaseColors[pinned ? "pinned" : "current"];
  ctx.fillStyle = inspection || pinned ? "#fff" : ctx.strokeStyle;
  ctx.lineWidth = inspection ? 2.4 : 1.7;
  ctx.beginPath();
  ctx.arc(x, y, inspection ? (pinned ? 6.5 : 5) : 3.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

function drawPhaseTrace(ctx, trace, transform) {
  const { pixelX, pixelY, left, top, right, bottom, range } = transform;
  const { segments, dots } = phaseGeometry(trace, range);
  const color = phaseColors[trace.pinned ? "pinned" : "current"];
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  ctx.setLineDash(trace.pinned ? [6, 5] : []);
  ctx.beginPath();
  let arrow = null;
  let best = Infinity;
  for (const [index, { from, to, join }] of segments.entries()) {
    const x = pixelX(from.time);
    const y = pixelY(from.value);
    const endX = pixelX(to.time);
    const endY = pixelY(to.value);
    if (!join) ctx.moveTo(x, y);
    ctx.lineTo(endX, endY);
    const centerX = (x + endX) / 2;
    const centerY = (y + endY) / 2;
    const clearance = Math.min(centerX - left, right - centerX, centerY - top, bottom - centerY);
    const target = trace.pinned ? 0.58 : 0.30;
    const score = Math.abs(index / segments.length - target) + (clearance < 11 ? 1 : 0);
    if (score < best) {
      arrow = { x: centerX, y: centerY, angle: Math.atan2(endY - y, endX - x) };
      best = score;
    }
  }
  ctx.stroke();
  ctx.setLineDash([]);
  for (const point of dots) phaseDot(ctx, pixelX(point.time), pixelY(point.value), trace.pinned);
  if (arrow) {
    ctx.save();
    ctx.translate(arrow.x, arrow.y);
    ctx.rotate(arrow.angle);
    ctx.fillStyle = color;
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(6, 0);
    ctx.lineTo(-5, -4.5);
    ctx.lineTo(-3, 0);
    ctx.lineTo(-5, 4.5);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
    ctx.restore();
  }
  return segments.length > 0 || dots.length > 0;
}

function clipToPlot(ctx, { left, right, top, bottom }) {
  ctx.beginPath();
  ctx.rect(left, top, right - left, bottom - top);
  ctx.clip();
}

export function drawPhaseChart(canvas, empty, traces, inspections, {
  labels, message, size = canvas.getBoundingClientRect(), range = null, playback = false,
}) {
  const { width, height } = size;
  const scale = window.devicePixelRatio || 1;
  const selected = playback ? inspections.find(({ pinned }) => !pinned)?.point : null;
  const fitted = fitPhaseTraces(selected ? [...traces, {
    extent: { lowX: selected.x, highX: selected.x, lowY: selected.y, highY: selected.y },
  }] : traces);
  const plotRange = range ?? fitted;
  const key = JSON.stringify([width, height, scale, plotRange, labels]);
  let plot = staticPhasePlots.get(canvas);
  if (plot?.key !== key || plot.traces.length !== traces.length ||
      plot.traces.some((trace, index) => trace !== traces[index])) {
    const staticCanvas = plot?.canvas ?? document.createElement("canvas");
    const transform = plotRange ? plotTransform(width, height, plotRange) : null;
    staticCanvas.width = Math.round(width * scale);
    staticCanvas.height = Math.round(height * scale);
    const ctx = staticCanvas.getContext("2d");
    let visible = false;
    if (transform) {
      ctx.scale(staticCanvas.width / width, staticCanvas.height / height);
      drawAxes(ctx, transform, labels);
      ctx.save();
      clipToPlot(ctx, transform);
      // Preserve dashed segments where the current curve covers the same path.
      for (const trace of traces) visible = drawPhaseTrace(ctx, trace, transform) || visible;
      ctx.restore();
    }
    plot = { key, traces, transform, visible, canvas: staticCanvas };
    staticPhasePlots.set(canvas, plot);
  }

  canvas.width = plot.canvas.width;
  canvas.height = plot.canvas.height;
  const ctx = canvas.getContext("2d");
  if (canvas.width && canvas.height) ctx.drawImage(plot.canvas, 0, 0);
  const { transform } = plot;
  let inspectionVisible = false;
  if (transform) {
    ctx.scale(canvas.width / width, canvas.height / height);
    for (const { point, pinned } of [...inspections].reverse()) {
      if (!point || !inPlot({ time: point.x, value: point.y }, plotRange)) continue;
      phaseDot(ctx, transform.x(point.x), transform.y(point.y), pinned, true);
      inspectionVisible = true;
    }
  }
  empty.hidden = plot.visible || inspectionVisible;
  empty.textContent = fitted ? "No trajectory in this window." : message;
  return { transform, drawable: Boolean(fitted),
    inspectionOutside: Boolean(range && selected && !inPlot({ time: selected.x, value: selected.y }, range)) };
}
