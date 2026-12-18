import { gaugeFraction } from "../panel/model.js";
import { motionQuality, pumpPhase } from "./motion.js";

const svgNS = "http://www.w3.org/2000/svg";

export function tankInterior(x, y, width, height) {
  return `<svg class="tank-interior" x="${x}" y="${y}" width="${width}" height="${height}"
      viewBox="0 0 100 100" preserveAspectRatio="none">
    <rect class="tank-background" width="100" height="100"/>
    <rect class="tank-water" width="100"/>
    <line class="tank-waterline" x1="0" x2="100"/>
    <line class="tank-unavailable" x1="32" x2="68" y1="50" y2="50"/>
  </svg>`;
}

export function showTankLevel(drawing, fraction) {
  const interior = drawing.querySelector(".tank-interior");
  const known = Number.isFinite(fraction);
  interior.toggleAttribute("data-level-known", known);
  const height = known ? 100 * fraction : 0;
  const surface = 100 - height;
  const water = interior.querySelector(".tank-water");
  water.setAttribute("height", height);
  water.setAttribute("y", surface);
  const line = interior.querySelector(".tank-waterline");
  line.setAttribute("y1", surface);
  line.setAttribute("y2", surface);
}

const drawings = {
  tank: `<rect class="vessel-shell" x="23" y="11" width="54" height="51" rx="5"/>
    ${tankInterior(26, 14, 48, 45)}
    <path class="symbol-lines" d="M50 2v9m0 51v10m-21-10v7m42-7v7"/>`,
  pump: `<path class="symbol-lines" d="M2 42h21m54 0h21M41 64l-7 9h32l-7-9"/>
    <circle class="pump-shell" cx="50" cy="42" r="26"/>
    <path class="pump-running" d="M45 29l20 13-20 13z"/>
    <path class="pump-stopped" d="M42 34h16v16H42z"/>
    <g class="pump-impeller" hidden="">
      <circle class="pump-rotor-ring" cx="50" cy="42" r="20"/>
      <path class="pump-blade pump-blade-marked" d="M48 42Q43 30 55 24L61 27Q53 33 54 43Z"/>
      <path class="pump-blade" transform="rotate(120 50 42)" d="M48 42Q43 30 55 24L61 27Q53 33 54 43Z"/>
      <path class="pump-blade" transform="rotate(240 50 42)" d="M48 42Q43 30 55 24L61 27Q53 33 54 43Z"/>
      <circle class="pump-rotor-hub" cx="50" cy="42" r="5"/>
    </g>
    <path class="pump-neutral symbol-lines" d="M41 42h18"/>`,
  valve: `<path class="symbol-lines" d="M2 44h20m56 0h20M50 44V27m-14 0h28m-30-9h32"/>
    <path class="valve-body" d="M22 28l56 32V28L22 60z"/>
    <path class="valve-travel-guide" d="M50 30v28"/>
    <circle class="valve-travel-marker" cx="50" r="5" hidden=""/>
    <path class="valve-travel-neutral" d="M45 44h10"/>`,
  gauge: `<path class="gauge-track" d="M23 59a30 30 0 1 1 54 0"/>
    <path class="symbol-lines" d="M22 60l5-5m-4-24 6 4m21-21v7m27 10-6 4m7 25-5-5"/>
    <path class="gauge-needle" d="M50 48V19"/>
    <circle class="symbol-pivot" cx="50" cy="48" r="4"/>`,
  lamp: `<path class="symbol-lines" d="M50 4v7m0 47v7M18 34h7m50 0h7M27 12l5 5m36 34 5 5m0-44-5 5M32 51l-5 5"/>
    <circle class="lamp-shell" cx="50" cy="34" r="18"/><circle class="lamp-dot" cx="50" cy="34" r="9"/>`,
};

const quality = {
  draft: "Preview", unbound: "Unbound", loading: "Loading", inactive: "Inactive",
  state_not_recorded: "State not recorded", unavailable: "Unavailable", stale: "Stale",
};
const equipmentNodes = new WeakMap();
const pipeLengths = new WeakMap();
const svgNode = name => document.createElementNS(svgNS, name);
const sameReading = (left, right) => left?.status === right?.status && Object.is(left?.value, right?.value);

export function formatMimicNumber(value) {
  if (Object.is(value, -0)) return "-0";
  return String(value);
}

function displayNumber(value) {
  const exact = formatMimicNumber(value);
  if (exact.length <= 10) return exact;
  const magnitude = Math.abs(value);
  return magnitude >= 1e6 || magnitude < 1e-4 ? value.toExponential(4) : String(Number(value.toPrecision(6)));
}

export function processVisual(item, reading, scale = {
  minimum: Number(item.minimum), maximum: Number(item.maximum), threshold: Number(item.threshold),
}) {
  const value = reading?.value;
  const kind = item.kind;
  let status = reading?.status ?? (item.source ? "draft" : "unbound");
  if (status === "current" && !Number.isFinite(value)) status = "unavailable";
  if (status === "current" && kind === "lamp" && item.mode === "boolean" && value !== 0 && value !== 1) status = "unavailable";
  const usable = status === "current";
  const number = Number.isFinite(value) ? formatMimicNumber(value) : "";
  const actual = number && item.unit ? `${number} ${item.unit}` : number;
  if (!usable) return { status, cue: quality[status] ?? "Unavailable", tone: "neutral", actual };
  const { minimum, maximum, threshold } = scale;
  const fraction = ["tank", "gauge", "valve"].includes(kind) ? gaugeFraction(value, minimum, maximum) : null;
  let cue = "";
  let tone = "neutral";
  if (kind === "tank" || kind === "gauge") {
    cue = value < minimum ? "Below scale" : value > maximum ? "Above scale" : "";
    tone = cue ? "limit" : "active";
  } else if (kind === "pump") {
    cue = value >= threshold ? "Running" : "Stopped";
    tone = value >= threshold ? "active" : "off";
  } else if (kind === "valve") {
    cue = value <= minimum ? "Closed" : value >= maximum ? "Open" : "Partly open";
    tone = value <= minimum ? "off" : value >= maximum ? "active" : "limit";
  } else if (kind === "pipe") {
    cue = value === 0 ? "Stopped" : value > 0 ? "Forward" : "Reverse";
    tone = value === 0 ? "off" : value > 0 ? "forward" : "reverse";
  } else if (kind === "lamp") {
    const on = item.mode === "boolean" ? value === 1 : value >= threshold;
    cue = on ? "On" : "Off";
    tone = on ? "active" : "off";
  }
  return { status, cue, tone, actual, fraction };
}

function pipePath(drawing, item) {
  drawing.setAttribute("viewBox", `0 0 ${item.width} ${item.height}`);
  drawing.setAttribute("preserveAspectRatio", "none");
  drawing.querySelector("polyline").setAttribute("points", item.points.map(({ x, y }) => `${x},${y}`).join(" "));
}

function labelPosition(item, width, height) {
  const x = Math.max(0, item.width - width);
  const y = Math.max(0, item.height - height);
  const spots = [[0, y], [x, y], [0, 0], [x, 0], [x / 2, y], [x / 2, 0],
    [x / 2, y / 2], [0, y / 2], [x, y / 2]];
  const padding = 10;
  function crosses(a, b, left, top) {
    let first = 0;
    let last = 1;
    for (const [axis, near, extent] of [["x", left, width], ["y", top, height]]) {
      const start = a[axis];
      const delta = b[axis] - start;
      const low = near - padding;
      const high = near + extent + padding;
      if (delta === 0) {
        if (start < low || start > high) return false;
        continue;
      }
      const u = (low - start) / delta;
      const v = (high - start) / delta;
      first = Math.max(first, Math.min(u, v));
      last = Math.min(last, Math.max(u, v));
      if (first > last) return false;
    }
    return true;
  }
  function score([left, top]) {
    return item.points.slice(1).reduce((total, point, index) =>
      total + (crosses(item.points[index], point, left, top)
        ? index === 0 || index === item.points.length - 2 ? 4 : 1 : 0), 0);
  }
  return spots.reduce((best, spot) => score(spot) < score(best) ? spot : best);
}

function placePipeLabel(view, item) {
  const width = Math.min(item.width, Math.max(132, item.width * 0.44));
  const height = Math.min(item.height, 2.45 * view.fontSize + 2);
  const [left, top] = labelPosition(item, width, height);
  Object.assign(view.label.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
}

function arrow(drawing, item, direction) {
  const shape = drawing.querySelector(".pipe-arrow");
  if (direction !== "forward" && direction !== "reverse") {
    shape.removeAttribute("d");
    return;
  }
  const [from, to] = direction === "forward" ? item.points.slice(-2) : [item.points[1], item.points[0]];
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  const size = Math.min(length * 0.44, 20);
  const x = from.x + dx * 0.76;
  const y = from.y + dy * 0.76;
  const baseX = x - dx / length * size;
  const baseY = y - dy / length * size;
  const wingX = -dy / length * size * 0.51;
  const wingY = dx / length * size * 0.51;
  shape.setAttribute("d", `M${x} ${y}L${baseX + wingX} ${baseY + wingY}L${baseX - wingX} ${baseY - wingY}Z`);
}

export function flowPulse(points, value, time) {
  if (!Number.isFinite(value) || value === 0 || !Number.isFinite(time) || !points || points.length < 2) return null;
  let distance = pipeLengths.get(points);
  if (!distance) {
    const ends = [];
    let total = 0;
    for (let index = 1; index < points.length; index += 1) {
      const previous = points[index - 1];
      total += Math.hypot(points[index].x - previous.x, points[index].y - previous.y);
      ends.push(total);
    }
    distance = { total, ends };
    pipeLengths.set(points, distance);
  }
  if (!distance.total) return null;
  const remainder = time % 1;
  const phase = remainder < 0 ? 1 + remainder : remainder;
  const target = (value < 0 ? 1 - phase : phase) * distance.total;
  const index = distance.ends.findIndex(end => end >= target);
  const start = index ? distance.ends[index - 1] : 0;
  const end = distance.ends[index];
  const first = points[index];
  const last = points[index + 1];
  const fraction = end === start ? 0 : (target - start) / (end - start);
  return { x: first.x + fraction * (last.x - first.x), y: first.y + fraction * (last.y - first.y) };
}

function paintPulse(drawing, item, value, time) {
  const pulse = drawing.querySelector(".pipe-pulse");
  const position = flowPulse(item.points, value, time);
  pulse.toggleAttribute("hidden", !position);
  if (!position) return;
  pulse.setAttribute("cx", position.x);
  pulse.setAttribute("cy", position.y);
}

function paintPumpMotion(node, view, reading, motion, time, reduced) {
  const config = view.item.rotation;
  if (!config && !node.hasAttribute("data-motion-status")) return false;
  const running = reading?.status === "current" && reading.value >= view.scale.threshold;
  const state = reading?.status === "current" ? running ? "current" : "stopped" : reading?.status ?? "draft";
  const shaft = config?.mode === "shaft_turns";
  const turns = motion?.status === "current" ? motion.value : undefined;
  const shaftStatus = motion?.status === "current" && !Number.isFinite(turns) ? "unavailable" : motion?.status ?? "unbound";
  const phase = running && time !== null ? pumpPhase(config, time, turns) : null;
  const rotor = view.drawing.querySelector(".pump-impeller");
  rotor.toggleAttribute("hidden", phase === null);
  node.toggleAttribute("data-impeller", phase !== null);
  if (phase !== null) {
    const shown = reduced ? 0 : phase;
    const transform = `rotate(${shown * 360} 50 42)`;
    if (rotor.getAttribute("transform") !== transform) {
      rotor.setAttribute("transform", transform);
      node.dataset.motionPhase = String(shown);
    }
  } else {
    rotor.removeAttribute("transform");
    delete node.dataset.motionPhase;
  }
  const status = state === "current" && phase === null ? shaft ? shaftStatus : "loading" : state;
  if (!config) delete node.dataset.motionStatus;
  else if (node.dataset.motionStatus !== status) node.dataset.motionStatus = status;
  const cue = shaft && running && time !== null && phase === null
    ? `Shaft · ${motionQuality(shaftStatus)}` : "";
  if (view.motion.title === cue) return false;
  view.motion.title = cue;
  view.motion.textContent = cue && shaftStatus === "state_not_recorded" ? "Shaft unrecorded" : cue;
  view.motion.hidden = !cue;
  return true;
}

function makeEquipment(node, kind) {
  const drawing = svgNode("svg");
  drawing.classList.add("mimic-symbol");
  drawing.setAttribute("aria-hidden", "true");
  drawing.setAttribute("viewBox", "0 0 100 76");
  if (kind === "pipe") {
    drawing.innerHTML = '<polyline class="pipe-line"/><path class="pipe-arrow"/><circle class="pipe-pulse" r="6" hidden=""/>';
  } else if (Object.hasOwn(drawings, kind)) drawing.innerHTML = drawings[kind];
  const label = document.createElement("span");
  const name = document.createElement("span");
  const status = document.createElement("span");
  const value = document.createElement("span");
  label.className = "mimic-equipment-label";
  name.className = "mimic-equipment-name";
  status.className = "mimic-equipment-status";
  value.className = "mimic-equipment-value";
  label.append(name, status, value);
  const motion = kind === "pump" ? document.createElement("span") : null;
  if (motion) {
    motion.className = "mimic-motion-status";
    motion.hidden = true;
    label.append(motion);
  }
  node.append(drawing, label);
  return { drawing, label, name, status, value, motion };
}

export function paintEquipment(node, item) {
  let view = equipmentNodes.get(node);
  if (!view) {
    view = makeEquipment(node, item.kind);
    equipmentNodes.set(node, view);
  }
  view.item = item;
  view.scale = { minimum: Number(item.minimum), maximum: Number(item.maximum), threshold: Number(item.threshold) };
  view.reading = null;
  showEquipmentCaption(node, item.name);
  view.fontSize = Math.max(9, Math.min(22, item.width / 8, item.height / 7));
  node.style.setProperty("--mimic-label-size", `${view.fontSize}px`);
  if (item.kind === "pipe") {
    pipePath(view.drawing, item);
    placePipeLabel(view, item);
  }
  showEquipmentReading(node, null, { force: true });
}

export function showEquipmentCaption(node, caption) {
  const view = equipmentNodes.get(node);
  if (!view || view.name.textContent === caption) return;
  view.name.textContent = caption;
  view.name.title = caption;
  if (view.item.kind === "tank" && node.getAttribute("role") === "img") node.setAttribute("aria-label", caption);
}

export function previewEquipment(node, item) {
  const view = equipmentNodes.get(node);
  if (view && item.kind === "pipe") {
    pipePath(view.drawing, item);
    placePipeLabel(view, item);
    arrow(view.drawing, item, node.dataset.tone);
  }
}

export function showEquipmentReading(node, reading, { force = false, time = null, motion, reduced = false } = {}) {
  const view = equipmentNodes.get(node);
  if (!view) return;
  const changed = force || !sameReading(view.reading, reading);
  if (view.item.kind === "pipe" && (changed || view.time !== time)) {
    paintPulse(view.drawing, view.item, reading?.status === "current" ? reading.value : null, time);
  }
  const cueChanged = view.item.kind === "pump" && paintPumpMotion(node, view, reading, motion, time, reduced);
  view.time = time;
  if (!changed && !cueChanged) return;
  view.reading = reading;
  const { item, drawing, scale } = view;
  const { status, cue, tone, actual, fraction } = processVisual(item, reading, scale);
  node.dataset.readingStatus = status;
  node.dataset.tone = tone;
  view.status.textContent = cue;
  view.status.hidden = !cue;
  const value = reading?.value;
  const short = Number.isFinite(value) ? displayNumber(value) : "";
  view.value.textContent = short && item.unit ? `${short} ${item.unit}` : short;
  view.value.title = actual;
  view.value.setAttribute("aria-label", actual);
  const description = [cue, actual, view.motion?.title].filter(Boolean).join(" · ");
  node.setAttribute("aria-description", description);
  if (Number.isFinite(value)) node.dataset.readingValue = formatMimicNumber(value);
  else delete node.dataset.readingValue;
  view.value.hidden = !actual;
  if (item.kind === "tank") {
    showTankLevel(drawing, fraction);
    node.title = [cue, actual].filter(Boolean).join(" · ");
  } else if (item.kind === "valve") {
    const marker = drawing.querySelector(".valve-travel-marker");
    marker.toggleAttribute("hidden", fraction == null);
    drawing.querySelector(".valve-travel-neutral").toggleAttribute("hidden", fraction != null);
    node.dataset.motionStatus = status;
    if (fraction == null) {
      marker.removeAttribute("cy");
      delete node.dataset.travelFraction;
    } else {
      marker.setAttribute("cy", 58 - 28 * fraction);
      node.dataset.travelFraction = String(fraction);
    }
  } else if (item.kind === "gauge") {
    const needle = drawing.querySelector(".gauge-needle");
    needle.toggleAttribute("hidden", fraction == null);
    needle.setAttribute("transform", `rotate(${fraction == null ? 0 : -118 + 236 * fraction} 50 48)`);
  } else if (item.kind === "pipe") arrow(drawing, item, tone);
}
