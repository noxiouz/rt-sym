import { identifierLabel } from "/editor/model.js";
import { baselineLimit, baselineSize, captureBaseline, nearestSampleIndex } from "./baseline.js";

const byId = (id) => document.getElementById(id);
const form = byId("connect-form");
const credential = byId("credential");
const slider = byId("sample-index");
const canvas = byId("plot");
const signalList = byId("signal-list");
const scopeWindow = location.pathname === "/editor/scope";
const requestTimeout = 3000;
const colors = ["#0c7771", "#9a471a", "#5555a0", "#a33164", "#356326", "#30618f"];
const number = new Intl.NumberFormat("en-US", {maximumSignificantDigits: 10, useGrouping: false});
function displayNumber(value) {
  if (!Number.isFinite(value)) return "—";
  const absolute = Math.abs(value);
  return absolute >= 1e8 || (absolute > 0 && absolute < 1e-6)
    ? value.toExponential(6)
    : number.format(value);
}
const keyOf = (signal) => JSON.stringify([signal.instance, signal.member]);
const valuesOf = (signals) => new Map(signals.map((signal) => [keyOf(signal), signal.value]));
const labelOf = (signal) => [...signal.instance, signal.member]
  .map(identifierLabel)
  .join(" / ");

let active = null;
let baseline = null;

form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (location.pathname !== "/observer") return;
  const runId = byId("run-id").value;
  const token = credential.value.trim();
  if (!/^[1-9][0-9]*$/.test(runId) || !token) {
    setConnection("Enter the run ID and observer credential.", true);
    return;
  }
  credential.value = "";
  attach(runId, token);
});

function detach() {
  if (active) {
    active.projection?.abort.abort();
    clearTimeout(active.timer);
    active.token = "";
  }
  active = null;
  byId("observation").hidden = true;
  byId("trace-status").textContent = "";
  signalList.replaceChildren();
}

function attach(runId, token, channels = null, generation = null) {
  if (active?.runId === runId && active.token === token && generation !== null) {
    if (active.generation === null || generation > active.generation) {
      setGeneration(active, generation);
      selectProjection(active);
    }
    return;
  }
  const previous = active;
  detach();
  const session = {
    runId, token, scoped: channels !== null, projection: null, timer: null,
    generation, samples: [], signalInfo: new Map(), sourceColors: new Map(), selected: new Set(),
    live: new Map(), available: 0, followLatest: true, inspectedIndex: 0, snapshotReady: false,
  };
  active = session;
  if (channels) {
    for (const { channel, source } of channels) {
      const before = previous?.signalInfo.get(channel);
      const checked = before?.source === keyOf(source) ? previous.selected.has(channel) : true;
      addSeries(session, channel, `Channel ${identifierLabel(channel)} · ${labelOf(source)}`, source, checked);
    }
  }
  setConnection("Connecting…");
  selectProjection(session);
}

if (location.pathname === "/editor/monitor" && window.parent !== window) {
  document.body.classList.add("embedded-monitor");
  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin || event.source !== window.parent) return;
    const message = event.data;
    if (message?.type === "rt-sym-monitor-clear") {
      detach();
    } else if (
      message?.type === "rt-sym-monitor-run" &&
      /^[1-9][0-9]*$/.test(String(message.runId)) && typeof message.credential === "string"
    ) {
      attach(String(message.runId), message.credential, null, message.generation);
    }
  });
}

if (scopeWindow) {
  document.body.classList.add("scope-window");
  byId("scope-heading").hidden = false;
  document.title = "Scope · rt-sym";
  const status = byId("scope-status");
  const opener = window.opener;
  let invalidated = false;
  status.textContent = "Open a Scope block from the diagram editor to see its signals.";
  status.hidden = false;
  byId("connection").hidden = true;
  if (opener) {
    window.addEventListener("message", (event) => {
      if (event.origin !== location.origin || event.source !== opener) return;
      const config = event.data;
      if (config?.type === "rt-sym-scope-invalidated") {
        invalidated = true;
        baseline = null;
        byId("baseline-description").value = "";
        detach();
        render(null);
        byId("connection").hidden = true;
        status.textContent = "The draft changed. Open Scope from the current diagram to see a new trace.";
        status.hidden = false;
      } else if (config?.type === "rt-sym-scope-config" && !invalidated) {
        byId("scope-name").textContent = config.title;
        document.title = config.title;
        status.textContent = config.status;
        status.hidden = !config.status;
        if (/^[1-9][0-9]*$/.test(String(config.runId)) && typeof config.credential === "string") {
          attach(String(config.runId), config.credential, config.channels, config.generation);
        } else {
          detach();
          render(null);
          byId("connection").hidden = true;
        }
      }
    });
    opener.postMessage({ type: "rt-sym-scope-ready" }, location.origin);
  }
}

function setConnection(message, error = false, connected = false) {
  const status = byId("connection");
  status.hidden = connected && document.body.classList.contains("scope-window");
  if (status.textContent !== message) status.textContent = message;
  status.toggleAttribute("data-error", error);
}

async function read(session, resource, parent, body) {
  const request = new AbortController();
  const cancel = () => request.abort();
  if (parent.aborted) cancel();
  parent.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => request.abort(new Error("Request timed out.")), requestTimeout);
  try {
    const headers = { Authorization: `Bearer ${session.token}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`/v1/runs/${session.runId}/${resource}`, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: JSON.stringify(body),
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: request.signal,
    });
    if (!response.ok) {
      const error = new Error(response.status === 401 || response.status === 403
        ? "The credential could not open this run."
        : `The server returned HTTP ${response.status}.`);
      error.credentialRejected = response.status === 401 || response.status === 403;
      throw error;
    }
    return await response.json();
  } catch (error) {
    throw request.signal.reason ?? error;
  } finally {
    clearTimeout(timer);
    parent.removeEventListener("abort", cancel);
  }
}

function setGeneration(session, generation) {
  if (session.generation === generation) return;
  if (session.generation !== null && generation < session.generation) {
    throw new Error("Waiting for the current trace generation.");
  }
  if (session.generation !== null) {
    byId("trace-status").textContent = `Trace restarted. Showing generation ${generation}.`;
    setConnection("Loading restarted trace…");
  }
  session.generation = generation;
  session.samples = [];
  session.live = new Map();
  session.available = 0;
  session.snapshotReady = false;
  session.projection.nextIndex = 0;
  session.followLatest = true;
  session.inspectedIndex = 0;
  slider.value = "0";
  byId("generation").textContent = generation;
  if (session.scoped) render(session);
  else byId("observation").hidden = true;
}

function selectProjection(session) {
  const unique = new Map();
  for (const key of session.selected) {
    const info = session.signalInfo.get(key);
    unique.set(info.source, info.selector);
  }
  session.projection?.abort.abort();
  clearTimeout(session.timer);
  const projection = { signals: [...unique.values()], nextIndex: 0, abort: new AbortController() };
  session.projection = projection;
  if (session.scoped) {
    session.samples = [];
    render(session);
  }
  poll(session, projection);
}

async function poll(session, projection) {
  const signal = projection.abort.signal;
  try {
    const snapshot = await read(session, "snapshot", signal);
    if (signal.aborted) return;
    const generation = snapshot.generation;
    setGeneration(session, generation);
    const start = projection.nextIndex;
    const fetched = [];
    for (let page = 0; page < 4; page += 1) {
      const index = start + fetched.length;
      const limit = Math.min(256, snapshot.sample_count - index);
      if (limit <= 0) break;
      const result = await read(session, "samples/query", signal, {
        generation, index, limit, signals: projection.signals,
      });
      if (signal.aborted) return;
      if (result.reset || result.generation !== generation) {
        setGeneration(session, result.generation);
        session.timer = setTimeout(() => poll(session, projection), 0);
        return;
      }
      if (result.next_index !== index + result.samples.length ||
          result.samples.some((sample, offset) => sample.index !== index + offset)) {
        throw new Error("The server returned an inconsistent sample page.");
      }
      for (const sample of result.samples) {
        const values = valuesOf(sample.signals);
        if (session.scoped && projection.signals.some((selector) => !values.has(keyOf(selector)))) {
          throw new Error("The server returned an incomplete channel sample.");
        }
        fetched.push({ time: sample.time, values });
      }
      if (result.samples.length < limit) break;
    }
    for (const [offset, sample] of fetched.entries()) {
      session.samples[start + offset] = sample;
    }
    projection.nextIndex = start + fetched.length;
    showSnapshot(session, snapshot);
    render(session);
    setConnection(`Connected to run ${session.runId}`, false, true);
  } catch (error) {
    if (signal.aborted) return;
    if (error.credentialRejected) {
      if (session.scoped) {
        detach();
        render(null);
      } else {
        session.token = "";
        byId("observation").hidden = true;
      }
      setConnection(error.message, true);
      return;
    }
    setConnection(`${error.message} Retrying…`, true);
  }
  session.timer = setTimeout(() => poll(session, projection), 250);
}

function showSnapshot(session, snapshot) {
  session.snapshotReady = true;
  session.live = valuesOf(snapshot.signals);
  session.available = snapshot.sample_count;
  byId("mode").textContent = snapshot.mode === "running" ? "Running" : "Paused";
  byId("generation").textContent = snapshot.generation;
  byId("solver").textContent = snapshot.solver === "rk4" ? "Runge–Kutta 4" : "Forward Euler";
  byId("model-time").textContent = displayNumber(snapshot.time);
  const failure = byId("run-failure");
  failure.hidden = !snapshot.failure;
  failure.textContent = snapshot.failure || "";
  const hasSignals = snapshot.signals.length > 0;
  if (!session.scoped) {
    byId("no-signals").hidden = hasSignals;
    byId("signals-panel").hidden = !hasSignals;
    byId("accepted-plot").hidden = !hasSignals;
    byId("accepted-values").hidden = !hasSignals;
  }
  byId("no-state").hidden = snapshot.state.length !== 0;
  byId("state-table").hidden = snapshot.state.length === 0;
  byId("state-values").replaceChildren(...snapshot.state.map((state) => {
    const row = document.createElement("tr");
    const name = document.createElement("th");
    name.scope = "row";
    name.textContent = labelOf(state);
    const value = document.createElement("td");
    value.textContent = displayNumber(state.value);
    row.append(name, value);
    return row;
  }));
  if (!session.scoped) {
    for (const signal of snapshot.signals) {
      const key = keyOf(signal);
      if (!session.signalInfo.has(key)) addSeries(session, key, labelOf(signal), signal, false);
    }
  }
  byId("observation").hidden = false;
}

function addSeries(session, key, title, source, checked) {
  const label = document.createElement("label");
  label.className = "signal-option";
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = checked;
  if (checked) session.selected.add(key);
  const swatch = document.createElement("span");
  swatch.className = "swatch";
  swatch.setAttribute("aria-hidden", "true");
  const name = document.createElement("span");
  name.textContent = title;
  label.append(checkbox, swatch, name);
  signalList.append(label);
  const { instance, member } = source;
  const sourceKey = keyOf(source);
  if (!session.sourceColors.has(sourceKey)) {
    session.sourceColors.set(sourceKey, session.sourceColors.size % colors.length);
  }
  session.signalInfo.set(key, {
    channel: key, name: title, swatch, source: sourceKey, selector: { instance, member },
    color: session.sourceColors.get(sourceKey),
  });
  checkbox.addEventListener("change", () => {
    if (session !== active || !session.token) return;
    if (checkbox.checked) session.selected.add(key);
    else session.selected.delete(key);
    if (!session.scoped) render(session);
    selectProjection(session);
  });
}

slider.addEventListener("input", () => {
  if (!active) return;
  active.inspectedIndex = Number(slider.value);
  active.followLatest = active.inspectedIndex === active.samples.length - 1;
  render(active);
});

const selectedSeries = (session) => session ? [...session.selected].map((key, index) => {
  const info = session.signalInfo.get(key);
  return session.scoped ? info : { ...info, color: index % colors.length };
}) : [];
const countText = (count) => count.toLocaleString("en-US");

function pinStatus(session, series) {
  if (!session) return "Connect to a run to pin a baseline.";
  if (!series.length) return "Select a channel to pin.";
  if (!session.snapshotReady || !session.samples.length || session.samples.length !== session.available ||
      !series.every(({ source }) => session.live.has(source))) {
    return "Waiting for all accepted samples for the selected channels.";
  }
  if (baselineSize(session.samples.length, series) > baselineLimit) {
    return `The baseline limit is ${countText(baselineLimit)} numbers. Select fewer sources or pin a shorter run.`;
  }
  return "";
}

byId("pin-baseline").addEventListener("click", () => {
  const session = active;
  const series = selectedSeries(session);
  if (!scopeWindow || baseline || pinStatus(session, series)) return;
  try {
    baseline = captureBaseline(session.runId, session.generation, byId("baseline-description").value.trim(),
      series, session.samples);
  } catch (error) {
    byId("pin-status").textContent = error.message;
    return;
  }
  render(session);
  byId("remove-baseline").focus();
});

byId("remove-baseline").addEventListener("click", () => {
  if (!baseline) return;
  baseline = null;
  byId("baseline-description").value = "";
  render(active);
  if (active) byId("baseline-description").focus();
});

function renderComparison(session, series, inspected) {
  byId("observation").hidden = !session && !baseline;
  byId("run-metrics").hidden = !session?.snapshotReady;
  if (!session?.snapshotReady) byId("run-failure").hidden = true;
  byId("signals-panel").hidden = !session?.signalInfo.size;
  byId("current-inspection").hidden = !inspected;
  byId("trace-comparison").hidden = false;
  byId("current-identity").hidden = !session;
  byId("current-identity").textContent = session
    ? `Current · Run ${session.runId} · ${session.generation === null ? "Connecting" : `generation ${session.generation}`}`
    : "";
  const pin = baseline ? "" : pinStatus(session, series);
  byId("pin-controls").hidden = Boolean(baseline);
  byId("pin-baseline").disabled = Boolean(baseline) || Boolean(pin);
  if (byId("pin-status").textContent !== pin) byId("pin-status").textContent = pin;
  byId("baseline-details").hidden = !baseline;
  byId("baseline-inspection").hidden = !baseline;
  if (!baseline) {
    for (const id of ["baseline-identity", "baseline-summary", "baseline-sample", "baseline-values"]) {
      byId(id).textContent = "";
    }
    return;
  }

  const { runId, generation, description, times } = baseline;
  const last = times.length - 1;
  const range = `${displayNumber(times[0])}–${displayNumber(times[last])} s`;
  byId("baseline-identity").textContent = `Baseline · Run ${runId} · generation ${generation}`;
  const extent = `${countText(times.length)} accepted ${last === 0 ? "sample" : "samples"} · ${range}`;
  byId("baseline-summary").textContent = description ? `${description} · ${extent}` : extent;
  const index = nearestSampleIndex(times, inspected?.time);
  byId("baseline-sample").textContent = index !== null ? `Index ${index} · ${displayNumber(times[index])} s`
    : inspected ? "No baseline sample at this time." : "Awaiting a current accepted sample.";
  byId("baseline-values").replaceChildren(...baseline.series.map((info) => {
    const row = document.createElement("tr");
    const name = document.createElement("th");
    name.scope = "row";
    const swatch = document.createElement("span");
    swatch.className = `swatch series-${info.color}`;
    swatch.setAttribute("aria-hidden", "true");
    name.append(swatch, info.name);
    const value = document.createElement("td");
    value.textContent = index === null ? "—" : displayNumber(baseline.values.get(info.source)[index]);
    row.append(name, value);
    return row;
  }));
}

function render(session) {
  const count = session?.samples.length ?? 0;
  slider.disabled = count === 0;
  slider.max = String(Math.max(0, count - 1));
  if (session?.followLatest) slider.value = slider.max;
  else if (session) slider.value = String(Math.min(session.inspectedIndex, Number(slider.max)));
  const index = Number(slider.value);
  const inspected = session?.samples[index];
  const time = inspected ? `${displayNumber(inspected.time)} s` : "No samples";
  const sampleNumber = inspected ? `Index ${index}` : "";
  slider.setAttribute("aria-valuetext", inspected ? `${sampleNumber}, ${time}` : time);
  byId("sample-number").textContent = sampleNumber;
  byId("sample-time").textContent = time;
  const loaded = countText(count);
  const available = countText(session?.available ?? 0);
  byId("sample-count").textContent = !session ? "" : count < session.available
    ? `${loaded} of ${available} accepted samples`
    : `${loaded} accepted ${count === 1 ? "sample" : "samples"}`;

  for (const item of session?.signalInfo.values() ?? []) item.swatch.className = "swatch";
  const rows = [];
  const series = selectedSeries(session);
  for (const info of series) {
    info.swatch.classList.add(`series-${info.color}`);
    const row = document.createElement("tr");
    const name = document.createElement("th");
    name.scope = "row";
    name.textContent = info.name;
    row.append(name);
    for (const value of [session.live.get(info.source), inspected?.values.get(info.source)]) {
      const cell = document.createElement("td");
      cell.textContent = displayNumber(value);
      row.append(cell);
    }
    rows.push(row);
  }
  byId("values").replaceChildren(...rows);
  if (scopeWindow) renderComparison(session, series, inspected);
  draw(session, series, inspected);
}

const uniqueSeries = (series) => [...new Map(series.map((info) => [info.source, info])).values()];

function draw(session, series, inspected) {
  const { width, height } = canvas.getBoundingClientRect();
  if (width === 0 || height === 0) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);

  const traces = [];
  if (series.length && session.samples.length) {
    traces.push({
      series: uniqueSeries(series), count: session.samples.length,
      timeAt: (index) => session.samples[index].time,
      valueAt: (index, source) => session.samples[index].values.get(source),
    });
  }
  if (baseline) {
    traces.push({
      series: uniqueSeries(baseline.series), count: baseline.times.length, pinned: true,
      timeAt: (index) => baseline.times[index],
      valueAt: (index, source) => baseline.values.get(source)[index],
    });
  }
  const empty = byId("plot-empty");
  empty.hidden = traces.length > 0;
  empty.textContent = series.length ? "Waiting for accepted samples." : "Select a signal to plot its accepted samples.";
  if (!empty.hidden) return;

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
  if (!Number.isFinite(lower)) {
    empty.hidden = false;
    empty.textContent = "The selected signals have no accepted values.";
    return;
  }

  const magnitude = Math.max(Math.abs(lower), Math.abs(upper), Number.MIN_VALUE);
  lower /= magnitude;
  upper /= magnitude;
  if (lower === upper) { lower -= 0.05; upper += 0.05; }
  const left = width < 430 ? 58 : 74;
  const top = 20;
  const right = width - 18;
  const bottom = height - 52;
  const span = last - first;
  const x = (time) => left + ((span ? (time - first) / span : 0) * (right - left));
  const y = (value) => bottom - ((value / magnitude - lower) / (upper - lower)) * (bottom - top);
  const tick = new Intl.NumberFormat("en-US", {maximumSignificantDigits: 4, notation: "compact"});
  ctx.font = "12px system-ui";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#4a5d6b";
  ctx.strokeStyle = "#d6e0e3";
  ctx.lineWidth = 1;
  ctx.textAlign = "right";
  for (let i = 0; i <= 4; i += 1) {
    const pixel = bottom - (i / 4) * (bottom - top);
    ctx.beginPath();
    ctx.moveTo(left, pixel);
    ctx.lineTo(right, pixel);
    ctx.stroke();
    ctx.fillText(tick.format((lower + (i / 4) * (upper - lower)) * magnitude), left - 7, pixel, left - 9);
  }
  ctx.textAlign = "center";
  const divisions = width < 430 ? 3 : 5;
  for (let i = 0; i <= (span ? divisions : 0); i += 1) {
    ctx.fillText(tick.format(first + span * i / divisions), left + (right - left) * i / divisions, bottom + 16);
  }
  ctx.fillText("Model time (s)", (left + right) / 2, bottom + 39);
  ctx.textAlign = "left";
  ctx.fillText("Value", left, 7);

  if (inspected) {
    ctx.strokeStyle = "#7b8d98";
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(x(inspected.time), top);
    ctx.lineTo(x(inspected.time), bottom);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.lineJoin = "round";
  for (const trace of traces) {
    for (const { source, color } of trace.series) {
      ctx.setLineDash(trace.pinned ? [7, 5] : []);
      ctx.beginPath();
      let drawing = false;
      for (let index = 0; index < trace.count; index += 1) {
        const value = trace.valueAt(index, source);
        if (!Number.isFinite(value)) { drawing = false; continue; }
        if (drawing) ctx.lineTo(x(trace.timeAt(index)), y(value));
        else ctx.moveTo(x(trace.timeAt(index)), y(value));
        drawing = true;
      }
      if (trace.pinned) {
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 5;
        ctx.stroke();
      }
      ctx.strokeStyle = colors[color];
      ctx.lineWidth = 2;
      // Keep the dashed segments visible when the two curves coincide.
      if (trace.pinned) ctx.globalAlpha = 0.75;
      ctx.stroke();
      ctx.globalAlpha = 1;
      if (trace.pinned && trace.count === 1) {
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(x(trace.timeAt(0)), y(trace.valueAt(0, source)), 5, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }
  for (const { source, color } of uniqueSeries(series)) {
    const value = inspected?.values.get(source);
    if (Number.isFinite(value)) {
      ctx.fillStyle = colors[color];
      ctx.beginPath();
      ctx.arc(x(inspected.time), y(value), 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

new ResizeObserver(() => {
  if (active || baseline) draw(active, selectedSeries(active), active?.samples[Number(slider.value)]);
}).observe(canvas.parentElement);
