import { createJournalView } from "/journal/view.js";
import { createFrameProjection, createPlayback, readPlayback } from "/playback/cursor.js";
import { simulationSpeedTarget } from "/playback/transport.js";
import { mountRunStrip } from "/editor/run-strip.js";
import { createViewer } from "./host.js";
import { disabledMembership, identifierLabel } from "/editor/model.js";
import { baselineLimit, baselineSize, captureBaseline, nearestSampleIndex } from "./baseline.js";
import { createMeasurements } from "./measurements.js";
import { createPlotTools } from "./plot-tools.js";
import { createPhaseView } from "./phase-view.js";
import { axisValue, selectedRange, validPlotRange } from "./plot.js";
import { colors, drawObservationChart } from "./chart.js";
import { displayNumber, labelOf, renderState } from "./readings.js";
import { isControl, panelCards, panelPlan } from "../panel/model.js";
import { createPanelReadback, showRecordedPanel } from "../panel/readback.js";
import { createPanelView } from "../panel/view.js";
import { createControlClient } from "../panel/control-client.js";
import { validateMimic } from "../mimic/model.js";
import { mimicCapabilities, resolveMimicControl } from "../mimic/controls.js";
import { createMimicView } from "../mimic/view.js";
import { createMimicReadback } from "../mimic/readings.js";

const byId = (id) => document.getElementById(id);
const form = byId("connect-form");
const credential = byId("credential");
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
const plotTools = createPlotTools({ measurements, cancelDrag: cancelPlotDrag, redraw, fillRangeFields });
const phaseView = scopeWindow ? createPhaseView(() => {
  cancelPlotDrag();
  usePlotRange(null);
  if (!rangeDetails.hidden) fillRangeFields();
}) : null;
const operatorView = createPanelView(byId("operator-panel"), byId("operator-heading").parentElement);
const panelReadback = createPanelReadback(operatorView.update);
const mimicView = createMimicView(byId("mimic-preview"), {
  inspect: (selection, retry) => mimicReadback.select(selection, retry),
  seekTransition: index => mimicReadback.seekTransition(index),
  seekStop: () => mimicReadback.seekStop(),
});
const traceWorkspace = session => !session?.panelVisible && !session?.journalVisible && !session?.mimicVisible;
const emptyCapabilities = new Map();
const controlClient = createControlClient(state => {
  operatorView.updateControls(state.session?.panelVisible ? state : {});
  mimicView.updateControls(state.session?.mimicCapabilities ?? emptyCapabilities,
    state.session?.mimicVisible ? state : { playback: state.playback });
});
const standalone = location.pathname === "/observer";
const embedded = location.pathname === "/editor/monitor" && window.parent !== window;
const viewer = createViewer({ standalone, embedded });
const journalView = createJournalView(byId("journal-view"), null,
  (generation, index) => playback.seek({ index }, generation));
let editorCursor = null;
let editorRevision = -1;
let wantsFollow = true;
let recorded = null;
let framePending = false;
let frameError = null;
const readRecorded = (session, resource, signal, body) =>
  readPlayback(session.runId, session.token, resource, signal, body);
const playback = createPlayback({
  read: (session, signal, body) => readRecorded(session, "samples/frame", signal, body),
  change(view, previous) {
    renderTransport(view, { visible: !embedded, canFollow: Boolean(editorCursor), wantsFollow });
    updateMimic(active);
    if (view.mode === previous.mode && view.frame === previous.frame && view.generation === previous.generation) return;
    if (active?.snapshot) showRuntimeDetails(active.snapshot);
    updateVisibleFrame(active);
    showWorkspace(active);
    if (traceWorkspace(active) && !monitorSuspended) render(active);
  },
  generationChanged(session, generation) {
    if (session !== active) return;
    setGeneration(session, generation);
    if (!monitorSuspended) resumeProjection(session);
  },
});
const renderTransport = mountRunStrip(playback, {
  observer: true,
  onFollow: scopeWindow ? follow => {
    wantsFollow = follow;
    if (!follow && active?.awaitingEditor) {
      active.awaitingEditor = false;
      resumeProjection(active);
    }
    playback.inherit(follow ? editorCursor : null);
    renderTransport(playback.view, { canFollow: Boolean(editorCursor), wantsFollow });
  } : undefined,
});
const frameProjection = createFrameProjection({
  read: (session, body, signal) => readRecorded(session, "samples/frame", signal, body),
  change(row, pending, error) {
    recorded = row;
    framePending = pending;
    frameError = error;
    if (!active || monitorSuspended || playback.view.mode !== "playback") return;
    if (active.panelVisible) showRecordedPanel(operatorView, active, active.instruments,
      playback.view.frame, row, pending, error);
    else if (traceWorkspace(active)) render(active);
  },
  rejected: (error, session) => playback.rejectGeneration(error, session),
});
const mimicReadback = createMimicReadback({
  read: (session, body, signal) => readRecorded(session, "samples/frame", signal, body),
  readHistory: (session, body, signal) => readRecorded(session, "samples/query", signal, body),
  readJournal: (session, query, signal) => readRecorded(session, `journal?${query}`, signal),
  seek: (session, generation, index) => {
    if (active === session && active.mimicVisible) playback.seek({ index }, generation);
  },
  publishTransition: mimicView.diagnosticsNotice,
  publish: mimicView.readings,
  publishCard: mimicView.equipmentReadings,
  publishHistory: mimicView.equipmentHistory,
  rejected: (error, session) => playback.rejectGeneration(error, session),
});

function updateMimic(session) {
  mimicView.equipmentContext(session?.mimicVisible ? session : null);
  const snapshot = session?.snapshot;
  const running = snapshot?.mode === "running";
  const elapsed = running ? performance.now() - session.mimicConfirmed : 0;
  const stale = Boolean(session?.mimicStale || (running && elapsed >= 2000));
  if (session?.mimicVisible && session.mimicDocument && running && !stale && !session.mimicTimer) {
    session.mimicTimer = setTimeout(() => {
      session.mimicTimer = null;
      if (session === active) updateMimic(session);
    }, Math.max(1, Math.ceil(2000 - elapsed)));
  } else if (session?.mimicTimer && (!session.mimicVisible || !running || stale)) {
    clearTimeout(session.mimicTimer);
    session.mimicTimer = null;
  }
  mimicReadback.update({
    visible: Boolean(session?.mimicVisible), session,
    document: session?.mimicDocument, scene: session?.mimic, snapshot, stale, view: playback.view,
  });
}

function freshEditorMessage(message) {
  if (!Number.isSafeInteger(message?.revision) || message.revision <= editorRevision) return false;
  editorRevision = message.revision;
  return true;
}

function acceptEditorCursor(message) {
  const cursor = message.cursor;
  if (cursor && (cursor.generation !== active?.generation || !["live", "playback"].includes(cursor.mode))) return;
  if (cursor) {
    if (cursor.frame && (cursor.frame.generation !== cursor.generation ||
        !Number.isSafeInteger(cursor.frame.index) || cursor.frame.index < 0 || !Number.isFinite(cursor.frame.time))) return;
  }
  editorCursor = cursor ?? null;
  playback.inherit(embedded || wantsFollow ? editorCursor : null);
  renderTransport(playback.view, { visible: !embedded, canFollow: Boolean(editorCursor), wantsFollow });
}

function updateVisibleFrame(session) {
  // The monitor needs the first snapshot's state names to request the whole row at once.
  const frame = playback.view.mode === "playback" && session && !session.awaitingEditor
    && (!embedded || session.snapshotReady)
    && !session.journalVisible && !session.mimicVisible && !monitorSuspended
    ? playback.view.frame : null;
  const panel = Boolean(session?.panelVisible);
  const signals = frame ? panel ? session.instruments.flatMap(({ selector }) => selector ? [selector] : [])
    : selectedSeries(session).map(({ selector }) => selector) : [];
  const states = frame && !panel && !scopeWindow ? (session.snapshot?.state ?? []).map(({ instance, member }) => ({ instance, member })) : [];
  frameProjection.update(session, frame, frame ? JSON.stringify([panel, signals, states]) : null, { signals, states });
}

let stopEditorAttachment = null;
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (location.pathname !== "/observer") return;
  stopEditorAttachment?.();
  const runId = byId("run-id").value;
  const token = credential.value.trim();
  if (!/^[1-9][0-9]*$/.test(runId) || !token) {
    setConnection("Enter the run ID and observer credential.", true);
    return;
  }
  attach(runId, token);
});

function detach() {
  viewer.disconnect();
  plotTools.reset();
  if (active) {
    active.projection?.abort.abort();
    active.statusAbort?.abort();
    active.modelAbort?.abort();
    clearTimeout(active.mimicTimer);
    clearTimeout(active.timer);
    active.token = "";
  }
  active = null;
  mimicView.render(null, { reset: true });
  editorCursor = null;
  playback.observe(null, null);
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
      if (!monitorSuspended) resumeProjection(active);
    }
    return;
  }
  const previous = active;
  credential.value = "";
  detach();
  const session = {
    runId, token, scoped: channels !== null, projection: null, timer: null, scopePath,
    generation, samples: [], signalInfo: new Map(), sourceColors: new Map(), selected: new Set(),
    live: new Map(), available: 0, snapshotReady: false,
    disabledKey: "[]",
  };
  active = session;
  playback.observe(session, null, generation);
  if (channels) {
    for (const { channel, lane, source } of channels) {
      const key = JSON.stringify([channel, lane ?? null]);
      const before = previous?.signalInfo.get(key);
      const checked = before?.source === keyOf(source) ? previous.selected.has(key) : true;
      const suffix = lane === undefined ? "" : ` lane ${lane}`;
      const title = `Channel ${identifierLabel(channel)}${suffix} · ${labelOf(source)}`;
      addSeries(session, key, title, source, checked, channel + suffix);
    }
  }
  setConnection("Connecting…");
  selectProjection(session);
  if (!monitorSuspended) resumeProjection(session);
  if (standalone) {
    showWorkspace(session);
    loadWorkspaceModel(session);
  }
}

async function loadWorkspaceModel(session) {
  session.modelAbort = new AbortController();
  try {
    const model = await read(session, "model", session.modelAbort.signal);
    if (session !== active || !session.token) return;
    if (Object.hasOwn(model, "mimic")) {
      try {
        session.mimic = validateMimic(model.mimic);
        session.mimicCapabilities = mimicCapabilities(model);
        if (session.mimic.items.some(item => item.source || item.bindings?.length)) session.mimicDocument = model;
      } catch {
        session.mimicUnavailable = true;
      }
    }
    if (panelCards(model).length) {
      session.instruments = panelPlan(model);
      operatorView.populate(session.instruments, false);
    }
    showWorkspace(session);
  } catch {
    // Model presentation is optional. The observation uses its own requests.
  }
}

function updatePanel(session, reset = false) {
  const historical = Boolean(session && playback.view.mode === "playback");
  panelReadback.update({
    session, visible: Boolean(session?.panelVisible && !historical), plan: session?.instruments ?? [],
    snapshot: session?.snapshot, reset,
    read: (body, signal) => read(session, "samples/query", signal, body),
  });
  controlClient.update({
    session, owner: false, suspended: historical,
    visible: Boolean(session?.panelVisible && session.instruments.some(({ card }) => isControl(card))
      || session?.mimicVisible && session.mimic?.items.some(item => resolveMimicControl(item, session.mimicCapabilities))),
    fence: session?.mimicStale,
    snapshot: session?.snapshot, generation: session?.snapshot?.generation ?? null,
    read: signal => read(session, "panel/controls", signal),
  });
  if (historical && session.panelVisible) showRecordedPanel(operatorView, session, session.instruments,
    playback.view.frame, recorded, framePending, frameError);
}

function updateJournal(session) {
  journalView.update({
    session,
    visible: Boolean(session?.journalVisible && session.token),
    generation: session?.snapshotReady ? session.generation : null,
    read: (query, signal) => read(session, `journal?${query}`, signal),
    playback: playback.view.mode === "playback",
    frame: playback.view.frame,
    readAlarms: (query, signal) => readRecorded(session, `journal/alarms?${query}`, signal),
    rejected: (error) => playback.rejectGeneration(error, session),
  });
}

function showWorkspace(session) {
  const panel = Boolean(session?.panelVisible);
  const journal = Boolean(session?.journalVisible);
  const mimic = Boolean(session?.mimicVisible);
  byId("operator-panel").hidden = !panel;
  byId("journal-view").hidden = !journal;
  byId("mimic-view").hidden = !mimic;
  byId("mimic-unavailable").hidden = !session?.mimicUnavailable;
  if (mimic) mimicView.render(session.mimic ?? null);
  else mimicView.cancelPan();
  updateMimic(session);
  byId("observer-trace").hidden = !traceWorkspace(session);
  byId("show-trace").setAttribute("aria-pressed", String(traceWorkspace(session)));
  byId("show-operator-panel").setAttribute("aria-pressed", String(panel));
  byId("show-journal").setAttribute("aria-pressed", String(journal));
  byId("show-mimic").setAttribute("aria-pressed", String(mimic));
  byId("show-operator-panel").hidden = !session?.instruments;
  byId("show-journal").hidden = !standalone;
  byId("show-mimic").hidden = !session?.mimic && !session?.mimicUnavailable;
  viewer.workspace();
  updatePanel(session);
  updateJournal(session);
}

function switchWorkspace(view) {
  const session = active;
  if (!session?.token || !standalone || (view === "panel" && !session.instruments)) return;
  if (view === "mimic" && !session.mimic && !session.mimicUnavailable) return;
  const panel = view === "panel";
  const journal = view === "journal";
  const mimic = view === "mimic";
  if (Boolean(session.panelVisible) === panel && Boolean(session.journalVisible) === journal
      && Boolean(session.mimicVisible) === mimic) return;
  session.panelVisible = panel;
  session.journalVisible = journal;
  session.mimicVisible = mimic;
  updateVisibleFrame(session);
  if (view === "trace" && session.snapshot) {
    showSnapshot(session, session.snapshot);
    render(session);
  }
  showWorkspace(session);
  replacePageRequest(session, session.projection.nextIndex);
  if (view === "trace") loadPages(session);
}

function resumeProjection(session) {
  session.statusAbort?.abort();
  clearTimeout(session.timer);
  replacePageRequest(session, session.projection.nextIndex);
  updateVisibleFrame(session);
  if (!monitorSuspended && !session.awaitingEditor) {
    const status = session.statusAbort = new AbortController();
    poll(session, status);
  }
}

function awaitEditor(session) {
  if (!session || session.awaitingEditor) return;
  session.awaitingEditor = true;
  session.statusAbort?.abort();
  clearTimeout(session.timer);
  clearObserverReadings(session);
  playback.withhold(session);
  editorCursor = null;
  renderTransport(playback.view, { visible: !embedded, canFollow: scopeWindow, wantsFollow });
  setConnection("Waiting for a confirmed run boundary…");
  if (scopeWindow) {
    function watchOpener() {
      if (session !== active || !session.awaitingEditor) return;
      if (!window.opener || window.opener.closed) resumeFromEditor(session);
      else session.timer = setTimeout(watchOpener, 500);
    }
    session.timer = setTimeout(watchOpener, 500);
  }
}

function resumeFromEditor(session) {
  if (!session?.awaitingEditor) return;
  session.awaitingEditor = false;
  if (!monitorSuspended) resumeProjection(session);
}

byId("show-trace").addEventListener("click", () => switchWorkspace("trace"));
byId("show-operator-panel").addEventListener("click", () => switchWorkspace("panel"));
byId("show-mimic").addEventListener("click", () => switchWorkspace("mimic"));
byId("show-journal").addEventListener("click", () => switchWorkspace("journal"));

if (!standalone && !scopeWindow && !embedded) {
  setConnection("Open Run traces from the editor to follow its active run.");
}

if (embedded) {
  document.body.classList.add("embedded-monitor");
  window.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
    event.preventDefault();
    window.parent.postMessage({ type: "rt-sym-monitor-close" }, location.origin);
  });
  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin || event.source !== window.parent) return;
    const message = event.data;
    if (!["rt-sym-monitor-clear", "rt-sym-monitor-run"].includes(message?.type) || !freshEditorMessage(message)) return;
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
      if (changed && monitorSuspended) {
        // Keep the selection and scroll position, but wait for a fresh snapshot before showing readings.
        viewer.suspend();
        byId("observation").style.visibility = "hidden";
        setConnection("Refreshing trace…");
      }
      if (message.awaitingRun) awaitEditor(active);
      else {
        resumeFromEditor(active);
        acceptEditorCursor(message);
        if (changed && previous && active?.projection === previous) resumeProjection(active);
      }
    }
  });
}

if (scopeWindow) {
  document.body.classList.add("scope-window");
  byId("scope-heading").hidden = false;
  byId("plot-zoom").hidden = false;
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
      if (!["rt-sym-scope-invalidated", "rt-sym-scope-config"].includes(config?.type) || !freshEditorMessage(config)) return;
      if (config?.type === "rt-sym-scope-invalidated") {
        invalidated = true;
        baseline = null;
        cancelPlotDrag();
        fixedRange = null;
        xyRange = null;
        phaseView.reset();
        measurements.reset();
        byId("plot-feedback").textContent = "";
        byId("baseline-description").value = "";
        detach();
        if (xy) showPhase(false);
        else render(null);
        byId("connection").hidden = true;
        status.textContent = "The draft changed. Open Scope from the current diagram to see a new trace.";
        status.hidden = false;
      } else if (config?.type === "rt-sym-scope-config" && !invalidated) {
        byId("scope-name").textContent = byId("scope-name").title = config.title;
        byId("run-scope").textContent = config.title;
        byId("run-scope").hidden = false;
        document.title = config.title;
        status.textContent = config.status;
        status.hidden = !config.status;
        if (/^[1-9][0-9]*$/.test(String(config.runId)) && typeof config.credential === "string") {
          attach(String(config.runId), config.credential, config.channels, config.generation, config.scopePath);
          if (config.awaitingRun && wantsFollow) awaitEditor(active);
          else {
            resumeFromEditor(active);
            acceptEditorCursor(config);
          }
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
  if (connected) viewer.connected(active.runId);
  viewer.status(message, error, connected);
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
  if (editorCursor?.generation !== generation) editorCursor = null;
  clearObserverReadings(session);
  playback.observe(session, null, generation);
}

function clearObserverReadings(session) {
  session.samples = [];
  session.live = new Map();
  session.available = 0;
  session.snapshotReady = false;
  session.snapshot = null;
  clearTimeout(session.mimicTimer);
  session.mimicTimer = null;
  session.mimicStale = false;
  replacePageRequest(session, 0);
  byId("run-metrics").hidden = true;
  for (const id of ["mode", "model-time", "generation", "run-failure"]) byId(id).textContent = "";
  byId("run-failure").hidden = true;
  showFrozenPaths([]);
  showProjectVariables({}, {});
  renderState([], []);
  updatePanel(session, true);
  updateJournal(session);
  if (session.scoped || !traceWorkspace(session)) render(session);
  else byId("observation").hidden = true;
}

function replacePageRequest(session, nextIndex) {
  const previous = session.projection;
  previous?.abort.abort();
  session.projection = { signals: previous?.signals ?? [], nextIndex, abort: new AbortController() };
  const status = byId("history-status");
  status.hidden = true;
  status.textContent = "";
}

function selectProjection(session) {
  const unique = new Map();
  for (const key of session.selected) {
    const info = session.signalInfo.get(key);
    unique.set(info.source, info.selector);
  }
  replacePageRequest(session, 0);
  session.projection.signals = [...unique.values()];
  session.samples = [];
  updateVisibleFrame(session);
  if (!monitorSuspended && traceWorkspace(session)) {
    render(session);
    loadPages(session);
  }
}

function traceVisible(session) {
  return session === active && !session.awaitingEditor && !monitorSuspended && traceWorkspace(session);
}

async function loadPages(session) {
  const projection = session.projection;
  if (!traceVisible(session) || projection.loading || !session.snapshotReady || projection.nextIndex >= session.available) return;
  projection.loading = true;
  const { signal } = projection.abort;
  const generation = session.generation;
  const ownsRequest = () => traceVisible(session) && projection === session.projection && !signal.aborted;
  const status = byId("history-status");
  try {
    for (let page = 0; page < 4; page += 1) {
      const index = projection.nextIndex;
      const limit = Math.min(256, session.available - index);
      if (limit <= 0) break;
      const result = await read(session, "samples/query", signal, { generation, index, limit, signals: projection.signals });
      if (!ownsRequest()) return;
      if (result.reset && result.generation > generation) {
        setGeneration(session, result.generation);
        resumeProjection(session);
        return;
      }
      if (result.generation !== generation || result.reset ||
          result.next_index !== index + result.samples.length ||
          result.samples.some((sample, offset) => sample.index !== index + offset)) {
        throw new Error("The server returned an inconsistent sample page.");
      }
      for (const sample of result.samples) {
        const values = valuesOf(sample.signals);
        if (session.scoped && projection.signals.some(selector => !values.has(keyOf(selector)))) {
          throw new Error("The server returned an incomplete channel sample.");
        }
        session.samples[sample.index] = { index: sample.index, time: sample.time, values };
      }
      projection.nextIndex = result.next_index;
      status.hidden = true;
      render(session);
      if (result.samples.length < limit) break;
    }
  } catch (error) {
    if (!ownsRequest()) return;
    status.textContent = `History incomplete. ${error.message} Retrying…`;
    status.hidden = false;
  } finally {
    projection.loading = false;
  }
}

async function poll(session, controller) {
  const { signal } = controller;
  const ownsRequest = () => session === active && session.statusAbort === controller && !signal.aborted
    && !monitorSuspended && !session.awaitingEditor;
  try {
    const snapshot = await read(session, "snapshot", signal);
    if (!ownsRequest()) return;
    setGeneration(session, snapshot.generation);
    if (scopeWindow && editorCursor && (!window.opener || window.opener.closed)) acceptEditorCursor({});
    showSnapshot(session, snapshot);
    playback.observe(session, snapshot);
    updateVisibleFrame(session);
    if (session.panelVisible || session.mimicVisible) updatePanel(session);
    else if (session.journalVisible) updateJournal(session);
    else if (traceWorkspace(session)) {
      render(session);
      loadPages(session);
    }
    setConnection(`Connected to run ${session.runId}`, false, true);
  } catch (error) {
    if (!ownsRequest()) return;
    if (error.credentialRejected) {
      detach();
      render(null);
      setConnection(error.message, true);
      if (standalone && document.activeElement === document.body) byId("run-id").focus();
      return;
    }
    if (session.panelVisible && playback.view.mode === "live") panelReadback.unavailable();
    session.mimicStale = true;
    updateMimic(session);
    if (session.panelVisible || session.mimicVisible) updatePanel(session);
    setConnection(`${error.message} Retrying…`, true);
  }
  if (ownsRequest()) session.timer = setTimeout(() => poll(session, controller), 250);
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
    // An inactive Scope already has its own notice above the plot.
    info.condition = scope || !source ? "" : !source.direct ? "Inactive"
      : source.mode === "bypass" ? "Bypass output" : "Zero output";
    const status = scope ? "Inactive" : info.condition;
    info.name = status ? `${info.title} · ${status}` : info.title;
    info.label.textContent = info.name;
  }
}

function showSnapshot(session, snapshot) {
  if (embedded) byId("observation").style.visibility = "";
  session.snapshotReady = true;
  session.snapshot = snapshot;
  session.mimicConfirmed = performance.now();
  session.mimicStale = false;
  clearTimeout(session.mimicTimer);
  session.mimicTimer = null;
  session.live = valuesOf(snapshot.signals);
  session.available = snapshot.sample_count;
  byId("run-metrics").hidden = false;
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
  byId("model-time").textContent = snapshot.time;
  byId("server-pace").textContent = simulationSpeedTarget(snapshot.speed);
  showRuntimeDetails(snapshot);
  const failure = byId("run-failure");
  failure.hidden = !snapshot.failure;
  failure.textContent = snapshot.failure || "";
  const hasSignals = snapshot.signals.length > 0;
  if (!session.scoped) {
    byId("no-signals").hidden = hasSignals;
    byId("signals-toggle").disabled = !hasSignals;
    byId("accepted-plot").hidden = !hasSignals;
  }
  const disabled = snapshot.disabled_paths ?? [];
  showDisabledPaths(disabled);
  if (!traceWorkspace(session)) {
    byId("observation").hidden = false;
    return;
  }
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
  if (newSeries) plotTools.filterSignals();
  byId("observation").hidden = false;
}

function showRuntimeDetails(snapshot) {
  const live = playback.view.mode === "live";
  showFrozenPaths(live ? snapshot.frozen_paths ?? [] : []);
  showProjectVariables(live ? snapshot.project_variables ?? {} : {}, live ? snapshot.project_variable_blockers ?? {} : {});
}

function addSeries(session, key, title, source, checked, axisName = [...source.instance, source.member].join(" / ")) {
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
  byId("signals-toggle").disabled = !session?.signalInfo.size;
  byId("current-inspection").hidden = !inspected;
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
    const reading = index === null ? undefined : baseline.values.get(info.source)[index];
    value.textContent = index === null ? "—" : displayNumber(reading);
    if (Number.isFinite(reading)) value.title = String(reading);
    row.append(name, value);
    return row;
  }));
}

function render(session) {
  const count = session?.samples.length ?? 0;
  const historical = playback.view.mode === "playback";
  const inspected = inspectedSample(session);
  byId("sample-number").textContent = inspected ? `Index ${inspected.index}` : "";
  byId("sample-time").textContent = inspected ? `${inspected.time} s` : "No selected sample";
  const status = byId("trace-frame-status");
  status.textContent = historical ? frameError ? `Recorded readings unavailable. ${frameError.message}`
    : framePending ? "Reading the selected frame…" : "" : "";
  status.hidden = !status.textContent;
  byId("trace-live-column").hidden = historical;
  const loaded = countText(count);
  const available = countText(session?.available ?? 0);
  byId("sample-count").hidden = !session;
  byId("sample-total").textContent = count < session?.available ? `${loaded} of ${available}` : loaded;
  byId("sample-unit").textContent = count === 1 && count === session?.available ? " sample" : " samples";

  for (const item of session?.signalInfo.values() ?? []) item.swatch.className = "swatch";
  const rows = [];
  const series = selectedSeries(session);
  byId("values-empty").hidden = Boolean(series.length || xy);
  byId("accepted-values").hidden = !series.length || xy;
  for (const info of series) {
    info.swatch.classList.add(`series-${info.color}`);
    const row = document.createElement("tr");
    const name = document.createElement("th");
    name.scope = "row";
    const swatch = document.createElement("span");
    swatch.className = `swatch series-${info.color}`;
    swatch.setAttribute("aria-hidden", "true");
    name.append(swatch, info.name);
    row.append(name);
    const readings = historical ? [inspected?.values.get(info.source)]
      : [session.live.get(info.source), inspected?.values.get(info.source)];
    for (const value of readings) {
      const cell = document.createElement("td");
      const unusable = historical && recorded?.signals.get(info.source)?.unavailable;
      cell.textContent = unusable === "inactive" ? "Inactive" : unusable ? "Unavailable" : displayNumber(value);
      if (Number.isFinite(value)) cell.title = String(value);
      row.append(cell);
    }
    rows.push(row);
  }
  byId("values").replaceChildren(...rows);
  if (!scopeWindow) {
    byId("state-title").textContent = historical ? "Recorded continuous state" : "Live continuous state";
    byId("state-value-heading").textContent = historical ? "Recorded value" : "Live value";
    const states = session?.snapshot?.state ?? [];
    renderState(historical ? states.map(state => ({
      ...state, value: null, ...recorded?.states.get(keyOf(state)),
    })) : states, session?.snapshot?.disabled_paths);
  }
  if (scopeWindow) {
    renderComparison(session, series, inspected);
    if (xy) phaseView.setChannels(session ? [...session.signalInfo.values()].filter(({ channel }) => session.selected.has(channel))
      : []);
  }
  plotTools.updateLegend(series, baseline, xy ? phaseView.axes() : null);
  const datasets = traceDatasets(session, series);
  measurements?.update(datasets);
  draw(datasets, series, inspected);
}

function inspectedSample(session) {
  if (playback.view.mode === "live") return session?.samples.at(-1);
  if (!playback.view.frame) return null;
  return {
    ...playback.view.frame,
    values: new Map([...(recorded?.signals ?? [])].map(([key, reading]) => [key, reading.value])),
  };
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
  byId("accepted-plot").classList.toggle("phase-chart", xy);
  byId("phase-notice").hidden = !xy;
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
  plotTools.phase(xy);
  render(active);
  if (!rangeDetails.hidden) fillRangeFields();
}

function cancelPlotDrag() {
  if (!plotDrag) return false;
  const { pointer } = plotDrag;
  plotDrag = null;
  plotPreview.hidden = true;
  if (canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
  return true;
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
    plotTools.dismiss();
  });
  byId("fit-plot").addEventListener("click", () => {
    const focused = document.activeElement === byId("fit-plot");
    cancelPlotDrag();
    usePlotRange(null);
    if (!rangeDetails.hidden) fillRangeFields();
    if (focused) byId("range-toggle").focus({ preventScroll: true });
  });

  canvas.addEventListener("pointerdown", (event) => {
    if (event.defaultPrevented || !event.isPrimary || event.button !== 0 || plotDrag ||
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
    if (!rangeDetails.hidden) fillRangeFields();
  });
  for (const name of ["pointercancel", "lostpointercapture"]) {
    canvas.addEventListener(name, (event) => {
      if (event.pointerId !== plotDrag?.pointer) return;
      cancelPlotDrag();
      redraw();
    });
  }
  window.addEventListener("resize", () => {
    if (!plotDrag) return;
    cancelPlotDrag();
    redraw();
  });
}

function redraw() {
  if (active || baseline || (xy ? xyRange : fixedRange) || measurements?.hasAnchors()) {
    const series = selectedSeries(active);
    draw(traceDatasets(active, series), series, inspectedSample(active));
  } else if (scopeWindow) {
    byId("observation").hidden = true;
  }
}

function draw(datasets, series, inspected) {
  const fixed = xy ? xyRange : fixedRange;
  if (scopeWindow) {
    byId("plot-mode").hidden = !fixed;
    byId("fit-plot").disabled = !fixed;
    byId("range-toggle").toggleAttribute("data-fixed", Boolean(fixed));
  }
  const size = canvas.getBoundingClientRect();
  if (plotDrag && (plotDrag.transform.width !== size.width || plotDrag.transform.height !== size.height)) {
    cancelPlotDrag();
  }
  const options = { size, range: plotDrag?.transform.range ?? fixed, playback: playback.view.mode === "playback" };
  const empty = byId("plot-empty");
  const result = xy ? phaseView.draw(canvas, empty, datasets, inspected, options)
    : drawObservationChart(canvas, empty, datasets, series, inspected, {
      ...options,
      overlay: measurements ? (ctx, transform) => {
        measurements.showWindow(transform?.range ?? null);
        if (transform) measurements.draw(ctx, transform);
      } : null,
    });
  displayedPlot = result.transform ? result : null;
  canvas.classList.toggle("zoom-ready", scopeWindow && result.drawable);
  const outside = byId("playback-outside-range");
  const shown = playback.view.mode === "playback" && Boolean(fixed && inspected)
    && (xy ? result.inspectionOutside : inspected.time < fixed.timeStart || inspected.time > fixed.timeEnd);
  outside.hidden = !shown;
  canvas.dataset.playbackIndex = playback.view.mode === "playback" && inspected ? inspected.index : "";
}

new ResizeObserver(redraw).observe(canvas.parentElement);

function attachFromEditor() {
  const parent = window.opener;
  if (!standalone || new URLSearchParams(location.search).get("attach") !== "editor") return;
  const failure = "The editor attachment is unavailable. Open the observer again from the editor or connect manually.";
  if (!parent) {
    setConnection(failure, true);
    return;
  }
  const { port1, port2 } = new MessageChannel();
  function finish() {
    clearTimeout(timeout);
    port1.close();
    stopEditorAttachment = null;
  }
  function unavailable() {
    finish();
    setConnection(failure, true);
  }
  const timeout = setTimeout(unavailable, 5000);
  stopEditorAttachment = finish;
  setConnection("Connecting from the editor…");
  port1.addEventListener("message", ({ data }) => {
    if (!stopEditorAttachment) return;
    const { runId, observerCredential } = data ?? {};
    if (!Number.isSafeInteger(runId) || runId <= 0 || typeof observerCredential !== "string" || !observerCredential) {
      unavailable();
      return;
    }
    finish();
    attach(String(runId), observerCredential);
  }, { once: true });
  port1.start();
  parent.postMessage({ type: "rt-sym-observer-ready" }, location.origin, [port2]);
  window.opener = null;
}

attachFromEditor();
