import { nearestSampleIndex } from "./baseline.js";

const cursorNames = ["A", "B"];

export function measureDataset(dataset, anchors) {
  const { count, timeAt, valueAt, series } = dataset;
  const sampleAt = (anchor) => {
    const index = nearestSampleIndex(count, timeAt, anchor);
    return index === null ? null : { index, time: timeAt(index) };
  };
  const a = sampleAt(anchors.A);
  const b = sampleAt(anchors.B);
  return {
    a, b,
    channels: series.map(({ name, source, color }) => ({
      name, color,
      a: a ? valueAt(a.index, source) : undefined,
      b: b ? valueAt(b.index, source) : undefined,
    })),
  };
}

export const exactNumber = (value) => Object.is(value, -0) ? "-0" : String(value);

export function compactNumber(value) {
  if (!Number.isFinite(value)) return "No data";
  const rounded = Number(value.toPrecision(8));
  return Number.isFinite(rounded) ? exactNumber(rounded) : exactNumber(value);
}

export function readingPair(a, b) {
  const labels = [compactNumber(a), compactNumber(b)];
  return Number.isFinite(a) && Number.isFinite(b) && a !== b && labels[0] === labels[1]
    ? [exactNumber(a), exactNumber(b)] : labels;
}

export function difference(a, b, unit = "", format = exactNumber) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return "—";
  const delta = b - a;
  if (!Number.isFinite(delta)) return "Out of range";
  return `${delta > 0 ? "+" : ""}${delta === 0 ? "0" : format(delta)}${unit}`;
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function appendNumber(cell, readable, exact, prefix = "") {
  if (readable === exact) {
    cell.append(readable);
    return;
  }
  const displayed = element("span", readable);
  displayed.title = exact;
  displayed.setAttribute("aria-hidden", "true");
  cell.setAttribute("aria-label", prefix ? `${prefix}, ${exact}` : exact);
  cell.append(displayed);
}

function readingTable({ kind, runId, generation, a, b, channels }) {
  const section = element("section");
  section.className = "measurement-dataset";
  section.dataset.trace = kind.toLowerCase();
  const heading = element("h3", `${kind} · Run ${runId}${generation === null ? "" : ` · generation ${generation}`}`);
  heading.id = `measure-${section.dataset.trace}`;
  section.setAttribute("aria-labelledby", heading.id);
  const table = element("table");
  const head = table.createTHead().insertRow();
  for (const label of ["Reading", "A", "B", "B − A"]) {
    const column = element("th", label);
    column.scope = "col";
    head.append(column);
  }
  const body = table.createTBody();
  const time = body.insertRow();
  const timeName = element("th", "Accepted time");
  timeName.scope = "row";
  time.append(timeName);
  const timeLabels = readingPair(a?.time, b?.time);
  for (const [member, sample] of [a, b].entries()) {
    const cell = time.insertCell();
    if (sample) {
      const index = element("span", `Index ${sample.index}`);
      index.className = "measurement-index";
      cell.append(index);
      appendNumber(cell, `${timeLabels[member]} s`, `${exactNumber(sample.time)} s`, index.textContent);
    } else {
      cell.textContent = "No data";
      cell.className = "measurement-unavailable";
    }
  }
  appendNumber(time.insertCell(), difference(a?.time, b?.time, " s", compactNumber),
    difference(a?.time, b?.time, " s"));
  for (const channel of channels) {
    const row = body.insertRow();
    const name = element("th");
    name.scope = "row";
    const swatch = element("span");
    swatch.className = `swatch series-${channel.color}`;
    swatch.setAttribute("aria-hidden", "true");
    name.append(swatch, channel.name);
    row.append(name);
    const labels = readingPair(channel.a, channel.b);
    for (const [member, value] of [channel.a, channel.b].entries()) {
      const cell = row.insertCell();
      if (Number.isFinite(value)) appendNumber(cell, labels[member], exactNumber(value));
      else {
        cell.textContent = "No data";
        cell.className = "measurement-unavailable";
      }
    }
    appendNumber(row.insertCell(), difference(channel.a, channel.b, "", compactNumber),
      difference(channel.a, channel.b));
  }
  section.append(heading, table);
  return section;
}

export function createMeasurements(redraw) {
  const details = document.getElementById("measurements");
  const target = document.getElementById("cursor-target");
  const time = document.getElementById("cursor-time");
  const clear = document.getElementById("clear-cursors");
  const status = document.getElementById("cursor-status");
  const readings = document.getElementById("measurement-readings");
  const labels = cursorNames.map((name) => document.getElementById(`anchor-${name.toLowerCase()}`));
  const anchors = { A: null, B: null };
  let datasets = [];
  let range = null;
  let lastReadings = "";
  let visible = true;
  details.hidden = !visible;

  const hasAnchors = () => cursorNames.some((name) => anchors[name] !== null);
  function refill() {
    time.value = anchors[target.value] === null ? "" : exactNumber(anchors[target.value]);
    status.textContent = "";
  }
  function inView(anchor) {
    return range && anchor >= range.timeStart && anchor <= range.timeEnd;
  }
  function showAnchors() {
    clear.disabled = !hasAnchors();
    for (const [index, name] of cursorNames.entries()) {
      const anchor = anchors[name];
      const label = anchor === null ? "Not set"
        : `${exactNumber(anchor)} s${inView(anchor) ? "" : " · Guide out of view"}`;
      if (labels[index].textContent !== label) labels[index].textContent = label;
    }
  }
  function showReadings() {
    readings.hidden = !visible || !details.open || !hasAnchors();
    if (!readings.hidden) {
      const results = datasets.map((dataset) => ({
        kind: dataset.kind, runId: dataset.runId, generation: dataset.generation, ...measureDataset(dataset, anchors),
      }));
      const key = JSON.stringify(results, (_, value) => Object.is(value, -0) ? "-0" : value);
      if (key === lastReadings) return;
      lastReadings = key;
      const sections = results.map(readingTable);
      readings.replaceChildren(...(sections.length ? sections : [element("p", "No accepted readings are available.")]));
    }
  }
  function place(anchor) {
    if (!Number.isFinite(anchor)) {
      status.textContent = "Enter a finite anchor time.";
      return;
    }
    if (!datasets.some(({ count, timeAt }) => count > 0 && anchor >= timeAt(0) && anchor <= timeAt(count - 1))) {
      status.textContent = "Choose a time covered by a loaded trace.";
      return;
    }
    anchors[target.value] = anchor;
    const other = target.value === "A" ? "B" : "A";
    if (anchors[other] === null) target.value = other;
    refill();
    showReadings();
    redraw();
    return true;
  }
  function reset() {
    anchors.A = anchors.B = null;
    target.value = "A";
    refill();
    showAnchors();
    lastReadings = "";
    readings.replaceChildren();
    readings.hidden = true;
  }

  details.querySelector("summary").addEventListener("click", () => {
    if (!details.open) refill();
  });
  details.addEventListener("toggle", () => {
    showReadings();
    redraw();
  });
  target.addEventListener("change", refill);
  document.getElementById("measurement-form").addEventListener("submit", (event) => {
    event.preventDefault();
    place(time.valueAsNumber);
  });
  clear.addEventListener("click", () => {
    reset();
    redraw();
    target.focus();
  });

  return {
    hasAnchors,
    isOpen: () => visible && details.open,
    setVisible: (show) => {
      visible = show;
      details.hidden = !show;
      showReadings();
    },
    place,
    reset: () => { reset(); details.open = false; },
    update: (next) => { datasets = next; showReadings(); },
    showWindow: (next) => { range = next; showAnchors(); },
    draw: (ctx, transform) => {
      if (!details.open) return;
      const { left, right, top, bottom, x } = transform;
      const guides = cursorNames.filter((name) => anchors[name] !== null && inView(anchors[name]))
        .map((name) => ({ name, pixel: x(anchors[name]), color: name === "A" ? "#65439a" : "#21547a" }));
      if (guides.length === 2 && anchors.A === anchors.B) {
        guides[0].name = "A/B";
        guides.pop();
      }
      ctx.save();
      ctx.font = "bold 11px system-ui";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      let previousLabel = -Infinity;
      for (const { name, pixel, color } of guides) {
        ctx.strokeStyle = ctx.fillStyle = color;
        ctx.lineWidth = 1.5;
        ctx.setLineDash(name === "B" ? [5, 4] : []);
        ctx.beginPath();
        ctx.moveTo(pixel, top);
        ctx.lineTo(pixel, bottom);
        ctx.stroke();
        const width = name === "A/B" ? 27 : 18;
        const label = Math.min(right - width / 2 - 2, Math.max(left + width / 2 + 2, pixel));
        const labelTop = top + (Math.abs(previousLabel - label) < 21 ? 24 : 3);
        ctx.fillRect(label - width / 2, labelTop, width, 17);
        ctx.fillStyle = "#fff";
        ctx.fillText(name, label, labelTop + 8.5);
        previousLabel = label;
      }
      ctx.restore();
    },
  };
}
