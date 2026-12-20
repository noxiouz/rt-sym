import { createJournalView } from "/journal/view.js";
import { createFrameProjection, createPlayback, readPlayback } from "/playback/cursor.js";
import {
  applyDefinitionImport, availableName, branchInsertionContext, bypassUnavailable, canBindEquipment, canFreezeDefinition, coefficientEntries, commitInputEdit, copyBlocks, disabledMembership, documentLibrarySection, draftDisabledMembership, emptyDocument, endpoint, endpointKey, entries,
  effectiveParameters, equipmentBinding, equipmentReading, equipmentSymbol, equipmentSymbols, equipmentTag, equipmentTagValue, group, identifierLabel, supportsEquipmentState,
  indexObservation, inputDriver, observationKey,
  comparisonReading, comparisonRelation, comparisonRelations, comparisonSymbol, isComparison,
  isSampledSignal, isTransferFunction, keyboardPlacementPoint, laneNames, numericText,
  layoutMargin, librarySectionName, matchLibrary, maxLayoutCoordinate, modelWithFeatures, defaultPortEdge, portEdge, portEdges, portNames, portShapes, prepareBranchInsertion, prepareInputEdit, preparePaste,
  prepareDefinitionImport, readDocument, readImportSource, readLibrarySections, rectangleBetween, rectanglesOverlap,
  restoreLayouts, routingWidth, sampledSignalData, saveLayout, shapeLabel, parameterOwner, variableReference,
  commitSubsystemParameters, draftParameterReading, enclosingParameter, removeParameterTargets,
  commitSubsystemPorts, parseTankScale, sameInputDriver, setAppearance, setEquipmentBinding, setEntry,
  setParameterReference, setPortEdge, tankScale, updatePlacedPortSides, wouldRecurse,
} from "./model.js";
import { compactCaption, matchingStarter, materializeStarter, starterSummary } from "./library.js";
import { installEditorTools } from "./tools.js";
import { definitionImportPreview } from "./definition-preview.js";
import { equationEditor } from "./equation.js";
import { transferEditor } from "./transfer.js";
import { sampledSignalEditor } from "./sampled-signal.js";
import { subsystemPortEditor } from "./subsystem-ports.js";
import { captureDraft, DraftHistory, restoreDraft } from "./history.js";
import { arrowPoints, routeNets, wireSegments } from "./wiring.js";
import { arrangeGraph, insertionFits, suggestInsertion } from "./layout.js";
import { boundsCenter, centeredScroll, diagramPoint, fitChange, fitMargin, fitRoutingWidth, fitZoom, focusPadding,
  panScroll, planPlacement, stepZoom } from "./viewport.js";
import { commitSubsystemFork, diagramDiagnosticTargets, findTargets, occurrenceLabel as namePath, prepareSubsystemFork,
  resolveTarget, revalidateView, sharedOccurrences, subsystemForkTarget } from "./navigation.js";
import { advanceSignal, localSignalTrace, signalTrace } from "./signal-path.js";
import { projectVariablesEditor } from "./project-variables.js";
import { subsystemParameterEditor } from "./subsystem-parameter-editor.js";
import { exactControlNumber, gaugeFraction, isControl, movePanelSources, panelCards, panelPlan, prunePanelSources, renamePanelOutputs, sameInstrument } from "../panel/model.js";
import { createPanelReadback, showRecordedPanel } from "../panel/readback.js";
import { createPanelView } from "../panel/view.js";
import { createInstrumentEditor } from "../panel/editor.js";
import { createControlClient } from "../panel/control-client.js";
import { mountRunStrip } from "./run-strip.js";
import { createRunUntil } from "./run-until.js";
import { createSimulationSpeed } from "./simulation-speed.js";
import { createExperimentEditor, preparePumpingStationExperiment, prepareThreeReservoirExperiment, reflectScheduledParameters } from "./experiment.js";
import { createScenarios } from "./scenarios.js";
import { solverSettings } from "./scenario-model.js";
import { createScenarioInspection } from "./scenario-inspection.js";
import { createCheckpointTools, createLeafReadback } from "./checkpoints.js";
import { createMimicEditor } from "../mimic/editor.js";
import { groupedMimic, mimicSource, pruneMimicSources, renamedMimic } from "../mimic/bindings.js";
import { detachedMimicControls, mimicCapabilities, mirrorSwitch, resolveMimicControl } from "../mimic/controls.js";
import { isMimicControl, validateMimic } from "../mimic/model.js";
import { createMimicReadback } from "../mimic/readings.js";
import { formatMimicNumber, showTankLevel, tankInterior } from "../mimic/equipment.js";

const byId = (id) => document.getElementById(id);
const tools = installEditorTools();
const viewport = byId("viewport");
const viewTools = byId("view-tools");
const toolGap = 6;
const diagramExtent = byId("diagram-extent");
const surface = byId("surface");
const modeControls = byId("diagram-mode").querySelectorAll("button");
const namesControl = byId("compact-names");
const identity = byId("diagram-identity");
const wires = byId("wires");
const selectionRectangle = byId("selection-rectangle");
const inspector = byId("inspector");
const inspectorPanel = inspector.closest("aside");
const inspectorToggle = byId("inspector-toggle");
const inspectorSheet = matchMedia("(max-width: 850px)");
let inspectorOpen = null;
let lastInspected = null;
const workspace = inspectorPanel.parentElement;
const workspaceScroll = byId("workspace-scroll");
const monitor = byId("monitor");
const checkDiagramButton = byId("check-diagram");
const diagramCheckPanel = byId("diagram-check");
const diagramCheckStatus = byId("diagram-check-status");
const diagramCheckTargets = byId("diagram-check-targets");
const scopeCount = byId("scope-count");
const vectorWidth = byId("vector-width");
const countFields = new Map([["channels", scopeCount], ["width", vectorWidth]]);
const library = byId("block-library");
const librarySection = byId("library-section");
const librarySearch = byId("library-search");
const sectionDialog = byId("library-section-dialog");
const sectionField = byId("library-section-name");
const importDialog = byId("import-dialog");
const importFile = byId("import-file");
const importChoice = byId("import-choice");
const importPreview = definitionImportPreview();
const importStatus = byId("import-status");
const importConfirm = byId("import-confirm");
const svgNamespace = "http://www.w3.org/2000/svg";
const history = new DraftHistory();
const backStack = [];
const findDialog = byId("find-dialog");
const findQuery = byId("find-query");
const findResults = byId("find-results");
const findSubtree = byId("find-subtree");
const portActions = byId("port-actions");
const portSideControls = byId("port-side-controls");
const portSideChoice = byId("port-side-choice");
const portSideApply = byId("port-side-apply");
const pinAction = byId("pin-signal");
const disconnectInput = byId("disconnect-input");
const insertBlock = byId("insert-block");
const branchDialog = byId("branch-dialog");
const symbolDialog = byId("symbol-dialog");
const branchQuery = byId("branch-query");
const forkDialog = byId("fork-dialog");
const forkName = byId("fork-name");
const forkStatus = byId("fork-status");
const forkConfirm = byId("fork-confirm");
const forkAncestor = byId("fork-ancestor");
const subsystemPortsDialog = byId("subsystem-ports-dialog");
const insertDialog = byId("insert-dialog");
const insertQuery = byId("insert-query");
const equationDialog = byId("equation-dialog");
const transferDialog = byId("transfer-dialog");
const sampledDialog = byId("sampled-dialog");
const projectVariablesDialog = byId("project-variables-dialog");
const subsystemParameterDialog = byId("subsystem-parameter-dialog");
const instrumentDialog = byId("instrument-dialog");
const experimentDialog = byId("experiment-dialog");
const scenariosDialog = byId("scenarios-dialog");
const definitionDialogOpen = () => equationDialog.open || transferDialog.open || sampledDialog.open;
const editorDialogOpen = () => definitionDialogOpen() || sectionDialog.open || importDialog.open || findDialog.open
  || branchDialog.open || insertDialog.open || forkDialog.open || subsystemPortsDialog.open || projectVariablesDialog.open
  || subsystemParameterDialog.open || instrumentDialog.open || experimentDialog.open || scenariosDialog.open || symbolDialog.open;

let draft = emptyDocument();
let panelVisible = false;
let journalVisible = false;
let mimicVisible = false;
const diagramVisible = () => !panelVisible && !journalVisible && !mimicVisible;
let diagramOrigin = { x: 0, y: 0 };
let pendingFit = false;
let fittedView = null;
let instruments = [];
let panelDocument = null;
let panelRevision = -1;
let panelEditable;
let controlledLeaves = new Map();
let panelPopulated = false;
let shapeFor = portShapes(draft.definitions);
let draftRevision = 0;
let diagramCheck = null;
let openRequest = 0;
let layouts = restoreLayouts(draft);
let presentation = "full";
let identityHover = null;
let identityTarget = null;
let scope = [];
let lastCanvasFocus = null;
let selected = new Set();
let clipboard = null;
const canvasPointers = new Set();
let marquee = null;
let suppressBlankClick = false;
let placement = null;
let placementPress = null;
let insertionPressResult = null;
let pendingWire = null;
let run = null;
let observerRunRevision = 0;
const runFamily = new Map();
let retainedObserver = null;
let playbackMessage = 0;
let recorded = null;
let projectionPending = false;
let projectionError = null;
const readRecorded = (session, resource, signal, body) =>
  readPlayback(session.id, session.observer, resource, signal, body);
const playback = createPlayback({
  read: (session, signal, body) => readRecorded(session, "samples/frame", signal, body),
  change(view, previous) {
    renderTransport(view, { visible: !run?.restartPending });
    updateMimicReadback();
    if (!run) return;
    if (view.mode === previous.mode && view.frame === previous.frame && view.generation === previous.generation) {
      const seeking = cursor => Boolean(cursor.pending && !cursor.pending.automatic);
      if (seeking(view) !== seeking(previous)) updateEquipmentStates();
      return;
    }
    refreshEditorFrame();
    if (view.mode !== previous.mode) {
      updateFrozenCards();
      updateComparisonCards();
      renderInspector();
      updateTools();
    }
    updateEquipmentStates();
    updateSelectedReadings();
    monitorSession();
    sendScopeWindows();
    updateRunControls();
  },
  generationChanged(session, generation) {
    if (session !== run) return;
    session.expectedGeneration = generation;
    waitForRunConfirmation(session);
  },
});
const renderTransport = mountRunStrip(playback);
const isPlayback = () => playback.view.mode === "playback";
const frameProjection = createFrameProjection({
  read: (session, body, signal) => readRecorded(session, "samples/frame", signal, body),
  change(row, pending, error) {
    recorded = row;
    projectionPending = pending;
    projectionError = error;
    if (!run || !isPlayback()) return;
    if (panelVisible) showRecordedPanel(operatorView, run, instruments, playback.view.frame, row, pending, error);
    if (diagramVisible()) {
      updateEquipmentStates();
      updateSelectedReadings();
    }
  },
  rejected: (error, session) => playback.rejectGeneration(error, session),
});
const scopeWindows = new Map();
const invalidatedScopeWindows = new WeakSet();
let busy = false;
const mimicEditor = createMimicEditor(byId("mimic-workspace"), () => ({
  visible: mimicVisible, editable: canEdit(), scene: draft.mimic ?? null, document: draft, revision: draftRevision,
}), (scene, label) => savePresentation("mimic", scene, label), {
  inspect: (selection, retry) => mimicReadback.select(selection, retry),
  viewSource(source) {
    if (!mimicVisible || !run || !viewControlsAvailable() || !mimicSource(draft, source)) return;
    const target = source.kind === "state" ? { path: source.path }
      : { path: source.path, side: "outputs", port: source.port, lane: source.lane };
    if (switchWorkspace("diagram")) jumpTo(target);
  },
  seekTransition: index => mimicReadback.seekTransition(index),
  seekStop: () => mimicReadback.seekStop(),
  create: (item, origin) => instrumentEditor.open(undefined, origin, { mimicItemId: item.id, label: item.name }),
  apply: (id, setting, expected) => mimicVisible && !isPlayback() && !run?.restartPending
    && controlClient.apply(id, setting, expected),
  retry: (id, expected) => mimicVisible && !isPlayback() && !run?.restartPending
    && controlClient.retry(id, expected),
});
const mimicReadback = createMimicReadback({
  read: (session, body, signal) => readRecorded(session, "samples/frame", signal, body),
  readHistory: (session, body, signal) => readRecorded(session, "samples/query", signal, body),
  readJournal: (session, query, signal) => readRecorded(session, `journal?${query}`, signal),
  seek: (session, generation, index) => {
    if (mimicVisible && session === run && !run.restartPending) playback.seek({ index }, generation);
  },
  publishTransition: mimicEditor.diagnosticsNotice,
  publish: mimicEditor.readings,
  publishCard: mimicEditor.equipmentReadings,
  publishHistory: mimicEditor.equipmentHistory,
  rejected: (error, session) => playback.rejectGeneration(error, session),
});

function updateMimicReadback() {
  mimicEditor.equipmentContext(mimicVisible ? run : null);
  mimicReadback.update({
    visible: mimicVisible, session: run, document: draft, scene: draft.mimic, revision: draftRevision,
    view: playback.view, snapshot: run?.restartPending ? null : run?.snapshot,
    observations: run?.readings, stale: Boolean(run?.equipmentStale),
  });
}
const checkpointTools = createCheckpointTools({
  context() {
    const locked = busy || Boolean(run?.restartPending) || editorDialogOpen();
    return { session: run, family: runFamily, locked,
      canSave: !locked && !isPlayback() && run?.snapshot.mode === "paused" && !run.equipmentStale };
  },
  read: runRequest, operate: checkpointOperation, activate: activateCheckpointRun, message,
  seek: checkpoint => playback.seek({ index: checkpoint.index }, checkpoint.source_generation),
});
const leafReadback = createLeafReadback(runRequest, () => {
  const session = run?.authoritativeLeaves && !run.restartPending && !isPlayback() ? run : null;
  return { session, busy, fields: inspector.querySelectorAll(".runtime-parameter") };
}, updateRunControls);
const experiment = createExperimentEditor({
  context: () => ({ draft, canEdit: canEdit() }), protectKeys: protectDialogKeys, refresh: updateRunControls,
});
byId("draft-experiment").addEventListener("keydown", protectDialogKeys);
byId("draft-experiment").addEventListener("click", () => {
  if (draftControlsAvailable() && !canvasGestureActive() && !insertion) experiment.open();
});
const inspection = createScenarioInspection(byId("scenario-evidence"), {
  playback, message,
  navigate: target => viewControlsAvailable() && switchWorkspace("diagram") && jumpTo(target),
});
const scenarios = createScenarios({
  context: () => ({ draft, canEdit: canEdit(), revision: draftRevision, sections: starterCatalog.sections }),
  settings: () => ({ ...solverFields(), record_states: byId("record-states").checked, events: true }),
  saveModel, experiment, protectKeys: protectDialogKeys, refresh: updateRunControls,
  replace: ({ model, settings }) => setDocument(model, "diagram.json", settings),
  request: (body, index, inspect, signal) =>
    request(`/v1/scenarios/run?case=${index}${inspect ? "&inspect=true" : ""}`, "POST", body, undefined, signal, 60000),
  inspect: inspectCase,
});
scenariosDialog.addEventListener("close", updateViewControls);
byId("draft-scenarios").addEventListener("keydown", protectDialogKeys);
byId("draft-scenarios").addEventListener("click", () => {
  if (!canvasActionsAvailable() || insertion) return;
  openRequest += 1;
  scenarios.open();
});
const runUntil = createRunUntil({
  start: (settings, acknowledged) => command("start", settings, acknowledged),
  readReceipt: (session, ack, signal) => {
    const query = new URLSearchParams({ run_scope: ack.run_scope });
    return request(`/v1/runs/${session.id}/batches/${ack.batch_id}?${query}`, "GET", undefined, session.controller, signal);
  },
});

let messageRevision = 0;
let messageTimer;
let fileName = "diagram.json";
let portElements = new Map();
let wirePorts = new Map();
let wireViews = new Map();
let hoveredPort = null;
let tracingPort = null;
let tracedViews = new Set();
let tracedPorts = new Set();
let traceLayer = null;
let wireFrame = 0;
let diagramZoom = 1;
let viewPadding = null;
let routeInset = { left: 0, top: 0 };
const routePadding = () => ({ left: routeInset.left * diagramZoom, top: routeInset.top * diagramZoom });
const diagramPadding = () => ({
  left: routeInset.left * diagramZoom + (viewPadding?.left ?? 0),
  top: routeInset.top * diagramZoom + (viewPadding?.top ?? 0),
});
let panReady = false;
let panDrag = null;
let portAction = null;
let pin = null;
let librarySections;
let savedLibrary = [];
let starterCatalog = { sections: ["Basic", documentLibrarySection], starters: [], counts: {} };
let starterCatalogStatus = "Loading starter catalog…";
let sectionEdit = null;
let importSession = null;
let branchEdit = null;
let forkEdit = null;
let dialogTap = null;
let insertion = null;

const equations = equationEditor({
  canEdit,
  draftState: () => ({ model: draft, revision: draftRevision }),
  validate: (model, definition, signal) =>
    request("/v1/equations/validate", "POST", { model: modelWithFeatures(model), definition }, undefined, signal),
  apply: applyDefinition,
  updateControls: updateTools,
});
const transfers = transferEditor({
  canEdit,
  draftState: () => ({ model: draft, revision: draftRevision }),
  validate: (model, definition, signal) =>
    request("/v1/transfer-functions/validate", "POST", { model: modelWithFeatures(model), definition }, undefined, signal),
  apply: applyDefinition,
  updateControls: updateTools,
});
const sampledSignals = sampledSignalEditor({
  canEdit,
  draftState: () => ({ model: draft, revision: draftRevision }),
  apply: applyDefinition,
  updateControls: updateTools,
});
const projectVariables = projectVariablesEditor({
  dialog: projectVariablesDialog,
  context: () => ({ model: draft, snapshot: run?.snapshot, busy: busy || isPlayback() }),
  modifyDraft: modifyProjectVariables,
  editRun: async (name, value, generation) => {
    let reason = "";
    const accepted = await command("project-variable", { name, value, generation }, undefined,
      error => { reason = error.message; });
    if (!accepted) throw new Error(reason || "The project variable edit was not confirmed.");
  },
  pathLabel: namePath,
  updateControls: updateRunControls,
  protectKeys: protectDialogKeys,
});

const definitionEditors = {
  equation: { editor: equations, label: "equation definition" },
  transfer: { editor: transfers, label: "Transfer Function" },
  sampled: { editor: sampledSignals, label: "Sampled Signal" },
};
const subsystemPorts = subsystemPortEditor({
  isCurrent: currentSubsystemPorts,
  apply: applySubsystemPortEdit,
  updateControls: updateTools,
  protectKeys: protectDialogKeys,
  rememberTap: rememberDialogTap,
});
const subsystemParameters = subsystemParameterEditor({
  isCurrent: currentSubsystemPorts,
  apply: applySubsystemParameterEdit,
  updateControls: updateTools,
  protectKeys: protectDialogKeys,
  rememberTap: rememberDialogTap,
});

function definitionEditorKey(definition) {
  if (isSampledSignal(definition)) return "sampled";
  if (isTransferFunction(definition)) return "transfer";
  if (definition.kind === "equation") return "equation";
  return null;
}

byId("new-equation").addEventListener("click", (event) => openDefinition(equations, event.currentTarget));

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, action) {
  const node = element("button", text);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

function message(text, error = false) {
  clearTimeout(messageTimer);
  const status = byId("message");
  status.textContent = text;
  status.toggleAttribute("data-error", error);
  status.parentElement.hidden = !text;
  if (text && !error) messageTimer = setTimeout(() => { status.parentElement.hidden = true; }, 5000);
  return ++messageRevision;
}

byId("dismiss-message").addEventListener("click", () => message(""));

function graphAt(path) {
  return resolveTarget(draft, { kind: "graph", path });
}

function currentGraph() {
  return graphAt(scope);
}

function positions(graph) {
  const active = layouts[presentation];
  if (!active.has(graph)) active.set(graph, new Map());
  return active.get(graph);
}

function removePositions(graph, ids) {
  for (const layout of Object.values(layouts)) {
    const points = layout.get(graph);
    if (points) for (const id of ids) points.delete(id);
  }
}

function setScope(path, view, origin = view?.origin) {
  forgetInsertion();
  cancelBlockDrag();
  cancelMarquee();
  cancelPan();
  const sameGraph = samePath(scope, path);
  if (sameGraph && !view && diagramVisible()) origin ??= viewOrigin();
  if (!sameGraph || view) {
    clearFit();
    viewPadding = view?.padding ?? null;
  }
  if (view) {
    presentation = view.presentation;
    namesControl.checked = view.names;
    applyZoom(view.zoom);
  }
  scope = path;
  selected = new Set(view?.selected);
  lastCanvasFocus = null;
  canvasPointers.clear();
  pendingWire = null;
  wireDrag = null;
  scopePress = null;
  placement = null;
  placementPress = null;
  render();
  if (!diagramVisible()) {
    if (!sameGraph) diagramOrigin = viewOrigin();
  } else if (origin) restoreOrigin(origin);
  else viewport.scrollTo(0, 0);
}

function setDocument({ layout, ...document }, name, settings = null, initialMode = "full") {
  tools.close();
  inspectorOpen = null;
  lastInspected = null;
  experiment.replaced();
  if (settings) restoreScenarioSettings(settings);
  else scenarios.replaced();
  cancelBlockDrag();
  cancelMarquee();
  draftChanged(true, true, { replacing: true });
  history.clear();
  backStack.length = 0;
  findQuery.value = "";
  findResults.replaceChildren();
  if (findDialog.open) findDialog.close();
  if (symbolDialog.open) closeSymbols();
  if (importDialog.open) closeImport();
  if (forkDialog.open) closeForkDialog(false);
  if (subsystemPortsDialog.open) subsystemPorts.close(false);
  if (subsystemParameterDialog.open) subsystemParameters.close(false);
  if (projectVariablesDialog.open) projectVariablesDialog.close();
  librarySearch.value = "";
  librarySection.value = "Basic";
  clipboard = null;
  draft = document;
  pruneMimicSources(draft);
  prunePanelSources(draft);
  if (draft.mimic) draft.mimic = detachedMimicControls(draft);
  mimicEditor.update(true);
  fileName = name;
  clearFit();
  diagramZoom = 1;
  presentation = initialMode;
  viewPadding = null;
  surface.style.transform = "none";
  viewport.scrollTo(0, 0);
  layouts = restoreLayouts(document, layout);
  setScope([]);
  // A preset can switch to Mimic or the Operator panel before the first paint.
  queueMicrotask(fitDiagram);
}

function canEdit() {
  return run === null && !busy;
}

function endRepeatedPlacement() {
  if (!placement?.repeat) return;
  if (placementPress) suppressBlankClick = true;
  placement = null;
  placementPress = null;
  updateTools();
}

function beforeDraftEdit(keepPlacement = false) {
  cancelInsertion();
  if (!keepPlacement) endRepeatedPlacement();
  cancelBlockDrag();
  cancelMarquee();
  cancelPan();
  return captureDraft(draft, layouts);
}

function modifyProjectVariables(name, value, adding) {
  if (!canEdit() || !projectVariablesDialog.open) throw new Error("Return to the draft to change project variables.");
  const variables = draft.project_variables ?? {};
  const exists = Object.hasOwn(variables, name);
  if (adding && exists) throw new Error(`Project variable ${identifierLabel(name)} already exists.`);
  if (!adding && !exists) throw new Error(`Project variable ${identifierLabel(name)} is missing.`);
  if (value === undefined) {
    const used = variableReference(draft, name);
    if (used) {
      const where = used.definition === null ? "the root diagram" : `subsystem ${identifierLabel(used.definition)}`;
      throw new Error(`${identifierLabel(name)} is referenced by ${identifierLabel(used.id)} / ${identifierLabel(used.member)} in ${where}.`);
    }
  } else if (exists && Object.is(variables[name], value)) {
    return;
  }
  const before = beforeDraftEdit();
  if (value === undefined) delete variables[name];
  else setEntry(variables, name, value);
  if (Object.keys(variables).length) draft.project_variables = variables;
  else delete draft.project_variables;
  recordDraftEdit(before, value === undefined ? "delete project variable" : adding ? "add project variable" : "edit project variable",
    { topologyChanged: false });
  updateComparisonCards();
  renderInspector();
}

for (const id of ["draft-project-variables", "run-project-variables"]) {
  const launcher = byId(id);
  launcher.addEventListener("keydown", protectDialogKeys);
  launcher.addEventListener("click", () => {
    if (!busy && !isPlayback() && !editorDialogOpen() && !canvasGestureActive() && !insertion) projectVariables.open(launcher);
  });
}

function diagramEdited({ modelChanged, topologyChanged, appearanceOnly }) {
  // Layout edits can move cards. Parameters and equipment appearance leave
  // their bounds intact. No edit should consume a pending first reveal.
  if (topologyChanged || (!modelChanged && !appearanceOnly)) fittedView = null;
}

function recordDraftEdit(state, label, {
  modelChanged = true, topologyChanged = modelChanged, appearanceOnly = false, path = scope, shift,
} = {}) {
  const change = { state, label, modelChanged, topologyChanged, appearanceOnly, path: [...path], shift };
  diagramEdited(change);
  if ((topologyChanged || modelChanged) && panelCards(draft).length) prunePanelSources(draft);
  if (topologyChanged || modelChanged) pruneMimicSources(draft);
  if (draft.mimic && (topologyChanged || modelChanged)) draft.mimic = detachedMimicControls(draft);
  history.record(change);
  draftChanged(modelChanged, topologyChanged);
  updateHistoryControls();
}

function savePresentation(field, value, label) {
  savePresentationChanges({ [field]: value }, label);
}

function presentationState(fields) {
  return structuredClone(Object.fromEntries(fields.map(field => [field, draft[field]])));
}

function savePresentationChanges(values, label) {
  const presentation = Object.keys(values);
  history.record({ presentation, state: presentationState(presentation), label });
  applyPresentation(values);
}

function applyPresentation(values) {
  for (const [field, value] of Object.entries(values)) {
    if (value == null) delete draft[field];
    else draft[field] = value;
  }
  draftChanged(false, false);
  updateRunControls();
}

function draftControlsAvailable() {
  return canEdit() && !editorDialogOpen() && blockDrag === null && marquee === null && panDrag === null;
}

function updateHistoryControls() {
  const enabled = draftControlsAvailable();
  byId("undo").disabled = !enabled || !history.canUndo;
  byId("redo").disabled = !enabled || !history.canRedo;
}

function survivingScope(path) {
  let graph = draft.root;
  const resolved = [];
  for (const id of path) {
    if (!Object.hasOwn(graph.instances, id)) break;
    const definition = draft.definitions[graph.instances[id].definition];
    if (definition.kind !== "subsystem") break;
    resolved.push(id);
    graph = definition.graph;
  }
  return resolved;
}

function changeHistory(direction) {
  if (!draftControlsAvailable()) return;
  cancelInsertion();
  endRepeatedPlacement();
  mimicEditor.cancel();
  if (!(direction === "undo" ? history.canUndo : history.canRedo)) return;
  const change = history.step(direction, entry => entry.presentation
    ? presentationState(entry.presentation)
    : captureDraft(draft, layouts));
  if (change.presentation) {
    applyPresentation(change.state);
  } else {
    diagramEdited(change);
    const origin = shiftPlacementViews(change.shift, change.path, direction === "undo" ? -1 : 1);
    ({ draft, layouts } = restoreDraft(change.state));
    draftChanged(change.modelChanged, change.topologyChanged);
    setScope(survivingScope(change.path), null, origin);
    mimicEditor.update();
  }
  message(`${direction === "undo" ? "Undid" : "Redid"} ${change.label}.`);
}

for (const direction of ["undo", "redo"]) {
  byId(direction).addEventListener("click", () => changeHistory(direction));
}

const hasDraftContent = () => Object.keys(draft.definitions).length > 0
  || Object.keys(draft.project_variables ?? {}).length > 0 || panelCards(draft).length > 0 || Boolean(draft.mimic);

byId("new-document").addEventListener("click", () => {
  if (!canEdit()) return;
  if (hasDraftContent() && !confirm("Replace the current draft with an empty diagram?")) return;
  setDocument(emptyDocument(), "diagram.json");
  message("New empty diagram.");
});

byId("empty-open").addEventListener("click", () => byId("open-file").click());

byId("open-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file || !canEdit()) return;
  const original = draft;
  const revision = draftRevision;
  const request = ++openRequest;
  const current = () => canEdit() && !editorDialogOpen() && request === openRequest
    && draft === original && draftRevision === revision;
  try {
    const text = await file.text();
    await starterCatalogReady;
    if (!current()) return;
    const document = readDocument(text, starterCatalog.sections);
    if (hasDraftContent() && !confirm("Replace the current draft with this file?")) return;
    setDocument(document, file.name);
    message(`Opened ${file.name}.`);
  } catch (error) {
    if (current()) message(error.message, true);
  }
});

function saveModel() {
  return { ...modelWithFeatures(draft), layout: saveLayout(draft, layouts) };
}

byId("save-document").addEventListener("click", () => {
  if (!canEdit()) return;
  cancelBlockDrag();
  const saved = saveModel();
  const file = new Blob([JSON.stringify(saved, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(file);
  const link = element("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 500);
  message(`Saved ${fileName}.`);
});

function starterDefinition(key, reportError = true) {
  const entry = starterCatalog.starters.find(starter => starter.id === key);
  const field = countFields.get(entry?.count?.option);
  try {
    return materializeStarter(starterCatalog, key, field ? { [entry.count.option]: field.valueAsNumber } : {});
  } catch (error) {
    if (reportError) {
      placement = null;
      updateTools();
      byId("library-status").textContent = error.message;
      tools.open(library);
      field?.focus();
      field?.reportValidity();
    }
    return null;
  }
}

function canPlaceDefinition(key) {
  return Object.hasOwn(draft.definitions, key)
    && !wouldRecurse(draft.definitions, key, currentGraph().definitionId);
}

function armPlacement(kind, key, label, repeat, reveal) {
  if (!canEdit() || canvasPointers.size || blockDrag || marquee || panDrag || wireDrag) return;
  if (kind === "definition" && !canPlaceDefinition(key)) return;
  cancelInsertion();
  pendingWire = null;
  if (kind === "starter" && starterDefinition(key) === null) return;
  dismissInspectorSheet();
  placement = { kind, key, label, repeat };
  tools.close();
  updateTools();
  viewport.focus({ preventScroll: !reveal });
  message("Click blank space or press Enter to place. Escape cancels.");
}

function libraryButton(kind, key, definition, label, detail, summary) {
  const control = button(undefined, (event) => armPlacement(kind, key, label, false, event.detail === 0));
  control.disabled = !canEdit();
  control.dataset.kind = kind;
  control.dataset.key = key;
  const mark = blockIcon(definition);
  if (mark) control.append(mark);
  const text = element("span", label);
  if (summary?.length) {
    control.classList.add("equipment-starter");
    for (const line of summary) text.append(element("small", line));
  }
  if (detail) text.append(element("small", detail));
  control.append(text);
  return control;
}

function sectionOption(name) {
  const option = element("option", name);
  option.value = name;
  return option;
}

function showLibrary(definitionId) {
  librarySections = readLibrarySections(draft.definitions, starterCatalog.sections);
  const selected = librarySection.value;
  librarySection.replaceChildren(...[...librarySections.values()].map(sectionOption));
  librarySection.value = librarySections.get(selected.toLowerCase()) ?? "Basic";
  savedLibrary = entries(draft.definitions)
    .filter(([id]) => !wouldRecurse(draft.definitions, id, definitionId))
    .map(([id, definition]) => ({
      id, definition, label: identifierLabel(id),
      section: librarySectionName(definition.library_section, librarySections) || documentLibrarySection,
    }));
  showLibraryResults();
}

function showLibraryResults() {
  const query = librarySearch.value.trim();
  const matches = matchLibrary(query);
  const selected = librarySection.value;
  const starters = byId("starter-blocks");
  const visibleStarters = starterCatalog.starters.filter(({ id, label, section }) =>
    query ? matches(id, label) : selected === section);
  starters.replaceChildren(...visibleStarters.map(entry =>
    libraryButton("starter", entry.id, entry.definition, entry.label, query ? `${entry.section} · Starter` : "", starterSummary(entry))));
  byId("starter-group").hidden = !visibleStarters.length;

  const definitions = document.createDocumentFragment();
  let armedDefinitionVisible = false;
  for (const { id, definition, label, section } of savedLibrary) {
    if (query ? !matches(id, label) : section !== selected) continue;
    if (placement?.kind === "definition" && placement.key === id) armedDefinitionVisible = true;
    const entry = element("div", undefined, "library-entry");
    entry.append(libraryButton("definition", id, definition, label, query ? `${section} · Definition` : ""));
    const repeat = button("Repeat", (event) => armPlacement("definition", id, label, true, event.detail === 0));
    repeat.disabled = !canEdit();
    repeat.dataset.repeat = id;
    repeat.setAttribute("aria-label", `Place ${label} repeatedly`);
    entry.append(repeat);
    if (definitionEditorKey(definition)) entry.append(editDefinitionButton(id, definition));
    const change = button("Section", () => openSectionEdit(id, change));
    change.disabled = !canEdit();
    change.setAttribute("aria-label", `Library section for ${label}`);
    change.setAttribute("aria-haspopup", "dialog");
    entry.append(change);
    definitions.append(entry);
  }
  const saved = byId("saved-blocks");
  saved.replaceChildren(definitions);
  byId("saved-group").hidden = !saved.childElementCount;
  const matching = new Set(visibleStarters.map(({ id }) => id));
  if (placement && !(placement.kind === "starter" ? matching.has(placement.key) : armedDefinitionVisible)) {
    placement = null;
    placementPress = null;
    message("Placement cancelled.");
  }
  const counts = new Set(visibleStarters.map(starter => starter.count?.option));
  for (const [option, field] of countFields) field.closest("label").hidden = !counts.has(option);
  byId("library-status").textContent = visibleStarters.length || saved.childElementCount
    ? "" : starterCatalogStatus || (query ? "No matching blocks." : `No blocks in ${selected}.`);
}

for (const field of countFields.values()) {
  field.addEventListener("input", () => { byId("library-status").textContent = ""; });
}

function libraryEntry(id) {
  return [...byId("saved-blocks").querySelectorAll('button[data-kind="definition"]')]
    .find((control) => control.dataset.key === id);
}

librarySection.addEventListener("change", () => {
  librarySearch.value = "";
  showLibraryResults();
  byId("library-results").scrollTop = 0;
  updateTools();
});
librarySearch.addEventListener("input", () => {
  showLibraryResults();
  byId("library-results").scrollTop = 0;
  updateTools();
});
librarySearch.addEventListener("keydown", (event) => {
  if (event.isComposing || !["Enter", "ArrowDown"].includes(event.key)) return;
  const first = byId("library-results").querySelector("button[data-kind]");
  if (first) {
    event.preventDefault();
    first.focus();
  }
});

function openSectionEdit(id, origin) {
  if (!canEdit() || editorDialogOpen()) return;
  endRepeatedPlacement();
  sectionEdit = { id, origin };
  byId("library-section-definition").textContent = identifierLabel(id);
  byId("library-section-names").replaceChildren(...[...librarySections.values()].map(sectionOption));
  sectionField.value = draft.definitions[id].library_section ?? "";
  sectionField.placeholder = documentLibrarySection;
  byId("library-section-error").textContent = "";
  sectionDialog.showModal();
  updateTools();
  sectionField.focus();
}

function closeSectionEdit(focus = sectionEdit?.origin) {
  sectionDialog.close();
  sectionEdit = null;
  updateTools();
  focus?.focus();
}

byId("library-section-cancel").addEventListener("click", () => closeSectionEdit());
sectionDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeSectionEdit();
});
const sectionError = "Enter a section on one line using up to 48 characters.";
sectionField.addEventListener("input", () => { byId("library-section-error").textContent = ""; });
sectionField.addEventListener("paste", (event) => {
  const text = event.clipboardData?.getData("text/plain");
  if (text === undefined) return;
  const { value, selectionStart, selectionEnd } = sectionField;
  if (librarySectionName(value.slice(0, selectionStart) + text + value.slice(selectionEnd), librarySections) === null) {
    event.preventDefault();
    byId("library-section-error").textContent = sectionError;
  }
});
byId("library-section-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!canEdit() || !sectionEdit) return;
  const name = librarySectionName(sectionField.value, librarySections);
  if (name === null) {
    byId("library-section-error").textContent = sectionError;
    sectionField.focus();
    return;
  }
  const { id } = sectionEdit;
  const definition = draft.definitions[id];
  if (name === (definition.library_section ?? "")) {
    closeSectionEdit();
    return;
  }
  const before = beforeDraftEdit();
  if (name) definition.library_section = name;
  else delete definition.library_section;
  recordDraftEdit(before, "change library section", { modelChanged: false });
  showLibrary(currentGraph().definitionId);
  closeSectionEdit(libraryEntry(id) ?? librarySearch);
  message(`Moved ${identifierLabel(id)} to ${name || documentLibrarySection}.`);
});

function showImportChoice(confirm = false) {
  const state = importSession;
  const shown = state.signature;
  state.signature = null;
  const id = state.ids[importChoice.selectedIndex - 1];
  if (state.id !== id) importPreview.clear();
  state.id = id;
  importConfirm.disabled = true;
  importStatus.removeAttribute("data-error");
  const ports = byId("import-ports");
  ports.hidden = true;
  if (id === undefined) {
    importStatus.textContent = state.ids.length ? "Choose a definition to preview." : "This file has no definitions.";
    return;
  }
  const definition = state.source.definitions[id];
  if (Array.isArray(definition?.inputs) && Array.isArray(definition?.outputs)) {
    const list = (names) => names.filter(name => typeof name === "string").map(identifierLabel).join(", ") || "None";
    ports.textContent = `Inputs · ${list(definition.inputs)}. Outputs · ${list(definition.outputs)}.`;
    ports.hidden = false;
  }
  try {
    const plan = prepareDefinitionImport(state.source, id, draft.definitions, layouts, starterCatalog.sections,
      draft.project_variables ?? {}, importPreview.rename(), draft.root);
    state.signature = JSON.stringify([id, draftRevision, plan],
      (_, value) => value instanceof Map ? [...value] : value);
    const add = plan.filter(item => item.status === "add").length;
    const conflicts = plan.filter(item => item.status !== "add" && item.status !== "reuse");
    const reuse = plan.length - add - conflicts.length;
    importConfirm.disabled = !add || conflicts.length > 0;
    if (confirm && shown === state.signature && !importConfirm.disabled) return plan;
    importPreview.show(plan, id);
    const summary = conflicts.length ? `Resolve conflicts in ${conflicts.map(item => identifierLabel(item.id)).join(", ")}.`
      : add ? `Add ${add} · Reuse ${reuse} · 0 existing placements will change. Place the new definitions separately.`
        : "All of these definitions are already in this diagram.";
    importStatus.toggleAttribute("data-error", conflicts.length > 0);
    importStatus.textContent = confirm ? `The preview changed. Review it before importing. ${summary}` : summary;
  } catch (error) {
    importPreview.show(null);
    importStatus.setAttribute("data-error", "");
    importStatus.textContent = error.message;
  }
}

function resetImportChoice() {
  importChoice.replaceChildren(element("option", "Choose a definition"));
  importChoice.disabled = true;
  byId("import-ports").hidden = true;
  importStatus.removeAttribute("data-error");
  importConfirm.disabled = true;
  importPreview.clear();
}

function closeImport() {
  importSession = null;
  importDialog.close();
  updateTools();
  byId("import-definition").focus();
}

byId("import-definition").addEventListener("click", () => {
  if (!draftControlsAvailable() || canvasPointers.size || wireDrag) return;
  closePortActions();
  pendingWire = null;
  placement = null;
  cancelInsertion();
  importSession = { document: draft, request: 0, source: null, ids: [], signature: null };
  importFile.value = "";
  importStatus.textContent = "Choose a diagram file to preview its definitions.";
  resetImportChoice();
  importDialog.showModal();
  updateTools();
  importFile.focus();
});
byId("import-cancel").addEventListener("click", closeImport);
importDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeImport();
});
for (const control of [importDialog, byId("import-definition")]) {
  control.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.repeat) event.preventDefault();
  });
}
importFile.addEventListener("change", async () => {
  const file = importFile.files[0];
  const state = importSession;
  if (!file || !state || !canEdit()) return;
  const request = ++state.request;
  const revision = draftRevision;
  const current = () => importSession === state && state.request === request && state.document === draft
    && draftRevision === revision && importDialog.open && canEdit();
  state.signature = null;
  state.ids = [];
  state.source = null;
  resetImportChoice();
  importStatus.textContent = "Reading diagram…";
  try {
    const bytes = await file.arrayBuffer();
    await starterCatalogReady;
    if (!current()) return;
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new Error("Choose a diagram encoded as valid UTF-8.");
    }
    state.source = readImportSource(text);
    state.ids = entries(state.source.definitions).map(([id]) => id);
    for (const id of state.ids) importChoice.append(element("option", identifierLabel(id) || '""'));
    importChoice.disabled = !state.ids.length;
    showImportChoice();
    if (state.ids.length && document.activeElement === importFile) importChoice.focus();
  } catch (error) {
    if (current()) importStatus.textContent = error.message;
  }
});
importChoice.addEventListener("change", () => showImportChoice());
byId("import-alongside").addEventListener("change", () => showImportChoice());
byId("import-preview").addEventListener("input", () => showImportChoice());
byId("import-preview").addEventListener("keydown", (event) => {
  if (!event.isComposing && event.key === "Enter" && event.target.matches("input")) event.preventDefault();
});
byId("import-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const state = importSession;
  if (state?.document !== draft || !canEdit() || !state.signature || importConfirm.disabled) return;
  const current = showImportChoice(true);
  if (!current) return;
  const before = beforeDraftEdit();
  applyDefinitionImport(current, draft.definitions, layouts);
  recordDraftEdit(before, "import definitions", { modelChanged: false, topologyChanged: false });
  showLibrary(currentGraph().definitionId);
  closeImport();
  const imported = current.find(item => item.source_id === state.id);
  message(`Imported ${identifierLabel(imported.id)} into the library.`);
});

function editDefinitionButton(id, definition) {
  const key = definitionEditorKey(definition);
  const { editor } = definitionEditors[key];
  const edit = button("Edit definition", (event) => openDefinition(editor, event.currentTarget, id));
  edit.disabled = !canEdit();
  edit.dataset[`${key}Id`] = id;
  edit.setAttribute("aria-label", `Edit definition ${identifierLabel(id)}`);
  edit.setAttribute("aria-haspopup", "dialog");
  return edit;
}

function openDefinition(editor, origin, id) {
  if (!canEdit() || editorDialogOpen()) return;
  endRepeatedPlacement();
  cancelBlockDrag();
  cancelMarquee();
  editor.open(origin, id);
}

function applyDefinition(id, definition, origin) {
  const previous = Object.hasOwn(draft.definitions, id) ? draft.definitions[id] : null;
  if (previous && sameDefinition(previous, definition)) {
    message(`Definition ${identifierLabel(id)} is unchanged.`);
    return origin;
  }
  const before = beforeDraftEdit();
  if (previous) definition = { ...previous, ...definition };
  setEntry(draft.definitions, id, definition);
  placement = null;
  pendingWire = null;
  wireDrag = null;
  scopePress = null;
  const key = definitionEditorKey(definition);
  const { label } = definitionEditors[key];
  const topologyChanged = Boolean(previous && (previous.kind !== definition.kind
    || previous.operation !== definition.operation
    || ["inputs", "outputs"].some((side) => !samePath(previous[side], definition[side]))));
  if (topologyChanged) updatePlacedPortSides(draft, id, definition);
  recordDraftEdit(before, `${previous ? "edit" : "create"} ${label}`, { topologyChanged });
  render();
  message(`Saved definition ${identifierLabel(id)}.`);
  return libraryEntry(id) ?? librarySearch;
}

function sameDefinition(previous, definition) {
  return previous.kind === definition.kind && previous.operation === definition.operation
    && previous.source === definition.source
    && ["inputs", "outputs"].every((key) => samePath(previous[key], definition[key]))
    && ["parameters", "initial_state"].every((key) => {
      const before = previous[key];
      const after = definition[key];
      return Object.keys(before).length === Object.keys(after).length
        && Object.keys(before).every((name) => Object.hasOwn(after, name) && Object.is(before[name], after[name]));
    });
}

// A shared subsystem has one layout per presentation. Keep all views of
// this layout anchored to the same cards when its saved origin moves.
function shiftPlacementViews(shift, path, direction) {
  if (!shift) return;
  const graph = graphAt(path).graph;
  const translate = ({ x, y }) => ({ x: x + direction * shift.x, y: y + direction * shift.y });
  for (const view of backStack) {
    if (view.presentation === shift.presentation && graphAt(view.path)?.graph === graph) {
      view.origin = translate(view.origin);
    }
  }
  if (presentation !== shift.presentation || currentGraph().graph !== graph) return;
  if (diagramVisible()) return translate(viewOrigin());
  diagramOrigin = translate(diagramOrigin);
}

function placeAt(position) {
  if (!placement || !canEdit()) return false;
  const { kind, key, repeat } = placement;
  if (kind === "definition" && !canPlaceDefinition(key)) {
    placement = null;
    updateTools();
    message(`Cannot place ${identifierLabel(key)} in this diagram.`, true);
    return false;
  }
  const starter = kind === "starter" ? starterDefinition(key) : null;
  if (kind === "starter" && starter === null) return false;
  const { graph } = currentGraph();
  const plan = planPlacement(position, positions(graph));
  if (!plan) {
    message("That point is outside the saved layout bounds. Choose another position.", true);
    return false;
  }
  const before = beforeDraftEdit(true);
  const shift = plan.shift && { ...plan.shift, presentation };
  const origin = shiftPlacementViews(shift, scope, 1) ?? (!viewPadding ? viewOrigin() : null);
  let definitionId = key;
  if (kind === "starter") {
    definitionId = availableName(draft.definitions, key);
    setEntry(draft.definitions, definitionId, structuredClone(starter));
  }
  const id = availableName(graph.instances, key);
  setEntry(graph.instances, id, { definition: definitionId, parameters: {}, initial_state: {} });
  plan.layout.set(id, plan.position);
  if (shift) layouts[presentation].set(graph, plan.layout);
  recordDraftEdit(before, "place block", { shift });
  if (!repeat) placement = null;
  selected = new Set([id]);
  render();
  if (origin) setView(diagramZoom, viewCenter(origin));
  viewport.focus({ preventScroll: true });
  message(`Placed ${id}.`);
  return true;
}

document.addEventListener("keydown", (event) => {
  if (editorDialogOpen() || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  const target = event.target;
  const textControl = target instanceof HTMLElement && (target.isContentEditable ||
    target.matches("textarea, select, input:not([type=checkbox]):not([type=radio])"));
  if (event.key === "Escape") {
    if (mimicVisible) {
      mimicEditor.cancel();
      return;
    }
    if (event.repeat && placement?.repeat) return;
    if (portAction) {
      event.preventDefault();
      closePortActions(true);
      return;
    }
    if (panDrag) {
      event.preventDefault();
      cancelPan();
      return;
    }
    if (blockDrag) {
      cancelBlockDrag();
      return;
    }
    if (marquee) {
      cancelMarquee();
      return;
    }
    if (wireDrag || pendingWire) {
      if (wireDrag) suppressBlankClick = true;
      wireDrag = null;
      pendingWire = null;
      updateTools();
      return;
    }
    if (insertion) {
      cancelInsertion(true);
      return;
    }
    if (placement) {
      if (placementPress) suppressBlankClick = true;
      placement = null;
      placementPress = null;
      updateTools();
      message("Placement cancelled.");
      return;
    }
    if (!inspectorPanel.hidden && (inspectorSheet.matches || inspectorPanel.contains(target))) {
      event.preventDefault();
      toggleInspector(false);
      return;
    }
    if (!textControl && canEdit()) setSelection(new Set());
    return;
  }

  if (textControl) return;
  if (!draftControlsAvailable() || event.altKey || event.ctrlKey === event.metaKey) return;
  const key = event.key.toLowerCase();
  if (!event.shiftKey && target instanceof Element && target.closest(".drawing")) {
    if (key === "a") {
      event.preventDefault();
      selectAll();
      return;
    }
    const copy = key === "c" && selected.size > 0 && document.getSelection()?.isCollapsed !== false;
    const paste = key === "v" && clipboard;
    if ((copy || paste) && canvasActionsAvailable()) {
      event.preventDefault();
      if (copy) copySelection();
      else pasteSelection();
      return;
    }
  }
  if (key === "z" || (key === "y" && event.ctrlKey && !event.shiftKey)) {
    event.preventDefault();
    changeHistory(key === "y" || event.shiftKey ? "redo" : "undo");
  }
});

diagramExtent.addEventListener("click", (event) => {
  if (event.target.closest(".block")) return;
  if (insertionPressResult) {
    const { action, point } = insertionPressResult;
    insertionPressResult = null;
    if (event.isTrusted && event.detail && action === insertion) placeInsertion(point, event);
    return;
  }
  if (suppressBlankClick && event.detail) {
    suppressBlankClick = false;
    return;
  }
  if (!placement && !insertion) {
    pendingWire = null;
    setSelection(new Set());
  }
});

byId("done-placement").addEventListener("click", () => {
  if (!placement) return;
  const repeat = placement.repeat;
  placement = null;
  placementPress = null;
  updateTools();
  viewport.focus({ preventScroll: true });
  message(repeat ? "Finished placing blocks." : "Placement cancelled.");
});

viewport.addEventListener("keydown", (event) => {
  if (event.target === viewport && event.key === "Enter" && (placement || insertion?.candidate) && canEdit()) {
    event.preventDefault();
    if (event.repeat || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey
        || event.metaKey || event.shiftKey || canvasPointers.size || panReady || panDrag) return;
    if (insertion?.candidate) {
      placeInsertion(insertion.suggested);
      return;
    }
    const { graph } = currentGraph();
    const layout = positions(graph);
    const cards = Array.from(byId("blocks").children, (block) => ({
      y: layout.get(block.dataset.instance).y,
      height: block.offsetHeight,
    }));
    const point = keyboardPlacementPoint(viewOrigin(), cards);
    if (!point) {
      message("There is no room below these blocks. Click the diagram to place this block.", true);
      return;
    }
    if (placeAt(point)) keepSelectionVisible(true);
  } else if (event.target === viewport && event.key === " " && !event.altKey && !event.ctrlKey
      && !event.metaKey && (panReady || viewControlsAvailable())) {
    event.preventDefault();
    panReady = true;
    updatePanMode();
  }
});

function setSelection(ids) {
  selected = ids;
  updateTools();
  renderInspector();
  // A new selection can replace a short form with a taller one.
  if (inspectorSheet.matches && !inspectorPanel.hidden) revealInspectorSelection();
}

function singleSelection() {
  return selected.size === 1 ? selected.values().next().value : null;
}

function visibleWorkspace() {
  const rect = workspaceScroll.getBoundingClientRect();
  const screen = window.visualViewport;
  const x = screen?.offsetLeft ?? 0;
  const y = screen?.offsetTop ?? 0;
  return {
    left: Math.max(x, rect.left),
    top: Math.max(y, rect.top),
    right: Math.min(x + (screen?.width ?? innerWidth), rect.left + workspaceScroll.clientWidth),
    bottom: Math.min(y + (screen?.height ?? innerHeight), rect.top + workspaceScroll.clientHeight),
  };
}

function keepSelectionVisible(afterLayout = false) {
  const chosen = singleSelection();
  const card = [...byId("blocks").children].find((block) => block.dataset.instance === chosen);
  if (!card) return;
  const box = card.getBoundingClientRect();
  const view = viewport.getBoundingClientRect();
  const scale = viewportScale();
  const left = view.left + 8 * scale.x;
  const gap = matchMedia("(min-width: 851px)").matches ? 40 : 8;
  const right = view.left + (viewport.clientWidth - gap) * scale.x;
  const narrowInspector = inspectorSheet.matches && !inspectorPanel.hidden;
  if (narrowInspector && box.width > right - left) viewport.scrollLeft += (box.left - left) / scale.x;
  else if (box.right > right) viewport.scrollLeft += (box.right - right) / scale.x;
  else if (box.left < left) viewport.scrollLeft += (box.left - left) / scale.x;
  if (!afterLayout) return;

  const { top: visibleTop, bottom: visibleBottom } = visibleWorkspace();
  const canvasTop = view.top + viewport.clientTop * scale.y;
  let canvasBottom = canvasTop + viewport.clientHeight * scale.y;
  if (narrowInspector) {
    const tools = viewTools.getBoundingClientRect();
    if (card.getBoundingClientRect().right > tools.left - toolGap * scale.x) canvasBottom = Math.min(canvasBottom, tools.top);
  }
  const inset = 8 * scale.y;
  const tall = box.height > canvasBottom - canvasTop - 2 * inset;
  const target = tall ? card.querySelector(".block-head") : card;
  const bounds = tall ? target.getBoundingClientRect() : box;
  let top = Math.max(canvasTop, visibleTop) + inset;
  let bottom = Math.min(canvasBottom, visibleBottom) - inset;
  if (bottom - top < bounds.height) {
    top = canvasTop + inset;
    bottom = canvasBottom - inset;
  }
  if (bounds.top < top || (tall && bounds.bottom > bottom)) {
    viewport.scrollTop += (bounds.top - top) / scale.y;
  } else if (bounds.bottom > bottom) {
    viewport.scrollTop += (bounds.bottom - bottom) / scale.y;
  }
  const adjusted = target.getBoundingClientRect();
  if (adjusted.top < visibleTop || adjusted.bottom > visibleBottom) {
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

function revealInspectorSelection() {
  if (!diagramVisible() || canvasGestureActive() || pendingFit || fittedView) return;
  if (viewport.clientWidth && viewport.clientHeight) keepSelectionVisible(inspectorSheet.matches);
}

function syncInspector() {
  const id = singleSelection();
  const single = id !== null;
  inspectorToggle.disabled = !single || Boolean(canvasGestureActive());
  byId("close-inspector").disabled = inspectorToggle.disabled;
  if (canvasGestureActive()) return;
  if (!single) inspectorOpen = null;
  const shown = single && (inspectorOpen ?? !inspectorSheet.matches);
  const changed = inspectorPanel.hidden === shown;
  if (changed) {
    inspectorPanel.hidden = !shown;
    inspectorToggle.setAttribute("aria-expanded", String(shown));
    workspace.classList.toggle("inspecting", shown);
  }
  if (!shown) return;
  // A selection made while hidden can only reset the scroll box on open.
  if (lastInspected?.id !== id || !samePath(lastInspected.scope, scope)) {
    lastInspected = { id, scope };
    if (inspectorSheet.matches) inspector.scrollTop = 0;
  }
  if (changed) revealInspectorSelection();
}

function toggleInspector(open) {
  if (inspectorToggle.disabled) return;
  inspectorOpen = open;
  syncInspector();
  (open ? byId("close-inspector") : inspectorToggle).focus({ preventScroll: true });
}

function dismissInspectorSheet() {
  if (!inspectorSheet.matches || inspectorPanel.hidden) return;
  inspectorOpen = false;
  syncInspector();
}

inspectorToggle.addEventListener("click", () => toggleInspector(inspectorPanel.hidden));
byId("close-inspector").addEventListener("click", () => toggleInspector(false));
inspectorSheet.addEventListener("change", () => {
  if (symbolDialog.open || inspectorPanel.contains(document.activeElement)) inspectorOpen = true;
  syncInspector();
});

// Reflow can move both the active tile and its Inspector trigger out of view.
function revealField(scroller, field) {
  if (!scroller.contains(field) || field === scroller || !scroller.clientHeight) return;
  const pane = scroller.getBoundingClientRect();
  const style = getComputedStyle(scroller);
  const top = pane.top + parseFloat(style.scrollPaddingTop);
  const bottom = pane.bottom - parseFloat(style.scrollPaddingBottom);
  const box = field.getBoundingClientRect();
  if (box.top < top) scroller.scrollTop += box.top - top;
  else if (box.bottom > bottom) scroller.scrollTop += box.bottom - bottom;
}

new ResizeObserver(() => {
  if (symbolDialog.open && inspectorSheet.matches) revealInspectorSelection();
  revealField(inspector, symbolDialog.open ? byId("equipment-symbol") : document.activeElement);
}).observe(inspector);
const symbolList = symbolDialog.querySelector(".symbol-list");
new ResizeObserver(() => revealField(symbolList, document.activeElement)).observe(symbolList);

function toggleBlock(id) {
  if (!draftControlsAvailable()) {
    updateTools();
    return;
  }
  const ids = new Set(selected);
  if (ids.has(id)) ids.delete(id);
  else ids.add(id);
  setSelection(ids);
}

function selectAll() {
  if (draftControlsAvailable()) setSelection(new Set(Object.keys(currentGraph().graph.instances)));
}

byId("select-all").addEventListener("click", selectAll);

function canvasGestureActive() {
  return (placement && !placement.repeat) || pendingWire || wireDrag || blockDrag || marquee || panDrag || canvasPointers.size;
}

function canvasActionsAvailable() {
  return draftControlsAvailable() && !canvasGestureActive();
}

function updateCanvasControls() {
  const enabled = canvasActionsAvailable();
  for (const control of inspector.querySelectorAll("#disable-block, #disabled-mode, #equipment-symbol")) {
    control.disabled = !enabled || Boolean(insertion);
  }
  updateViewControls();
  byId("auto-layout").disabled = !enabled || !byId("blocks").childElementCount;
  syncInspector();
  if (fittedView?.deferred && !canvasGestureActive()) fitDiagram();
  byId("copy-blocks").disabled = !enabled || !selected.size;
  byId("paste-blocks").disabled = !enabled || !clipboard;
  for (const id of ["make-independent", "edit-ports"]) {
    const control = byId(id);
    if (control) control.disabled = !enabled || Boolean(insertion);
  }
}

function viewControlsAvailable() {
  return !editorDialogOpen() && !canvasGestureActive();
}

function updateViewControls() {
  const enabled = viewControlsAvailable();
  const level = `${Math.round(diagramZoom * 100)}%`;
  const readout = byId("zoom-level");
  if (readout.textContent !== level) readout.textContent = level;
  byId("zoom-out").disabled = !enabled || stepZoom(diagramZoom, -1) === diagramZoom;
  byId("zoom-in").disabled = !enabled || stepZoom(diagramZoom, 1) === diagramZoom;
  byId("zoom-reset").disabled = !enabled;
  byId("fit-diagram").disabled = !enabled;
  byId("focus-selection").disabled = !enabled || !selected.size;
  byId("find-diagram").disabled = !enabled;
  for (const crumb of byId("diagram-path").querySelectorAll("button")) crumb.disabled = !enabled;
  byId("diagram-back").disabled = !enabled || !backStack.length;
  for (const control of modeControls) {
    control.setAttribute("aria-pressed", String(control.dataset.mode === presentation));
    control.disabled = !enabled;
  }
  namesControl.disabled = !enabled;
  byId("compact-names-label").hidden = presentation !== "compact";
  surface.classList.toggle("symbols-only", presentation === "compact" && (!namesControl.checked || diagramZoom < .75));
  showIdentity();
}

function viewCenter({ x, y } = viewOrigin()) {
  return {
    x: x + viewport.clientWidth / (2 * diagramZoom),
    y: y + viewport.clientHeight / (2 * diagramZoom),
  };
}

function viewOrigin() {
  const { left, top } = diagramPadding();
  return {
    x: (viewport.scrollLeft - left) / diagramZoom,
    y: (viewport.scrollTop - top) / diagramZoom,
  };
}

function applyZoom(scale) {
  diagramZoom = scale;
  surface.style.transform = scale === 1 ? "none" : `scale(${scale})`;
}

function clearFit() {
  pendingFit = false;
  fittedView = null;
}

function rememberFit(deferred = false) {
  fittedView = {
    width: viewport.clientWidth, height: viewport.clientHeight,
    left: viewport.scrollLeft, top: viewport.scrollTop, deferred,
  };
}

function restoreOrigin(origin) {
  if (refitIfNeeded()) return;
  const fitted = Boolean(fittedView);
  setView(diagramZoom, viewCenter(origin), viewPadding);
  if (fitted) rememberFit();
}

function setView(scale, center = viewCenter(), previousPadding) {
  clearFit();
  applyZoom(scale);
  const { width, height } = sizeSurface();
  const offset = center ? centeredScroll(center, scale, viewport.clientWidth, viewport.clientHeight) : { left: 0, top: 0 };
  alignView(offset, width, height, previousPadding);
  scheduleWires();
  updateViewControls();
}

function alignView(offset, width, height, previousPadding) {
  const routing = routePadding();
  offset.left += routing.left;
  offset.top += routing.top;
  viewPadding = focusPadding(offset, viewport.clientWidth, viewport.clientHeight, width, height, previousPadding);
  sizeExtent(width, height);
  viewport.scrollTo(offset.left + viewPadding.left, offset.top + viewPadding.top);
}

function cardBounds(ids) {
  const layout = positions(currentGraph().graph);
  const scale = surfaceScale();
  const cards = [];
  let bounds = null;
  for (const card of byId("blocks").children) {
    const id = card.dataset.instance;
    if (ids && !ids.has(id)) continue;
    const { x, y } = layout.get(id);
    const rect = card.getBoundingClientRect();
    const right = x + rect.width / scale.x;
    const bottom = y + rect.height / scale.y;
    const box = { left: x, top: y, right, bottom };
    cards.push(box);
    bounds = bounds ? {
      left: Math.min(bounds.left, x), top: Math.min(bounds.top, y),
      right: Math.max(bounds.right, right), bottom: Math.max(bounds.bottom, bottom),
    } : box;
  }
  return bounds && { ...bounds, cards };
}

function canvasTarget(control) {
  if (control === viewport) return { kind: "viewport" };
  const id = control?.closest(".block")?.dataset.instance;
  if (id === undefined) return null;
  const path = [...scope, id];
  if (control.classList.contains("port")) {
    return { path, side: control.classList.contains("out") ? "outputs" : "inputs", port: control.dataset.port };
  }
  return control.matches("input[type=checkbox]") ? { kind: "checkbox", path } : { path };
}

viewport.addEventListener("focusin", (event) => {
  lastCanvasFocus = canvasTarget(event.target);
});

function focusControl(target) {
  if (!target || target.kind === "viewport") return viewport;
  const resolved = resolveTarget(draft, target);
  if (!resolved || !samePath(scope, resolved.scope)) return viewport;
  const { id } = resolved;
  const card = [...byId("blocks").children].find((block) => block.dataset.instance === id);
  if (!card) return viewport;
  if (target.side) {
    const direction = target.side === "inputs" ? "in" : "out";
    const port = portElements.get(`${direction}:${endpointKey(endpoint(id, target.port))}`);
    if (port && !port.disabled) return port;
  } else if (target.kind === "checkbox") {
    const checkbox = card.querySelector(".block-head input");
    if (checkbox && !checkbox.disabled) return checkbox;
  }
  return card.querySelector(".block-name");
}

function captureView() {
  return {
    path: [...scope], selected: [...selected], focus: lastCanvasFocus,
    presentation, names: namesControl.checked, zoom: diagramZoom, origin: viewOrigin(), padding: viewPadding,
  };
}

function pruneNavigation() {
  for (let i = backStack.length - 1; i >= 0; i -= 1) {
    const valid = revalidateView(draft, backStack[i]);
    if (valid) backStack[i] = valid;
    else backStack.splice(i, 1);
  }
  if (lastCanvasFocus?.path && !resolveTarget(draft, lastCanvasFocus)) lastCanvasFocus = null;
}

function sameTarget(a, b) {
  return a?.path && b?.path && a.kind === b.kind && a.side === b.side && a.port === b.port
    && samePath(a.path, b.path);
}

function navigationStatus(target) {
  const label = target.path.length ? identifierLabel(target.path.at(-1)) : "Root diagram";
  const lane = target.lane ? ` · lane ${target.lane}` : "";
  message(target.side ? `${label} · ${target.side.slice(0, -1)} ${identifierLabel(target.port)}${lane}` : label);
}

function portRevealTarget(control) {
  if (!control.matches("button.port")) return control;
  const { width, height } = control.getBoundingClientRect();
  return width > viewport.clientWidth - 32 || height > viewport.clientHeight - 32
    ? control.firstElementChild : control;
}

function revealInWorkspace(control) {
  const box = portRevealTarget(control).getBoundingClientRect();
  const canvas = viewport.getBoundingClientRect();
  // Keep Back's restored canvas offsets even if the original control had been scrolled out of view.
  if (box.left < canvas.left - 1 || box.right > canvas.right + 1
      || box.top < canvas.top - 1 || box.bottom > canvas.bottom + 1) return;
  const visible = visibleWorkspace();
  const frame = workspace.getBoundingClientRect();
  // Reveal the whole diagram when possible, otherwise keep the target in view.
  const horizontal = frame.width <= visible.right - visible.left ? frame : box;
  const vertical = frame.height <= visible.bottom - visible.top ? frame : box;
  workspaceScroll.scrollBy(
    Math.min(0, horizontal.left - visible.left) || Math.max(0, horizontal.right - visible.right),
    Math.min(0, vertical.top - visible.top) || Math.max(0, vertical.bottom - visible.bottom),
  );
}

function jumpTo(target, journalEntry = null) {
  if (!viewControlsAvailable()) return false;
  const resolved = resolveTarget(draft, target);
  if (!resolved) return false;
  clearFit();
  tools.close();
  cancelInsertion();
  endRepeatedPlacement();
  dismissInspectorSheet();
  const graphJump = target.kind === "graph";
  const path = graphJump ? target.path : resolved.scope;
  const sameGraph = samePath(path, scope);
  if (sameGraph && journalEntry === null) {
    if (graphJump) return true;
    if (singleSelection() === resolved.id && sameTarget(target, lastCanvasFocus)) {
      const control = focusControl(target);
      const box = control.getBoundingClientRect();
      const view = viewport.getBoundingClientRect();
      if (box.left >= view.left && box.right <= view.right && box.top >= view.top && box.bottom <= view.bottom) {
        control.focus({ preventScroll: true });
        navigationStatus(target);
        revealInWorkspace(control);
        return true;
      }
    }
  }
  const previous = captureView();
  if (journalEntry) previous.journalEntry = journalEntry;
  backStack.push(previous);
  if (backStack.length > 40) backStack.shift();
  if (graphJump) {
    setScope(path);
    viewport.focus({ preventScroll: true });
    navigationStatus(target);
    revealInWorkspace(viewport);
    return true;
  }
  if (sameGraph) setSelection(new Set([resolved.id]));
  else setScope(path, { ...previous, selected: [resolved.id], origin: null, padding: null });
  const control = focusControl(target);
  const bounds = cardBounds(selected);
  const area = surface.getBoundingClientRect();
  const scale = surfaceScale(area);
  const box = portRevealTarget(control).getBoundingClientRect();
  const center = target.side || (bounds.bottom - bounds.top) * diagramZoom > viewport.clientHeight
    ? diagramPoint({ x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 }, area, scale)
    : boundsCenter(bounds);
  setView(diagramZoom, center);
  control.focus({ preventScroll: true });
  navigationStatus(target);
  revealInWorkspace(control);
  return true;
}

byId("diagram-back").addEventListener("click", () => {
  if (!viewControlsAvailable()) return;
  const current = JSON.stringify(captureView());
  while (backStack.length) {
    const view = revalidateView(draft, backStack.pop());
    if (!view || JSON.stringify(view) === current) continue;
    dismissInspectorSheet();
    setScope(view.path, view);
    const entry = view.journalEntry;
    if (entry && run && entry.session === run.id && entry.generation === run.snapshot.generation) {
      switchWorkspace("journal");
      journalView.focus(entry.sequence);
      break;
    }
    const control = focusControl(view.focus);
    control.focus({ preventScroll: true });
    const chosen = singleSelection();
    navigationStatus(view.focus?.path ? view.focus : { path: chosen === null ? scope : [...scope, chosen] });
    revealInWorkspace(control);
    break;
  }
  updateViewControls();
});

function renderPath() {
  const up = byId("up");
  const nameAt = (depth) => depth ? identifierLabel(scope[depth - 1]) : "Root diagram";
  const location = element("span", nameAt(scope.length));
  location.setAttribute("aria-current", "location");
  byId("ancestor-path").replaceChildren(location, ...scope.map((_, depth) =>
    button(nameAt(depth), () => jumpTo({ kind: "graph", path: scope.slice(0, depth) }))));
  byId("path-toggle").hidden = scope.length === 0;
  up.hidden = scope.length === 0;
  if (scope.length) up.title = `Up to ${nameAt(scope.length - 1)}`;
  byId("graph-title").title = nameAt(scope.length);
  byId("graph-title").textContent = nameAt(scope.length);
}

byId("up").addEventListener("click", () => {
  if (scope.length) jumpTo({ kind: "graph", path: scope.slice(0, -1) });
});

function showFindResults() {
  const { found, truncated } = findTargets(draft, findQuery.value, findSubtree.checked ? scope : []);
  byId("find-status").textContent = !findQuery.value.trim() ? "Enter a name to search." : truncated
    ? `${found.length} shown. Narrow the search to see more specific matches.`
    : `${found.length} ${found.length === 1 ? "match" : "matches"}.`;
  findResults.replaceChildren(...found.map(({ target, label, tag }) => {
    const row = element("li");
    const control = button(label, () => {
      if (!findDialog.open || !control.isConnected) return;
      findDialog.close();
      if (!jumpTo(target)) message("That instance or port is no longer available.", true);
    });
    if (target.side) control.append(element("small", `${target.side.slice(0, -1)} ${identifierLabel(target.port)}`));
    else if (tag) control.append(element("small", `Tag ${tag}`));
    row.append(control);
    return row;
  }));
  findResults.scrollTop = 0;
}

byId("find-diagram").addEventListener("click", () => {
  if (!viewControlsAvailable()) return;
  findSubtree.checked = false;
  byId("find-subtree-label").hidden = !scope.length;
  showFindResults();
  findDialog.showModal();
  findQuery.select();
});
byId("close-find").addEventListener("click", () => findDialog.close());
findDialog.addEventListener("close", updateViewControls);
findQuery.addEventListener("input", showFindResults);
findSubtree.addEventListener("change", showFindResults);
findDialog.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    findDialog.close();
    return;
  }
  const results = [...findResults.querySelectorAll("button")];
  const index = results.indexOf(event.target);
  if (event.target === findQuery && event.key === "Enter") {
    event.preventDefault();
    results[0]?.click();
  } else if (event.key === "ArrowDown" && (event.target === findQuery || index >= 0)) {
    event.preventDefault();
    results[index + 1]?.focus();
  } else if (event.key === "ArrowUp" && index >= 0) {
    event.preventDefault();
    (results[index - 1] ?? findQuery).focus();
  }
});

for (const [id, direction] of [["zoom-out", -1], ["zoom-in", 1], ["zoom-reset", 0]]) {
  byId(id).addEventListener("click", () => {
    if (viewControlsAvailable()) setView(direction ? stepZoom(diagramZoom, direction) : 1);
  });
}

function diagramOverlays() {
  const view = viewport.getBoundingClientRect();
  const scale = viewportScale();
  return [viewTools, byId("pin-toggle"), byId("check-toggle")].filter(control => !control.hidden).map(control => {
    const box = control.getBoundingClientRect();
    return {
      left: (box.left - view.left) / scale.x - toolGap, top: (box.top - view.top) / scale.y - toolGap,
      right: (box.right - view.left) / scale.x + toolGap, bottom: (box.bottom - view.top) / scale.y + toolGap,
    };
  });
}

function refitIfNeeded() {
  if (!diagramVisible() || (!pendingFit && fitChange(fittedView, viewport) !== "resize")) return false;
  if (canvasGestureActive()) {
    // Remember any clamp now, even if the viewport returns to its old size
    // before release. Subsequent manual scrolling still takes precedence.
    rememberFit(true);
    return false;
  }
  fitDiagram();
  return true;
}

function fitDiagram() {
  pendingFit = !diagramVisible() || !viewport.clientWidth || !viewport.clientHeight;
  if (pendingFit) return;
  const bounds = cardBounds();
  if (!bounds) {
    setView(1, null);
    return;
  }
  const center = boundsCenter(bounds);
  // Applying zoom and focus padding can add or remove native scrollbars.
  const { clientWidth, clientHeight } = viewport;
  setView(fitZoom(bounds, clientWidth, clientHeight, fitMargin, diagramOverlays()), center);
  if (viewport.clientWidth !== clientWidth || viewport.clientHeight !== clientHeight) {
    setView(fitZoom(bounds, viewport.clientWidth, viewport.clientHeight, fitMargin, diagramOverlays()), center);
  }
  rememberFit();
}

byId("fit-diagram").addEventListener("click", () => {
  if (viewControlsAvailable()) fitDiagram();
});

byId("focus-selection").addEventListener("click", () => {
  if (!viewControlsAvailable() || !selected.size) return;
  dismissInspectorSheet();
  const bounds = cardBounds(selected);
  if (bounds) setView(diagramZoom, boundsCenter(bounds));
});

for (const control of modeControls) {
  control.addEventListener("click", () => {
    const next = control.dataset.mode;
    if (!viewControlsAvailable() || presentation === next) return;
    // A manual scroll may have moved the old layout before its event fires.
    const refit = pendingFit || (fittedView && fitChange(fittedView, viewport) !== "scroll");
    cancelInsertion();
    clearFit();
    presentation = next;
    viewPadding = null;
    render();
    if (refit) {
      fitDiagram();
      return;
    }
    viewport.scrollTo(0, 0);
    if (selected.size) {
      const bounds = cardBounds(selected);
      if (bounds) setView(diagramZoom, boundsCenter(bounds));
    }
  });
}

namesControl.addEventListener("change", updateViewControls);

const identityControl = (target) => target instanceof Element
  ? target.closest("button.block-name, button.port")
    ?? target.closest(".block-type [data-equipment-symbol]")?.closest(".block")?.querySelector(".block-name")
  : null;
const focusedIdentity = (target) => {
  const control = identityControl(target);
  return control?.matches(":focus-visible") ? control : null;
};

function showIdentity(control = identityTarget) {
  identityTarget = control;
  if (!control || !surface.contains(control)
      || (presentation !== "compact" && !control.closest(".block")?.matches("[data-equipment-tag], [data-equipment-status], [data-frozen], [data-disabled]"))) {
    identity.hidden = true;
    return;
  }
  const rect = control.getBoundingClientRect();
  const canvas = viewport.getBoundingClientRect();
  const visible = visibleWorkspace();
  if (rect.right < Math.max(visible.left, canvas.left) || rect.left > Math.min(visible.right, canvas.right)
      || rect.bottom < Math.max(visible.top, canvas.top) || rect.top > Math.min(visible.bottom, canvas.bottom)) {
    identity.hidden = true;
    return;
  }
  const label = control.getAttribute("aria-label");
  if (identity.textContent !== label) identity.textContent = label;
  identity.hidden = false;
  const { offsetWidth, offsetHeight } = identity;
  identity.style.left = `${Math.max(visible.left + 8, Math.min(visible.right - offsetWidth - 8, (rect.left + rect.right - offsetWidth) / 2))}px`;
  identity.style.top = `${rect.bottom + offsetHeight + 14 < visible.bottom
    ? rect.bottom + 6 : Math.max(visible.top + 8, rect.top - offsetHeight - 6)}px`;
}

surface.addEventListener("pointerover", (event) => {
  if (event.pointerType === "touch") return;
  identityHover = identityControl(event.target);
  showIdentity(identityHover || focusedIdentity(document.activeElement));
});
surface.addEventListener("pointerout", (event) => {
  if (!identityHover || identityHover.contains(event.relatedTarget)) return;
  identityHover = null;
  showIdentity(focusedIdentity(document.activeElement));
});
surface.addEventListener("focusin", (event) => showIdentity(focusedIdentity(event.target) || identityHover));
surface.addEventListener("focusout", (event) => showIdentity(focusedIdentity(event.relatedTarget) || identityHover));
document.addEventListener("scroll", () => {
  if (identityTarget) showIdentity();
}, { capture: true, passive: true });
window.addEventListener("resize", () => {
  if (identityTarget) showIdentity();
});

byId("auto-layout").addEventListener("click", () => {
  if (!canvasActionsAvailable()) return;
  const { graph } = currentGraph();
  const blocks = [...byId("blocks").children];
  if (!blocks.length) return;
  const current = positions(graph);
  try {
    const next = arrangeGraph(graph, layoutGeometry(blocks));
    if ([...next].every(([id, { x, y }]) => current.get(id)?.x === x && current.get(id).y === y)) {
      message("The diagram is already arranged.");
      return;
    }
    const before = beforeDraftEdit();
    layouts[presentation].set(graph, next);
    positionCards(blocks, next);
    sizeSurface();
    drawWires();
    recordDraftEdit(before, "auto layout", { modelChanged: false });
    keepSelectionVisible(true);
    message("Arranged the diagram.");
  } catch (error) {
    message(error.message, true);
  }
});

function copySelection() {
  if (!canvasActionsAvailable() || !selected.size) return;
  endRepeatedPlacement();
  const { graph, definition } = currentGraph();
  try {
    clipboard = copyBlocks(draft.definitions, graph, positions(graph), selected, definition);
  } catch (error) {
    message(error.message, true);
    return;
  }
  updateCanvasControls();
  const description = selected.size === 1 ? identifierLabel(singleSelection()) : `${selected.size} blocks`;
  message(`Copied ${description}.`);
}

function pasteSelection() {
  if (!canvasActionsAvailable() || !clipboard) return;
  const { graph, definitionId } = currentGraph();
  const layout = positions(graph);
  const cards = byId("blocks").children;
  const occupied = cards.length ? { right: 0, bottom: 0 } : null;
  for (const card of cards) {
    const { x, y } = layout.get(card.dataset.instance);
    occupied.right = Math.max(occupied.right, x + card.offsetWidth);
    occupied.bottom = Math.max(occupied.bottom, y + card.offsetHeight);
  }
  let insertion;
  try {
    const origin = viewOrigin();
    insertion = preparePaste(draft.definitions, graph, definitionId, clipboard,
      { x: Math.max(0, origin.x), y: Math.max(0, origin.y) }, occupied, draft.project_variables ?? {});
  } catch (error) {
    message(error.message, true);
    return;
  }
  const before = beforeDraftEdit();
  selected = new Set();
  let leftmost = insertion.blocks[0].position;
  let top = leftmost.y;
  for (const { id, instance, position } of insertion.blocks) {
    setEntry(graph.instances, id, instance);
    layout.set(id, position);
    selected.add(id);
    if (position.x < leftmost.x || (position.x === leftmost.x && position.y < leftmost.y)) leftmost = position;
    top = Math.min(top, position.y);
  }
  graph.connections = graph.connections.concat(insertion.connections);
  recordDraftEdit(before, selected.size === 1 ? "paste block" : "paste blocks");
  render();
  viewport.focus({ preventScroll: true });
  const left = Math.max(0, leftmost.x - layoutMargin.x);
  top = Math.max(0, top - layoutMargin.y);
  const visibleHeader = Array.from(byId("blocks").children).some((card) => {
    const id = card.dataset.instance;
    if (!selected.has(id)) return false;
    const { x, y } = layout.get(id);
    const header = card.querySelector(".block-head");
    return x + card.offsetWidth <= left + viewport.clientWidth / diagramZoom
      && y + header.offsetHeight <= top + viewport.clientHeight / diagramZoom;
  });
  if (!visibleHeader) {
    top = leftmost.y - layoutMargin.y;
  }
  const padding = diagramPadding();
  viewport.scrollTo(left * diagramZoom + padding.left, top * diagramZoom + padding.top);
  const description = selected.size === 1 ? identifierLabel(singleSelection()) : `${selected.size} blocks`;
  message(`Pasted ${description}.`);
}

byId("copy-blocks").addEventListener("click", copySelection);
byId("paste-blocks").addEventListener("click", pasteSelection);

byId("group").addEventListener("click", () => {
  if (!draftControlsAvailable() || !selected.size) return;
  const name = prompt("Name the new subsystem");
  if (name === null) return;
  const id = name.trim();
  const { graph, definition } = currentGraph();
  let mimic;
  try {
    mimic = groupedMimic(draft, graph, selected, availableName(graph.instances, id));
  } catch (error) {
    message(error.message, true);
    return;
  }
  const before = beforeDraftEdit();
  const layout = positions(graph);
  const points = [...selected].map((id) => layout.get(id));
  const origin = {
    x: Math.min(...points.map(({ x }) => x)),
    y: Math.min(...points.map(({ y }) => y)),
  };
  const extent = {
    x: Math.max(...points.map(({ x }) => x)) - origin.x,
    y: Math.max(...points.map(({ y }) => y)) - origin.y,
  };
  const margin = {
    x: Math.min(layoutMargin.x, Math.max(0, maxLayoutCoordinate - extent.x)),
    y: Math.min(layoutMargin.y, Math.max(0, maxLayoutCoordinate - extent.y)),
  };
  const inner = new Map([...selected].map((name) => {
    const { x, y } = layout.get(name);
    return [name, { x: x - origin.x + margin.x, y: y - origin.y + margin.y }];
  }));
  try {
    const wrapper = group(draft, graph, definition, selected, id);
    movePanelSources(draft, graph, selected, wrapper);
    if (mimic) draft.mimic = mimic;
    layouts[presentation].set(draft.definitions[id].graph, inner);
    removePositions(graph, selected);
    layout.set(wrapper, origin);
    pendingWire = null;
    selected = new Set([wrapper]);
    recordDraftEdit(before, "group blocks");
    placement = null;
    render();
    message(`Grouped blocks into ${wrapper}.`);
  } catch (error) {
    message(error.message, true);
  }
});

byId("delete-block").addEventListener("click", () => {
  if (!draftControlsAvailable() || !selected.size) return;
  const { graph, definition } = currentGraph();
  if (definition) {
    const bound = [...Object.values(definition.bindings.inputs).flat(), ...Object.values(definition.bindings.outputs)]
      .find(({ instance }) => selected.has(instance));
    if (bound) {
      message(`Block ${identifierLabel(bound.instance)} participates in an exposed subsystem binding.`, true);
      return;
    }
  }
  const before = beforeDraftEdit();
  removeParameterTargets(definition, selected);
  graph.connections = graph.connections.filter(({ source, destination }) =>
    !selected.has(source.instance) && !selected.has(destination.instance));
  const count = selected.size;
  for (const id of selected) delete graph.instances[id];
  removePositions(graph, selected);
  recordDraftEdit(before, count === 1 ? "delete block" : "delete blocks");
  selected = new Set();
  pendingWire = null;
  placement = null;
  render();
  message(`Deleted ${count} ${count === 1 ? "block" : "blocks"} and their connections.`);
});

const localPortLabel = ({ instance, port }) => `${identifierLabel(instance)} / ${identifierLabel(port)}`;
const targetEndpoint = ({ path, port }) => endpoint(path.at(-1), port);
const repeatsActivation = (event) => event.repeat && (event.key === "Enter" || event.key === " ");
const pointerActivation = (event) => (event?.pointerType || event?.detail) ? {
  x: event.clientX, y: event.clientY,
} : null;
const sameActivation = (previous, event) => previous && event?.detail > 1
  && Math.hypot(event.clientX - previous.x, event.clientY - previous.y) < 5;

function rememberDialogTap(event) {
  dialogTap = pointerActivation(event);
}

function openSubsystemEditor(editor, path, event) {
  if (!canvasActionsAvailable() || insertion || singleSelection() !== path.at(-1)
      || !samePath(path.slice(0, -1), scope)) return;
  const target = resolveTarget(draft, { path });
  if (target?.definition.kind !== "subsystem") return;
  endRepeatedPlacement();
  cancelPan();
  closePortActions();
  rememberDialogTap(event);
  editor.open({
    document: draft, revision: draftRevision, path, graph: target.graph,
    definition: target.definition, instance: target.instance, id: target.instance.definition, origin: event.currentTarget,
  });
}

function currentSubsystemPorts(context) {
  if (!canEdit() || context.document !== draft || context.revision !== draftRevision
      || singleSelection() !== context.path.at(-1) || !samePath(context.path.slice(0, -1), scope)) return false;
  const target = resolveTarget(draft, { path: context.path });
  return target?.graph === context.graph && target.definition === context.definition
    && target.instance === context.instance && target.instance.definition === context.id;
}

function applySubsystemPortEdit(context, plan) {
  let mimic;
  try {
    mimic = renamedMimic(draft, context.id, plan.renames.outputs);
  } catch (error) {
    message(error.message, true);
    return;
  }
  const scroll = [viewport.scrollLeft, viewport.scrollTop];
  const outerScroll = [workspaceScroll.scrollLeft, workspaceScroll.scrollTop];
  const before = beforeDraftEdit();
  renamePanelOutputs(draft, context.id, plan.renames.outputs);
  commitSubsystemPorts(draft, plan);
  if (mimic) draft.mimic = mimic;
  recordDraftEdit(before, "edit subsystem ports");
  render();
  message(`Updated ports of ${identifierLabel(context.id)}.`);
  viewport.scrollTo(...scroll);
  workspaceScroll.scrollTo(...outerScroll);
  byId("edit-ports")?.focus({ preventScroll: true });
}

function applySubsystemParameterEdit(context, plan) {
  const before = beforeDraftEdit();
  commitSubsystemParameters(context.definition, plan);
  recordDraftEdit(before, "edit subsystem parameters", { topologyChanged: false });
  renderInspector();
  byId("edit-subsystem-parameters")?.focus({ preventScroll: true });
  message(`Updated parameters of ${identifierLabel(context.id)}.`);
}

function showForkAncestor(shared) {
  forkEdit.sharedAncestor = shared;
  const blocked = shared !== null;
  byId("fork-warning").hidden = blocked;
  byId("fork-name-fields").hidden = blocked;
  forkConfirm.hidden = blocked;
  forkConfirm.disabled = blocked;
  forkAncestor.hidden = !blocked;
  forkStatus.textContent = blocked
    ? `Make ${namePath(shared.path)} independent first. Its definition ${identifierLabel(shared.definitionId)} has more than one reference, which can include unused definitions.`
    : "";
}

function openForkDialog(path, event) {
  if (!canvasActionsAvailable() || insertion || singleSelection() !== path.at(-1)
      || !samePath(path.slice(0, -1), scope)) return;
  const target = subsystemForkTarget(draft, path);
  if (!target) return;
  endRepeatedPlacement();
  cancelPan();
  closePortActions();
  rememberDialogTap(event);
  forkEdit = { draft, revision: draftRevision, path, target };
  byId("fork-occurrence").textContent = `Placement · ${namePath(path)}`;
  byId("fork-current").textContent = `Current definition · ${identifierLabel(target.definitionId)}`;
  const base = /[\r\n]/u.test(target.definitionId) ? identifierLabel(target.definitionId) : target.definitionId;
  forkName.value = availableName(draft.definitions, `${base} copy`);
  showForkAncestor(target.sharedAncestor);
  forkDialog.showModal();
  updateTools();
  if (target.sharedAncestor) forkAncestor.focus();
  else {
    forkName.focus();
    forkName.select();
  }
}

function closeForkDialog(restoreFocus = true) {
  if (!forkDialog.open) return;
  const action = forkEdit;
  forkEdit = null;
  forkDialog.close();
  updateTools();
  if (restoreFocus) {
    const relevant = action?.draft === draft && samePath(action.target.scope, scope)
      && singleSelection() === action.target.id;
    (relevant ? byId("make-independent") ?? viewport : viewport).focus({ preventScroll: true });
  }
}

function protectDialogKeys(event) {
  if (!event.isComposing && (repeatsActivation(event) || (event.repeat && event.key === "Escape"))) {
    event.preventDefault();
  }
}

forkDialog.addEventListener("keydown", protectDialogKeys);
forkDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeForkDialog();
});
byId("fork-cancel").addEventListener("click", (event) => {
  rememberDialogTap(event);
  closeForkDialog();
});
forkAncestor.addEventListener("click", (event) => {
  const path = forkEdit?.sharedAncestor?.path;
  if (!path) return;
  rememberDialogTap(event);
  closeForkDialog(false);
  jumpTo({ path });
  byId("make-independent")?.focus({ preventScroll: true });
});
forkConfirm.addEventListener("click", rememberDialogTap);
forkName.addEventListener("input", () => { if (!forkConfirm.disabled) forkStatus.textContent = ""; });
byId("fork-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const action = forkEdit;
  if (!action || !forkDialog.open || forkConfirm.disabled) return;
  const { path, target: original } = action;
  const current = canEdit() && action.draft === draft && action.revision === draftRevision
    && samePath(original.scope, scope) && singleSelection() === original.id
    ? subsystemForkTarget(draft, path) : null;
  if (!current || current.graph !== original.graph || current.instance !== original.instance
      || current.definition !== original.definition || current.definitionId !== original.definitionId) {
    forkStatus.textContent = "This placement changed. Close this dialog and start again.";
    forkConfirm.disabled = true;
    byId("fork-cancel").focus();
    return;
  }
  if (current.sharedAncestor) {
    showForkAncestor(current.sharedAncestor);
    forkAncestor.focus();
    return;
  }
  let plan;
  try {
    plan = prepareSubsystemFork(draft, layouts, current, forkName.value);
  } catch (error) {
    forkStatus.textContent = error.message;
    forkName.focus();
    forkName.select();
    return;
  }
  const scroll = [viewport.scrollLeft, viewport.scrollTop];
  const outerScroll = [workspaceScroll.scrollLeft, workspaceScroll.scrollTop];
  closeForkDialog(false);
  const before = beforeDraftEdit();
  commitSubsystemFork(draft, layouts, current, plan);
  recordDraftEdit(before, "make subsystem independent");
  render();
  message(`Made ${namePath(path)} independent as ${identifierLabel(plan.id)}.`);
  viewport.scrollTo(...scroll);
  workspaceScroll.scrollTo(...outerScroll);
  byId("make-independent")?.focus({ preventScroll: true });
});

function branchFocus(target) {
  focusControl(target).focus({ preventScroll: true });
}

function restoreInsertionFocus(target) {
  const control = focusControl(target);
  if (control !== viewport) control.scrollIntoView({ block: "nearest", inline: "nearest" });
  control.focus({ preventScroll: true });
}

function consumeWireAction() {
  pendingWire = null;
  wireDrag = null;
  if (placementPress) suppressBlankClick = true;
  placementPress = null;
  placement = null;
  closePortActions();
  updateTools();
}

function applyInputEdit(action) {
  try {
    const { target, plan } = action;
    const { graph, definition, definitionId } = currentGraph() ?? {};
    if (!canEdit() || action.draft !== draft || action.revision !== draftRevision
        || action.graph !== graph || action.definitionId !== definitionId
        || !samePath(action.scope, scope) || !resolveTarget(draft, target)) {
      throw new Error("This input edit is out of date. Start the edit again.");
    }
    const current = prepareInputEdit(graph, plan.source, plan.destination, definition, draft.definitions);
    if (!sameInputDriver(current.driver, plan.driver) || current.result !== plan.result) {
      throw new Error("This input's driver changed. Start the edit again.");
    }
    const before = beforeDraftEdit();
    const result = commitInputEdit(graph, definition, current);
    const [label, notice] = {
      connected: ["connect blocks", "Connected the ports."],
      replaced: ["replace connection", "Replaced the input's previous connection."],
      disconnected: ["disconnect input", "Disconnected the input."],
    }[result];
    recordDraftEdit(before, label);
    shapeFor = portShapes(draft.definitions);
    const control = focusControl(target);
    if (control !== viewport) setPortShape(control, "in", plan.destination.instance,
      graph.instances[plan.destination.instance].definition, plan.destination.port);
    drawWires();
    message(notice);
  } catch (error) {
    message(error.message, true);
  }
  branchFocus(action.target);
}

function checkInsertion(action) {
  const { graph, definitionId } = currentGraph() ?? {};
  if (!canEdit() || action.draft !== draft || action.revision !== draftRevision || action.graph !== graph
      || action.definitionId !== definitionId || !samePath(action.scope, scope) || !resolveTarget(draft, action.target)) {
    throw new Error("This insertion is out of date. Start the edit again.");
  }
  const context = branchInsertionContext(draft, graph, definitionId, targetEndpoint(action.target));
  if (!sameInputDriver(context.driver, action.driver)) {
    throw new Error("This input's driver changed. Start the edit again.");
  }
  return context;
}

function insertionChoices(context) {
  const sections = readLibrarySections(draft.definitions, starterCatalog.sections);
  const available = [];
  function add(candidate, definition, label, section) {
    if (!definition || definition.inputs.length !== 1 || definition.outputs.length !== 1) return;
    let error = "";
    try { prepareBranchInsertion(context, candidate); }
    catch (failure) { error = failure.message; }
    available.push({ candidate, label, section, error });
  }
  for (const { id, label, section } of starterCatalog.starters) {
    const variant = starterDefinition(id, false);
    add({ kind: "starter", id, definition: variant }, variant, label, section);
  }
  for (const [id, definition] of entries(draft.definitions)) {
    add({ kind: "definition", id }, definition, identifierLabel(id),
      librarySectionName(definition.library_section, sections) || documentLibrarySection);
  }
  return available;
}

function showInsertionChoices() {
  const action = insertion;
  if (!action) return;
  const matches = matchLibrary(insertQuery.value);
  const results = document.createDocumentFragment();
  let reason = "";
  for (const { candidate, label, section, error } of action.choices) {
    if (!matches(candidate.id, label)) continue;
    if (error) {
      reason ||= error;
      continue;
    }
    const entry = element("li");
    const control = button(label, (event) => chooseInsertion(candidate, event));
    control.dataset.kind = candidate.kind;
    control.dataset.key = candidate.id;
    control.append(element("small", `${section} · ${candidate.kind === "starter" ? "Starter" : "Definition"}`));
    entry.append(control);
    results.append(entry);
  }
  const any = results.childElementCount > 0;
  byId("insert-results").replaceChildren(results);
  byId("insert-status").textContent = any ? "" : `No compatible blocks match.${reason ? ` ${reason}` : ""}`;
}

function startInsertion(action, event) {
  if (!canEdit() || editorDialogOpen()) return;
  cancelInsertion();
  consumeWireAction();
  try {
    const { graph, definitionId } = currentGraph();
    const target = action.target;
    if (action.revision !== draftRevision || !samePath(target.path.slice(0, -1), scope)) {
      throw new Error("This insertion is out of date. Start the edit again.");
    }
    const context = branchInsertionContext(draft, graph, definitionId, targetEndpoint(target));
    if (!sameInputDriver(context.driver, action.immediate)) throw new Error("This input's driver changed. Start the edit again.");
    const source = context.driver.kind === "binding"
      ? `Inlet ${identifierLabel(context.driver.inlet)}` : localPortLabel(context.driver.source);
    const destination = localPortLabel(context.destination);
    insertion = {
      draft, revision: draftRevision, graph, definitionId, scope: [...scope], target,
      driver: context.driver, choices: insertionChoices(context), openerTap: pointerActivation(event),
    };
    byId("insert-branch").textContent = `From ${source} to ${destination}`;
    insertQuery.value = "";
    showInsertionChoices();
    insertDialog.showModal();
    updateTools();
  } catch (error) {
    message(error.message, true);
    branchFocus(action.target);
  }
}

function forgetInsertion() {
  if (!insertion) return;
  insertionPressResult = null;
  if (placementPress?.armed === insertion) {
    placementPress = null;
    suppressBlankClick = true;
  }
  insertion.ghost?.remove();
  insertion = null;
  if (insertDialog.open) insertDialog.close();
  byId("insert-placement").hidden = true;
}

function cancelInsertion(restoreFocus = false) {
  if (!insertion) return;
  const { target } = insertion;
  forgetInsertion();
  updateTools();
  sizeSurface();
  scheduleWires();
  if (restoreFocus) restoreInsertionFocus(target);
}

function insertionCardBounds() {
  const scale = surfaceScale();
  const origin = surface.getBoundingClientRect();
  return new Map(Array.from(byId("blocks").children, block => {
    const box = block.getBoundingClientRect();
    return [block.dataset.instance, { left: (box.left - origin.left) / scale.x, top: (box.top - origin.top) / scale.y,
      right: (box.right - origin.left) / scale.x, bottom: (box.bottom - origin.top) / scale.y }];
  }));
}

function chooseInsertion(candidate, event) {
  const action = insertion;
  if (!action || !insertDialog.open) return;
  try {
    const plan = prepareBranchInsertion(checkInsertion(action), candidate);
    const ghost = blockElement(plan.id, plan.instance, { x: 0, y: 0 }, plan);
    ghost.classList.add("insertion-ghost");
    ghost.inert = true;
    ghost.setAttribute("aria-hidden", "true");
    surface.append(ghost);
    const rect = ghost.getBoundingClientRect();
    const scale = surfaceScale();
    const size = { width: rect.width / scale.x, height: rect.height / scale.y };
    const cards = insertionCardBounds();
    const suggested = suggestInsertion(cards.get(action.target.path.at(-1)), size, [...cards.values()]);
    action.choices = null;
    Object.assign(action, { candidate, size, suggested, ghost, presentation, chooserTap: pointerActivation(event) });
    ghost.hidden = !suggested;
    if (suggested) moveBlock(ghost, suggested);
    insertDialog.close();
    dismissInspectorSheet();
    updateTools();
    sizeSurface();
    viewport.focus({ preventScroll: true });
    if (suggested) ghost.scrollIntoView({ block: "nearest", inline: "nearest" });
  } catch (error) {
    cancelInsertion(true);
    message(error.message, true);
  }
}

function placeInsertion(position, event) {
  const action = insertion;
  if (!action?.candidate || !position) return;
  try {
    const context = checkInsertion(action);
    const plan = prepareBranchInsertion(context, action.candidate);
    if (!insertionFits(position, action.size, [...insertionCardBounds().values()])) {
      message("There is not enough room at that position. Choose another spot.", true);
      return;
    }
    forgetInsertion();
    updateTools();
    sizeSurface();
    const proposed = { ...action, position, insertion: true, plan, placementTap: pointerActivation(event) };
    if (context.enclosing) openBranchDialog(proposed);
    else applyInsertion(proposed);
  } catch (error) {
    cancelInsertion(true);
    message(error.message, true);
  }
}

function applyInsertion(action) {
  try {
    const context = checkInsertion(action);
    const plan = prepareBranchInsertion(context, action.candidate);
    if (presentation !== action.presentation || plan.id !== action.plan.id || plan.definitionId !== action.plan.definitionId
        || !insertionFits(action.position, action.size, [...insertionCardBounds().values()])) {
      throw new Error("This insertion position is out of date. Start the edit again.");
    }
    const before = beforeDraftEdit();
    if (action.candidate.kind === "starter") setEntry(draft.definitions, plan.definitionId, plan.definition);
    context.graph.instances = plan.graph.instances;
    context.graph.connections = plan.graph.connections;
    if (plan.targets) setEntry(context.enclosing.bindings.inputs, context.driver.inlet, plan.targets);
    positions(context.graph).set(plan.id, action.position);
    selected = new Set([plan.id]);
    recordDraftEdit(before, "insert block on input branch");
    render();
    keepSelectionVisible(true);
    focusControl({ path: [...scope, plan.id] }).focus({ preventScroll: true });
    message(`Inserted ${identifierLabel(plan.id)} before ${localPortLabel(context.destination)}.`);
  } catch (error) {
    message(error.message, true);
    restoreInsertionFocus(action.target);
  }
}

byId("close-insert").addEventListener("click", () => cancelInsertion(true));
byId("cancel-insertion").addEventListener("click", () => cancelInsertion(true));
byId("insert-suggested").addEventListener("click", (event) => placeInsertion(insertion?.suggested, event));
insertDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  cancelInsertion(true);
});
insertDialog.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (repeatsActivation(event)) event.preventDefault();
  else if (event.key === "Escape") {
    event.preventDefault();
    cancelInsertion(true);
  } else if (event.target === insertQuery && ["Enter", "ArrowDown"].includes(event.key)) {
    event.preventDefault();
    byId("insert-results").querySelector("button")?.focus();
  }
});
insertQuery.addEventListener("input", showInsertionChoices);

function requestInputEdit(source, target, expected) {
  if (!canEdit() || editorDialogOpen()) return;
  const { graph, definition, definitionId } = currentGraph();
  consumeWireAction();
  try {
    if (!samePath(target.path.slice(0, -1), scope)) throw new Error("This input is no longer in the current diagram.");
    const plan = prepareInputEdit(graph, source, targetEndpoint(target), definition, draft.definitions);
    if (expected !== undefined && !sameInputDriver(plan.driver, expected)) {
      throw new Error("This input's driver changed. Start the edit again.");
    }
    if (plan.result === "unchanged") {
      message(source ? "These ports are already connected." : "This input is already disconnected.");
      branchFocus(target);
      return;
    }
    const action = { target, plan, graph, definitionId, draft, revision: draftRevision, scope: [...scope] };
    if (definition) openBranchDialog(action);
    else applyInputEdit(action);
  } catch (error) {
    message(error.message, true);
    branchFocus(target);
  }
}

const branchPage = 24;

function showBranchOccurrences() {
  const action = branchEdit;
  if (!action) return;
  const query = branchQuery.value.trim().toLowerCase();
  const matches = action.occurrences.filter(({ label, raw }) =>
    label.toLowerCase().includes(query) || raw.toLowerCase().includes(query));
  const shown = matches.slice(0, action.limit);
  byId("branch-occurrences").replaceChildren(...shown.map(({ path, label }) =>
    element("li", samePath(path, action.scope) ? `${label} (current)` : label)));
  byId("branch-more").hidden = matches.length <= action.limit;
  const count = matches.length ? `Showing ${shown.length} of ${matches.length} ${query ? "matching occurrences" : "occurrences"}.`
    : "No matching occurrences in the preview.";
  byId("branch-status").textContent = action.truncated ? `${count} Preview limited. The change applies to all occurrences.` : count;
}

function openBranchDialog(action) {
  const { found, truncated } = sharedOccurrences(draft, action.definitionId);
  branchEdit = { ...action, truncated, limit: branchPage, occurrences: found.map((path) =>
    ({ path, label: namePath(path), raw: path.join(" / ") })) };
  const { driver, source, destination } = action.plan;
  const old = driver?.kind === "binding" ? `Detach from inlet ${identifierLabel(driver.inlet)}.`
    : driver ? `Remove driver ${localPortLabel(driver.source)}.` : "";
  const next = source ? `Connect from ${localPortLabel(source)}.` : "";
  byId("branch-change").textContent = action.insertion
    ? `Insert ${identifierLabel(action.plan.id)} before ${localPortLabel(targetEndpoint(action.target))} in definition ${identifierLabel(action.definitionId)}.`
      + (action.driver.kind === "binding" ? ` Inlet ${identifierLabel(action.driver.inlet)} will feed the new input.` : "")
    : `Input ${localPortLabel(destination)} in definition ${identifierLabel(action.definitionId)}. ${old} ${next}`.trim();
  const onlyOne = !truncated && found.length === 1;
  const impact = truncated ? "This change applies to every occurrence."
    : onlyOne ? "This change applies to this occurrence." : `This change applies to all ${found.length} occurrences.`;
  byId("branch-current").textContent = `Current occurrence ${namePath(action.scope)}. ${impact}`;
  byId("branch-confirm").textContent = onlyOne ? "Apply change" : "Apply to all occurrences";
  branchQuery.value = "";
  showBranchOccurrences();
  branchDialog.showModal();
  updateTools();
}

function finishBranchDialog(apply) {
  const action = branchEdit;
  if (!action || !branchDialog.open) return;
  branchEdit = null;
  branchDialog.close();
  updateTools();
  if (apply && action.insertion) applyInsertion(action);
  else if (apply) applyInputEdit(action);
  else if (action.insertion) restoreInsertionFocus(action.target);
  else branchFocus(action.target);
}

byId("branch-cancel").addEventListener("click", () => finishBranchDialog(false));
branchDialog.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (repeatsActivation(event)) event.preventDefault();
  else if (event.key === "Escape") {
    event.preventDefault();
    finishBranchDialog(false);
  }
});
branchDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  finishBranchDialog(false);
});
byId("branch-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (event.submitter === byId("branch-confirm")) finishBranchDialog(true);
});
// A second click can land on a different control when a dialog opens or closes.
document.addEventListener("click", (event) => {
  const previous = dialogTap ?? branchEdit?.placementTap ?? insertion?.chooserTap ?? insertion?.openerTap;
  dialogTap = null;
  if (!sameActivation(previous, event)) return;
  insertionPressResult = null;
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);
branchQuery.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.isComposing) event.preventDefault();
});
branchQuery.addEventListener("input", () => {
  if (!branchEdit) return;
  branchEdit.limit = branchPage;
  showBranchOccurrences();
});
byId("branch-more").addEventListener("click", () => {
  if (!branchEdit) return;
  branchEdit.limit += branchPage;
  showBranchOccurrences();
});

function pickPort(side, pointer, control) {
  if (editorDialogOpen()) return;
  if (side === "out") {
    if (!canEdit()) return;
    cancelInsertion();
    pendingWire = pointer;
    placement = null;
    updateTools();
    message(`Selected output ${pointer.instance} / ${pointer.port}. Select the destination input.`);
  } else {
    const target = { path: [...scope, pointer.instance], side: "inputs", port: pointer.port };
    if (pendingWire && canEdit()) requestInputEdit(pendingWire, target);
    else if (control && viewControlsAvailable()) openPortActions(control, target, true);
  }
}

let wireDrag = null;
let completedWireTarget = null;
document.addEventListener("pointerup", (event) => {
  const source = wireDrag;
  if (!source || source.pointerId !== event.pointerId) return;
  wireDrag = null;
  if (!source.button.isConnected || !canEdit()) return;
  const hit = document.elementFromPoint(event.clientX, event.clientY);
  if (!source.button.contains(hit)) suppressBlankClick = true;
  const target = hit?.closest("button.port.in");
  if (target && target !== source.button) {
    completedWireTarget = target;
    pendingWire = source.pointer;
    pickPort("in", endpoint(target.dataset.instance, target.dataset.port));
  }
});
document.addEventListener("pointercancel", (event) => {
  if (wireDrag?.pointerId === event.pointerId) wireDrag = null;
});

const equipmentDescription = ({ equipmentTag: tag, equipmentStatus: status, frozen, disabled }) =>
  `${tag ? `, tag ${tag}` : ""}${status ? `, ${status}` : ""}${frozen ? ", frozen" : ""}${disabled ? `, ${disabled}` : ""}`;

function describePort(control) {
  const { instance, port, shapeDetail, edge } = control.dataset;
  const edgeDetail = edge === (control.classList.contains("out") ? "right" : "left") ? "" : `, ${edge} edge`;
  const detail = equipmentDescription(control.closest(".block")?.dataset ?? {});
  if (presentation === "full" && !detail) control.title = port + shapeDetail + edgeDetail;
  else control.removeAttribute("title");
  control.setAttribute("aria-label", `${instance} ${control.classList.contains("out") ? "output" : "input"} ${port}${shapeDetail}${edgeDetail}${detail}`);
}

function setPortShape(control, side, id, definitionId, name) {
  const declared = shapeFor(definitionId, side === "out" ? "outputs" : "inputs", name);
  const shape = declared ?? (side === "in" ? (driver(scope, id, name)?.shape ?? null) : null);
  drawPortShape(control, shape);
}

function drawPortShape(control, shape) {
  control.dataset.shapeDetail = shape === "scalar" ? "" : `, ${shapeLabel(shape)}`;
  describePort(control);
  control.classList.toggle("vector", typeof shape === "number");
  control.querySelector(".port-width")?.remove();
  if (typeof shape === "number") {
    control.insertBefore(element("span", `×${shape}`, "port-width"), control.lastElementChild);
  }
}

function portButton(side, id, definitionId, name, edge, preview) {
  const pointer = endpoint(id, name);
  const control = button(undefined, (event) => {
    if (event.detail && completedWireTarget === control) return;
    pickPort(side, pointer, control);
  });
  control.className = `port ${side}`;
  control.dataset.instance = id;
  control.dataset.port = name;
  control.dataset.edge = edge;
  if (run) {
    control.setAttribute("aria-disabled", "true");
    control.setAttribute("aria-description", "Read-only port. Press Shift+F10 for signal actions.");
  }
  control.setAttribute("aria-keyshortcuts", "Shift+F10 ContextMenu");
  control.append(element("i"), element("span", name));
  if (preview) {
    drawPortShape(control, preview.shape(definitionId, side === "out" ? "outputs" : "inputs", name));
    return control;
  }
  setPortShape(control, side, id, definitionId, name);
  control.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "touch") return;
    hoveredPort = control;
    traceWire(control);
  });
  control.addEventListener("pointerleave", () => {
    if (hoveredPort === control) hoveredPort = null;
    if (tracingPort === control) traceWire(document.activeElement);
  });
  control.addEventListener("focus", () => traceWire(control));
  control.addEventListener("blur", () => {
    if (tracingPort === control) traceWire(hoveredPort);
  });
  const actions = (event) => {
    if (!viewControlsAvailable()) return;
    event.preventDefault();
    openPortActions(control, { path: [...scope, id], side: side === "out" ? "outputs" : "inputs", port: name });
  };
  control.addEventListener("contextmenu", actions);
  control.addEventListener("keydown", (event) => {
    if (repeatsActivation(event)) event.preventDefault();
    else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) actions(event);
  });
  if (side === "out") {
    control.addEventListener("pointerdown", (event) => {
      if (canEdit() && event.button === 0 && !wireDrag) {
        wireDrag = { button: control, pointer, pointerId: event.pointerId };
      }
    });
  }
  portElements.set(`${side}:${endpointKey(pointer)}`, control);
  return control;
}

function closePortActions(restoreFocus = false) {
  const action = portAction;
  if (!action) return;
  portAction = null;
  portActions.hidden = true;
  if (restoreFocus && action.control.isConnected) action.control.focus({ preventScroll: true });
}

function placePortActions(control) {
  const box = portRevealTarget(control).getBoundingClientRect();
  const below = Math.max(0, innerHeight - box.bottom - 12);
  const above = Math.max(0, box.top - 12);
  portActions.style.maxHeight = "none";
  const placeAbove = portActions.offsetHeight > below && above > below;
  portActions.style.maxHeight = `${placeAbove ? above : below}px`;
  const top = placeAbove ? box.top - portActions.offsetHeight - 4 : box.bottom + 4;
  portActions.style.left = `${Math.max(8, Math.min(box.left, innerWidth - portActions.offsetWidth - 8))}px`;
  portActions.style.top = `${Math.max(8, Math.min(top, innerHeight - portActions.offsetHeight - 8))}px`;
}

function openPortActions(control, target, drivenOnly = false) {
  closePortActions();
  const input = target.side === "inputs";
  let immediate = null;
  let malformed = "";
  if (input) {
    const { graph, definition } = currentGraph();
    try { immediate = inputDriver(graph, targetEndpoint(target), definition); }
    catch (error) { malformed = error.message; }
  }
  if (drivenOnly && !immediate && !malformed) return;
  const action = { control, target, immediate, revision: draftRevision, iterator: signalTrace(draft, target), origin: null };
  portAction = action;
  portActions.hidden = false;
  const status = byId("port-action-status");
  const summary = byId("port-driver");
  summary.textContent = malformed || (immediate?.kind === "binding"
    ? `Driver is inlet ${identifierLabel(immediate.inlet)}.`
    : immediate ? `Driver is ${localPortLabel(immediate.source)}.` : "");
  disconnectInput.hidden = !canEdit() || !immediate;
  insertBlock.hidden = disconnectInput.hidden;
  portSideControls.hidden = !canEdit();
  if (!portSideControls.hidden) {
    const defaultEdge = defaultPortEdge(target.side);
    portSideChoice.replaceChildren(...portEdges.map((edge) => {
      const option = element("option", edge === defaultEdge ? `Default (${edge})`
        : edge[0].toUpperCase() + edge.slice(1));
      option.value = edge;
      return option;
    }));
    portSideChoice.value = control.dataset.edge;
    portSideApply.disabled = true;
  }
  pinAction.disabled = input;
  status.textContent = input ? "Finding the driver…" : "";
  placePortActions(control);
  (drivenOnly && !disconnectInput.hidden ? disconnectInput : input ? portActions : pinAction).focus({ preventScroll: true });
  if (!input) return;
  function checkDriver() {
    if (action !== portAction) return;
    const { events, done } = advanceSignal(action.iterator, 384, 1);
    if (!events.length && !done) {
      requestAnimationFrame(checkDriver);
      return;
    }
    action.origin = events[0] ?? { incomplete: true };
    pinAction.disabled = !action.origin.source && !action.origin.incomplete;
    status.textContent = pinAction.disabled
      ? (immediate ? "This inlet has no originating output." : "This input has no driver.") : "";
    placePortActions(control);
    if (document.activeElement === portActions) {
      const focus = !pinAction.disabled ? pinAction : !portSideControls.hidden ? portSideChoice : null;
      focus?.focus({ preventScroll: true });
    }
  }
  checkDriver();
}

document.addEventListener("pointerdown", (event) => {
  completedWireTarget = null;
  if (portAction && !portActions.contains(event.target)) closePortActions();
}, true);
portActions.addEventListener("focusout", (event) => {
  if (!portActions.contains(event.relatedTarget)) closePortActions();
});

portSideChoice.addEventListener("change", () => {
  portSideApply.disabled = !portAction || portSideChoice.value === portAction.control.dataset.edge;
});
portSideApply.addEventListener("keydown", (event) => {
  if (repeatsActivation(event)) event.preventDefault();
});
portSideApply.addEventListener("click", () => {
  const action = portAction;
  if (!action || !draftControlsAvailable() || !action.control.isConnected || action.revision !== draftRevision) return;
  const { target } = action;
  const resolved = resolveTarget(draft, target);
  const edge = portSideChoice.value;
  if (!resolved || !samePath(scope, resolved.scope) || !portEdges.includes(edge)
      || edge === portEdge(resolved.instance, target.side, target.port)) return;
  const before = beforeDraftEdit();
  closePortActions();
  placement = null;
  placementPress = null;
  pendingWire = null;
  wireDrag = null;
  scopePress = null;
  setPortEdge(resolved.instance, resolved.definition, target.side, target.port, edge);
  recordDraftEdit(before, "move port to another side", { modelChanged: false });
  render();
  const control = focusControl(target);
  message(`Moved ${localPortLabel(targetEndpoint(target))} to the ${edge} edge.`);
  control.focus({ preventScroll: true });
  portRevealTarget(control).scrollIntoView({ block: "nearest", inline: "nearest" });
});

disconnectInput.addEventListener("keydown", (event) => {
  if (repeatsActivation(event)) event.preventDefault();
});
insertBlock.addEventListener("keydown", (event) => {
  if (repeatsActivation(event)) event.preventDefault();
});
insertBlock.addEventListener("click", (event) => {
  if (portAction && !insertBlock.hidden && portAction.control.isConnected) startInsertion(portAction, event);
});
disconnectInput.addEventListener("click", () => {
  const action = portAction;
  if (!action || disconnectInput.hidden || !action.control.isConnected) return;
  if (action.revision !== draftRevision) {
    closePortActions(true);
    message("This input edit is out of date. Start the edit again.", true);
    return;
  }
  requestInputEdit(null, action.target, action.immediate);
});

const pinPageSize = 24;
const pinSource = byId("pin-source");
const pinMore = byId("more-pin-results");
const pinPanel = byId("signal-pin");
const pinReceivers = byId("pin-receivers");
const pinBoundaries = byId("pin-boundaries");
const signalLabel = (target) => `${namePath(target.path)} · ${target.side.slice(0, -1)} ${identifierLabel(target.port)}`;

function registerPinPort(state, target) {
  const path = JSON.stringify(target.path.slice(0, -1));
  if (!state.local.has(path)) state.local.set(path, new Set());
  state.local.get(path).add(`${target.side === "inputs" ? "in" : "out"}:${
    endpointKey(endpoint(target.path.at(-1), target.port))}`);
}

function acceptPinResult(state, result) {
  if (result.source) {
    state.source = result.source;
    for (const terminal of result.upstream) registerPinPort(state, terminal);
    pinSource.hidden = false;
    pinSource.textContent = `Source · ${signalLabel(result.source)}`;
  }
  if (result.target) {
    state.results.push(result);
    registerPinPort(state, result.target);
  }
  if (result.incomplete) state.incomplete = true;
}

function showPinLinks(state) {
  for (; state.shown < Math.min(state.limit, state.results.length); state.shown += 1) {
    const { role, target } = state.results[state.shown];
    const row = element("li");
    row.append(button(signalLabel(target), () => jumpTo(target)));
    (role === "receiver" ? pinReceivers : pinBoundaries).append(row);
  }
  const more = state.results.length > state.limit;
  if (!more && !state.loading && document.activeElement === pinMore) {
    (pinBoundaries.querySelector("li:last-child button")
      ?? pinReceivers.querySelector("li:last-child button") ?? pinSource).focus();
  }
  pinMore.hidden = !more && (!state.loading || state.limit === pinPageSize);
  pinMore.setAttribute("aria-disabled", String(state.loading));
}

function advancePin(state) {
  if (pin !== state) return;
  const allowance = Math.max(1, state.limit + 1 - state.results.length);
  const { events, done } = advanceSignal(state.iterator, 512, allowance);
  for (const event of events) acceptPinResult(state, event);
  state.loading = !done && state.results.length <= state.limit;
  if (state.loading) requestAnimationFrame(() => advancePin(state));
  showPinLinks(state);
  refreshTrace();
  revealPinAnchor(state);
}

function revealPinAnchor(state) {
  if (!state.loading && (!state.source || state.projection?.done) && state.anchor) {
    if (document.activeElement === state.anchor) revealInWorkspace(state.anchor);
    state.anchor = null;
  }
}

function projectPin(state, pathKey) {
  if (state.projection?.key === pathKey) return;
  const projection = { key: pathKey, iterator: localSignalTrace(draft, state.source, [...scope]), done: false };
  state.projection = projection;
  function advance() {
    if (pin !== state || state.projection !== projection || JSON.stringify(scope) !== pathKey) return;
    const { events, done } = advanceSignal(projection.iterator, 512, 96);
    for (const event of events) {
      if (event.target) registerPinPort(state, event.target);
      if (event.incomplete) state.incomplete = true;
    }
    projection.done = done;
    if (!done) requestAnimationFrame(advance);
    refreshTrace();
    revealPinAnchor(state);
  }
  requestAnimationFrame(advance);
}

function clearPin(restoreFocus = false) {
  if (!pin) return;
  pin = null;
  if (pinPanel.matches(":popover-open")) pinPanel.hidePopover();
  byId("pin-toggle").hidden = true;
  pinSource.hidden = true;
  pinReceivers.replaceChildren();
  pinBoundaries.replaceChildren();
  refreshTrace();
  if (restoreFocus) focusControl(lastCanvasFocus).focus({ preventScroll: true });
}

pinAction.addEventListener("click", () => {
  const action = portAction;
  if (!action || pinAction.disabled) return;
  closePortActions(true);
  clearPin();
  const state = {
    iterator: action.iterator, source: null, local: new Map(), results: [],
    shown: 0, limit: pinPageSize, incomplete: false, loading: true, anchor: action.control,
  };
  pin = state;
  byId("pin-toggle").hidden = false;
  if (action.origin) acceptPinResult(state, action.origin);
  advancePin(state);
  revealInWorkspace(action.control);
});
pinSource.addEventListener("click", () => {
  if (pin?.source) jumpTo(pin.source);
});
byId("clear-pin").addEventListener("click", () => clearPin(true));
pinMore.addEventListener("click", () => {
  if (!pin || pin.loading) return;
  pin.limit += pinPageSize;
  pin.loading = true;
  advancePin(pin);
});

let blockDrag = null;
let scopePress = null;

function surfacePoint(client, clip = false) {
  const area = surface.getBoundingClientRect();
  return diagramPoint(client, area, surfaceScale(area), clip);
}

function surfaceScale(area = surface.getBoundingClientRect()) {
  const style = getComputedStyle(surface);
  return { x: area.width / parseFloat(style.width), y: area.height / parseFloat(style.height) };
}

function viewportScale() {
  const scale = surfaceScale();
  return { x: scale.x / diagramZoom, y: scale.y / diagramZoom };
}

function updatePanMode() {
  viewport.classList.toggle("pan-ready", panReady);
  viewport.classList.toggle("panning", panDrag !== null);
}

function finishPan(commit) {
  const drag = panDrag;
  if (!drag) return;
  panDrag = null;
  suppressBlankClick = true;
  if (!commit) viewport.scrollTo(drag.left, drag.top);
  else if (drag.moved) clearFit();
  if (diagramExtent.hasPointerCapture(drag.pointer)) diagramExtent.releasePointerCapture(drag.pointer);
  updatePanMode();
  updateTools();
}

function cancelPan() {
  panReady = false;
  finishPan(false);
  updatePanMode();
}

document.addEventListener("keyup", (event) => {
  if (event.key !== " " || !panReady) return;
  panReady = false;
  updatePanMode();
});
viewport.addEventListener("blur", cancelPan);
window.addEventListener("blur", () => {
  const pointer = placementPress?.pointer;
  placementPress = null;
  if (canvasPointers.delete(pointer)) updateCanvasControls();
  cancelPan();
});
diagramExtent.addEventListener("lostpointercapture", (event) => {
  if (panDrag?.pointer === event.pointerId) cancelPan();
});

diagramExtent.addEventListener("pointerdown", (event) => {
  suppressBlankClick = false;
  insertionPressResult = null;
  const blank = !event.target.closest(".block");
  if (blank && event.pointerType === "mouse" && event.button === 0 && panReady
      && document.activeElement === viewport && viewControlsAvailable()) {
    event.preventDefault();
    panDrag = {
      pointer: event.pointerId, x: event.clientX, y: event.clientY,
      left: viewport.scrollLeft, top: viewport.scrollTop, scale: viewportScale(),
    };
    diagramExtent.setPointerCapture(event.pointerId);
    updatePanMode();
    updateTools();
    return;
  }
  const armed = insertion?.candidate ? insertion : placement;
  if (armed && blank && canEdit() && !panReady && event.isTrusted && event.isPrimary && event.button === 0) {
    viewport.focus({ preventScroll: true });
    if (placement === armed || insertion === armed) placementPress = {
      armed, pointer: event.pointerId, x: event.clientX, y: event.clientY,
      left: viewport.scrollLeft, top: viewport.scrollTop, outerLeft: workspaceScroll.scrollLeft, outerTop: workspaceScroll.scrollTop,
    };
  }
  if (event.button === 0) {
    canvasPointers.add(event.pointerId);
    updateCanvasControls();
  }
  if (!draftControlsAvailable() || event.pointerType !== "mouse" || event.button !== 0
      || armed || pendingWire || wireDrag || !blank) return;
  viewport.focus({ preventScroll: true });
  const client = { x: event.clientX, y: event.clientY };
  marquee = {
    pointer: event.pointerId, start: surfacePoint(client, true), first: client, last: client,
    initial: event.shiftKey ? selected : new Set(), moved: false,
  };
  updateTools();
});

function drawMarquee() {
  if (!marquee?.moved) return;
  const box = rectangleBetween(marquee.start, surfacePoint(marquee.last, true));
  selectionRectangle.hidden = false;
  Object.assign(selectionRectangle.style, {
    left: `${box.left}px`, top: `${box.top}px`,
    width: `${box.right - box.left}px`, height: `${box.bottom - box.top}px`,
  });
}

viewport.addEventListener("scroll", () => {
  if (diagramVisible() && !panDrag && fitChange(fittedView, viewport) === "scroll") clearFit();
  if (placementPress) placementPress.moved = true;
  drawMarquee();
});

function finishMarquee(commit) {
  const gesture = marquee;
  if (!gesture) return;
  marquee = null;
  selectionRectangle.hidden = true;
  surface.classList.remove("marquee-active");
  suppressBlankClick = gesture.moved || !commit;
  if (!commit || !gesture.moved) {
    updateTools();
    return;
  }
  const area = surface.getBoundingClientRect();
  const scale = surfaceScale(area);
  const bounds = rectangleBetween(gesture.start, surfacePoint(gesture.last, true));
  const ids = new Set(gesture.initial);
  for (const card of byId("blocks").children) {
    const rect = card.getBoundingClientRect();
    if (rectanglesOverlap(bounds, {
      left: (rect.left - area.left) / scale.x, right: (rect.right - area.left) / scale.x,
      top: (rect.top - area.top) / scale.y, bottom: (rect.bottom - area.top) / scale.y,
    })) ids.add(card.dataset.instance);
  }
  setSelection(ids);
}

function cancelMarquee() {
  finishMarquee(false);
}

function finishBlockDrag(commit) {
  const drag = blockDrag;
  if (!drag) return;
  blockDrag = null;
  if (drag.moved) {
    suppressBlankClick = true;
    if (!commit || !canEdit()) {
      translateBlocks(drag.members, 0, 0);
      if (selected !== drag.initialSelection) setSelection(drag.initialSelection);
    } else if (drag.dx || drag.dy) {
      recordDraftEdit(drag.before, drag.members.length === 1 ? "move block" : "move blocks",
        { modelChanged: false, path: drag.path });
    }
    scheduleWires();
  }
  updateTools();
}

function cancelBlockDrag() {
  finishBlockDrag(false);
}

function trackScopePress(event) {
  if (scopePress?.pointer !== event.pointerId) return;
  if (Math.hypot(event.clientX - scopePress.x, event.clientY - scopePress.y) >= 4) {
    scopePress.moved = true;
  }
}

function trackPlacementPress(event) {
  const press = placementPress;
  if (press?.pointer === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) >= 4) {
    press.moved = true;
  }
}

function finishPlacementPress(event, commit) {
  if (placementPress?.pointer !== event.pointerId) return;
  trackPlacementPress(event);
  const press = placementPress;
  placementPress = null;
  suppressBlankClick = true;
  const armed = insertion?.candidate ? insertion : placement;
  if (!commit || !event.isTrusted || event.button !== 0 || press.moved || press.armed !== armed
      || viewport.scrollLeft !== press.left || viewport.scrollTop !== press.top
      || workspaceScroll.scrollLeft !== press.outerLeft || workspaceScroll.scrollTop !== press.outerTop) return;
  const target = document.elementFromPoint(event.clientX, event.clientY);
  if (!target || !diagramExtent.contains(target) || target.closest(".block")) return;
  const point = surfacePoint({ x: event.clientX, y: event.clientY });
  if (insertion?.candidate) {
    insertionPressResult = { action: insertion, point };
    return;
  }
  placeAt(point);
}

function translateBlocks(members, dx, dy) {
  for (const { block, position, start } of members) {
    position.x = start.x + dx;
    position.y = start.y + dy;
    moveBlock(block, position);
  }
  scheduleWires();
}

document.addEventListener("pointermove", (event) => {
  if (panDrag?.pointer === event.pointerId) {
    viewport.scrollTo(panScroll(panDrag, { x: event.clientX, y: event.clientY }, panDrag.scale));
    panDrag.moved ||= viewport.scrollLeft !== panDrag.left || viewport.scrollTop !== panDrag.top;
    return;
  }
  trackPlacementPress(event);
  trackScopePress(event);
  if (marquee?.pointer === event.pointerId) {
    marquee.last = { x: event.clientX, y: event.clientY };
    if (!marquee.moved && Math.hypot(marquee.last.x - marquee.first.x, marquee.last.y - marquee.first.y) >= 4) {
      marquee.moved = true;
      surface.classList.add("marquee-active");
    }
    drawMarquee();
    return;
  }
  const drag = blockDrag;
  if (!drag || drag.pointer !== event.pointerId || !canEdit()) return;
  const dx = (event.clientX - drag.clientX) / drag.scaleX;
  const dy = (event.clientY - drag.clientY) / drag.scaleY;
  if (!drag.moved) {
    if (Math.hypot(dx, dy) < 4) return;
    cancelInsertion();
    endRepeatedPlacement();
    drag.before = captureDraft(draft, layouts);
    drag.moved = true;
    const moved = new Set(drag.members.map(({ block }) => block.dataset.instance));
    drag.wires = new Set(currentGraph().graph.connections
      .filter(({ source, destination }) => moved.has(source.instance) || moved.has(destination.instance))
      .map(({ source }) => endpointKey(source)));
    if (selected !== drag.targets) setSelection(drag.targets);
  }
  drag.dx = Math.max(drag.left, Math.min(drag.right, dx));
  drag.dy = Math.max(drag.top, Math.min(drag.bottom, dy));
  translateBlocks(drag.members, drag.dx, drag.dy);
});
for (const event of ["pointerup", "pointercancel"]) {
  document.addEventListener(event, (pointer) => {
    if (panDrag?.pointer === pointer.pointerId) {
      if (event === "pointerup") finishPan(true);
      else cancelPan();
      return;
    }
    if (marquee?.pointer === pointer.pointerId) {
      marquee.last = { x: pointer.clientX, y: pointer.clientY };
      finishMarquee(event === "pointerup" && canEdit());
    }
    if (blockDrag?.pointer === pointer.pointerId) finishBlockDrag(event === "pointerup");
    if (event === "pointerup") trackScopePress(pointer);
    else if (scopePress?.pointer === pointer.pointerId) scopePress = null;
    finishPlacementPress(pointer, event === "pointerup");
    if (canvasPointers.delete(pointer.pointerId)) updateCanvasControls();
  });
}

function selectionModifier(event) {
  return event.shiftKey || event.metaKey || event.ctrlKey;
}

function attachDrag(handle, id) {
  let action = null;
  handle.addEventListener("pointerdown", (event) => {
    if (blockDrag) return;
    action = null;
    if (!draftControlsAvailable() || event.button !== 0 || selectionModifier(event)) return;
    handle.focus({ preventScroll: true });
    const targets = selected.has(id) ? selected : new Set([id]);
    const layout = positions(currentGraph().graph);
    const members = [...byId("blocks").children].filter((block) => targets.has(block.dataset.instance))
      .map((block) => {
        const position = layout.get(block.dataset.instance);
        return { block, position, start: { ...position } };
      });
    const xs = members.map(({ start }) => start.x);
    const ys = members.map(({ start }) => start.y);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const scale = surfaceScale();
    action = blockDrag = {
      members, targets, initialSelection: selected, path: [...scope], pointer: event.pointerId, moved: false,
      clientX: event.clientX, clientY: event.clientY,
      scaleX: scale.x, scaleY: scale.y,
      left: Math.min(15, minX) - minX, right: Math.max(0, maxLayoutCoordinate - Math.max(...xs)),
      top: Math.min(15, minY) - minY, bottom: Math.max(0, maxLayoutCoordinate - Math.max(...ys)),
    };
    updateTools();
  });
  handle.addEventListener("click", (event) => {
    if (action?.moved && event.detail > 0) event.stopImmediatePropagation();
    action = null;
  }, true);
}

function moveBlock(block, { x, y }) {
  block.style.left = `${x}px`;
  block.style.top = `${y}px`;
}

const blockMarks = new Map([
  ["scope", { path: "M2 4H22V18H2Z M5 13H8L11 8L14 14L17 10H19" }],
  ["constant", { path: "M3 18V4 M3 18H21 M6 8H20" }],
  ["step", { path: "M3 18V4 M3 18H21 M5 14H11V7H20" }],
  ["sine", { path: "M2 11C5 2 9 2 12 11S19 20 22 11" }],
  ["sampled_signal", { path: "M2 16L9 6L15 13L22 8M2 15v2M9 5v2M15 12v2M22 7v2" }],
  ["signed_sum", { text: "Σ" }],
  ["gain", { path: "M4 4L20 11 4 18Z" }],
  ["saturation", { path: "M2 18H7L17 4H22" }],
  ["dead_zone", { path: "M2 18L8 11H16L22 4" }],
  ["logic_and", { text: "∧", label: "AND" }],
  ["logic_or", { text: "∨", label: "OR" }],
  ["logic_not", { text: "¬", label: "NOT" }],
  ["switch", { path: "M2 5H7M2 17H7M9 5a1 1 0 1 0-2 0a1 1 0 1 0 2 0M9 17a1 1 0 1 0-2 0a1 1 0 1 0 2 0M9 7L18 11H23", label: "Switch" }],
  ["hysteresis_relay", { path: "M2 17H16V5H22M2 17H8V5H22M6 13L8 11L10 13M14 9L16 11L18 9", label: "Hysteresis relay" }],
  ["sr_latch", { text: "SR", compact: true, label: "Set/reset latch" }],
  ["on_delay_timer", { path: "M12 3a8 8 0 1 1 0 16a8 8 0 1 1 0-16M12 6V11L16 13", label: "On-delay timer" }],
  ["pid", { path: "M2 19H22M2 19V3M5 16H7C9 16 9 5 12 5C14 5 14 14 17 13C18 12 19 11 22 11" }],
  ["mux", { path: "M2 4H7L14 11H22M2 11H14M2 18H7L14 11" }],
  ["demux", { path: "M2 11H10L17 4H22M10 11H22M10 11L17 18H22" }],
  ["transport_delay", { path: "M2 10H5V3H11V10H15M8 21H11V14H17V21H22" }],
  ["unit_delay", { text: "z⁻¹" }],
  ["transfer_function", { fraction: true }],
  ["integrator", { text: "∫" }],
  ["differentiator", { text: "d/dt", compact: true }],
]);

const equipmentMarks = {
  pump: { path: "M1 12H3.5M10.5 5H19V2H23M10.5 5a7 7 0 1 0 0 14a7 7 0 1 0 0-14ZM8 9L14 12L8 15Z" },
  gate_valve: { path: "M1 11H4M20 11H23M4 6L20 16V6L4 16ZM12 11V2M8.5 2H15.5" },
  hydraulic_resistance: { path: "M2 11H5L7 6L10 16L13 6L16 16L19 11H22" },
  motor: { path: "M1 11H3M19 11H23M3 11a8 8 0 1 0 16 0a8 8 0 1 0-16 0ZM7.5 15V7L11 12L14.5 7V15" },
  fan: { path: "M10.827 15.379a6.082 6.082 0 0 1-8.618-7.002l5.412 1.45a6.082 6.082 0 0 1 7.002-8.618l-1.45 5.412a6.082 6.082 0 0 1 8.618 7.002l-5.412-1.45a6.082 6.082 0 0 1-7.002 8.618l1.45-5.412ZM10.5 11a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0" },
  sensor: { path: "M3.5 10a8.5 8.5 0 1 0 17 0a8.5 8.5 0 1 0-17 0ZM12 18.5V21.5M12 4V6M6 10H8M16 10H18M11 12L16 6" },
  filter: { path: "M1 11H5M19 11H23M5 4H19V18H5ZM5 11L12 4M5 18L19 4M12 18L19 11M5 11L12 18M5 4L19 18M12 4L19 11" },
  heat_exchanger: { path: "M3 11a9 9 0 1 0 18 0a9 9 0 1 0-18 0ZM1 5H5.3L18.7 17H23M1 17H5.3L10 12.8M14 9.2L18.7 5H23" },
};

const equipmentStateMarks = {
  Open: "M17 17L19.5 19.5L23.5 14.5",
  Closed: "M17.5 14.5L22.5 19.5M22.5 14.5L17.5 19.5",
  "Partly open": "M17 20L23 14",
  Running: "M17.5 14L23 17.5L17.5 21Z",
  Stopped: "M17.5 15H22.5V20H17.5Z",
  Unknown: "M17.5 15C17.5 12.5 22 12.5 22 15C22 16.5 20 16.5 20 17.8M20 20V21",
  Stale: "M20 13.5V17.5L23 19M16.5 17.5a3.5 3.5 0 1 1 7 0a3.5 3.5 0 1 1-7 0",
};

function tankBlockIcon() {
  const icon = svg("svg", { class: "block-icon", viewBox: "0 0 24 22", "aria-hidden": "true" });
  icon.dataset.equipmentSymbol = "tank";
  icon.innerHTML = `<rect class="tank-shell" x="3" y="3" width="18" height="16" rx="2"/>
    ${tankInterior(4.5, 4.5, 15, 13)}<path d="M12 1v2m0 16v2"/>`;
  return icon;
}

function blockIcon(definition, { compact, relation, symbol = equipmentSymbol(definition), withState } = {}) {
  if (symbol === "tank") return tankBlockIcon();
  const comparison = !symbol && isComparison(definition);
  const mark = equipmentMarks[symbol] || (comparison
    ? { text: relation ?? comparisonRelation(definition.parameters.relation)?.[0] ?? "?" }
    : definition.kind === "built_in" && blockMarks.get(definition.operation))
    || (compact ? { path: "M3 5H21V17H3ZM8 11H16" } : null);
  if (!mark) return null;
  const icon = svg("svg", { class: "block-icon", viewBox: "0 0 24 22", "aria-hidden": "true" });
  if (symbol) icon.dataset.equipmentSymbol = symbol;
  if (mark.fraction) {
    icon.append(svg("path", { d: "M5 11H19" }));
    for (const [letter, y] of [["N", 8], ["D", 21]]) {
      const text = svg("text", { x: 12, y, class: "compact" });
      text.textContent = letter;
      icon.append(text);
    }
  } else if (mark.path) icon.append(svg("path", { d: mark.path }));
  else {
    const text = svg("text", { x: 12, y: 15, class: mark.compact ? "compact" : "" });
    text.textContent = mark.text;
    if (comparison) text.classList.add("comparison-glyph");
    icon.append(text);
  }
  if (withState && supportsEquipmentState(symbol) && equipmentBinding(definition)) {
    icon.append(svg("circle", { cx: 20, cy: 17.5, r: 4.8, class: "equipment-state-background" }),
      svg("path", { class: "equipment-state-mark" }));
  }
  return icon;
}

const comparisonExpression = (symbol) => symbol === "—" ? "Comparison · relation unavailable"
  : symbol === "?" ? "Comparison · invalid relation" : `Comparison · a ${symbol} b`;

function blockType(definition, id, relation) {
  const width = routingWidth(definition);
  const starter = width && starterCatalog.starters.find(entry => entry.id === definition.operation);
  const label = relation ? comparisonExpression(relation) : definition.kind === "built_in"
    ? (width ? `${starter?.label ?? definition.operation} · ${width} ${width === 1 ? "lane" : "lanes"}`
      : blockMarks.get(definition.operation)?.label ?? definition.operation.replaceAll("_", " "))
    : matchingStarter(starterCatalog, definition)?.label ?? `${definition.kind} · ${id}`;
  const row = element("p", undefined, "block-type");
  if (definition.kind !== "built_in") {
    row.classList.add("text-type");
    row.title = id;
  }
  row.append(element("span", label, relation ? "comparison-expression" : undefined));
  return row;
}

function updateComparisonCards() {
  for (const block of byId("blocks").querySelectorAll("[data-comparison]")) {
    const reading = comparisonReading(draft, [...scope, block.dataset.instance], run, isPlayback());
    const symbol = comparisonSymbol(reading?.value);
    if (block.dataset.comparison === symbol) continue;
    block.dataset.comparison = symbol;
    for (const glyph of block.querySelectorAll(".comparison-glyph")) glyph.textContent = symbol;
    const expression = block.querySelector(".comparison-expression");
    if (expression) expression.textContent = comparisonExpression(symbol);
  }
}

function bindingAvailable(definitionId, binding) {
  return canBindEquipment(draft.definitions[definitionId], binding, (member) =>
    shapeFor(definitionId, "outputs", member));
}

function equipmentState(definitionId, path) {
  const definition = draft.definitions[definitionId];
  const symbol = equipmentSymbol(definition);
  if (!supportsEquipmentState(symbol)) return { status: "" };
  const tank = symbol === "tank";
  const binding = equipmentBinding(definition);
  if (!binding) return { status: tank ? "Unbound" : "Unknown" };
  if (!bindingAvailable(definitionId, binding)) return { status: tank ? "Source unavailable" : "Unknown" };
  if (!run) return { status: tank ? "Preview" : "Unknown" };
  if (run.restartPending) return { status: "Waiting for run" };
  const key = observationKey(path, binding.member);
  const disabled = blockDisabled(path);
  let value;
  if (isPlayback()) {
    if (disabled && (!disabled.direct || binding.kind === "state")) return { status: "Inactive" };
    if (tank && playback.view.pending && !playback.view.pending.automatic) return { status: "Waiting for frame" };
    const values = binding.kind === "state" ? recorded?.states : recorded?.signals;
    const reading = values?.get(key);
    if (reading?.unavailable === "state_not_recorded") return { status: "State not recorded" };
    if (reading?.unavailable === "inactive") return { status: "Inactive" };
    if (reading?.unavailable || projectionError) return { status: "Unavailable" };
    if (!reading && (projectionPending || (tank && !playback.view.frame))) return { status: "Waiting for frame" };
    value = reading?.value;
  } else {
    if (disabled && (!tank || !disabled.direct || binding.kind === "state")) {
      return { status: tank ? "Inactive" : "Unknown" };
    }
    if (run.equipmentStale) return { status: "Stale" };
    value = run.readings?.[binding.kind].get(key);
  }
  if (!tank) return { status: equipmentReading(symbol, value) };
  if (!Number.isFinite(value)) return { status: "Unavailable" };
  const scale = tankScale(definition);
  const level = `Level ${formatMimicNumber(value)}${scale?.unit ? ` ${scale.unit}` : ""}`;
  if (!scale) return { status: `${level} · Set a display range` };
  const { minimum, maximum } = scale;
  const limit = value < minimum ? " · Below scale" : value > maximum ? " · Above scale" : "";
  return { status: level + limit, fraction: gaugeFraction(value, minimum, maximum) };
}

const pathStartsWith = (path, prefix) =>
  prefix.length <= path.length && prefix.every((part, index) => part === path[index]);

function blockDisabled(path) {
  return run ? disabledMembership(run.snapshot.disabled_paths ?? [], path) : draftDisabledMembership(draft, path);
}

const disabledLabel = (disabled) => !disabled.direct ? "Inactive"
  : disabled.mode === "bypass" ? "Disabled · bypass" : "Disabled · zero outputs";

function freezeMembership(path) {
  if (isPlayback() || run?.restartPending) return null;
  let descendant = null;
  for (const target of run?.snapshot.frozen_paths ?? []) {
    if (pathStartsWith(path, target)) {
      return { kind: path.length === target.length ? "direct" : "inherited", target };
    }
    if (!descendant && pathStartsWith(target, path)) descendant = target;
  }
  return descendant ? { kind: "contains", target: descendant } : null;
}

function updateFrozenCards() {
  const { graph } = currentGraph();
  for (const block of byId("blocks").children) {
    const id = block.dataset.instance;
    const path = [...scope, id];
    const kind = freezeMembership(path)?.kind;
    const frozen = kind === "direct" || kind === "inherited" ? kind : "";
    if (frozen === (block.dataset.frozen ?? "")) continue;
    if (frozen) block.dataset.frozen = frozen;
    else delete block.dataset.frozen;
    showEquipmentState(block, equipmentState(graph.instances[id].definition, path), true);
  }
  if (identityTarget) showIdentity();
}

function freezeFields(path) {
  const control = button("Freeze", () => {
    if (!run || busy || singleSelection() !== path.at(-1) || !samePath(scope, path.slice(0, -1))) return;
    const membership = freezeMembership(path);
    if (membership && membership.kind !== "direct") return;
    const frozen = !membership;
    command("freeze", { instance: path, generation: run.snapshot.generation, frozen }, (snapshot) =>
      message(`${frozen ? "Froze" : "Unfroze"} ${namePath(path)} at ${numericText(snapshot.time)} s.`));
  });
  control.id = "freeze-block";
  control.setAttribute("aria-describedby", "freeze-block-status");
  control.addEventListener("keydown", protectDialogKeys);
  const status = element("p", undefined, "freeze-status");
  status.id = "freeze-block-status";
  status.setAttribute("role", "status");
  const field = element("div", undefined, "actions freeze-actions");
  field.append(control, status);
  inspector.append(field);
}

function updateFreezeFields() {
  const choice = singleSelection();
  const membership = run && choice !== null ? freezeMembership([...scope, choice]) : null;
  const control = byId("freeze-block");
  if (control && run) {
    const kind = membership?.kind;
    const caption = kind === "direct" ? "Unfreeze" : "Freeze";
    if (control.textContent !== caption) control.textContent = caption;
    control.disabled = busy || kind === "inherited" || kind === "contains";
    const label = kind === "inherited" ? `Frozen by ${namePath(membership.target)}.`
      : kind === "contains" ? `Unfreeze ${namePath(membership.target)} first.`
      : kind === "direct" ? "Frozen at an accepted boundary." : "";
    const status = byId("freeze-block-status");
    if (status.textContent !== label) status.textContent = label;
  }
  return membership;
}

function showEquipmentState(block, { status, fraction }, appearanceChanged = false) {
  if (status === (block.dataset.equipmentStatus ?? "") && !appearanceChanged) return;
  if (status) block.dataset.equipmentStatus = status;
  else delete block.dataset.equipmentStatus;
  const name = block.querySelector(".block-name");
  block.querySelector(".equipment-state-mark")?.setAttribute("d", equipmentStateMarks[status] ?? equipmentStateMarks.Unknown);
  const tank = block.querySelector('[data-equipment-symbol="tank"]');
  if (tank) showTankLevel(tank, fraction);
  const detail = equipmentDescription(block.dataset);
  if (presentation === "compact" || detail) {
    name.removeAttribute("title");
    name.setAttribute("aria-label", block.dataset.instance + detail);
  } else {
    name.removeAttribute("aria-label");
    name.title = block.dataset.instance;
  }
  for (const port of block.querySelectorAll(".port")) describePort(port);
}

function updateEquipmentStates() {
  const { graph } = currentGraph();
  for (const block of byId("blocks").children) {
    if (!block.dataset.equipmentStatus) continue;
    const id = block.dataset.instance;
    showEquipmentState(block, equipmentState(graph.instances[id].definition, [...scope, id]));
  }
  const field = byId("equipment-state");
  const chosen = singleSelection();
  if (field && chosen !== null) {
    const { status } = equipmentState(graph.instances[chosen].definition, [...scope, chosen]);
    if (field.textContent !== status) field.textContent = status;
  }
  if (identityTarget) showIdentity();
}

function showBlockAppearance(block, id, instance, definition, state = equipmentState(instance.definition, [...scope, id])) {
  const tag = equipmentTag(instance);
  if (tag) block.dataset.equipmentTag = tag;
  else delete block.dataset.equipmentTag;
  const name = block.querySelector(".block-name");
  const compact = presentation === "compact";
  const holder = compact ? name : block.querySelector(".block-type");
  holder.querySelector(".block-icon")?.remove();
  const icon = blockIcon(definition, { compact, relation: block.dataset.comparison, withState: Boolean(run) });
  if (icon) holder.prepend(icon);
  if (compact) name.querySelector(".compact-name").textContent = tag || compactCaption(id, matchingStarter(starterCatalog, definition));
  showEquipmentState(block, state, true);
}

function blockElement(id, instance, position, preview) {
  const compact = presentation === "compact";
  const definition = preview?.definition ?? draft.definitions[instance.definition];
  const block = element("article", undefined, "block");
  block.dataset.instance = id;
  if (isComparison(definition)) {
    const value = preview ? (effectiveParameters(instance, draft.project_variables ?? {}).relation ?? definition.parameters.relation)
      : comparisonReading(draft, [...scope, id], run, isPlayback())?.value;
    block.dataset.comparison = comparisonSymbol(value);
  }
  const disabled = !preview && blockDisabled([...scope, id]);
  if (disabled) block.dataset.disabled = disabledLabel(disabled);
  if (position) moveBlock(block, position);
  const header = element("div", undefined, "block-head");
  const isScope = definition.kind === "built_in" && definition.operation === "scope";
  function selectBlock(event) {
    if (canEdit() && selectionModifier(event)) {
      toggleBlock(id);
      return;
    }
    setSelection(new Set([id]));
    if (isScope) openScopeWindow(id, definition);
  }
  const name = button(compact ? undefined : id, selectBlock);
  if (isScope) {
    block.classList.add("scope-block");
    block.addEventListener("pointerdown", (event) => {
      scopePress = event.button === 0 && !event.target.closest("button, input")
        ? { block, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
        : null;
    });
    block.addEventListener("click", (event) => {
      const moved = scopePress?.block === block && scopePress.moved;
      scopePress = null;
      if (!event.target.closest("button, input") && !(event.detail > 0 && (moved || suppressBlankClick))) {
        selectBlock(event);
      }
    });
  }
  name.className = "block-name";
  if (compact) name.append(element("span", id, "compact-name"));
  header.append(name);
  if (run === null) {
    const checkbox = element("input");
    checkbox.type = "checkbox";
    checkbox.setAttribute("aria-label", `Select ${identifierLabel(id)}`);
    checkbox.addEventListener("change", () => toggleBlock(id));
    header.append(checkbox);
  }
  const ports = element("div", undefined, "ports");
  const edges = new Map(portEdges.map((edge) => [edge, element("div", undefined,
    edge === "top" || edge === "bottom" ? `edge-ports ${edge}-ports` : undefined)]));
  for (const side of ["inputs", "outputs"]) {
    portNames(definition, side).forEach((name, order) => {
      const edge = portEdge(instance, side, name);
      const control = portButton(side === "inputs" ? "in" : "out", id, instance.definition, name, edge, preview);
      control.dataset.order = order;
      edges.get(edge).append(control);
    });
  }
  ports.append(edges.get("left"), edges.get("right"));
  const top = edges.get("top");
  const bottom = edges.get("bottom");
  const across = Math.max(top.childElementCount, bottom.childElementCount);
  if (across) {
    block.classList.add("vertical-ports");
    block.style.minWidth = `${across * (compact ? 23 : 39) + 12}px`;
  }
  if (edges.get("left").childElementCount) block.dataset.leftPorts = "";
  if (top.childElementCount) {
    block.dataset.topPorts = "";
    block.append(top);
  }
  block.append(header);
  if (!compact) block.append(blockType(definition, instance.definition, block.dataset.comparison));
  block.append(ports);
  if (bottom.childElementCount) block.append(bottom);
  if (preview) showBlockAppearance(block, id, instance, definition, { status: "" });
  else {
    showBlockAppearance(block, id, instance, definition);
    attachDrag(name, id);
  }
  return block;
}

function layoutGeometry(blocks) {
  const scale = surfaceScale();
  const snap = (value) => Math.round(value * 64) / 64;
  return new Map(blocks.map((block) => {
    const rect = block.getBoundingClientRect();
    const inputs = new Map();
    const outputs = new Map();
    for (const port of block.querySelectorAll(".port")) {
      const dot = port.firstElementChild.getBoundingClientRect();
      const table = port.classList.contains("out") ? outputs : inputs;
      table.set(port.dataset.port, { order: Number(port.dataset.order), edge: port.dataset.edge,
        y: snap((dot.top + dot.height / 2 - rect.top) / scale.y) });
    }
    return [block.dataset.instance, {
      width: snap(rect.width / scale.x), height: snap(rect.height / scale.y),
      scope: block.classList.contains("scope-block"), inputs, outputs,
    }];
  }));
}

function positionCards(blocks, layout) {
  for (const block of blocks) moveBlock(block, layout.get(block.dataset.instance));
}

function sizeSurface() {
  const layout = positions(currentGraph().graph);
  // Even at the minimum zoom, the bottom row can scroll clear of the unscaled controls.
  const bottomMargin = Math.max(36, (viewport.clientHeight - viewTools.offsetTop + toolGap) / diagramZoom);
  let width = 0;
  let height = 0;
  let nearLeft = false;
  let nearTop = false;
  for (const block of byId("blocks").children) {
    const { x, y } = layout.get(block.dataset.instance);
    width = Math.max(width, x + block.offsetWidth + fitMargin.x);
    height = Math.max(height, y + block.offsetHeight + bottomMargin);
    nearLeft ||= x < 20 && Object.hasOwn(block.dataset, "leftPorts");
    nearTop ||= y < 20 && Object.hasOwn(block.dataset, "topPorts");
  }
  // Moving a port across the routing threshold must not shift the cards in a padded view.
  let origin;
  if (!blockDrag?.moved) {
    const left = nearLeft ? 24 : 0;
    const top = nearTop ? 24 : 0;
    if (viewPadding && (left !== routeInset.left || top !== routeInset.top)) origin = viewOrigin();
    routeInset = { left, top };
  }
  width = Math.max(width, viewport.clientWidth / diagramZoom - routeInset.left);
  height = Math.max(height, viewport.clientHeight / diagramZoom - routeInset.top);
  if (insertion?.suggested) {
    const { suggested, size } = insertion;
    width = Math.max(width, suggested.x + size.width + fitMargin.x);
    height = Math.max(height, suggested.y + size.height + bottomMargin);
  }
  surface.style.width = `${width}px`;
  surface.style.height = `${height}px`;
  const scaledWidth = (width + routeInset.left) * diagramZoom;
  const scaledHeight = (height + routeInset.top) * diagramZoom;
  if (origin) alignView({ left: origin.x * diagramZoom, top: origin.y * diagramZoom }, scaledWidth, scaledHeight);
  else sizeExtent(scaledWidth, scaledHeight);
  return { width: scaledWidth, height: scaledHeight };
}

function sizeExtent(width, height) {
  const { left, top } = diagramPadding();
  surface.style.left = `${left}px`;
  surface.style.top = `${top}px`;
  diagramExtent.style.width = `${width + (viewPadding?.left ?? 0) + (viewPadding?.right ?? 0)}px`;
  diagramExtent.style.height = `${height + (viewPadding?.top ?? 0) + (viewPadding?.bottom ?? 0)}px`;
}

function svg(tag, attributes) {
  const node = document.createElementNS(svgNamespace, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

function wireData(segments, showGaps) {
  return segments.flatMap((segment) => wireSegments(segment, showGaps)).map(([a, b]) =>
    `M${a.x},${a.y}${a.y === b.y ? `H${b.x}` : `V${b.y}`}`).join(" ");
}

function traceWire(port = tracingPort) {
  tracingPort = port;
  if (!pin) refreshTrace();
}

function refreshTrace() {
  const views = new Set();
  const ports = new Set();
  if (pin) {
    const pathKey = JSON.stringify(scope);
    if (pin.source) projectPin(pin, pathKey);
    const keys = pin.local.get(pathKey) ?? [];
    for (const key of keys) {
      const port = portElements.get(key);
      if (!port) continue;
      ports.add(port);
      const view = key.startsWith("out:") ? wireViews.get(key.slice(4)) : null;
      if (view) views.add(view);
    }
    const status = [];
    if (pin.loading) status.push("Tracing signal…");
    else if (pin.source && !pin.projection.done) status.push("Checking this diagram…");
    if (pin.incomplete) status.push("Part of the signal path is incomplete.");
    if (!pin.loading && pin.projection?.done && !pin.incomplete && !ports.size) {
      status.push("No part of this signal is in this diagram.");
    }
    if (!pin.loading && !pin.source && !pin.incomplete) status.push("This input has no driver.");
    const message = status.join(" ");
    if (byId("pin-status").textContent !== message) byId("pin-status").textContent = message;
  } else {
    const view = wirePorts.get(tracingPort);
    if (view) {
      views.add(view);
      for (const port of view.ports) ports.add(port);
    }
  }
  const equal = (a, b) => a.size === b.size && [...a].every((item) => b.has(item));
  if (equal(views, tracedViews) && equal(ports, tracedPorts)) return;
  for (const view of tracedViews) view.group.classList.remove("traced");
  for (const port of tracedPorts) port.classList.remove("traced");
  for (const view of views) view.group.classList.add("traced");
  for (const port of ports) port.classList.add("traced");
  wires.classList.toggle("tracing", views.size > 0);
  tracedViews = views;
  tracedPorts = ports;
  traceLayer?.remove();
  traceLayer = null;
  if (views.size) {
    traceLayer = svg("g", {});
    for (const view of views) {
      const group = svg("g", { class: view.vector ? "wire-trace vector-net" : "wire-trace" });
      const path = wireData(view.segments, false);
      group.append(svg("path", { class: "wire-halo", d: path }), svg("path", { class: "wire", d: path }));
      for (const marker of view.group.querySelectorAll(".wire-arrow, .wire-junction")) {
        group.append(marker.cloneNode());
      }
      traceLayer.append(group);
    }
    wires.append(traceLayer);
  }
}

function scheduleWires() {
  if (wireFrame) return;
  wireFrame = requestAnimationFrame(() => {
    wireFrame = 0;
    sizeSurface();
    drawWires();
  });
}

function drawWires() {
  if (wireFrame) cancelAnimationFrame(wireFrame);
  wireFrame = 0;
  const moving = blockDrag?.wires;
  if (moving && !moving.size) return;
  const { graph } = currentGraph();
  const origin = surface.getBoundingClientRect();
  const scale = surfaceScale(origin);
  const x = (value) => Math.round((value - origin.left) / scale.x * 64) / 64;
  const y = (value) => Math.round((value - origin.top) / scale.y * 64) / 64;
  const cardRects = new Map(Array.from(byId("blocks").children, (block) => {
    const rect = block.getBoundingClientRect();
    return [block.dataset.instance, {
      left: x(rect.left), right: x(rect.right), top: y(rect.top), bottom: y(rect.bottom),
    }];
  }));
  const anchors = new Map();
  function anchor(key, output) {
    if (!anchors.has(key)) {
      const port = portElements.get(key);
      if (!port) return null;
      const dot = port.firstElementChild.getBoundingClientRect();
      const edge = port.dataset.edge;
      const vertical = edge === "top" || edge === "bottom";
      anchors.set(key, { x: x(vertical ? dot.left + dot.width / 2 : output ? dot.right : dot.left),
        y: y(dot.top + dot.height / 2), edge, card: cardRects.get(port.dataset.instance) });
    }
    return anchors.get(key);
  }
  const connections = [];
  for (const { source, destination } of graph.connections) {
    const output = endpointKey(source);
    if (moving && !moving.has(output)) continue;
    const input = endpointKey(destination);
    const from = anchor(`out:${output}`, true);
    const to = anchor(`in:${input}`, false);
    if (!from || !to) continue;
    const definition = draft.definitions[graph.instances[destination.instance].definition];
    connections.push({ source: output, destination: input, from, to,
      tap: definition.kind === "built_in" && definition.operation === "scope",
      vector: portElements.get(`out:${output}`).classList.contains("vector") });
  }
  const reserved = moving ? [...wireViews].filter(([key]) => !moving.has(key))
    .map(([, view]) => view) : [];
  const cards = [...cardRects.values()];
  const width = fitRoutingWidth(origin.width / scale.x, cards, diagramZoom, fittedView ? viewPadding?.left : 0);
  const nets = routeNets(connections, cards, width, origin.height / scale.y, {
    preview: Boolean(moving), reserved, left: -routeInset.left, top: -routeInset.top,
  });
  const output = [];
  if (!moving) {
    wirePorts = new Map();
    wireViews = new Map();
  }
  for (const net of nets) {
    const group = svg("g", { class: net.vector ? "wire-net vector-net" : "wire-net", "data-source": net.source });
    const path = wireData(net.segments);
    if (path) group.append(svg("path", { class: "wire", d: path }));
    const ports = [portElements.get(`out:${net.source}`)];
    for (const target of net.targets) {
      ports.push(portElements.get(`in:${target.destination}`));
      group.append(svg("polygon", { class: "wire-arrow", "data-destination": target.destination,
        points: arrowPoints(target, net.vector).map(({ x, y }) => `${x},${y}`).join(" ") }));
    }
    for (const joint of net.junctions) {
      group.append(svg("circle", { class: "wire-junction", cx: joint.x, cy: joint.y, r: net.vector ? 3.5 : 3 }));
    }
    const view = { group, ports, source: net.source, segments: net.segments, targets: net.targets, vector: net.vector };
    for (const port of ports) wirePorts.set(port, view);
    if (moving) wireViews.get(net.source)?.group.replaceWith(group);
    else output.push(group);
    wireViews.set(net.source, view);
  }
  if (!moving) wires.replaceChildren(...output);
  if (identityTarget) showIdentity();
  refreshTrace();
}

function updateTools() {
  const inserting = Boolean(insertion?.candidate) && canEdit();
  const placing = Boolean(placement) && canEdit();
  surface.classList.toggle("placing", placing || inserting);
  byId("empty-graph").hidden = placing || inserting || !canEdit() || Boolean(byId("blocks").childElementCount);
  byId("insert-placement").hidden = !inserting;
  if (inserting) {
    const input = targetEndpoint(insertion.target);
    const caption = `Insert ${identifierLabel(insertion.candidate.id)} before ${localPortLabel(input)}.`;
    if (byId("insert-placement-label").textContent !== caption) byId("insert-placement-label").textContent = caption;
    byId("insert-suggested").disabled = !insertion.suggested;
  }
  const repeat = placing && placement.repeat;
  byId("repeat-placement").hidden = !placing;
  const label = byId("repeat-placement-label");
  const caption = placing ? `${repeat ? "Repeat" : "Place"} · ${placement.label}` : "";
  byId("done-placement").textContent = repeat ? "Done" : "Cancel";
  if (label.textContent !== caption) label.textContent = caption;
  const instructions = byId("graph-instructions");
  const help = inserting ? "Choose the suggested position or click a free spot. Hold Space and drag to pan."
    : placing ? "Click blank space or press Enter on the canvas to place. Escape ends placement."
    : run ? `Select a block to inspect ${isPlayback() ? "recorded" : "live"} values. Hold Space and drag the focused canvas to pan. Right-click a port or press Shift+F10 on it to pin a signal.`
      : "Drag block headers to move them or drag blank space to select. Select an output, then an input, to connect. Hold Space and drag the focused canvas to pan. Right-click a port or press Shift+F10 for Pin signal and Port side.";
  if (instructions.textContent !== help) instructions.textContent = help;
  updateHistoryControls();
  updateCanvasControls();
  for (const control of library.querySelectorAll("button[data-kind], button[data-repeat]")) {
    const armed = placement && (placement.repeat ? placement.key === control.dataset.repeat
      : placement.kind === control.dataset.kind && placement.key === control.dataset.key);
    control.setAttribute("aria-pressed", String(Boolean(armed)));
  }
  const enabled = draftControlsAvailable();
  const count = selected.size;
  byId("blocks").classList.toggle("multi-selection", count > 1);
  byId("selection-count").textContent = `${count} selected`;
  byId("select-all").disabled = !enabled || !Object.keys(currentGraph().graph.instances).length;
  byId("group").disabled = !enabled || count === 0;
  const remove = byId("delete-block");
  remove.disabled = !enabled || count === 0;
  remove.textContent = count > 1 ? `Delete ${count} blocks` : count === 1 ? "Delete block" : "Delete";
  for (const block of byId("blocks").children) {
    const included = selected.has(block.dataset.instance);
    block.classList.toggle("selected", included);
    block.querySelector(".block-name").setAttribute("aria-pressed", String(included));
    const checkbox = block.querySelector(".block-head input");
    if (checkbox) {
      checkbox.checked = included;
      checkbox.disabled = !enabled;
    }
  }
  const key = pendingWire && `out:${endpointKey(pendingWire)}`;
  for (const [port, control] of portElements) control.classList.toggle("pending", key === port);
}

function render() {
  if (!diagramVisible()) workspace.hidden = false;
  try { renderDiagram(); }
  finally { workspace.hidden = !diagramVisible(); }
  updatePanel();
}

function renderDiagram() {
  closePortActions();
  shapeFor = portShapes(draft.definitions);
  const { graph, definitionId } = currentGraph();
  renderPath();
  byId("edit-toggle").hidden = run !== null;
  byId("blocks-toggle").hidden = run !== null;
  if (!run) showLibrary(definitionId);
  portElements = new Map();
  hoveredPort = null;
  tracingPort = null;
  identityHover = null;
  identityTarget = null;
  surface.classList.toggle("compact-diagram", presentation === "compact");
  const layout = positions(graph);
  const blocks = entries(graph.instances).map(([id, instance]) => blockElement(id, instance, layout.get(id)));
  byId("blocks").replaceChildren(...blocks);
  syncInspector();
  if (blocks.some((block) => !layout.has(block.dataset.instance))) {
    const complete = arrangeGraph(graph, layoutGeometry(blocks), layout);
    layouts[presentation].set(graph, complete);
    positionCards(blocks, complete);
  }
  sizeSurface();
  drawWires();
  updateFrozenCards();
  updateTools();
  renderInspector();
}

const samePath = (a, b) => a.length === b.length && a.every((part, index) => part === b[index]);

const sineHints = new Map([["frequency", { unit: "Hz" }], ["phase", { unit: "rad" }]]);
const timerHints = new Map([["duration", { unit: "s" }]]);
const draftOnlyParameters = new Set(["transport_delay", "unit_delay", "hysteresis_relay", "sr_latch", "on_delay_timer"]);

function numberField(parent, path, name, start, placeholder, change, hint) {
  const member = identifierLabel(name);
  const caption = hint?.unit ? `${member} (${hint.unit})` : member;
  const label = element("label", undefined, "inspect-value");
  const title = element("span", hint?.label ?? caption, "parameter-caption");
  if (hint?.label) title.append(element("small", caption));
  label.append(title);
  const field = element("input");
  field.type = "number";
  field.step = "any";
  const textValue = (number) => number === undefined ? "" : Object.is(number, -0) ? "-0" : String(number);
  field.value = textValue(start);
  field.placeholder = placeholder === undefined ? "" : String(placeholder);
  field.setAttribute("aria-label", `${path} ${caption}` + (hint?.label ? ` · ${hint.label}` : ""));
  field.readOnly = !change;
  if (change) field.addEventListener("change", async () => {
    const before = field.dataset.parameterConfirmed ?? textValue(start);
    if (field.validity.badInput || (field.value && !Number.isFinite(field.valueAsNumber))) {
      message("Enter a finite number.", true);
      field.value = before;
      return;
    }
    const value = field.value === "" ? undefined : field.valueAsNumber;
    if (await change(value, field)) start = value;
    else field.value = before;
  });
  label.append(field);
  parent.append(label);
  return field;
}

function draftFields(title, table, overrides, optional, description, fields = entries(table), hints, bindingPath) {
  if (!fields.length) return;
  inspector.append(element("h3", title), element("p", description));
  for (const [name, value] of fields) {
    const reading = bindingPath ? draftParameterReading(draft, bindingPath, name) : null;
    if (reading?.owner && !ownedParameter(reading.owner, bindingPath, name)) {
      const bound = numberField(inspector, title, name, reading.value, undefined, undefined, hints?.get(name));
      labelBoundField(bound, reading.owner);
      continue;
    }
    const current = Object.hasOwn(overrides, name) ? overrides[name] : undefined;
    const field = numberField(inspector, title, name, current, optional ? value : undefined, (number) => {
      if (!canEdit()) return false;
      const previous = Object.hasOwn(overrides, name) ? overrides[name] : undefined;
      if (Object.is(number, previous)) return true;
      if (number === undefined && !optional) {
        message("Enter a numeric default.", true);
        return false;
      }
      const before = beforeDraftEdit();
      if (number === undefined) {
        delete overrides[name];
      } else {
        setEntry(overrides, name, number);
        if (!optional) {
          const otherTitle = title.replace("Definition", "Instance");
          for (const input of inspector.querySelectorAll("[data-default-group]")) {
            if (input.dataset.defaultGroup === otherTitle && input.dataset.member === name) {
              input.placeholder = String(number);
            }
          }
        }
      }
      recordDraftEdit(before, optional ? "edit instance value" : "edit definition default", { topologyChanged: false });
      message("Updated the draft.");
      return true;
    }, hints?.get(name));
    if (optional) {
      field.dataset.defaultGroup = title;
      field.dataset.member = name;
    }
  }
}

const ownedParameter = (owner, path, member) =>
  owner.kind === "subsystem_parameter" && owner.member === member && samePath(owner.instance, path);

function labelBoundField(field, owner) {
  field.readOnly = true;
  const source = owner.kind === "project_variable" ? `project variable ${identifierLabel(owner.name)}`
    : `subsystem parameter ${namePath(owner.instance)} / ${identifierLabel(owner.member)}`;
  parameterNote(field, `Bound to ${source}`);
}

function parameterNote(field, text) {
  const status = element("small", text, "parameter-owner");
  status.id = `parameter-note-${inspector.childElementCount}`;
  field.setAttribute("aria-describedby", status.id);
  const label = field.closest("label");
  label.classList.add("inspect-value-with-note");
  label.append(status);
}

function variableBindings(path, instance, definition) {
  const variables = draft.project_variables ?? {};
  const refs = Object.entries(instance.parameter_refs ?? {});
  const enclosing = currentGraph().definition;
  const members = Object.keys(definition.parameters).filter(member => enclosingParameter(enclosing, path.at(-1), member) === undefined);
  if (!members.length || !Object.keys(variables).length || (run && !refs.length)) return;
  const panel = element("details", undefined, "parameter-bindings");
  panel.id = "parameter-bindings";
  panel.append(element("summary", "Project variable bindings"));
  const apply = (member, name) => {
    if (!canvasActionsAvailable() || insertion || singleSelection() !== path.at(-1)
        || !samePath(scope, path.slice(0, -1)) || currentGraph().graph.instances[path.at(-1)] !== instance
        || !members.includes(member) || parameterOwner(instance, member) === name) return;
    const before = beforeDraftEdit();
    setParameterReference(instance, member, name, variables);
    recordDraftEdit(before, name === undefined ? "detach project variable" : "bind project variable", { topologyChanged: false });
    updateComparisonCards();
    renderInspector();
    byId(panel.id).open = true;
    byId("bind-parameter-member").value = member;
    byId("bind-parameter-member").focus({ preventScroll: true });
    message(name === undefined ? `Detached ${identifierLabel(member)} as a literal override.`
      : `Bound ${identifierLabel(member)} to ${identifierLabel(name)}.`);
  };
  if (refs.length) {
    const list = element("ul");
    for (const [member, name] of refs) {
      const item = element("li", `${identifierLabel(member)} · ${identifierLabel(name)}`);
      if (!run) {
        const detach = button("Detach", () => apply(member, undefined));
        detach.setAttribute("aria-label", `Detach ${identifierLabel(member)} from ${identifierLabel(name)}`);
        detach.addEventListener("keydown", protectDialogKeys);
        item.append(detach);
      }
      list.append(item);
    }
    panel.append(list);
  }
  if (!run) {
    const choices = Object.keys(variables);
    const fields = element("div", undefined, "parameter-binding-fields");
    function picker(caption, id, names) {
      const label = element("label", caption);
      const select = element("select");
      select.id = id;
      for (const name of names) {
        const option = element("option", identifierLabel(name));
        option.value = name;
        select.append(option);
      }
      label.append(select);
      fields.append(label);
      return select;
    }
    const member = picker("Parameter", "bind-parameter-member", members);
    const variable = picker("Project variable", "bind-parameter-variable", choices.sort());
    const attach = button("Bind", () => apply(member.value, variable.value));
    attach.id = "bind-project-variable";
    attach.addEventListener("keydown", protectDialogKeys);
    fields.append(attach);
    panel.append(fields);
  }
  inspector.append(panel);
}

function showObservedParameter(path, member, record, hints) {
  const key = observationKey(path, member);
  const own = ownedParameter(record.owner, path, member);
  const field = numberField(inspector, "Runtime parameter", member, record.value, undefined,
    own ? (value, control) => {
      const latest = run?.parameterReadings.get(key);
      if (value === undefined || !Number.isFinite(value) || !latest?.active || latest.blocker
          || busy || run.snapshot.mode !== "paused") return false;
      return command("parameter", { instance: path, member, value, generation: Number(control.dataset.parameterGeneration) });
    } : undefined, hints?.get(member));
  if (!own) labelBoundField(field, record.owner);
  field.dataset.parameterObservation = key;
  if (own) {
    field.classList.add("runtime-exposed-parameter");
    parameterNote(field, "");
  }
}

function updateBoundParameters() {
  if (!run) return;
  if (run.parameterReadings.size) updateComparisonCards();
  const comparison = byId("runtime-comparison-relation");
  if (comparison) {
    const path = [...scope, singleSelection()];
    const text = comparisonCaption(comparisonReading(draft, path, run, isPlayback())?.value);
    if (comparison.textContent !== text) comparison.textContent = text;
  }
  for (const field of inspector.querySelectorAll("[data-parameter-observation]")) {
    const record = run.parameterReadings.get(field.dataset.parameterObservation);
    if (!record) continue;
    const value = Object.is(record.value, -0) ? "-0" : String(record.value);
    const generation = String(run.snapshot.generation);
    const writableOwner = field.classList.contains("runtime-exposed-parameter");
    const locked = writableOwner && (busy || run.snapshot.mode !== "paused" || !record.active || Boolean(record.blocker));
    if (field.dataset.parameterConfirmed !== value || field.dataset.parameterGeneration !== generation
        || (locked && !field.readOnly)) {
      field.value = value;
      field.dataset.parameterConfirmed = value;
      field.dataset.parameterGeneration = generation;
    }
    if (writableOwner) {
      field.readOnly = locked;
      const status = byId(field.getAttribute("aria-describedby"));
      const blocker = record.blocker;
      const target = blocker && `${namePath(blocker.instance)} / ${identifierLabel(blocker.member)}`;
      const text = !record.active ? "Inactive."
        : blocker?.kind === "frozen" ? `${target} is held by ${namePath(blocker.frozen_by)}.`
        : blocker ? `${target} is fixed for this run.` : "";
      if (status.textContent !== text) status.textContent = text;
      status.hidden = !text;
    }
  }
}

function comparisonCaption(code) {
  if (code === undefined) return "Unavailable";
  const relation = comparisonRelation(code);
  return relation ? `${relation[0]} · ${relation[1]}` : "Invalid relation";
}

function comparisonFields(path, instance, definition, disabled) {
  const reading = comparisonReading(draft, path, run, isPlayback());
  const defaults = definition.parameters;
  if (run) {
    const label = element("label", "Relation", "inspect-value");
    const output = element("output", comparisonCaption(reading?.value));
    output.id = "runtime-comparison-relation";
    label.append(output);
    inspector.append(label);
    if (!disabled && reading?.value !== undefined) inspector.append(element("p", "The comparison relation is fixed for this run."));
    if (reading?.owner) labelBoundField(output, reading.owner);
    return;
  }
  const addChoice = (caption, id, table, optional, owner) => {
    const label = element("label", caption, "inspect-value comparison-choice");
    const select = element("select");
    select.id = id;
    const value = owner ? reading.value : table.relation;
    const option = (caption, value) => {
      const item = element("option", caption);
      item.value = value;
      select.append(item);
    };
    if (optional && !owner) option(`Use default (${comparisonRelation(defaults.relation)?.[0] ?? "?"})`, "");
    for (const [code] of comparisonRelations.entries()) option(comparisonCaption(code), code);
    if ((!optional || owner || value !== undefined) && !comparisonRelation(value)) {
      option("Invalid relation", "invalid");
      select.lastElementChild.disabled = true;
    }
    select.value = comparisonRelation(value) ? String(value) : value === undefined && optional && !owner ? "" : "invalid";
    select.disabled = Boolean(owner);
    select.addEventListener("change", () => {
      if (!canEdit() || owner) return;
      const next = select.value === "" ? undefined : Number(select.value);
      if ((next !== undefined && !comparisonRelation(next)) || next === table.relation) return;
      const before = beforeDraftEdit();
      if (next === undefined) delete table.relation;
      else table.relation = next;
      recordDraftEdit(before, optional ? "edit instance relation" : "edit default relation", { topologyChanged: false });
      updateComparisonCards();
      renderInspector();
      byId(id).focus({ preventScroll: true });
      message("Updated the comparison relation.");
    });
    label.append(select);
    inspector.append(label);
    if (owner) labelBoundField(select, owner);
  };
  addChoice("Instance relation", "instance-comparison-relation", instance.parameters, true, reading?.owner);
  addChoice("Definition relation", "default-comparison-relation", defaults, false, null);
}

function driver(path, id, port) {
  const { graph, definition } = graphAt(path);
  const connection = graph.connections.find(({ destination }) =>
    destination.instance === id && destination.port === port);
  if (connection) {
    const { instance, port } = connection.source;
    const shape = shapeFor(graph.instances[instance].definition, "outputs", port);
    return { path: [...path, instance], member: port, shape };
  }
  if (!definition) return null;
  for (const [exposed, targets] of entries(definition.bindings.inputs)) {
    if (targets.some((target) => target.instance === id && target.port === port)) {
      return driver(path.slice(0, -1), path[path.length - 1], exposed);
    }
  }
  return null;
}

function openScopeWindow(id, definition) {
  const path = [...scope, id];
  const key = JSON.stringify(path);
  const existing = scopeWindows.get(key);
  if (existing && !existing.window.closed) {
    existing.window.focus();
    return;
  }
  const child = window.open("/editor/scope", "_blank");
  if (!child) {
    message("The browser blocked the Scope tab. Allow pop-ups for this site and open Scope again.", true);
    return;
  }
  const channels = [];
  const unconnected = [];
  for (const name of portNames(definition, "inputs")) {
    const source = driver(scope, id, name);
    if (source) {
      if (typeof source.shape === "number") {
        laneNames(source.member, source.shape).forEach((member, index) => channels.push({
          channel: name, lane: index + 1, source: { instance: source.path, member },
        }));
      } else {
        channels.push({ channel: name, source: { instance: source.path, member: source.member } });
      }
    } else {
      unconnected.push(identifierLabel(name));
    }
  }
  scopeWindows.set(key, { window: child, title: `Scope · ${namePath(path)}`, path, channels, unconnected, ready: false });
}

function sendScope(view) {
  const observer = run ? {
    id: run.id, credential: run.observer, generation: run.snapshot.generation,
  } : retainedObserver;
  const connected = view.channels.length > 0;
  const status = !connected ? "Connect a signal to a scope input to plot it."
    : !observer ? "Create a run for this draft to see accepted samples."
    : view.unconnected.length ? `Unconnected: ${view.unconnected.join(", ")}.`
    : "";
  const data = { type: "rt-sym-scope-config", revision: ++playbackMessage,
    title: view.title, status, channels: view.channels, scopePath: view.path,
    awaitingRun: Boolean(run?.restartPending), cursor: editorPlaybackCursor() };
  if (observer && connected) {
    data.runId = observer.id;
    data.credential = observer.credential;
    data.generation = observer.generation;
  }
  view.window.postMessage(data, location.origin);
}

function sendScopeWindows() {
  for (const [key, view] of scopeWindows) {
    if (view.window.closed) scopeWindows.delete(key);
    else if (view.ready) sendScope(view);
  }
}

function invalidateScope(child) {
  child.postMessage({ type: "rt-sym-scope-invalidated", revision: ++playbackMessage }, location.origin);
}

function editorPlaybackCursor() {
  const { session, generation, frame, mode } = playback.view;
  return run && session === run && generation === run.snapshot.generation && !run.restartPending
    ? { generation, frame, mode } : null;
}

function draftChanged(modelChanged, topologyChanged, { replacing = false } = {}) {
  draftRevision += 1;
  if (!replacing) scenarios.draftChanged(modelChanged);
  if (modelChanged) experiment.draftChanged();
  clearDiagramCheck();
  if (topologyChanged) clearPin();
  if (!modelChanged) return;
  pruneNavigation();
  wireDrag = null;
  retainedObserver = null;
  for (const view of scopeWindows.values()) {
    if (!view.window.closed) {
      invalidatedScopeWindows.add(view.window);
      invalidateScope(view.window);
    }
  }
  scopeWindows.clear();
}

window.addEventListener("message", (event) => {
  if (event.origin !== location.origin || event.data?.type !== "rt-sym-scope-ready") return;
  for (const view of scopeWindows.values()) {
    if (view.window === event.source) {
      view.ready = true;
      sendScope(view);
      return;
    }
  }
  if (invalidatedScopeWindows.has(event.source)) invalidateScope(event.source);
});

function selectedBlockReadings() {
  const chosen = singleSelection();
  if (chosen === null) return [];
  const { graph } = currentGraph();
  const { definition: id } = graph.instances[chosen];
  const definition = draft.definitions[id];
  const path = [...scope, chosen];
  const disabled = blockDisabled(path);
  const inputsInactive = disabled && (!disabled.direct || disabled.mode === "zero");
  const readings = [];
  function add(kind, label, instance, member, inactive) {
    readings.push({ kind, label, selector: instance ? { instance, member } : null, inactive });
  }
  for (const port of portNames(definition, "inputs")) {
    const source = driver(scope, chosen, port);
    if (typeof source?.shape === "number") {
      laneNames(source.member, source.shape).forEach((member, index) =>
        add("signals", `Input ${identifierLabel(port)} lane ${index + 1}`, source.path, member, inputsInactive));
    } else {
      add("signals", `Input ${identifierLabel(port)}`, source?.path, source?.member, inputsInactive);
    }
  }
  for (const port of portNames(definition, "outputs")) {
    const shape = shapeFor(id, "outputs", port);
    if (typeof shape === "number") {
      laneNames(port, shape).forEach((member, index) =>
        add("signals", `Output ${identifierLabel(port)} lane ${index + 1}`, path, member, disabled && !disabled.direct));
    } else {
      add("signals", `Output ${identifierLabel(port)}`, path, port, disabled && !disabled.direct);
    }
  }
  for (const name of Object.keys(definition.initial_state)) {
    add("states", `State ${identifierLabel(name)}`, path, name, disabled);
  }
  return readings;
}

function refreshEditorFrame() {
  const frame = run && isPlayback() && !run.restartPending && !journalVisible && !mimicVisible ? playback.view.frame : null;
  const selectors = { signals: [], states: [] };
  if (frame && panelVisible) {
    selectors.signals = instruments.flatMap(({ selector }) => selector ? [selector] : []);
  } else if (frame) {
    for (const { kind, selector, inactive } of selectedBlockReadings()) {
      if (selector && !inactive) selectors[kind].push(selector);
    }
    const { graph } = currentGraph();
    for (const [id, instance] of Object.entries(graph.instances)) {
      const definition = draft.definitions[instance.definition];
      const binding = equipmentBinding(definition);
      if (!binding || !bindingAvailable(instance.definition, binding)) continue;
      const path = [...scope, id];
      const disabled = blockDisabled(path);
      if (disabled && (!disabled.direct || binding.kind === "state")) continue;
      selectors[binding.kind === "state" ? "states" : "signals"].push({ instance: path, member: binding.member });
    }
  }
  const key = frame ? JSON.stringify([panelVisible, selectors]) : null;
  frameProjection.update(run, frame, key, selectors);
}

function updateSelectedReadings() {
  const values = byId("selected-live");
  if (!run || !values) return;
  if (run.restartPending) {
    values.replaceChildren();
    return;
  }
  const historical = isPlayback();
  const status = byId("selected-frame-status");
  if (status) {
    status.textContent = projectionError ? `Recorded readings unavailable. ${projectionError.message}`
      : projectionPending ? "Reading the selected frame…" : "";
    status.hidden = !status.textContent;
  }
  values.replaceChildren();
  for (const { kind, label, selector, inactive } of selectedBlockReadings()) {
    const key = selector && observationKey(selector.instance, selector.member);
    const reading = historical && !inactive && key ? recorded?.[kind].get(key) : null;
    const value = historical ? reading?.value
      : key ? run.readings?.[kind === "signals" ? "output" : "state"].get(key) : undefined;
    const title = inactive ? `${label} · Inactive` : label;
    const text = historical && (inactive || reading?.unavailable === "inactive") ? "Inactive"
      : reading?.unavailable === "state_not_recorded" ? "State not recorded"
      : reading?.unavailable ? "Unavailable" : numericText(value);
    const detail = element("dd", text);
    if (Number.isFinite(value)) detail.title = exactControlNumber(value);
    values.append(element("dt", title), detail);
  }
}

function showSampledSignalSummary(path, instance, definition) {
  inspector.append(element("h3", "Sample table"));
  const summary = element("dl", undefined, "live-values");
  const overrides = { ...effectiveParameters(instance, draft.project_variables ?? {}) };
  for (const name of Object.keys(definition.parameters)) {
    const reading = draftParameterReading(draft, path, name);
    if (reading?.owner) setEntry(overrides, name, reading.value);
  }
  const sample = { ...definition.parameters, ...overrides };
  try {
    const { mode, rows } = sampledSignalData(sample);
    const start = rows[0][0];
    const end = rows.at(-1)[0];
    const endpoints = numericText(start) === numericText(end) ? [String(start), String(end)]
      : [numericText(start), numericText(end)];
    const span = rows.length === 1 ? `${endpoints[0]} s` : `${endpoints[0]} to ${endpoints[1]} s`;
    const count = Object.keys(overrides).length;
    for (const [name, value] of [["Interpolation", mode], ["Points", String(rows.length)],
      ["Time span", span], ["Overrides", count ? `${count} active` : "None"]]) {
      summary.append(element("dt", name), element("dd", value));
    }
    inspector.append(summary);
  } catch (error) {
    inspector.append(element("p", error.message));
  }
  if (run) {
    inspector.append(element("p", "Sample table settings are fixed for this run."));
    for (const name of Object.keys(overrides)) {
      const record = run.parameterReadings.get(observationKey(path, name));
      if (record) showObservedParameter(path, name, record);
    }
    updateBoundParameters();
  } else {
    for (const name of Object.keys(overrides)) {
      const reading = draftParameterReading(draft, path, name);
      if (reading.owner) labelBoundField(numberField(inspector, "Instance parameter", name, reading.value), reading.owner);
    }
    inspector.append(editDefinitionButton(instance.definition, definition));
  }
}

function closeSymbols(event) {
  rememberDialogTap(event);
  symbolDialog.close();
  byId("symbol-choices").replaceChildren();
  if (event) {
    updateTools();
    byId("equipment-symbol")?.focus({ preventScroll: true });
  }
}

symbolDialog.addEventListener("keydown", protectDialogKeys);
symbolDialog.addEventListener("cancel", event => {
  event.preventDefault();
  closeSymbols(event);
});
byId("close-symbols").addEventListener("click", closeSymbols);

function symbolPicker(id, instance, definition, change) {
  const trigger = button(undefined, open);
  trigger.id = "equipment-symbol";
  trigger.disabled = !canvasActionsAvailable() || Boolean(insertion);
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.addEventListener("keydown", protectDialogKeys);
  const relation = isComparison(definition) ? comparisonSymbol(comparisonReading(draft, [...scope, id])?.value) : undefined;
  const preview = symbol => blockIcon(definition, { compact: true, relation, symbol });
  const current = () => trigger.isConnected && canvasActionsAvailable() && !insertion && singleSelection() === id
    && currentGraph().graph.instances[id] === instance && draft.definitions[instance.definition] === definition;

  function refresh() {
    const value = equipmentSymbol(definition);
    const name = equipmentSymbols.get(value) ?? "Default";
    trigger.setAttribute("aria-label", `Equipment symbol · ${name}`);
    const arrow = svg("svg", { class: "icon chevron", viewBox: "0 0 24 24", "aria-hidden": "true" });
    arrow.append(svg("path", { d: "m9 18 6-6-6-6" }));
    trigger.replaceChildren(preview(value), element("span", name), arrow);
  }

  function open(event) {
    if (!current()) return;
    endRepeatedPlacement();
    closePortActions();
    rememberDialogTap(event);
    const revision = draftRevision;
    const previous = equipmentSymbol(definition);
    byId("symbol-definition").textContent = instance.definition;
    const choices = byId("symbol-choices");
    for (const [value, name] of [["", "Default"], ...equipmentSymbols]) {
      const tile = button(undefined, event => {
        if (!symbolDialog.open || !tile.isConnected) return;
        closeSymbols(event);
        if (value === previous || revision !== draftRevision || !current()) return;
        change(value, previous);
        refresh();
      });
      tile.dataset.symbol = value;
      tile.setAttribute("aria-pressed", String(value === previous));
      tile.append(preview(value), element("span", name));
      if (value === previous) {
        tile.autofocus = true;
        const check = svg("svg", { class: "icon", viewBox: "0 0 24 24", "aria-hidden": "true" });
        check.append(svg("path", { d: "M20 6 9 17l-5-5" }));
        tile.append(check);
      }
      choices.append(tile);
    }
    symbolDialog.showModal();
    updateTools();
  }
  refresh();
  return trigger;
}

function appearanceFields(id, instance, definition) {
  const symbol = equipmentSymbol(definition);
  const tag = equipmentTag(instance);
  const caption = ({ kind, member }) => `${kind === "output" ? "Output" : "State"} ${identifierLabel(member)}`;
  inspector.append(element("h3", "Appearance"));
  if (run) {
    const values = element("dl", undefined, "live-values equipment-values");
    values.append(element("dt", "Equipment symbol"), element("dd", equipmentSymbols.get(symbol) ?? "Default"),
      element("dt", "Equipment tag"), element("dd", tag || "—"));
    if (supportsEquipmentState(symbol)) {
      const binding = equipmentBinding(definition);
      const status = element("dd", equipmentState(instance.definition, [...scope, id]).status);
      status.id = "equipment-state";
      values.append(element("dt", "State source"), element("dd", binding ? caption(binding) : "Unbound"));
      if (symbol === "tank") {
        const scale = tankScale(definition);
        const range = scale ? `${scale.minimum} to ${scale.maximum}${scale.unit ? ` ${scale.unit}` : ""}` : "Unset";
        values.append(element("dt", "Display range"), element("dd", range));
      }
      values.append(element("dt", "Equipment state"), status);
    }
    inspector.append(values);
    return;
  }
  function apply(owner, field, value, label) {
    const before = beforeDraftEdit();
    if (field === "binding") setEquipmentBinding(owner, value);
    else setAppearance(owner, field, value);
    const { graph } = currentGraph();
    for (const block of byId("blocks").children) {
      const name = block.dataset.instance;
      const placed = graph.instances[name];
      if (owner === definition ? placed.definition === instance.definition : name === id) {
        showBlockAppearance(block, name, placed, definition);
      }
    }
    recordDraftEdit(before, label, { modelChanged: false, appearanceOnly: true });
    showIdentity();
  }
  const symbolField = symbolPicker(id, instance, definition, (value, previous) => {
    apply(definition, "symbol", value, "change equipment symbol");
    const saved = libraryEntry(instance.definition);
    if (saved) {
      saved.querySelector(".block-icon")?.remove();
      const icon = blockIcon(definition);
      if (icon) saved.prepend(icon);
    }
    if (supportsEquipmentState(value) && !supportsEquipmentState(previous)) fillBindings();
    bindingLabel.hidden = statusLabel.hidden = !supportsEquipmentState(value);
    status.textContent = equipmentState(instance.definition, [...scope, id]).status;
    showTankScaleFields();
    message("Updated the shared equipment symbol.");
  });
  const tagField = element("input");
  tagField.type = "text";
  tagField.id = "equipment-tag";
  tagField.value = tag;
  tagField.setAttribute("aria-description", "One line, up to 24 characters.");
  const tagError = "Enter an equipment tag on one line using up to 24 characters.";
  function commitTag() {
    const previous = equipmentTag(instance);
    const value = equipmentTagValue(tagField.value);
    if (value === null || !canEdit()) {
      tagField.value = previous;
      if (value === null) message(tagError, true);
      return;
    }
    tagField.value = value;
    if (value === previous) return;
    apply(instance, "tag", value, "change equipment tag");
    message("Updated the equipment tag.");
  }
  tagField.addEventListener("change", commitTag);
  tagField.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      commitTag();
    }
  });
  tagField.addEventListener("paste", (event) => {
    const pasted = event.clipboardData?.getData("text/plain");
    if (pasted === undefined) return;
    const { value, selectionStart, selectionEnd } = tagField;
    if (equipmentTagValue(value.slice(0, selectionStart) + pasted + value.slice(selectionEnd)) === null) {
      event.preventDefault();
      message(tagError, true);
    }
  });
  for (const [caption, control] of [["Equipment symbol", symbolField], ["Equipment tag", tagField]]) {
    const label = element("label", caption, "inspect-value");
    label.append(control);
    inspector.append(label);
  }
  const bindingLabel = element("label", "State source", "inspect-value");
  const bindingField = element("select");
  bindingField.id = "equipment-binding";
  const options = new Map();
  const valueOf = ({ kind, member }) => JSON.stringify([kind, member]);
  const addBinding = (binding, missing = false) => {
    const option = element("option", binding ? `${caption(binding)}${missing ? " (unavailable)" : ""}` : "Unbound");
    option.value = binding ? valueOf(binding) : "";
    options.set(option.value, binding);
    bindingField.append(option);
  };
  function fillBindings() {
    options.clear();
    bindingField.replaceChildren();
    addBinding(null);
    for (const member of portNames(definition, "outputs")) {
      if (shapeFor(instance.definition, "outputs", member) === "scalar") addBinding({ kind: "output", member });
    }
    if (definition.kind !== "subsystem") {
      for (const member of Object.keys(definition.initial_state).sort()) addBinding({ kind: "state", member });
    }
    const binding = equipmentBinding(definition);
    if (binding && !options.has(valueOf(binding))) addBinding(binding, true);
    bindingField.value = binding ? valueOf(binding) : "";
  }
  if (supportsEquipmentState(symbol)) fillBindings();
  bindingField.addEventListener("change", () => {
    const previous = equipmentBinding(definition);
    const previousValue = previous ? valueOf(previous) : "";
    const value = bindingField.value;
    if (!canEdit() || !supportsEquipmentState(equipmentSymbol(definition)) || !options.has(value)) {
      bindingField.value = previousValue;
      return;
    }
    if (value === previousValue) return;
    const next = options.get(value);
    if (next && !bindingAvailable(instance.definition, next)) {
      bindingField.value = previousValue;
      return;
    }
    apply(definition, "binding", next, "change equipment state source");
    status.textContent = equipmentState(instance.definition, [...scope, id]).status;
    showTankScaleFields();
    message("Updated the shared equipment state source.");
  });
  const statusLabel = element("p", "Equipment state · ");
  const status = element("span", equipmentState(instance.definition, [...scope, id]).status);
  status.id = "equipment-state";
  bindingLabel.hidden = statusLabel.hidden = !supportsEquipmentState(symbol);
  bindingLabel.append(bindingField);
  statusLabel.append(status);
  inspector.append(bindingLabel, statusLabel);

  const scaleForm = element("form");
  scaleForm.id = "tank-scale";
  const fields = element("fieldset");
  fields.append(element("legend", "Tank display range"));
  const inputs = new Map();
  for (const [field, text] of [["minimum", "Minimum"], ["maximum", "Maximum"], ["unit", "Unit (optional)"]]) {
    const label = element("label", text, "inspect-value");
    const input = element("input");
    input.type = "text";
    input.id = `tank-${field}`;
    input.setAttribute("aria-describedby", "tank-scale-status");
    input.addEventListener("input", () => { notice.textContent = ""; });
    inputs.set(field, input);
    label.append(input);
    fields.append(label);
  }
  const save = element("button", "Save range");
  save.type = "submit";
  save.id = "save-tank-scale";
  const clear = button("Clear range", () => saveScale(null));
  clear.id = "clear-tank-scale";
  const actions = element("div", undefined, "actions");
  actions.append(save, clear);
  const notice = element("p");
  notice.id = "tank-scale-status";
  notice.setAttribute("role", "status");
  fields.append(actions, notice);
  scaleForm.append(fields);
  inspector.append(scaleForm);

  function showTankScaleFields() {
    scaleForm.hidden = equipmentSymbol(definition) !== "tank";
    const saved = definition.appearance?.tank_scale;
    for (const [key, input] of inputs) input.value = typeof saved?.[key] === "string" ? saved[key] : "";
    clear.disabled = !Object.hasOwn(definition.appearance ?? {}, "tank_scale");
    notice.textContent = clear.disabled || tankScale(definition) ? "" : "The saved display range is invalid.";
  }
  function saveScale(scale) {
    if (!canEdit() || !scaleForm.isConnected || equipmentSymbol(definition) !== "tank") return;
    const saved = definition.appearance?.tank_scale;
    if (scale && tankScale(definition) && [...inputs.keys()].every(key => scale[key] === saved[key])) return;
    apply(definition, "tank_scale", scale, scale ? "change tank display range" : "clear tank display range");
    showTankScaleFields();
  }
  scaleForm.addEventListener("submit", event => {
    event.preventDefault();
    const scale = Object.fromEntries([...inputs].map(([key, input]) => [key, input.value]));
    if (!scale.unit) delete scale.unit;
    try {
      parseTankScale(scale);
      saveScale(scale);
    } catch (error) {
      notice.textContent = error.message;
    }
  });
  showTankScaleFields();
}

function disabledFields(path, instance, definition, disabled) {
  const scopeBlock = definition.kind === "built_in" && definition.operation === "scope";
  if (disabled) {
    const status = disabled.direct
      ? disabledLabel(disabled)
      : `Inactive because ${namePath(disabled.path)} is disabled`;
    const notice = element("p", `${status}.`, "disabled-status");
    notice.id = "block-disabled-status";
    inspector.append(notice);
  }
  if (run || (scopeBlock && !instance.disabled)) return;

  const apply = (mode, focus) => {
    if (!canvasActionsAvailable() || insertion || singleSelection() !== path.at(-1)
        || !samePath(scope, path.slice(0, -1)) || currentGraph().graph.instances[path.at(-1)] !== instance
        || instance.disabled === mode) return;
    if (mode === "bypass" && bypassUnavailable(definition, (side, port) => shapeFor(instance.definition, side, port))) return;
    const before = beforeDraftEdit();
    if (mode) instance.disabled = mode;
    else delete instance.disabled;
    recordDraftEdit(before, mode ? (mode === "zero" ? "disable block with zero outputs" : "bypass block") : "re-enable block");
    render();
    const focusControl = byId(focus) ?? byId("blocks").querySelector(".block.selected .block-name");
    focusControl?.focus({ preventScroll: true });
    message(mode ? `${disabledLabel({ direct: true, mode })}.` : "Re-enabled the block.");
  };

  const control = button(instance.disabled ? "Re-enable" : "Disable", () =>
    apply(instance.disabled ? undefined : "zero", "disable-block"));
  control.id = "disable-block";
  control.disabled = !canvasActionsAvailable() || Boolean(insertion);
  control.addEventListener("keydown", protectDialogKeys);
  const actions = element("div", undefined, "actions disable-actions");
  actions.append(control);
  if (scopeBlock) {
    actions.append(element("p", "Scope cannot be disabled directly.", "disable-help"));
  } else if (instance.disabled) {
    const label = element("label", "Disabled behavior");
    const choice = element("select");
    choice.id = "disabled-mode";
    choice.disabled = control.disabled;
    const reason = bypassUnavailable(definition, (side, port) => shapeFor(instance.definition, side, port));
    const zero = element("option", "Zero outputs");
    zero.value = "zero";
    const bypass = element("option", "Bypass");
    bypass.value = "bypass";
    bypass.disabled = Boolean(reason);
    choice.append(zero, bypass);
    choice.value = instance.disabled;
    choice.addEventListener("change", () => {
      const mode = choice.value;
      choice.value = instance.disabled;
      apply(mode, choice.id);
    });
    label.append(choice);
    actions.append(label);
    if (reason) {
      const help = element("p", reason, "disable-help");
      help.id = "disable-help";
      choice.setAttribute("aria-describedby", help.id);
      actions.append(help);
    }
  }
  inspector.append(actions);
}

function renderInspector() {
  inspector.replaceChildren();
  leafReadback.update();
  refreshEditorFrame();
  const chosen = singleSelection();
  if (chosen === null) {
    const text = selected.size ? `${selected.size} blocks selected.` : "Select a block on the diagram.";
    inspector.append(element("p", text));
    return;
  }
  const { graph } = currentGraph();
  const instance = graph.instances[chosen];
  const definition = draft.definitions[instance.definition];
  const path = [...scope, chosen];
  const disabled = blockDisabled(path);
  const sampled = isSampledSignal(definition);
  const transfer = isTransferFunction(definition);
  const hints = matchingStarter(starterCatalog, definition)?.hints;
  const parameterHints = hints ? new Map(Object.entries(hints.parameters ?? {}))
    : definition.kind !== "built_in" ? undefined
      : definition.operation === "sine" ? sineHints
        : definition.operation === "on_delay_timer" ? timerHints : undefined;
  function instanceFields(parameters) {
    const help = "Leave blank to use the definition default.";
    draftFields("Instance parameters", definition.parameters, instance.parameters, true, help, parameters, parameterHints, path);
    draftFields("Instance initial state", definition.initial_state, instance.initial_state, true, help, undefined,
      hints?.initial_state && new Map(Object.entries(hints.initial_state)));
  }
  inspector.append(element("h3", namePath(path)), element("p", `Definition ${identifierLabel(instance.definition)}`));
  if (definition.kind === "subsystem") {
    const actions = element("div", undefined, "actions subsystem-actions");
    actions.append(button("Open subsystem", () => jumpTo({ kind: "graph", path })));
    if (!run) {
      const independent = button("Make independent", (event) => openForkDialog(path, event));
      independent.id = "make-independent";
      const ports = button("Edit ports", (event) => openSubsystemEditor(subsystemPorts, path, event));
      ports.id = "edit-ports";
      const parameters = button("Edit subsystem parameters", (event) => openSubsystemEditor(subsystemParameters, path, event));
      parameters.id = "edit-subsystem-parameters";
      for (const control of [independent, ports, parameters]) {
        control.setAttribute("aria-haspopup", "dialog");
        control.disabled = !canvasActionsAvailable() || Boolean(insertion);
        control.addEventListener("keydown", protectDialogKeys);
        actions.append(control);
      }
    }
    inspector.append(actions);
  }
  disabledFields(path, instance, definition, disabled);
  if (run && !isPlayback() && !run.restartPending && !disabled && canFreezeDefinition(draft.definitions, instance.definition)) freezeFields(path);
  updateFreezeFields();
  if (!run && hints) instanceFields(Object.entries(definition.parameters));
  appearanceFields(chosen, instance, definition);
  if (!isPlayback() && !run?.restartPending) variableBindings(path, instance, definition);
  if (run) {
    if (run.restartPending) {
      inspector.append(element("p", "Waiting for a confirmed run boundary."));
      return;
    }
    const live = element("dl", undefined, "live-values");
    live.id = "selected-live";
    const historical = isPlayback();
    inspector.append(element("h3", historical ? "Recorded block values" : "Live block values"));
    if (historical) {
      const status = element("p");
      status.id = "selected-frame-status";
      inspector.append(status);
    }
    inspector.append(live);
    updateSelectedReadings();
  }
  if (isComparison(definition)) {
    comparisonFields(path, instance, definition, disabled);
    return;
  }
  if (isPlayback()) return;
  if (sampled) {
    showSampledSignalSummary(path, instance, definition);
    return;
  }
  const parameters = transfer
    ? ["b", "a"].flatMap((prefix) => coefficientEntries(definition.parameters, prefix))
    : entries(definition.parameters);
  if (run) {
    if (parameters.length) {
      const fixed = transfer || (definition.kind === "built_in" && draftOnlyParameters.has(definition.operation));
      const known = parameters.map(([name]) => run.parameterReadings.get(observationKey(path, name)));
      const hasOrdinary = known.some(record => !record);
      const hasOwn = known.some(record => record && ownedParameter(record.owner, path, record.member));
      const bound = known.some(record => record && !ownedParameter(record.owner, path, record.member));
      const projectOnly = bound && known.every(record => !record || record.owner.kind === "project_variable");
      const help = fixed ? "Return to the draft and create a new run to change these values."
        : hasOwn || hasOrdinary ? "Pause to edit this instance."
        : projectOnly ? "Use Project variables to view and adjust the bound values."
        : "Adjust each bound value at its source.";
      const instruction = element("p", help);
      if (disabled) instruction.textContent = `Re-enable ${namePath(disabled.path)} in the draft and create a run to edit runtime parameters.`;
      if (!fixed && !disabled && hasOrdinary) {
        instruction.id = "runtime-parameter-help";
        if (bound) instruction.dataset.bindingHelp = projectOnly ? " Use Project variables for the bound values." : " Adjust bound values at their sources.";
      }
      inspector.append(element("h3", "Runtime parameters"), instruction);
      for (const [name, value] of parameters) {
        const effectiveDraft = Object.hasOwn(instance.parameters, name) ? instance.parameters[name] : value;
        const key = observationKey(path, name);
        const reading = run.parameterReadings.get(key);
        if (reading) {
          showObservedParameter(path, name, reading, parameterHints);
          continue;
        }
        if (fixed || disabled) {
          numberField(inspector, "Runtime parameter", name, effectiveDraft, undefined, undefined, parameterHints?.get(name));
          continue;
        }
        const unconfirmed = run.unconfirmed.has(key);
        const authoritative = run.authoritativeLeaves;
        const effective = authoritative ? undefined : run.parameters.get(key) ?? effectiveDraft;
        const visible = () => Array.from(inspector.querySelectorAll(".runtime-parameter"))
          .some((input) => input.dataset.parameterKey === key);
        const field = numberField(inspector, "Runtime parameter", name, unconfirmed ? undefined : effective, undefined, (number, control) => {
          if (number === undefined || control.dataset.leafConfirmed === "false" || run.snapshot.mode !== "paused" || busy
              || freezeMembership(path)) return false;
          const thisRun = run;
          return command("parameter", {
            instance: path, member: name, value: number, generation: thisRun.snapshot.generation,
          }, () => {
            thisRun.parameters.set(key, number);
            if (control.isConnected) control.dataset.parameterConfirmed = Object.is(number, -0) ? "-0" : String(number);
            if ((thisRun.unconfirmed.delete(key) || !control.isConnected) && visible()) renderInspector();
          }, (error) => {
            if (error instanceof RequestRejected) return;
            thisRun.unconfirmed.add(key);
            if (visible()) renderInspector();
            message("The parameter edit was not confirmed. Enter the desired value again while paused.", true);
          });
        }, parameterHints?.get(name));
        field.classList.add("runtime-parameter");
        field.dataset.parameterKey = key;
        field.dataset.savedParameter = Object.is(effectiveDraft, -0) ? "-0" : String(effectiveDraft);
        field.dataset.parameterConfirmed = field.value;
        if (unconfirmed && !authoritative) {
          field.placeholder = "Unconfirmed";
          const help = element("p", "Enter a value while paused to confirm this parameter.");
          help.id = `unconfirmed-parameter-${inspector.childElementCount}`;
          field.setAttribute("aria-describedby", help.id);
          inspector.append(help);
        }
      }
      updateRunControls();
    }
    return;
  }
  if (!hints) instanceFields(parameters);
  if (definition.kind === "equation") {
    inspector.append(editDefinitionButton(instance.definition, definition));
  } else {
    if (transfer) inspector.append(editDefinitionButton(instance.definition, definition));
    else if (definition.kind !== "subsystem") draftFields("Definition parameters", definition.parameters, definition.parameters, false, "Applies to instances without overrides.", parameters, parameterHints);
    draftFields("Definition initial state", definition.initial_state, definition.initial_state, false, "Applies to instances without overrides.");
  }
}

class RequestRejected extends Error {
  constructor(message, diagnostic, status) {
    super(message);
    this.diagnostic = diagnostic;
    this.status = status;
  }
}

async function request(path, method = "GET", data, credential, signal, timeoutMs = 5000) {
  const headers = { Accept: "application/json" };
  if (data !== undefined) headers["Content-Type"] = "application/json";
  if (credential) headers.Authorization = `Bearer ${credential}`;
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetch(path, {
    method, headers, credentials: "omit", cache: "no-store", redirect: "error",
    body: typeof data === "string" ? data : JSON.stringify(data),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (response.status >= 400 && response.status < 500) {
    const body = await response.json().catch(() => ({}));
    throw new RequestRejected(body.error || `HTTP ${response.status}`, body.diagnostic, response.status);
  }
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body;
}

function clearDiagramCheck() {
  if (!diagramCheck) return;
  diagramCheck.controller.abort();
  diagramCheck = null;
  if (diagramCheckPanel.matches(":popover-open")) diagramCheckPanel.hidePopover();
  byId("check-toggle").hidden = true;
  diagramCheckStatus.textContent = "";
  diagramCheckTargets.replaceChildren();
}

function currentDiagramCheck(check) {
  return diagramCheck === check && draft === check.model && draftRevision === check.revision && canEdit();
}

function reportDiagramCheck(text, label, error = false) {
  diagramCheckStatus.textContent = text;
  diagramCheckStatus.toggleAttribute("data-error", error);
  byId("check-toggle").textContent = label;
  byId("check-toggle").toggleAttribute("data-error", error);
}

checkDiagramButton.addEventListener("click", async () => {
  if (!canEdit() || editorDialogOpen()) return;
  dismissInspectorSheet();
  clearDiagramCheck();
  const check = { model: draft, revision: draftRevision, controller: new AbortController() };
  diagramCheck = check;
  byId("check-toggle").hidden = false;
  reportDiagramCheck("Checking diagram…", "Checking…");
  tools.close();
  byId("check-toggle").focus({ preventScroll: true });
  tools.open(diagramCheckPanel);
  try {
    const result = await request("/v1/diagrams/check", "POST", { model: modelWithFeatures(check.model) }, undefined, check.controller.signal);
    if (!currentDiagramCheck(check)) return;
    if (result?.valid !== true) throw new Error("The server did not confirm the diagram check.");
    reportDiagramCheck("Diagram passed compilation.", "Check passed");
  } catch (error) {
    if (!currentDiagramCheck(check)) return;
    reportDiagramCheck(error.message, "Check failed", true);
    for (const target of diagramDiagnosticTargets(draft, error.diagnostic)) {
      const item = element("li");
      const control = button(`Go to ${signalLabel(target)}`, () => {
        if (!currentDiagramCheck(check)) return;
        if (!resolveTarget(draft, target)) {
          clearDiagramCheck();
          message("That diagnostic target is no longer available. Check the diagram again.", true);
        } else if (!switchWorkspace("diagram") || !jumpTo(target)) {
          message("Finish the current diagram action before jumping.", true);
        }
      });
      if (target.lane !== undefined) {
        control.append(" · ", element("span", `lane ${target.lane}`, "diagram-check-lane"));
      }
      item.append(control);
      diagramCheckTargets.append(item);
    }
  }
});

function runRequest(current, action, method = "GET", data, signal) {
  return request(`/v1/runs/${current.id}/${action}`, method, data, current.controller, signal);
}

const instrumentEditor = createInstrumentEditor({
  dialog: instrumentDialog,
  context: () => ({ document: draft, revision: draftRevision, cards: panelCards(draft) }),
  protectKeys: protectDialogKeys,
  commit(context, card) {
    if (!canEdit() || context.document !== draft || context.revision !== draftRevision
        || (context.mimicItemId ? !mimicVisible : !panelVisible)) return false;
    const cards = panelCards(draft).slice();
    if (context.mimicItemId) {
      const item = draft.mimic?.items.find(item => item.id === context.mimicItemId);
      if (!isMimicControl(item) || !card?.target) throw new Error("Choose a parameter owner for the saved switch.");
      card.id = availableName(Object.fromEntries(cards.map(row => [row?.id, true])), "instrument");
      for (const position of ["off", "on"]) if (card[position].value === 0) card[position].value = 0;
      const mirror = mirrorSwitch(card);
      if (!mirror) throw new Error("Choose distinct finite switch settings and position labels.");
      cards.push(card);
      const mimic = validateMimic({ ...draft.mimic, items: draft.mimic.items.map(row =>
        row === item ? { ...item, control: mirror } : row) });
      savePresentationChanges({ operator_panel: updatedPanel(cards), mimic }, "create and assign Mimic switch");
      return true;
    }
    if (card && context.card && sameInstrument(context.card, card)) return true;
    if (context.index === undefined) {
      card.id = availableName(Object.fromEntries(cards.map(card => [card?.id, true])), "instrument");
      cards.push(card);
    } else if (card) cards[context.index] = card;
    else cards.splice(context.index, 1);
    saveInstruments(cards, card ? context.card ? "edit instrument" : "add instrument" : "remove instrument");
    requestAnimationFrame(() => (card && findInstrumentAction(card.id, "Edit") || byId("add-instrument")).focus());
    return true;
  },
});

function findInstrumentAction(id, label) {
  const card = Array.from(byId("operator-panel").querySelectorAll("[data-card]")).find(item => item.dataset.card === id);
  return card?.querySelector(`button[aria-label^=${JSON.stringify(label)}]`);
}

function saveInstruments(cards, label) {
  const panel = updatedPanel(cards);
  const mimic = detachedMimicControls({ ...draft, operator_panel: panel });
  savePresentationChanges(mimic === draft.mimic ? { operator_panel: panel } : { operator_panel: panel, mimic }, label);
}

function updatedPanel(cards) {
  const previous = draft.operator_panel;
  return { ...(previous && typeof previous === "object" && !Array.isArray(previous) ? previous : {}), cards };
}

const operatorView = createPanelView(byId("operator-panel"), byId("operator-heading").parentElement, {
  protectKeys: protectDialogKeys,
  open: (index, origin) => instrumentEditor.open(index, origin),
  navigate(source) {
    if (!switchWorkspace("diagram")) return;
    jumpTo({ path: source.path, side: "outputs", port: source.port });
  },
  move(index, destination, direction) {
    if (!panelVisible || !draftControlsAvailable()) return;
    const cards = panelCards(draft).slice();
    const moved = cards[index];
    [cards[index], cards[destination]] = [cards[destination], moved];
    saveInstruments(cards, "reorder instruments");
    const next = findInstrumentAction(moved.id, "Edit")?.parentElement;
    const actions = Array.from(next?.querySelectorAll("button") ?? []);
    const arrow = actions[direction === "earlier" ? 1 : 2];
    (arrow && !arrow.disabled ? arrow : actions[0])?.focus();
  },
}, {
  apply: (id, setting) => panelVisible && controlClient.apply(id, setting),
  retry: id => panelVisible && controlClient.retry(id),
});
const panelReadback = createPanelReadback(operatorView.update);
const emptyCapabilities = new Map();
const controlClient = createControlClient(state => {
  operatorView.updateControls(panelVisible ? state : {});
  mimicEditor.updateControls(run?.mimicCapabilities ?? emptyCapabilities, mimicVisible && state.session === run
    ? state : { playback: state.playback });
});

async function writePanelControl(session, body, signal) {
  if (session === run) inspection.clear();
  const response = await fetch(`/v1/runs/${session.id}/panel/controls`, {
    method: "POST", body: JSON.stringify(body), signal,
    headers: { Authorization: `Bearer ${session.controller}`, "Content-Type": "application/json" },
    cache: "no-store", credentials: "omit", redirect: "error",
  });
  return { status: response.status, result: await response.json() };
}

function confirmLeafSettings(session, readback) {
  if (session !== run || session.restartPending || isPlayback()) return;
  if (session.authoritativeLeaves) {
    const revision = `${readback.generation}/${readback.revision}`;
    if (session.leafRevision !== revision) {
      session.leafRevision = revision;
      updateRunControls();
    }
    return;
  }
  let refreshInspector = false;
  for (const { card_id, value } of readback.controls) {
    const leaf = controlledLeaves.get(card_id);
    if (!leaf || !Number.isFinite(value)) continue;
    const before = session.parameters.get(leaf.key) ?? leaf.saved;
    session.parameters.set(leaf.key, value);
    const unconfirmed = session.unconfirmed.delete(leaf.key);
    if (!unconfirmed && Object.is(before, value)) continue;
    const field = Array.from(inspector.querySelectorAll(".runtime-parameter")).find(field => field.dataset.parameterKey === leaf.key);
    if (!field) continue;
    if (unconfirmed) refreshInspector = true;
    else {
      field.value = Object.is(value, -0) ? "-0" : String(value);
      field.dataset.parameterConfirmed = field.value;
    }
  }
  if (refreshInspector) renderInspector();
}

function updatePanel() {
  const editable = run === null;
  if (panelDocument !== draft || panelRevision !== draftRevision) {
    panelDocument = draft;
    panelRevision = draftRevision;
    instruments = panelPlan(draft);
    controlledLeaves = new Map(instruments.flatMap(({ card, target, duplicate }) => {
      if (!target || duplicate || card.target.kind !== "parameter") return [];
      const { path, member } = card.target;
      if (resolveTarget(draft, { path })?.definition.kind === "subsystem") return [];
      return [[card.id, { key: observationKey(path, member), saved: target.value }]];
    }));
    panelPopulated = false;
  }
  if (panelVisible && (!panelPopulated || panelEditable !== editable)) {
    panelEditable = editable;
    operatorView.populate(instruments, editable);
    panelPopulated = true;
  }
  byId("add-instrument").hidden = !editable;
  byId("add-instrument").disabled = busy;
  if (panelVisible && editable) {
    byId("operator-panel").querySelectorAll(".instrument-actions").forEach(group => { group.inert = busy; });
  }
  const session = run;
  const historical = isPlayback();
  panelReadback.update({
    session, plan: instruments, visible: panelVisible && !historical,
    snapshot: session?.restartPending ? null : session?.snapshot, reset: session?.restartPending,
    read: (body, signal) => request(`/v1/runs/${session.id}/samples/query`, "POST", body, session.observer,
      AbortSignal.any([signal, AbortSignal.timeout(3000)])),
  });
  const snapshot = session?.restartPending ? null : session?.snapshot;
  const mimicControls = mimicVisible && session && draft.mimic?.items.some(item =>
    resolveMimicControl(item, session.mimicCapabilities));
  controlClient.update({
    session, owner: true, visible: Boolean(mimicControls || panelVisible && instruments.some(({ card }) => isControl(card))),
    locked: busy || Boolean(session?.restartPending || session?.equipmentStale), suspended: historical, snapshot,
    generation: snapshot?.generation ?? null, fence: session?.revision,
    syncHidden: Boolean(controlledLeaves.size),
    confirm: readback => confirmLeafSettings(session, readback),
    read: signal => request(`/v1/runs/${session.id}/panel/controls`, "GET", undefined, session.controller, signal),
    write: (body, signal) => writePanelControl(session, body, signal),
  });
  if (historical && panelVisible) showRecordedPanel(operatorView, session, instruments,
    playback.view.frame, recorded, projectionPending, projectionError);
}

const journalView = createJournalView(byId("journal-view"), ({ instance, member }, sequence) => {
  if (!run || !viewControlsAvailable()) return;
  const target = { path: instance };
  if (!resolveTarget(draft, target)) return;
  const output = { ...target, side: "outputs", port: member };
  if (!switchWorkspace("diagram")) return;
  jumpTo(member !== undefined && resolveTarget(draft, output) ? output : target,
    { session: run.id, generation: run.snapshot.generation, sequence });
}, (generation, index) => playback.seek({ index }, generation));

function updateJournal() {
  const session = run;
  journalView.update({
    session,
    visible: journalVisible && Boolean(session),
    generation: session?.restartPending ? null : session?.snapshot.generation ?? null,
    read: (query, signal) => request(`/v1/runs/${session.id}/journal?${query}`, "GET", undefined, session.observer,
      AbortSignal.any([signal, AbortSignal.timeout(3000)])),
    playback: isPlayback(),
    frame: playback.view.frame,
    readAlarms: (query, signal) => readRecorded(session, `journal/alarms?${query}`, signal),
    rejected: (error) => playback.rejectGeneration(error, session),
  });
}

function switchWorkspace(view) {
  if (editorDialogOpen() || (view === "journal" && !run)) return false;
  tools.close();
  const showPanel = view === "panel";
  const showJournal = view === "journal";
  const showMimic = view === "mimic";
  if (showPanel === panelVisible && showJournal === journalVisible && showMimic === mimicVisible) return true;
  if (mimicVisible) mimicEditor.cancel();
  const wasDiagram = diagramVisible();
  if (wasDiagram && view !== "diagram") {
    cancelInsertion();
    cancelPan();
    cancelBlockDrag();
    cancelMarquee();
    closePortActions();
    wireDrag = pendingWire = scopePress = null;
    placement = placementPress = null;
    diagramOrigin = viewOrigin();
  }
  panelVisible = showPanel;
  journalVisible = showJournal;
  mimicVisible = showMimic;
  workspace.hidden = !diagramVisible();
  byId("operator-panel").hidden = !showPanel;
  byId("journal-view").hidden = !showJournal;
  byId("show-diagram").setAttribute("aria-pressed", String(diagramVisible()));
  byId("show-operator-panel").setAttribute("aria-pressed", String(showPanel));
  byId("show-journal").setAttribute("aria-pressed", String(showJournal));
  byId("show-mimic").setAttribute("aria-pressed", String(showMimic));
  byId("workspace-name").textContent = showMimic ? "Mimic" : showPanel ? "Panel" : showJournal ? "Journal" : "Diagram";
  refreshEditorFrame();
  monitorSession();
  updateRunControls();
  if (diagramVisible()) restoreOrigin(diagramOrigin);
  return true;
}

byId("show-diagram").addEventListener("click", () => switchWorkspace("diagram"));
byId("show-operator-panel").addEventListener("click", () => switchWorkspace("panel"));
byId("show-mimic").addEventListener("click", () => switchWorkspace("mimic"));
byId("show-journal").addEventListener("click", () => switchWorkspace("journal"));
let observerPopupNotice;
byId("open-observer").addEventListener("click", event => {
  const session = run;
  if (!session?.snapshot || busy || session.restartPending || event.button !== 0
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  const observer = window.open("/observer?attach=editor", "_blank");
  if (!observer) {
    observerPopupNotice = message("Allow pop-ups for this page, then open the read-only observer again.", true);
    return;
  }
  if (observerPopupNotice === messageRevision) message("");
  const revision = observerRunRevision;
  const { generation } = session.snapshot;
  const handoff = new AbortController();
  const signal = AbortSignal.any([handoff.signal, AbortSignal.timeout(5000)]);
  window.addEventListener("message", ({ isTrusted, origin, source, data, ports }) => {
    if (!isTrusted || origin !== location.origin || source !== observer
        || data?.type !== "rt-sym-observer-ready" || ports.length !== 1) return;
    handoff.abort();
    const [port] = ports;
    if (observer.closed) {
      port.close();
      return;
    }
    const current = run === session && observerRunRevision === revision && session.snapshot.generation === generation
      && !session.restartPending && session.observer;
    port.postMessage(current ? { runId: session.id, observerCredential: session.observer } : { unavailable: true });
    port.close();
  }, { signal });
});
instrumentDialog.addEventListener("close", updateHistoryControls);
byId("add-instrument").addEventListener("keydown", protectDialogKeys);
byId("add-instrument").addEventListener("click", event => {
  if (panelVisible && canEdit()) instrumentEditor.open(undefined, event.currentTarget);
});

const monitorSection = byId("monitor-section");
const tracesToggle = byId("traces-toggle");
const tracesAvailable = () => run !== null && diagramVisible() && !run.restartPending;

function monitorSession() {
  const suspended = !tracesAvailable() || !monitorSection.matches(":popover-open");
  const data = run ? {
    type: "rt-sym-monitor-run", revision: ++playbackMessage, runId: run.id, credential: run.observer,
    generation: run.snapshot.generation, suspended,
    awaitingRun: run.restartPending, cursor: suspended ? null : editorPlaybackCursor(),
  }
    : { type: "rt-sym-monitor-clear", revision: ++playbackMessage };
  monitor.contentWindow.postMessage(data, location.origin);
}

monitorSection.addEventListener("toggle", monitorSession);
monitor.addEventListener("load", monitorSession);
window.addEventListener("message", ({ origin, source, data }) => {
  if (origin !== location.origin || source !== monitor.contentWindow || data?.type !== "rt-sym-monitor-close"
      || !monitorSection.matches(":popover-open")) return;
  monitorSection.hidePopover();
  tracesToggle.focus({ preventScroll: true });
});

const updateSimulationSpeed = createSimulationSpeed((session, request) =>
  command("speed", request, undefined, error => {
    session.speedUncertain = !(error instanceof RequestRejected) || error.status === 409;
  }));

function updateRunControls() {
  const mode = run?.snapshot.mode;
  const historical = isPlayback();
  const locked = !run || busy || historical || run.restartPending;
  mimicEditor.update();
  updateMimicReadback();
  for (const id of ["draft-tools", "draft-commands", "history-tools", "settings-toggle", "create-run"]) {
    byId(id).hidden = run !== null;
  }
  const phase = historical ? "Playback" : run ? "Live" : "Draft";
  if (byId("session-mode").textContent !== phase) byId("session-mode").textContent = phase;
  if (run) updateHistoryControls();
  else updateTools();
  library.hidden = run !== null || !diagramVisible();
  scopeCount.disabled = !canEdit();
  vectorWidth.disabled = !canEdit();
  librarySection.disabled = librarySearch.disabled = !canEdit();
  for (const control of library.querySelectorAll("button")) control.disabled = !canEdit();
  // A tool may have reopened while creation or Return to draft was in flight.
  const runTools = byId("run-tools");
  if (runTools.hidden !== (run === null)) tools.close();
  runTools.hidden = run === null;
  byId("run-details-toggle").hidden = run === null;
  byId("live-controls").hidden = historical || Boolean(run?.restartPending);
  byId("start-run").hidden = mode === "running";
  byId("pause-run").hidden = mode !== "running";
  if (!run || historical || run.restartPending) {
    document.querySelector(":is(#simulation-pacing, #run-target):popover-open")?.hidePopover();
  }
  updateSimulationSpeed(run, locked);
  checkpointTools.update();
  leafReadback.update();
  runUntil.update(run, locked);
  tracesToggle.hidden = !tracesAvailable();
  if (tracesToggle.hidden && monitorSection.matches(":popover-open")) monitorSection.hidePopover();
  byId("show-journal").hidden = run === null;
  document.body.classList.toggle("run-mode", run !== null);
  document.body.classList.toggle("recorded-playback", historical);
  document.body.classList.toggle("run-confirmation-pending", Boolean(run?.restartPending));
  byId("run-confirmation-status").hidden = !run?.restartPending;
  byId("run-steps").disabled = Boolean(locked);
  byId("start-run").disabled = locked || mode !== "paused";
  byId("pause-run").disabled = locked || mode !== "running";
  byId("restart-run").disabled = Boolean(locked);
  byId("return-draft").disabled = Boolean(locked);
  byId("create-run").querySelector("[type=submit]").disabled = busy;
  byId("locate-events").disabled = busy || experiment.attached();
  experiment.update(run, busy);
  scenarios.update(run, busy);
  inspection.update(run, busy);
  checkDiagramButton.disabled = !canEdit();
  // Native modals already make the toolbar inert and restore focus on close.
  byId("draft-project-variables").disabled = !canEdit();
  byId("run-project-variables").disabled = Boolean(locked);
  byId("run-project-variables").hidden = historical || Boolean(run?.restartPending)
    || !Object.keys(run?.snapshot.project_variables ?? {}).length;
  projectVariables.update();
  updatePanel();
  updateJournal();
  if (!historical && !run?.restartPending) updateBoundParameters();
  const membership = updateFreezeFields();
  const held = membership?.kind === "direct" || membership?.kind === "inherited";
  inspector.querySelectorAll(".runtime-parameter").forEach((field) => {
    field.disabled = locked || mode !== "paused" || held || field.dataset.leafConfirmed === "false";
  });
  const instruction = byId("runtime-parameter-help");
  const text = membership?.kind === "inherited" ? `Unfreeze ${namePath(membership.target)} to edit this instance.`
    : held ? "Unfreeze this block to edit its parameters." : "Pause to edit this instance.";
  if (instruction) {
    const help = text + (instruction.dataset.bindingHelp ?? "");
    if (instruction.textContent !== help) instruction.textContent = help;
  }
}

function markEquipmentStale(current) {
  clearTimeout(current.equipmentTimer);
  current.equipmentTimer = null;
  current.equipmentStale = true;
  updateSimulationSpeed(run, true);
  updateEquipmentStates();
  updateMimicReadback();
  updatePanel();
}

function waitForRunConfirmation(session) {
  session.restartPending = true;
  playback.withhold(session);
  renderTransport(playback.view, { visible: false });
  refreshEditorFrame();
  updateFrozenCards();
  updateComparisonCards();
  updateEquipmentStates();
  renderInspector();
  updateRunControls();
  monitorSession();
  sendScopeWindows();
}

function confirmEquipment(current, snapshot) {
  clearTimeout(current.equipmentTimer);
  current.equipmentTimer = null;
  current.readings = indexObservation(snapshot);
  current.equipmentStale = false;
  current.restartPending = false;
  if (snapshot.mode === "running") {
    const deadline = performance.now() + 2000;
    function checkDeadline() {
      if (current !== run || current.snapshot !== snapshot) return;
      const remaining = deadline - performance.now();
      if (remaining <= 0) markEquipmentStale(current);
      else current.equipmentTimer = setTimeout(checkDeadline, remaining);
    }
    current.equipmentTimer = setTimeout(checkDeadline, 2000);
  }
  updateEquipmentStates();
}

function showScheduledParameters(confirmed) {
  if (!confirmed) return;
  for (const field of inspector.querySelectorAll(".runtime-parameter")) {
    const key = field.dataset.parameterKey;
    if (!confirmed.has(key)) continue;
    const value = confirmed.get(key);
    const text = value === undefined ? field.dataset.savedParameter : Object.is(value, -0) ? "-0" : String(value);
    const typing = field === document.activeElement
      && (field.value !== field.dataset.parameterConfirmed || field.validity.badInput);
    field.dataset.parameterConfirmed = text;
    if (!typing) field.value = text;
    if (field.placeholder === "Unconfirmed") {
      byId(field.getAttribute("aria-describedby"))?.remove();
      field.removeAttribute("aria-describedby");
      field.placeholder = "";
    }
  }
}

function updateSnapshot(snapshot) {
  if (snapshot.generation < (run.expectedGeneration ?? run.snapshot.generation)) return false;
  const restarted = run.snapshot.generation !== snapshot.generation;
  const wasWaiting = run.restartPending;
  const before = run.snapshot.frozen_paths ?? [];
  const after = snapshot.frozen_paths ?? [];
  const confirmedSchedule = run.authoritativeLeaves ? null : reflectScheduledParameters(run, snapshot);
  if (run.authoritativeLeaves) run.experimentApplied = snapshot.experiment?.applied_writes ?? 0;
  run.snapshot = snapshot;
  run.speedUncertain = false;
  run.expectedGeneration = undefined;
  confirmEquipment(run, snapshot);
  showScheduledParameters(confirmedSchedule);
  run.parameterReadings = new Map((snapshot.parameters ?? []).map(record => [observationKey(record.instance, record.member), record]));
  if (before.length !== after.length || !before.every((path, index) => samePath(path, after[index]))) {
    updateFrozenCards();
  }
  playback.observe(run, snapshot);
  if (restarted || wasWaiting) {
    if (wasWaiting) {
      updateFrozenCards();
      updateComparisonCards();
      renderInspector();
    }
    monitorSession();
    sendScopeWindows();
  }
  const solver = [...byId("solver").options].find((option) =>
    option.value === (snapshot.solver ?? "euler"))?.text ?? snapshot.solver;
  byId("run-summary").textContent =
    `Generation ${snapshot.generation} · ${solver}${snapshot.events ? " · Locate events" : ""}`;
  const summary = byId("run-adaptive-summary");
  const adaptive = snapshot.adaptive;
  summary.hidden = !adaptive;
  summary.textContent = adaptive ? `Last step ${adaptive.last_step === null ? "—" : `${numericText(adaptive.last_step)} s`} · Rejected steps ${adaptive.rejected_steps}` : "";
  if (run.readFailureNotice === messageRevision) message("");
  run.readFailureNotice = undefined;
  if (snapshot.failure) message(snapshot.failure, true);
  refreshEditorFrame();
  updateRunControls();
  updateSelectedReadings();
  return true;
}

async function pollRun(current, loop = current.pollLoop = Symbol()) {
  if (current !== run || current.pollLoop !== loop) return;
  const revision = current.revision;
  try {
    const snapshot = await runRequest(current, "snapshot");
    if (current === run && revision === current.revision && !busy) updateSnapshot(snapshot);
  } catch (error) {
    if (current === run && revision === current.revision && !busy) {
      markEquipmentStale(current);
      panelReadback.unavailable();
      current.readFailureNotice = message(`${error.message} Retrying…`, true);
    }
  }
  if (current === run && current.pollLoop === loop) current.timer = setTimeout(() => pollRun(current, loop), 240);
}

byId("create-run").addEventListener("invalid", () => {
  clearDiagramCheck();
  tools.open(byId("run-settings"));
}, true);

function syncSolverFields() {
  const adaptive = byId("solver").value === "dopri5";
  byId("step-size-label").textContent = adaptive ? "Initial step (s)" : "Step (s)";
  byId("adaptive-settings").hidden = !adaptive;
  byId("adaptive-settings").disabled = !adaptive;
  byId("adaptive-settings-status").hidden = true;
}

byId("solver").addEventListener("change", syncSolverFields);
for (const event of ["input", "change"]) {
  byId("create-run").addEventListener(event, ({ target }) => {
    if (target === byId("locate-events")) return; // Scenarios always locate events.
    byId("adaptive-settings-status").hidden = true;
    scenarios.draftChanged();
  });
}

const adaptiveFields = ["min_step", "max_step", "abs_tol", "rel_tol"].map(key =>
  [key, byId(`adaptive-${key.replace("_", "-")}`)]);

function solverFields() {
  const solver = byId("solver").value;
  const fields = { solver, step_size: byId("step-size").valueAsNumber };
  if (solver === "dopri5") {
    // valueAsNumber can clear the sign of a saved -0 relative tolerance.
    fields.adaptive = Object.fromEntries(adaptiveFields.map(([key, field]) =>
      [key, field.value === "" ? NaN : Number(field.value)]));
  }
  return fields;
}

function restoreScenarioSettings(settings) {
  byId("solver").value = settings.solver;
  byId("step-size").value = settings.step_size;
  byId("record-states").checked = settings.record_states;
  byId("locate-events").checked = settings.events;
  if (settings.adaptive) {
    for (const [key, field] of adaptiveFields) field.value = exactControlNumber(settings.adaptive[key]);
  }
  syncSolverFields();
}

function configuredSolver() {
  const settings = solverFields();
  try {
    return solverSettings(settings);
  } catch (error) {
    tools.open(byId("run-settings"));
    const status = byId("adaptive-settings-status");
    status.textContent = error.message;
    status.hidden = false;
    const { step_size, adaptive } = settings;
    const field = !(step_size > 0) || !adaptive ? "step-size"
      : !(adaptive.min_step > 0 && adaptive.min_step <= step_size) ? "adaptive-min-step"
      : !(adaptive.max_step >= step_size) ? "adaptive-max-step"
      : !(adaptive.abs_tol > 0) ? "adaptive-abs-tol" : "adaptive-rel-tol";
    byId(field).focus();
    return null;
  }
}

function editorRun(credentials, plan, capabilities) {
  return {
    id: credentials.run_id, controller: credentials.controller, observer: credentials.observer,
    snapshot: null, revision: 0, parameters: new Map(), parameterReadings: new Map(), unconfirmed: new Set(), timer: null,
    readings: null, equipmentTimer: null, equipmentStale: false, restartPending: false,
    experimentPlan: plan, experimentApplied: 0, mimicCapabilities: capabilities,
  };
}

async function checkpointOperation(session, operation) {
  if (session !== run || busy || session.restartPending || editorDialogOpen()) return;
  busy = true;
  session.revision += 1;
  updateRunControls();
  try {
    await operation();
  } finally {
    session.revision += 1;
    busy = false;
    updateRunControls();
  }
}

async function activateCheckpointRun(source, choice) {
  const target = choice.id ? choice : runFamily.get(choice.run_id)
    ?? editorRun(choice, source.experimentPlan, source.mimicCapabilities);
  const snapshot = await runRequest(target, "snapshot");
  if (source !== run) return;
  clearTimeout(source.timer);
  source.pollLoop = null;
  clearTimeout(source.equipmentTimer);
  source.revision += 1;
  target.revision += 1;
  target.authoritativeLeaves = true;
  target.expectedGeneration = undefined;
  target.snapshot = snapshot;
  runFamily.set(target.id, target);
  observerRunRevision += 1;
  run = target;
  message("");
  updateSnapshot(snapshot);
  render();
  monitorSession();
  sendScopeWindows();
  pollRun(target);
}

function prepareRun() {
  tools.close();
  clearDiagramCheck();
  cancelInsertion();
  cancelBlockDrag();
  cancelMarquee();
  cancelPan();
  wireDrag = null;
  pendingWire = null;
  placement = null;
}

function showRun(current) {
  retainedObserver = null;
  runFamily.set(current.id, current);
  run = current;
  setScope([]);
  updateSnapshot(run.snapshot);
  monitorSession();
  sendScopeWindows();
  pollRun(current);
}

async function inspectCase({ created, report }, scenario, signal) {
  const original = draft;
  const revision = draftRevision;
  const plan = scenario.cases[report.case_index].experiment;
  const current = editorRun(created, plan, structuredClone(mimicCapabilities(scenario.model)));
  current.snapshot = await runRequest(current, "snapshot", "GET", undefined, signal);
  signal.throwIfAborted();
  if (!canEdit() || !scenariosDialog.open || draft !== original || draftRevision !== revision) {
    throw new Error("The draft changed before the inspected run could open.");
  }
  inspection.attach(current, scenario.model, report);
  prepareRun();
  showRun(current);
  if (!current.snapshot.failure) message(`Inspecting ${identifierLabel(report.name)}.`);
}

byId("create-run").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!canEdit() || editorDialogOpen()) return;
  prepareRun();
  busy = true;
  updateRunControls();
  try {
    const settings = configuredSolver();
    if (!settings) return;
    const configuration = {
      model: modelWithFeatures(draft), ...settings, record_states: byId("record-states").checked,
    };
    const plan = experiment.runPlan();
    if (byId("locate-events").checked || plan) configuration.events = true;
    if (plan) configuration.experiment = plan;
    const credentials = await request("/v1/runs", "POST", configuration);
    const current = editorRun(credentials, plan, structuredClone(mimicCapabilities(configuration.model)));
    current.snapshot = await runRequest(current, "snapshot");
    showRun(current);
    message("Run created from the draft.");
  } catch (error) {
    message(error.message, true);
  } finally {
    busy = false;
    updateRunControls();
  }
});

async function command(action, data, success, failure) {
  if (!run || busy || isPlayback() || run.restartPending) return false;
  if (action !== "pause" && action !== "speed") inspection.clear();
  const current = run;
  current.revision += 1;
  busy = true;
  if (action === "restart") {
    observerRunRevision += 1;
    waitForRunConfirmation(current);
  }
  updateRunControls();
  let confirmed = false;
  try {
    const snapshot = await runRequest(current, action, "POST", data);
    if (current !== run || !updateSnapshot(snapshot)) return false;
    confirmed = true;
    message(action === "parameter" ? "Updated this run's parameter." : "");
    if (success) success(snapshot);
    return true;
  } catch (error) {
    if (action === "restart" && error instanceof RequestRejected) updateSnapshot(current.snapshot);
    else if (!confirmed && !(error instanceof RequestRejected)) markEquipmentStale(current);
    message(error.message, true);
    if (failure) failure(error);
    return false;
  } finally {
    current.revision += 1;
    busy = false;
    updateRunControls();
  }
}

byId("start-run").addEventListener("click", () => {
  const steps = byId("run-steps").valueAsNumber;
  if (!Number.isInteger(steps) || steps < 1 || steps > 10000) {
    tools.open(byId("run-target"));
    byId("run-steps").reportValidity();
    return;
  }
  command("start", { steps }, runUntil.clearReceipt);
});
byId("pause-run").addEventListener("click", () => command("pause"));
byId("restart-run").addEventListener("click", () => {
  tools.close();
  command("restart");
});
byId("return-draft").addEventListener("click", () => {
  tools.close();
  command("pause", undefined, (snapshot) => {
    if (snapshot.mode !== "paused") throw new Error("The server did not acknowledge the pause.");
    const previous = run;
    run = null;
    playback.observe(null, null);
    refreshEditorFrame();
    if (journalVisible) switchWorkspace("diagram");
    retainedObserver = {
      id: previous.id, credential: previous.observer, generation: snapshot.generation,
    };
    for (const member of runFamily.values()) {
      clearTimeout(member.timer);
      clearTimeout(member.equipmentTimer);
      member.controller = member.observer = "";
    }
    runFamily.clear();
    monitorSession();
    sendScopeWindows();
    setScope([]);
    message(`Left run ${previous.id} paused at ${numericText(snapshot.time)} s.`);
  });
});

async function loadStartupExample() {
  const example = new URLSearchParams(location.search).get("example");
  if (!["dc-motor", "operator-panel", "phase-portrait", "pump-tank", "pumping-station", "three-reservoir-station"].includes(example)) return;
  const panel = example === "operator-panel";
  const phase = example === "phase-portrait";
  const pumpTank = example === "pump-tank";
  const pumping = example === "pumping-station";
  const reservoirs = example === "three-reservoir-station";
  const prepareExperiment = reservoirs ? prepareThreeReservoirExperiment : pumping ? preparePumpingStationExperiment : null;
  const filename = `${example.replaceAll("-", "_")}.json`;
  const label = panel ? "operator panel" : phase ? "phase portrait" : pumping ? "pumping station"
    : reservoirs ? "three-reservoir station" : pumpTank ? "pump and tank" : "DC motor";
  const original = draft;
  const revision = draftRevision;
  const initialOpenRequest = openRequest;
  const loading = new AbortController();
  const { signal } = loading;
  const current = () => !signal.aborted && canEdit() && !editorDialogOpen()
    && openRequest === initialOpenRequest && draft === original && draftRevision === revision;
  const abandon = () => loading.abort();
  library.addEventListener("click", (event) => {
    if (event.target.closest("button")) abandon();
  }, { capture: true, signal });
  byId("new-document").addEventListener("click", abandon, { signal });
  byId("open-file").addEventListener("click", abandon, { signal });
  byId("draft-scenarios").addEventListener("click", abandon, { signal });
  byId("create-run").addEventListener("submit", abandon, { signal });
  if (prepareExperiment) {
    byId("draft-experiment").addEventListener("click", abandon, { signal });
    byId("locate-events").addEventListener("change", abandon, { signal });
  }
  let initialMode = pumpTank ? "compact" : "full";
  if (pumpTank) {
    for (const control of modeControls) {
      control.addEventListener("click", () => { initialMode = control.dataset.mode; }, { signal });
    }
  }
  const edited = new Set();
  const [stepSize, steps] = panel ? ["0.125", "1"] : pumpTank ? ["0.00390625", "1024"]
    : prepareExperiment ? ["0.015625", "512"] : phase ? ["0.03125", "512"] : ["0.0009765625", "3072"];
  const settings = [
    [byId("step-size"), byId("step-size").defaultValue, stepSize],
    [byId("run-steps"), byId("run-steps").defaultValue, steps],
  ];
  if (!panel) settings.push([byId("solver"), "euler", "rk4"]);
  for (const [control] of settings) {
    const markEdited = () => edited.add(control);
    control.addEventListener("input", markEdited, { signal });
    control.addEventListener("change", markEdited, { signal });
  }
  try {
    const assetSignal = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const asset = async (name) => {
      const response = await fetch(`/editor/examples/${name}.json`, {
        credentials: "omit", cache: "no-store", redirect: "error", signal: assetSignal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${name}.json`);
      return response.text();
    };
    const [text, planText] = await Promise.all([asset(example), prepareExperiment ? asset(`${example}-experiment`) : null]);
    await starterCatalogReady;
    if (!current()) return;
    const document = readDocument(text, starterCatalog.sections);
    const attachment = prepareExperiment ? prepareExperiment(document, JSON.parse(planText)) : null;
    setDocument(document, filename, null, initialMode);
    if (attachment) experiment.attachPreset(attachment);
    for (const [control, initial, suggested] of settings) {
      if (!edited.has(control) && control.value === initial) control.value = suggested;
    }
    syncSolverFields();
    if (panel) switchWorkspace("panel");
    if (reservoirs) switchWorkspace("mimic");
    message(panel ? "Create a run, choose Drive, then Start / continue. Set gain to 3 and take another step."
      : phase ? "Choose Create run, then Start / continue. Open Phase portrait and choose XY to see the oscillator."
        : pumping ? "Primary supply loss at 0.5 s and restoration at 2.5 s. Choose Create run, then Run until 1 s. Inspect the panel, Scopes and Event journal before continuing to 3.5 s."
          : reservoirs ? "Choose Create run, set Simulation speed to ×1, then Run until 1 s. Save a Live checkpoint before continuing."
          : pumpTank ? "Choose Create run, then Start / continue. Open Level (m) to follow the tank level."
          : "Opened the DC motor example. Choose Create run, then Start / continue. Open Position Scope to inspect the move.");
  } catch (error) {
    if (current()) message(`Could not open the ${label} example. ${error.message}`, true);
  } finally {
    abandon();
  }
}

new ResizeObserver(() => {
  if (placementPress) placementPress.moved = true;
  if (!refitIfNeeded()) scheduleWires();
}).observe(viewport);

async function loadStarterCatalog() {
  try {
    const data = await request("/editor/block-library.json");
    if (!Array.isArray(data.sections) || !Array.isArray(data.starters)
        || [...countFields.keys()].some(option => !data.counts?.[option])) {
      throw new Error("Invalid starter catalog.");
    }
    starterCatalog = data;
    for (const [option, field] of countFields) {
      const spec = starterCatalog.counts[option];
      field.min = spec.min;
      field.max = spec.max;
      field.step = 1;
      field.value = spec.default;
      field.closest("label").querySelector("span").textContent = spec.label;
    }
    starterCatalogStatus = "";
  } catch (error) {
    starterCatalogStatus = `Could not load the starter catalog. ${error.message}`;
  }
  if (!run) {
    showLibrary(currentGraph().definitionId);
    updateTools();
  }
}

const starterCatalogReady = loadStarterCatalog();
const authoring = library.querySelector(".library-authoring");
const narrowLibrary = matchMedia("(max-width: 520px)");
function placeAuthoring() {
  const parent = narrowLibrary.matches ? library : library.querySelector(".library-heading");
  if (authoring.parentElement === parent) return;
  const focused = authoring.querySelector(":focus");
  parent.append(authoring);
  focused?.focus();
}
placeAuthoring();
narrowLibrary.addEventListener("change", placeAuthoring);
const newTransfer = button(undefined, (event) => openDefinition(transfers, event.currentTarget));
newTransfer.id = "new-transfer";
newTransfer.setAttribute("aria-haspopup", "dialog");
newTransfer.append(blockIcon({ kind: "built_in", operation: "transfer_function" }), element("span", "Transfer Function"));
authoring.append(newTransfer);
const newSampledSignal = button(undefined, (event) => openDefinition(sampledSignals, event.currentTarget));
newSampledSignal.id = "new-sampled";
newSampledSignal.setAttribute("aria-haspopup", "dialog");
newSampledSignal.append(blockIcon({ kind: "built_in", operation: "sampled_signal" }), element("span", "Sampled Signal"));
authoring.append(newSampledSignal);
render();
syncSolverFields();
updateRunControls();
loadStartupExample();
