import { createJournalView } from "/journal/view.js";
import { disabledMembership, identifierLabel } from "/editor/model.js";
import { baselineLimit, baselineSize, captureBaseline, nearestSampleIndex } from "./baseline.js";
import { createMeasurements } from "./measurements.js";
import { createPhaseView } from "./phase-view.js";
import { axisValue, selectedRange, validPlotRange } from "./plot.js";
import { colors, drawObservationChart } from "./chart.js";
import { displayNumber, labelOf, renderState } from "./readings.js";
import { isControl, panelCards, panelPlan } from "../panel/model.js";
import { createPanelReadback } from "../panel/readback.js";
import { createPanelView } from "../panel/view.js";
import { createControlClient } from "../panel/control-client.js";

const byId = (id) => document.getElementById(id);
const form = byId("connect-form");
const credential = byId("credential");
const slider = byId("sample-index");
const canvas = byId("plot");
const signalList = byId("signal-list");
const scopeWindow = location.pathname === "/editor/scope";
const rangeControls = {
  timeStart: byId("time-start"), timeEnd: byId("time-end"),
  valueMin: byId("value-min"), valueMax: byId("value-max"),
};
const rangeDetails = byId("plot-range");
const plotPreview = byId("plot-selection");
const plotDragThreshold = 6;
const requestTimeout = 3000;
const keyOf = (signal) => JSON.stringify([signal.instance, signal.member]);
const valuesOf = (signals) => new Map(signals.map((signal) => [keyOf(signal), signal.value]));

let active = null;
let monitorSuspended = false;
let baseline = null;
let fixedRange = null;
let xyRange = null;
let xy = false;
let displayedPlot = null;
let plotDrag = null;
const measurements = scopeWindow ? createMeasurements(redraw) : null;
const phaseView = scopeWindow ? createPhaseView(() => {
  cancelPlotDrag();
  usePlotRange(null);
  if (rangeDetails.open) fillRangeFields();
}) : null;
const operatorView = createPanelView(byId("operator-panel"), byId("operator-heading").parentElement);
const panelReadback = createPanelReadback(operatorView.update);
const controlClient = createControlClient(operatorView.updateControls);
const standalone = location.pathname === "/observer";
const journalView = createJournalView(byId("journal-view"));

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
    active.modelAbort?.abort();
    clearTimeout(active.timer);
    active.token = "";
  }
  active = null;
  showWorkspace(null);
  byId("observation").hidden = true;
  byId("trace-status").textContent = "";
  showFrozenPaths([]);
  showDisabledPaths([]);
  showProjectVariables({}, {});
  byId("scope-inactive").hidden = true;
  signalList.replaceChildren();
}

function attach(runId, token, channels = null, generation = null, scopePath = []) {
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
    runId, token, scoped: channels !== null, projection: null, timer: null, scopePath,
    generation, samples: [], signalInfo: new Map(), sourceColors: new Map(), selected: new Set(),
    live: new Map(), available: 0, followLatest: true, inspectedIndex: 0, snapshotReady: false,
    disabledKey: "[]",
  };
  active = session;
  if (channels) {
    for (const { channel, lane, source } of channels) {
      const key = JSON.stringify([channel, lane ?? null]);
      const before = previous?.signalInfo.get(key);
      const checked = before?.source === keyOf(source) ? previous.selected.has(key) : true;
      const label = identifierLabel(channel) + (lane === undefined ? "" : ` lane ${lane}`);
      addSeries(session, key, `Channel ${label} · ${labelOf(source)}`, source, checked, label);
    }
  }
  setConnection("Connecting…");
  selectProjection(session);
  if (standalone) {
    showWorkspace(session);
    loadPanelModel(session);
  }
}

async function loadPanelModel(session) {
  session.modelAbort = new AbortController();
  try {
    const model = await read(session, "model", session.modelAbort.signal);
    if (session !== active || !session.token || !panelCards(model).length) return;
    session.instruments = panelPlan(model);
    operatorView.populate(session.instruments, false);
    showWorkspace(session);
  } catch {
    // The ordinary trace remains usable when the optional panel configuration is unavailable.
  }
}

function updatePanel(session, reset = false) {
  panelReadback.update({
    session, visible: Boolean(session?.panelVisible), plan: session?.instruments ?? [],
    snapshot: session?.snapshot, reset,
    read: (body, signal) => read(session, "samples/query", signal, body),
  });
  controlClient.update({
    session, owner: false, visible: Boolean(session?.panelVisible && session.instruments.some(({ card }) => isControl(card))),
    snapshot: session?.snapshot, generation: session?.snapshot?.generation ?? null,
    read: signal => read(session, "panel/controls", signal),
  });
}

function updateJournal(session) {
  journalView.update({
    session,
    visible: Boolean(session?.journalVisible && session.token),
    generation: session?.generation ?? null,
    read: (query, signal) => read(session, `journal?${query}`, signal),
  });
}

function showWorkspace(session) {
  const panel = Boolean(session?.panelVisible);
  const journal = Boolean(session?.journalVisible);
  byId("operator-panel").hidden = !panel;
  byId("journal-view").hidden = !journal;
  byId("observer-trace").hidden = panel || journal;
  byId("show-trace").setAttribute("aria-pressed", String(!panel && !journal));
  byId("show-operator-panel").setAttribute("aria-pressed", String(panel));
  byId("show-journal").setAttribute("aria-pressed", String(journal));
  byId("observer-workspace-switch").hidden = !standalone || !session;
  byId("show-operator-panel").hidden = !session?.instruments;
  byId("show-journal").hidden = !standalone;
  updatePanel(session);
  updateJournal(session);
}

function switchWorkspace(view) {
  const session = active;
  if (!session?.token || !standalone || (view === "panel" && !session.instruments)) return;
  const panel = view === "panel";
  const journal = view === "journal";
  if (Boolean(session.panelVisible) === panel && Boolean(session.journalVisible) === journal) return;
  session.panelVisible = panel;
  session.journalVisible = journal;
  if (view === "trace" && session.snapshot) {
    showSnapshot(session, session.snapshot);
    render(session);
  }
  showWorkspace(session);
  resumeProjection(session);
}

function resumeProjection(session) {
  const previous = session.projection;
  previous.abort.abort();
  clearTimeout(session.timer);
  session.projection = { ...previous, abort: new AbortController() };
  if (!monitorSuspended) poll(session, session.projection);
}

byId("show-trace").addEventListener("click", () => switchWorkspace("trace"));
byId("show-operator-panel").addEventListener("click", () => switchWorkspace("panel"));
byId("show-journal").addEventListener("click", () => switchWorkspace("journal"));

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
      const previous = active?.projection;
      const changed = monitorSuspended !== Boolean(message.suspended);
      monitorSuspended = Boolean(message.suspended);
      attach(String(message.runId), message.credential, null, message.generation);
      if (changed && previous && active?.projection === previous) resumeProjection(active);
    }
  });
}

if (scopeWindow) {
  document.body.classList.add("scope-window");
  byId("scope-heading").hidden = false;
  byId("plot-zoom").hidden = false;
  byId("scope-plot-view").hidden = false;
  byId("plot-time").addEventListener("click", () => showPhase(false));
  byId("plot-xy").addEventListener("click", () => showPhase(true));
  installPlotZoom();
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
        cancelPlotDrag();
        fixedRange = null;
        xyRange = null;
        phaseView.reset();
        measurements.reset();
        rangeDetails.open = false;
        byId("plot-feedback").textContent = "";
        byId("baseline-description").value = "";
        detach();
        if (xy) showPhase(false);
        else render(null);
        byId("connection").hidden = true;
        status.textContent = "The draft changed. Open Scope from the current diagram to see a new trace.";
        status.hidden = false;
      } else if (config?.type === "rt-sym-scope-config" && !invalidated) {
        byId("scope-name").textContent = config.title;
        document.title = config.title;
        status.textContent = config.status;
        status.hidden = !config.status;
        if (/^[1-9][0-9]*$/.test(String(config.runId)) && typeof config.credential === "string") {
          attach(String(config.runId), config.credential, config.channels, config.generation, config.scopePath);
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
  session.snapshot = null;
  session.projection.nextIndex = 0;
  session.followLatest = true;
  session.inspectedIndex = 0;
  slider.value = "0";
  byId("generation").textContent = generation;
  showFrozenPaths([]);
  if (session.panelVisible || session.journalVisible) {
    updatePanel(session, true);
    updateJournal(session);
    renderState([], []);
    render(session);
  }
  else if (session.scoped) render(session);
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
  if (!monitorSuspended) poll(session, projection);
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
    for (let page = 0; !session.panelVisible && !session.journalVisible && page < 4; page += 1) {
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
    if (session.panelVisible) updatePanel(session);
    else if (session.journalVisible) updateJournal(session);
    else render(session);
    if (standalone) byId("observer-workspace-switch").hidden = false;
    setConnection(`Connected to run ${session.runId}`, false, true);
  } catch (error) {
    if (signal.aborted) return;
    if (error.credentialRejected) {
      if (session.scoped) {
        detach();
        render(null);
      } else {
        session.token = "";
        session.panelVisible = false;
        session.journalVisible = false;
        showWorkspace(null);
        byId("observation").hidden = true;
      }
      setConnection(error.message, true);
      return;
    }
    if (session.panelVisible) panelReadback.unavailable();
    setConnection(`${error.message} Retrying…`, true);
  }
  session.timer = setTimeout(() => poll(session, projection), 250);
}

function showFrozenPaths(paths) {
  const panel = byId("frozen-observation");
  const key = JSON.stringify(paths);
  if (panel.dataset.paths === key) return;
  panel.dataset.paths = key;
  panel.hidden = !paths.length;
  byId("frozen-count").textContent = `${paths.length} frozen ${paths.length === 1 ? "block" : "blocks"}`;
  byId("frozen-paths").replaceChildren(...paths.map((path) => {
    const item = document.createElement("li");
    item.textContent = path.map(identifierLabel).join(" / ");
    return item;
  }));
}

function showDisabledPaths(paths) {
  const panel = byId("disabled-observation");
  const key = JSON.stringify(paths);
  if (panel.dataset.paths === key) return;
  panel.dataset.paths = key;
  panel.hidden = !paths.length;
  byId("disabled-count").textContent = `${paths.length} disabled ${paths.length === 1 ? "placement" : "placements"}`;
  byId("disabled-paths").replaceChildren(...paths.map(({ path, mode }) => {
    const item = document.createElement("li");
    item.textContent = `${path.map(identifierLabel).join(" / ")} · ${mode === "zero" ? "Zero outputs" : "Bypass"}`;
    return item;
  }));
}

function showProjectVariables(values, blockers) {
  const panel = byId("project-variable-observation");
  const key = JSON.stringify([values, blockers]);
  if (panel.dataset.observation === key) return;
  panel.dataset.observation = key;
  panel.hidden = !Object.keys(values).length || scopeWindow;
  const labels = [];
  for (const [name, value] of Object.entries(values)) {
    const label = document.createElement("dt");
    label.textContent = identifierLabel(name);
    const reading = document.createElement("dd");
    reading.textContent = displayNumber(value);
    reading.title = String(value);
    if (Object.hasOwn(blockers, name)) {
      const blocker = blockers[name];
      const path = [...blocker.instance, blocker.member].map(identifierLabel).join(" / ");
      const note = document.createElement("small");
      note.textContent = blocker.kind === "frozen" ? `Frozen recipient · ${path}` : `Compile-fixed recipient · ${path}`;
      reading.append(note);
    }
    labels.push(label, reading);
  }
  byId("project-variable-values").replaceChildren(...labels);
}

function describeDisabledSeries(session, paths) {
  const key = JSON.stringify(paths);
  if (key === session.disabledKey) return;
  session.disabledKey = key;
  const scope = disabledMembership(paths, session.scopePath);
  const notice = byId("scope-inactive");
  notice.hidden = !scope;
  notice.textContent = scope
    ? `Inactive Scope inside ${scope.path.map(identifierLabel).join(" / ")}. The readings show its connected sources.`
    : "";
  for (const info of session.signalInfo.values()) {
    const source = disabledMembership(paths, info.selector.instance);
    const suffix = scope || (source && !source.direct) ? " · Inactive"
      : source ? (source.mode === "bypass" ? " · Bypass output" : " · Zero output") : "";
    info.name = info.title + suffix;
    info.label.textContent = info.name;
  }
}

function showSnapshot(session, snapshot) {
  session.snapshotReady = true;
  session.snapshot = snapshot;
  session.live = valuesOf(snapshot.signals);
  session.available = snapshot.sample_count;
  byId("mode").textContent = snapshot.mode === "running" ? "Running" : "Paused";
  byId("generation").textContent = snapshot.generation;
  const solver = snapshot.solver;
  const solverName = solver === "dopri5" ? "Dormand–Prince 5(4)" : solver === "rk4" ? "Runge–Kutta 4" : "Forward Euler";
  byId("solver").textContent = snapshot.events ? `${solverName} · Locate events` : solverName;
  const adaptive = snapshot.adaptive;
  byId("last-adaptive-step").hidden = byId("rejected-adaptive-steps").hidden = !adaptive;
  if (adaptive) {
    byId("adaptive-last-step").textContent = adaptive.last_step === null ? "—" : `${displayNumber(adaptive.last_step)} s`;
    byId("adaptive-rejected-steps").textContent = countText(adaptive.rejected_steps);
  }
  byId("model-time").textContent = displayNumber(snapshot.time);
  showFrozenPaths(snapshot.frozen_paths ?? []);
  showProjectVariables(snapshot.project_variables ?? {}, snapshot.project_variable_blockers ?? {});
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
  const disabled = snapshot.disabled_paths ?? [];
  showDisabledPaths(disabled);
  if (session.panelVisible || session.journalVisible) {
    byId("observation").hidden = false;
    return;
  }
  renderState(snapshot.state, disabled);
  let newSeries = false;
  if (!session.scoped) {
    for (const signal of snapshot.signals) {
      const key = keyOf(signal);
      if (!session.signalInfo.has(key)) {
        addSeries(session, key, labelOf(signal), signal, false);
        newSeries = true;
      }
    }
  }
  if (newSeries && disabled.length) session.disabledKey = null;
  describeDisabledSeries(session, disabled);
  byId("observation").hidden = false;
}

function addSeries(session, key, title, source, checked, axisName = title) {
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
    channel: key, title, axisName, name: title, label: name, swatch, source: sourceKey, selector: { instance, member },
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
  byId("observation").hidden = !session && !baseline && !(xy ? xyRange : fixedRange) && !measurements.hasAnchors();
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
  byId("baseline-inspection").hidden = !baseline || xy;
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
  if (xy) return;
  const index = nearestSampleIndex(times.length, (index) => times[index], inspected?.time);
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
  if (scopeWindow) {
    renderComparison(session, series, inspected);
    if (xy) phaseView.setChannels(session ? [...session.signalInfo.values()].filter(({ channel }) => session.selected.has(channel))
      : []);
  }
  const datasets = traceDatasets(session, series);
  measurements?.update(datasets);
  draw(datasets, series, inspected);
}

function traceDatasets(session, series) {
  const datasets = [];
  if (series.length) {
    const { runId, generation, samples } = session;
    datasets.push({
      kind: "Current", runId, generation, series, count: samples.length,
      identity: samples,
      timeAt: (index) => samples[index].time,
      valueAt: (index, source) => samples[index].values.get(source),
    });
  }
  if (baseline) {
    const { runId, generation, times, values } = baseline;
    datasets.push({
      kind: "Baseline", runId, generation, series: baseline.series, count: times.length, pinned: true,
      identity: times,
      timeAt: (index) => times[index],
      valueAt: (index, source) => values.get(source)[index],
    });
  }
  return datasets;
}

function fillRangeFields() {
  const range = displayedPlot?.transform.range;
  for (const [key, input] of Object.entries(rangeControls)) {
    input.value = range ? String(range[key]) : "";
  }
}

function usePlotRange(range) {
  if (xy) xyRange = range;
  else fixedRange = range;
  byId("plot-feedback").textContent = "";
  render(active);
}

function showPhase(visible) {
  if (xy === visible) return;
  cancelPlotDrag();
  xy = visible;
  byId("plot-time").setAttribute("aria-pressed", !xy);
  byId("plot-xy").setAttribute("aria-pressed", xy);
  byId("trace-title").textContent = xy ? "Phase portrait" : "Accepted trace";
  byId("phase-settings").hidden = !xy;
  byId("accepted-plot").classList.toggle("phase-chart", xy);
  byId("accepted-values").hidden = xy;
  if (!xy) {
    byId("phase-inspection").hidden = true;
    canvas.setAttribute("aria-label", "Selected signal values versus model time in seconds");
  }
  const labels = xy ? ["X minimum", "X maximum", "Y minimum", "Y maximum"]
    : ["Time start (s)", "Time end (s)", "Minimum value", "Maximum value"];
  for (const [index, id] of ["range-first-label", "range-last-label", "range-low-label", "range-high-label"].entries()) {
    byId(id).textContent = labels[index];
  }
  byId("plot-feedback").textContent = "";
  measurements.setVisible(!xy);
  render(active);
  if (rangeDetails.open) fillRangeFields();
}

function cancelPlotDrag() {
  if (!plotDrag) return;
  const { pointer } = plotDrag;
  plotDrag = null;
  plotPreview.hidden = true;
  if (canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
}

function pointerPosition(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function clampToPlot({ x, y }, { left, right, top, bottom }) {
  return { x: Math.max(left, Math.min(right, x)), y: Math.max(top, Math.min(bottom, y)) };
}

function insidePlot({ x, y }, { left, right, top, bottom }) {
  return x >= left && x <= right && y >= top && y <= bottom;
}

function installPlotZoom() {
  rangeDetails.querySelector("summary").addEventListener("click", () => {
    if (!rangeDetails.open) fillRangeFields();
  });
  byId("plot-range-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const range = Object.fromEntries(Object.entries(rangeControls).map(([key, input]) => [key, input.valueAsNumber]));
    if (!validPlotRange(range)) {
      byId("plot-feedback").textContent = xy ? "Enter finite limits with each maximum above its minimum."
        : "Enter finite, distinct limits with the end above the start and the maximum above the minimum.";
      return;
    }
    cancelPlotDrag();
    usePlotRange(range);
    rangeDetails.open = false;
    rangeDetails.querySelector("summary").focus();
  });
  byId("fit-plot").addEventListener("click", () => {
    cancelPlotDrag();
    usePlotRange(null);
    if (rangeDetails.open) fillRangeFields();
  });

  canvas.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "mouse" || !event.isPrimary || event.button !== 0 || plotDrag ||
        !displayedPlot?.drawable) return;
    const transform = displayedPlot.transform;
    const first = pointerPosition(event);
    if (!insidePlot(first, transform)) return;
    plotDrag = { pointer: event.pointerId, transform, first, measuring: measurements.isOpen(), moved: false };
    byId("plot-feedback").textContent = "";
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  canvas.addEventListener("pointermove", (event) => {
    if (event.pointerId !== plotDrag?.pointer) return;
    const { first, transform } = plotDrag;
    const point = pointerPosition(event);
    if (Math.abs(point.x - first.x) >= plotDragThreshold || Math.abs(point.y - first.y) >= plotDragThreshold) {
      plotDrag.moved = true;
    }
    const last = clampToPlot(point, transform);
    plotPreview.hidden = false;
    plotPreview.style.left = `${Math.min(first.x, last.x)}px`;
    plotPreview.style.top = `${Math.min(first.y, last.y)}px`;
    plotPreview.style.width = `${Math.abs(first.x - last.x)}px`;
    plotPreview.style.height = `${Math.abs(first.y - last.y)}px`;
  });
  canvas.addEventListener("pointerup", (event) => {
    if (event.pointerId !== plotDrag?.pointer) return;
    const { first, transform, moved, measuring } = plotDrag;
    const point = pointerPosition(event);
    const last = clampToPlot(point, transform);
    cancelPlotDrag();
    if (Math.abs(last.x - first.x) < plotDragThreshold || Math.abs(last.y - first.y) < plotDragThreshold) {
      if (measuring && measurements.isOpen() && !moved && insidePlot(point, transform) &&
          Math.abs(point.x - first.x) < plotDragThreshold && Math.abs(point.y - first.y) < plotDragThreshold) {
        const { left, right, range } = transform;
        if (measurements.place(axisValue(range.timeStart, range.timeEnd, (point.x - left) / (right - left)))) return;
      }
      redraw();
      return;
    }
    const range = selectedRange(transform, first, last);
    if (!validPlotRange(range)) {
      byId("plot-feedback").textContent = "The selected limits round to the same value. Drag a larger rectangle or use Plot range.";
      redraw();
      return;
    }
    usePlotRange(range);
  });
  for (const name of ["pointercancel", "lostpointercapture"]) {
    canvas.addEventListener(name, (event) => {
      if (event.pointerId !== plotDrag?.pointer) return;
      cancelPlotDrag();
      redraw();
    });
  }
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !plotDrag) return;
    event.preventDefault();
    cancelPlotDrag();
    redraw();
  });
  window.addEventListener("resize", () => {
    if (!plotDrag) return;
    cancelPlotDrag();
    redraw();
  });
}

function redraw() {
  if (active || baseline || (xy ? xyRange : fixedRange) || measurements?.hasAnchors()) {
    const series = selectedSeries(active);
    draw(traceDatasets(active, series), series, active?.samples[Number(slider.value)]);
  } else if (scopeWindow) {
    byId("observation").hidden = true;
  }
}

function draw(datasets, series, inspected) {
  const fixed = xy ? xyRange : fixedRange;
  if (scopeWindow) {
    byId("plot-mode").hidden = !fixed;
    byId("fit-plot").disabled = !fixed;
  }
  const size = canvas.getBoundingClientRect();
  if (plotDrag && (plotDrag.transform.width !== size.width || plotDrag.transform.height !== size.height)) {
    cancelPlotDrag();
  }
  const options = { size, range: plotDrag?.transform.range ?? fixed };
  const empty = byId("plot-empty");
  const result = xy ? phaseView.draw(canvas, empty, datasets, Number(slider.value), inspected?.time, options)
    : drawObservationChart(canvas, empty, datasets, series, inspected, {
      ...options,
      overlay: measurements ? (ctx, transform) => {
        measurements.showWindow(transform?.range ?? null);
        if (transform) measurements.draw(ctx, transform);
      } : null,
    });
  displayedPlot = result.transform ? result : null;
  canvas.classList.toggle("zoom-ready", scopeWindow && result.drawable);
}

new ResizeObserver(redraw).observe(canvas.parentElement);
