import { colors, drawObservationChart } from "/observer/chart.js";
import { displayNumber, labelOf, renderState } from "/observer/readings.js";
import { startNativeControl, stopNativeControl } from "./control.js";
import { appendSamples, breakBefore, missingRanges, payloadLimit, rowSize, sampleValue } from "./samples.js";

const byId = (id) => document.getElementById(id);
const canvas = byId("plot");
const slider = byId("sample-index");
const filter = byId("signal-filter");
const credential = byId("credential");
const pageSize = 24;
let active = null;

function setConnection(text, error = false) {
  const status = byId("connection");
  if (status.textContent !== text) status.textContent = text;
  status.toggleAttribute("data-error", error);
}

byId("connect-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const session = byId("session").value;
  const token = credential.value.trim();
  if (!/^[0-9a-f]{32}$/.test(session) || !token) return;
  credential.value = "";
  active?.abort.abort();
  clearTimeout(active?.timer);
  stopNativeControl();
  byId("observation").hidden = true;
  byId("feed-mode").textContent = "Waiting";
  filter.value = "";
  byId("gaps").open = false;
  const feed = {
    url: `/v1/native/${session}`, token, abort: new AbortController(), rows: [],
    names: null, signals: [], selection: new Map(), following: true,
    signalPage: 0, statePage: 0, inspected: null,
  };
  active = feed;
  setConnection("Connecting…");
  poll(feed);
});

async function read(feed, route) {
  const response = await fetch(feed.url + route, {
    headers: { Authorization: `Bearer ${feed.token}` },
    signal: AbortSignal.any([feed.abort.signal, AbortSignal.timeout(3000)]),
  });
  if (response.status === 401) throw new Error("The session or view credential was rejected.", { cause: 401 });
  if (!response.ok) throw new Error(`Observation request failed (HTTP ${response.status}).`);
  return response;
}

async function poll(feed) {
  try {
    if (!feed.names) {
      const metadata = await (await read(feed, "/metadata")).json();
      if (active !== feed) return;
      if (metadata.control && !feed.control) {
        feed.control = true;
        setConnection("Waiting for plot samples…");
        startNativeControl(feed, (buffer) => acceptControlBoundary(feed, buffer));
      }
      if (metadata.names) {
        feed.size = rowSize(metadata.names);
        feed.names = metadata.names;
        feed.signals = metadata.names.signals.map((name, slot) => ({
          source: slot, label: labelOf(name), color: 0,
        }));
        if (feed.controlBoundary) {
          acceptControlBoundary(feed, feed.controlBoundary);
          feed.controlBoundary = null;
        }
      } else if (metadata.status === "ended") {
        setConnection("Feed ended before any snapshot arrived. Final boundary unconfirmed.");
        return;
      } else {
        setConnection("Connected. Waiting for native host attachment…");
      }
    }
    if (feed.names) {
      const last = feed.rows.at(-1);
      const response = await read(feed, "/samples" + (last ? `?after=${last.index}` : ""));
      const length = Number(response.headers.get("Content-Length") ?? NaN);
      if (!Number.isInteger(length) || length < 0 || length > payloadLimit) {
        throw new Error("Invalid native sample payload size.");
      }
      const buffer = await response.arrayBuffer();
      if (active !== feed) return;
      if (buffer.byteLength !== length) throw new Error("Incomplete native sample payload.");
      appendSamples(feed.rows, buffer, feed.size);
      const ended = response.headers.get("X-RT-Sym-Feed") === "ended";
      const status = ended ? "Feed ended. Final boundary unconfirmed."
        : feed.control ? "Connected to plot feed" : "Connected · read-only";
      setConnection(status);
      byId("feed-mode").textContent = ended ? "Ended" : "Attached";
      if (!feed.rendered || length) showReadings(feed);
      if (ended) return;
    }
  } catch (error) {
    if (active !== feed) return;
    setConnection(error.cause === 401 ? error.message : `${error.message} Retrying…`, true);
    if (error.cause === 401) {
      feed.token = "";
      return;
    }
  }
  if (active === feed) feed.timer = setTimeout(() => poll(feed), 250);
}

function latestBoundary(feed) {
  const plotted = feed.rows.at(-1);
  return plotted && (!feed.acknowledged || plotted.index > feed.acknowledged.index)
    ? plotted : feed.acknowledged;
}

function acceptControlBoundary(feed, buffer) {
  if (active !== feed) return;
  if (!feed.names) {
    feed.controlBoundary = buffer;
    return;
  }
  const received = [];
  appendSamples(received, buffer, feed.size);
  if (received.length !== 1) throw new Error("Expected one confirmed control boundary.");
  const boundary = received[0];
  if (boundary.index <= (latestBoundary(feed)?.index ?? -1)) return;
  feed.acknowledged = boundary;
  showReadings(feed);
}

function showReadings(feed) {
  if (!feed.rendered) showSignalPage(feed);
  updateReadings(feed);
  if (!feed.rendered) {
    feed.rendered = true;
    byId("observation").hidden = false;
  }
}

function pagination(kind, page, count) {
  byId(`${kind}-page`).hidden = count <= pageSize;
  byId(`previous-${kind}`).disabled = page === 0;
  byId(`next-${kind}`).disabled = (page + 1) * pageSize >= count;
  byId(`${kind}-results`).textContent = `${page * pageSize + 1}–${Math.min((page + 1) * pageSize, count)} of ${count}`;
}

function showSignalPage(feed) {
  const query = filter.value.trim().toLowerCase();
  const matches = feed.signals.filter(({ label }) => label.toLowerCase().includes(query));
  byId("filter-label").hidden = feed.signals.length === 0;
  byId("no-signals").hidden = feed.signals.length !== 0;
  const list = byId("signal-list");
  list.replaceChildren();
  if (query && matches.length === 0) list.textContent = "No matching signals.";
  for (const signal of matches.slice(feed.signalPage * pageSize, (feed.signalPage + 1) * pageSize)) {
    const label = document.createElement("label");
    label.className = "signal-option";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = feed.selection.has(signal.source);
    const swatch = document.createElement("span");
    swatch.className = input.checked ? `swatch series-${signal.color}` : "swatch";
    swatch.setAttribute("aria-hidden", "true");
    const title = document.createElement("span");
    title.textContent = signal.label;
    label.append(input, swatch, title);
    input.addEventListener("change", () => {
      if (input.checked) {
        const used = new Set([...feed.selection.values()].map(({ color }) => color));
        const free = colors.findIndex((_, index) => !used.has(index));
        signal.color = free === -1 ? feed.selection.size % colors.length : free;
        feed.selection.set(signal.source, signal);
      } else {
        feed.selection.delete(signal.source);
      }
      swatch.className = input.checked ? `swatch series-${signal.color}` : "swatch";
      draw(feed);
    });
    list.append(label);
  }
  pagination("signal", feed.signalPage, matches.length);
}

function showStatePage(feed) {
  const start = feed.statePage * pageSize;
  const states = feed.names.states;
  const latest = latestBoundary(feed);
  renderState(states.slice(start, start + pageSize).map((state, index) => ({
    ...state, value: sampleValue(latest, feed.signals.length + start + index),
  })));
  pagination("state", feed.statePage, states.length);
}

filter.addEventListener("input", () => {
  if (!active?.names) return;
  active.signalPage = 0;
  showSignalPage(active);
});
for (const [prefix, step] of [["previous", -1], ["next", 1]]) {
  byId(`${prefix}-signal`).addEventListener("click", () => {
    active.signalPage += step;
    showSignalPage(active);
  });
  byId(`${prefix}-state`).addEventListener("click", () => {
    active.statePage += step;
    showStatePage(active);
  });
}

function updateReadings(feed) {
  const { rows } = feed;
  const latest = latestBoundary(feed);
  const count = rows.length;
  byId("model-time").textContent = latest ? `${latest.time} s` : "—";
  byId("live-index").textContent = latest?.index ?? "—";
  byId("retained-samples").textContent = count;
  byId("sample-count").textContent = count ? `Index ${rows[0].index}–${rows.at(-1).index}` : "";
  const ranges = missingRanges(rows);
  const missing = ranges.reduce((total, [first, last]) => total + (last - first + 1), 0);
  byId("gaps").hidden = missing === 0;
  byId("gap-count").textContent = `${missing} unavailable capture ${missing === 1 ? "index" : "indices"}`;
  const items = ranges.map(([first, last]) => {
    const item = document.createElement("li");
    item.textContent = first === last ? first : `${first}–${last}`;
    return item;
  });
  byId("gap-ranges").replaceChildren(...items);

  slider.disabled = count === 0;
  slider.max = Math.max(0, count - 1);
  const position = feed.following ? count - 1 : rows.findIndex(({ index }) => index === feed.inspected);
  slider.value = Math.max(0, position);
  feed.inspected = rows[Number(slider.value)]?.index;
  showStatePage(feed);
  draw(feed);
}

slider.addEventListener("input", () => {
  if (!active?.rows.length) return;
  active.inspected = active.rows[Number(slider.value)].index;
  active.following = active.inspected === active.rows.at(-1).index;
  draw(active);
});

function draw(feed) {
  const { rows } = feed;
  const inspected = rows[Number(slider.value)];
  byId("sample-number").textContent = inspected ? `Index ${inspected.index}` : "";
  byId("sample-time").textContent = inspected ? `${inspected.time} s` : "";
  slider.setAttribute("aria-valuetext", inspected ? `Index ${inspected.index}, ${inspected.time} seconds` : "No samples");
  const series = [...feed.selection.values()];
  const latest = latestBoundary(feed);
  byId("values").replaceChildren(...series.map(({ source, label }) => {
    const row = document.createElement("tr");
    const name = document.createElement("th");
    name.scope = "row";
    name.textContent = label;
    row.append(name);
    for (const sample of [latest, inspected]) {
      const cell = document.createElement("td");
      const value = sampleValue(sample, source);
      cell.textContent = displayNumber(value);
      if (value !== undefined) cell.title = String(value);
      row.append(cell);
    }
    return row;
  }));
  const traces = series.length ? [{
    kind: "Current", count: rows.length, series,
    timeAt: (position) => rows[position].time,
    valueAt: (position, source) => sampleValue(rows[position], source),
    breakBefore: (position) => breakBefore(rows, position),
  }] : [];
  const mark = inspected && {
    time: inspected.time, values: new Map(series.map(({ source }) => [source, sampleValue(inspected, source)])),
  };
  drawObservationChart(canvas, byId("plot-empty"), traces, series, mark);
}

new ResizeObserver(() => {
  if (active?.names) draw(active);
}).observe(canvas.parentElement);
