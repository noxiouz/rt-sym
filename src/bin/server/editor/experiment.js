import { draftDisabledMembership, entries, identifierLabel, observationKey, portNames, portShapes } from "./model.js";
import { findOutputs, findParameterOwners, occurrenceLabel, resolveTarget } from "./navigation.js";
import { controlLabel, controlTarget, outputSource } from "../panel/model.js";

const KIND = "rt-sym-experiment";
const MAX_BYTES = 256 * 1024;
const MAX_WRITES = 1024;
const MAX_ALARMS = 128;
const MAX_LABEL = 160;
const utf8 = new TextEncoder();
const fixed = new Set([
  "transport_delay", "unit_delay", "transfer_function", "sampled_signal", "comparison",
  "hysteresis_relay", "sr_latch", "on_delay_timer",
]);
const exact = value => typeof value === "string" && !/[\uD800-\uDFFF]/u.test(value);
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const shape = (value, keys) => object(value) && Object.keys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value, key));
const bytes = text => utf8.encode(text).length;
const targetKey = target => target.kind === "project_variable"
  ? JSON.stringify([target.kind, target.name]) : JSON.stringify([target.kind, target.path, target.member]);

export function experimentPlan(value) {
  const keys = ["kind", "version", "writes"];
  if (object(value) && Object.hasOwn(value, "alarms")) keys.push("alarms");
  if (!shape(value, keys) || value.kind !== KIND || value.version !== 1
      || !Array.isArray(value.writes) || value.writes.length > MAX_WRITES) {
    throw new Error("Expected a version-1 rt-sym-experiment plan with up to 1024 writes.");
  }
  const seen = new Set();
  const writes = value.writes.map(row => {
    const keys = ["time", "target", "value"];
    if (object(row) && Object.hasOwn(row, "label")) keys.push("label");
    if (!shape(row, keys) || !Number.isFinite(row.time) || row.time < 0 || !Number.isFinite(row.value)) {
      throw new Error("Each write needs a target, finite nonnegative time and finite value.");
    }
    const target = row.target;
    let owner;
    if (shape(target, ["kind", "name"]) && target.kind === "project_variable" && exact(target.name)) {
      owner = { kind: target.kind, name: target.name };
    } else if (shape(target, ["kind", "path", "member"]) && target.kind === "parameter"
        && Array.isArray(target.path) && target.path.length && target.path.every(exact) && exact(target.member)) {
      owner = { kind: target.kind, path: [...target.path], member: target.member };
    } else {
      throw new Error("Choose an exact project variable or qualified parameter owner.");
    }
    const entry = { time: row.time || 0, target: owner, value: row.value || 0 };
    if (keys.includes("label")) {
      if (!exact(row.label) || bytes(row.label) > MAX_LABEL) {
        throw new Error("A write label must be UTF-8 text of at most 160 bytes.");
      }
      entry.label = row.label;
    }
    const key = JSON.stringify([entry.time, targetKey(owner)]);
    if (seen.has(key)) throw new Error(`Duplicate write at ${entry.time} s for ${controlLabel(owner)}.`);
    seen.add(key);
    return entry;
  });
  writes.sort((a, b) => a.time - b.time);
  const result = { kind: KIND, version: 1, writes };
  if (keys.includes("alarms")) {
    if (!Array.isArray(value.alarms) || value.alarms.length > MAX_ALARMS) {
      throw new Error("An experiment can declare up to 128 alarms.");
    }
    const names = new Set();
    result.alarms = value.alarms.map(alarm => {
      if (!shape(alarm, ["name", "signal"]) || !exact(alarm.name) || !alarm.name || bytes(alarm.name) > MAX_LABEL) {
        throw new Error("An alarm name must contain between 1 and 160 UTF-8 bytes.");
      }
      const { signal } = alarm;
      if (!shape(signal, ["instance", "member"]) || !Array.isArray(signal.instance) || !signal.instance.length
          || !signal.instance.every(exact) || !exact(signal.member)) {
        throw new Error("Choose an exact instance path and output for the alarm.");
      }
      if (names.has(alarm.name)) throw new Error(`Duplicate alarm name ${identifierLabel(alarm.name)}.`);
      names.add(alarm.name);
      return { name: alarm.name, signal: { instance: [...signal.instance], member: signal.member } };
    });
  }
  if (bytes(JSON.stringify(result)) > MAX_BYTES) throw new Error("Experiment plan exceeds 256 KiB.");
  return result;
}

// Numeric defaults, overrides and appearance do not affect the owner graph.
export function experimentOwnerSignature(document) {
  const placements = graph => entries(graph.instances).map(([name, placed]) =>
    [name, placed.definition, placed.disabled ?? null, entries(placed.parameter_refs ?? {})]);
  const definitions = entries(document.definitions).map(([id, definition]) => [
    id, definition.kind, definition.operation, Object.keys(definition.parameters).sort(),
    definition.graph ? placements(definition.graph) : null,
    entries(definition.bindings?.parameters ?? {}).map(([member, targets]) =>
      [member, targets.map(target => [target.instance, target.member])]),
  ]);
  return JSON.stringify([Object.keys(document.project_variables ?? {}).sort(), placements(document.root), definitions]);
}

export const alarmLabel = signal => `${occurrenceLabel(signal.instance)} / ${identifierLabel(signal.member)}`;

export function alarmDraftSource(document, signal, shapes = portShapes(document.definitions)) {
  const placed = resolveTarget(document, { path: signal.instance });
  if (!placed) return null;
  for (const port of portNames(placed.definition, "outputs")) {
    const shape = shapes(placed.instance.definition, "outputs", port);
    if (shape === "scalar" && port === signal.member) return { path: signal.instance, port };
    if (typeof shape !== "number") continue;
    for (let lane = 1; lane <= shape; lane += 1) {
      if (`${port}[${lane}]` === signal.member) return { path: signal.instance, port, lane };
    }
  }
  return null;
}

export function experimentAttachmentSignature(document, plan) {
  const owners = plan.writes.length ? experimentOwnerSignature(document) : null;
  const alarms = plan.alarms ?? [];
  if (!alarms.length) return owners;
  const shapes = portShapes(document.definitions);
  return JSON.stringify([owners, alarms.map(({ signal }) => {
    const source = alarmDraftSource(document, signal, shapes);
    if (!source) return null;
    const identity = [];
    for (let depth = 1; depth <= source.path.length; depth += 1) {
      const placed = resolveTarget(document, { path: source.path.slice(0, depth) });
      identity.push([placed.instance.definition, placed.instance.disabled ?? null]);
    }
    let path = [...source.path];
    let port = source.port;
    const visited = new Set();
    while (true) {
      const placed = resolveTarget(document, { path });
      if (!placed) break;
      const { definition, instance } = placed;
      const key = JSON.stringify([instance.definition, port]);
      if (visited.has(key)) break;
      visited.add(key);
      identity.push([path, instance.definition, instance.disabled ?? null, port,
        shapes(instance.definition, "outputs", port)]);
      if (!Object.hasOwn(definition.bindings?.outputs ?? {}, port)) break;
      const binding = definition.bindings.outputs[port];
      path = [...path, binding.instance];
      port = binding.port;
    }
    return [source.lane, identity];
  })]);
}

export function ownerIssue(document, target) {
  if (!controlTarget(document, target)) return "Choose the existing writable owner rather than a bound member.";
  if (target.kind === "project_variable") return "";
  const placed = resolveTarget(document, target);
  if (draftDisabledMembership(document, target.path)) return "The target is disabled.";
  if (fixed.has(placed.definition.operation)) return "The target is fixed for a run.";
  return "";
}

export function alarmSourceAvailable(document, signal, shapes) {
  const inactive = draftDisabledMembership(document, signal.instance);
  return Boolean(alarmDraftSource(document, signal, shapes) && (!inactive || inactive.direct));
}

// The explicitly requested bundled example must have usable writes and alarms
// before its diagram or attachment is shown.
const pumpAlarms = [
  ["Primary pump unavailable", "Station control", "primary_fault"],
  ["Standby pump running", "Standby pump", "running"],
];

function prepareStationExperiment(document, data, expectedAlarms, name) {
  const plan = experimentPlan(data);
  const times = [0.5, 2.5];
  const exactWrites = plan.writes.length === times.length && plan.writes.every(({ time, value, target }, index) =>
    time === times[index] && value === index && target.kind === "parameter"
    && target.path.length === 1 && target.path[0] === "Station control" && target.member === "primary_available");
  const exactAlarms = plan.alarms?.length === expectedAlarms.length && plan.alarms.every(({ name, signal }, index) => {
    const [alarm, instance, member] = expectedAlarms[index];
    return name === alarm && signal.instance.length === 1 && signal.instance[0] === instance && signal.member === member;
  });
  if (!exactWrites || !exactAlarms) {
    throw new Error(`The bundled plan does not match the ${name}'s scheduled outage and alarms.`);
  }
  for (const { target } of plan.writes) {
    const issue = ownerIssue(document, target);
    if (issue) throw new Error(`${controlLabel(target)}. ${issue}`);
  }
  const shapes = portShapes(document.definitions);
  for (const { signal } of plan.alarms) {
    if (!alarmSourceAvailable(document, signal, shapes)) {
      throw new Error(`Alarm output ${alarmLabel(signal)} is unavailable in the bundled diagram.`);
    }
  }
  return { plan, signature: experimentAttachmentSignature(document, plan) };
}

export function preparePumpingStationExperiment(document, data) {
  return prepareStationExperiment(document, data, pumpAlarms, "pumping station");
}

export function prepareThreeReservoirExperiment(document, data) {
  // readDocument has already validated every placement and symbol in the saved Mimic.
  if (!document.mimic?.items.length) throw new Error("The bundled station needs a nonempty Mimic artboard.");
  return prepareStationExperiment(document, data, [...pumpAlarms,
    ["Receiving reservoir high", "Station control", "receiver_high"],
  ], "three-reservoir station");
}

export function reflectScheduledParameters(run, snapshot) {
  if (!run.experimentPlan) return null;
  const writes = run.experimentPlan.writes;
  const confirmed = new Map();
  let first = run.experimentApplied ?? 0;
  if (snapshot.generation !== run.snapshot.generation) {
    for (const { target } of writes) {
      if (target.kind === "parameter") confirmed.set(observationKey(target.path, target.member), undefined);
    }
    first = 0;
  }
  const applied = snapshot.experiment?.applied_writes ?? 0;
  for (const { target, value } of writes.slice(first, applied)) {
    if (target.kind === "parameter") confirmed.set(observationKey(target.path, target.member), value);
  }
  for (const [key, value] of confirmed) {
    if (value === undefined) run.parameters.delete(key);
    else run.parameters.set(key, value);
    run.unconfirmed.delete(key);
  }
  run.experimentApplied = applied;
  return confirmed.size ? confirmed : null;
}

// Alarms and scenario checks both name an exact placed output, including its lane.
export function createPlanPicker(context, query, picker, alarmLane, owner, searchHint) {
  let alarm;
  let selected = null;
  let candidates = [];
  let alarmPort = null;
  let shapes = null;

  function choose(target) {
    selected = target;
    owner.textContent = target ? (alarm ? alarmLabel(target) : controlLabel(target))
      : alarm ? "No output selected." : "No owner selected.";
  }

  function chooseAlarmPort(source, lane = 1) {
    alarmPort = source;
    const placed = resolveTarget(context().draft, { path: source.path });
    const shape = shapes(placed.instance.definition, "outputs", source.port);
    const vector = typeof shape === "number";
    alarmLane.closest("label").hidden = !vector;
    alarmLane.disabled = !vector;
    alarmLane.max = vector ? String(shape) : "";
    alarmLane.value = lane;
    choose(outputSource(context().draft, vector ? { ...source, lane } : source, shapes));
  }

  function search() {
    const draft = context().draft;
    const { found, truncated } = (alarm ? findOutputs : findParameterOwners)(draft, query.value, undefined, true);
    candidates = found;
    picker.replaceChildren(new Option(alarm ? "Choose an output" : "Choose a parameter owner", ""));
    for (const [index, item] of found.entries()) {
      const issue = alarm ? "" : ownerIssue(draft, item.source);
      const option = new Option(item.label, String(index));
      option.disabled = Boolean(issue);
      if (issue) option.textContent += ` · ${issue}`;
      picker.add(option);
    }
    searchHint.textContent = truncated ? "Refine the search to see more matches." : found.length ? "" : alarm ? "No matching outputs." : "No matching owners.";
  }

  query.addEventListener("input", search);
  picker.addEventListener("change", () => {
    if (picker.value === "") return;
    const source = candidates[Number(picker.value)].source;
    if (alarm) chooseAlarmPort(source);
    else choose(source);
  });
  alarmLane.addEventListener("input", () => {
    if (alarmPort) choose(outputSource(context().draft, { ...alarmPort, lane: alarmLane.valueAsNumber }, shapes));
  });

  function reset(target, output = true) {
    alarm = output;
    query.value = "";
    alarmLane.closest("label").hidden = true;
    alarmLane.disabled = true;
    shapes = alarm ? portShapes(context().draft.definitions) : null;
    alarmPort = null;
    const source = alarm && target && alarmDraftSource(context().draft, target, shapes);
    if (source) chooseAlarmPort(source, source.lane);
    else choose(target);
    search();
  }

  return { reset, selection: () => selected };
}

export function createExperimentEditor({ context, protectKeys, refresh }) {
  const byId = id => document.getElementById(id);
  const dialog = byId("experiment-dialog");
  const launcher = byId("draft-experiment");
  const locateEvents = byId("locate-events");
  const attachmentStatus = byId("experiment-attachment");
  const progressStatus = byId("experiment-progress");
  const file = byId("open-experiment");
  const save = byId("save-experiment");
  const list = byId("experiment-writes");
  const add = byId("experiment-add");
  const alarmList = byId("experiment-alarms");
  const addAlarm = byId("experiment-add-alarm");
  const alarmName = byId("experiment-alarm-name");
  const alarmLane = byId("experiment-alarm-lane");
  const saveRow = byId("save-experiment-row");
  const cancelRowButton = byId("cancel-experiment-row");
  const rowForm = byId("experiment-row");
  const time = byId("experiment-time");
  const value = byId("experiment-value");
  const label = byId("experiment-label");
  const query = byId("experiment-query");
  const picker = byId("experiment-owner");
  const owner = byId("experiment-selected-owner");
  const searchHint = byId("experiment-search-hint");
  const sourcePicker = createPlanPicker(context, query, picker, alarmLane, owner, searchHint);
  const caseName = byId("scenario-case-name");
  const saveCase = byId("save-scenario-case");
  const status = byId("experiment-dialog-status");
  const review = byId("experiment-review");
  const preview = byId("experiment-preview");
  const reviewButton = byId("review-experiment");
  const attachButton = byId("attach-experiment");
  const detachButton = byId("detach-experiment");
  let plan = null;
  let caseEdit = null;
  let attached = null;
  let needsReview = false;
  let confirmedPreview = null;
  let editIndex = null;
  let readId = 0;

  function report(text = "", error = false) {
    status.textContent = text;
    status.toggleAttribute("data-error", error);
    if (error) status.scrollIntoView({ block: "nearest" });
  }

  function attachmentText() {
    if (attached) {
      const { writes, alarms } = attached.plan;
      return `Experiment attached · ${writes.length} writes` + (alarms?.length ? ` · ${alarms.length} alarms` : "");
    }
    return needsReview ? "Experiment needs review" : "No experiment attached";
  }

  function renderAttachment() {
    attachmentStatus.textContent = attachmentText();
    const tools = byId("tools-toggle");
    if (attached || needsReview) tools.dataset.plan = attached ? "attached" : "review";
    else delete tools.dataset.plan;
    tools.title = attached || needsReview ? `Tools · ${attachmentStatus.textContent}` : "Tools";
    tools.setAttribute("aria-label", tools.title);
    locateEvents.disabled = !context().canEdit || Boolean(attached);
    const editing = editIndex !== null;
    add.disabled = editing || (plan?.writes.length ?? 0) >= MAX_WRITES;
    addAlarm.disabled = editing || (plan?.alarms?.length ?? 0) >= MAX_ALARMS;
    reviewButton.disabled = editing || !hasEntries(plan);
    detachButton.disabled = editing || (!attached && !needsReview);
    file.disabled = editing;
    save.disabled = !plan;
    saveCase.disabled = editing;
    for (const section of [list, alarmList]) {
      for (const button of section.querySelectorAll("button")) button.disabled = editing;
    }
  }

  function update(run, busy) {
    launcher.disabled = busy;
    const progress = run?.snapshot.experiment;
    progressStatus.hidden = !progress?.total_writes;
    if (progress?.total_writes) {
      const next = progress.next_time === null ? "Complete" : `Next write at ${progress.next_time} s`;
      const recent = progress.latest?.writes[0];
      const others = (progress.latest?.writes.length ?? 1) - 1;
      const text = `Experiment · ${progress.applied_writes} of ${progress.total_writes} writes · ${next}`
        + (recent ? ` · Last at ${progress.latest.time} s · ${recent.label || controlLabel(recent.target)}` : "")
        + (others ? ` · ${others} more` : "");
      if (progressStatus.textContent !== text) progressStatus.textContent = text;
    }
  }

  function resetPreview() {
    confirmedPreview = null;
    review.hidden = true;
    preview.replaceChildren();
  }

  function invalidate() {
    if (attached) {
      attached = null;
      needsReview = true;
    }
    resetPreview();
    renderAttachment();
  }

  function draftChanged() {
    if (attached && attached.signature !== experimentAttachmentSignature(context().draft, attached.plan)) invalidate();
  }

  function replaced() {
    endSession();
    invalidate();
    if (dialog.open) dialog.close();
  }

  const hasEntries = candidate => candidate?.writes.length || candidate?.alarms?.length;

  function openRow(kind, index, origin) {
    if (editIndex) return;
    readId += 1;
    resetPreview();
    editIndex = { kind, index, origin };
    const alarm = kind === "alarm";
    const row = (alarm ? plan?.alarms : plan?.writes)?.[index];
    byId("experiment-write-fields").hidden = alarm;
    alarmName.closest("label").hidden = !alarm;
    byId("experiment-query-caption").textContent = alarm ? "Find an output" : "Find a parameter owner";
    byId("experiment-owner-caption").textContent = alarm ? "Output source" : "Parameter owner";
    rowForm.setAttribute("aria-label", alarm ? "Alarm declaration" : "Scheduled write");
    saveRow.textContent = alarm ? "Save alarm" : "Save write";
    cancelRowButton.textContent = alarm ? "Cancel alarm" : "Cancel write";
    time.value = row?.time ?? "";
    value.value = row?.value ?? "";
    label.value = row?.label ?? "";
    alarmName.value = row?.name ?? "";
    editIndex.loadedName = alarmName.value;
    sourcePicker.reset(alarm ? row?.signal : row?.target, alarm);
    renderAttachment();
    rowForm.hidden = false;
    (alarm ? alarmName : time).focus();
  }

  function closeRow() {
    rowForm.hidden = true;
    const { origin, kind } = editIndex ?? {};
    editIndex = null;
    renderAttachment();
    (origin?.isConnected ? origin : kind === "alarm" ? addAlarm : add).focus();
  }

  function renderRows(container, rows, kind, textOf) {
    container.replaceChildren();
    container.hidden = !rows.length;
    for (const [index, row] of rows.entries()) {
      const item = document.createElement("li");
      const text = document.createElement("span");
      text.textContent = textOf(row);
      const edit = document.createElement("button");
      edit.type = "button";
      edit.textContent = "Edit";
      edit.setAttribute("aria-label", `Edit ${kind} ${index + 1}`);
      edit.addEventListener("click", () => openRow(kind, index, edit));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove ${kind} ${index + 1}`);
      remove.addEventListener("click", () => {
        if (editIndex) return;
        const remaining = rows.filter((_, position) => position !== index);
        if (kind === "alarm") assign(plan.writes, remaining);
        else assign(remaining, plan.alarms);
        (kind === "alarm" ? addAlarm : add).focus();
      });
      item.append(text, edit, remove);
      container.append(item);
    }
  }

  function renderList() {
    renderRows(list, plan?.writes ?? [], "write", write => `${write.time} s · ${controlLabel(write.target)} = ${write.value}`
      + (write.label ? ` · ${write.label}` : ""));
    renderRows(alarmList, plan?.alarms ?? [], "alarm", alarm => `${identifierLabel(alarm.name)} · ${alarmLabel(alarm.signal)}`);
    renderAttachment();
  }

  function assign(writes, alarms) {
    const candidate = {kind: KIND, version: 1, writes};
    if (alarms !== undefined) candidate.alarms = alarms;
    plan = experimentPlan(candidate);
    readId += 1;
    if (!caseEdit) {
      invalidate();
      needsReview = Boolean(hasEntries(plan));
    }
    renderList();
  }

  function open() {
    if (dialog.open) return;
    readId += 1;
    report();
    resetPreview();
    rowForm.hidden = true;
    editIndex = null;
    byId("experiment-title").textContent = caseEdit ? "Scenario case" : "Experiment plan";
    byId("experiment-help").hidden = Boolean(caseEdit);
    byId("scenario-case-fields").hidden = !caseEdit;
    byId("experiment-actions").hidden = Boolean(caseEdit);
    byId("scenario-case-actions").hidden = !caseEdit;
    renderList();
    dialog.showModal();
    (caseEdit ? caseName : add).focus();
  }

  function openCase(item, commit) {
    if (dialog.open) return;
    caseName.value = item.name;
    caseEdit = { original: plan, name: item.name, loadedName: caseName.value, commit };
    plan = experimentPlan(item.experiment);
    open();
  }

  // A second dialog can open before the browser delivers the close event.
  function endSession() {
    readId += 1;
    if (!caseEdit) return;
    plan = caseEdit.original;
    caseEdit = null;
  }

  function close() {
    endSession();
    dialog.close();
  }

  function setAttachment(prepared) {
    attached = prepared;
    needsReview = false;
    locateEvents.checked = true;
    renderAttachment();
  }

  function attachPreset(prepared) {
    readId += 1;
    resetPreview();
    plan = prepared.plan;
    setAttachment(prepared);
  }

  function runPlan() {
    draftChanged();
    return attached?.plan ?? null;
  }

  dialog.addEventListener("keydown", event => {
    protectKeys(event);
    if (event.target === query && event.key === "Enter") event.preventDefault();
  });
  dialog.addEventListener("cancel", endSession);
  dialog.addEventListener("close", () => {
    if (dialog.open || byId("scenarios-dialog").open) return;
    refresh();
    launcher.focus({ preventScroll: true });
  });
  byId("cancel-scenario-case").addEventListener("click", close);
  saveCase.addEventListener("click", () => {
    if (!caseEdit || editIndex) return;
    try {
      const name = caseEdit.loadedName === caseName.value ? caseEdit.name : caseName.value;
      const focus = caseEdit.commit({ name, experiment: plan });
      close();
      focus.focus();
    } catch (error) {
      report(error.message, true);
    }
  });
  byId("close-experiment").addEventListener("click", close);
  add.addEventListener("click", () => openRow("write", undefined, add));
  addAlarm.addEventListener("click", () => openRow("alarm", undefined, addAlarm));
  cancelRowButton.addEventListener("click", closeRow);
  rowForm.addEventListener("submit", event => {
    event.preventDefault();
    if (!editIndex) return;
    const { kind, index } = editIndex;
    const alarm = kind === "alarm";
    const selected = sourcePicker.selection();
    if (!selected) {
      report(alarm ? "Choose a scalar output or a vector lane for the alarm." : "Choose a parameter owner for the write.", true);
      return;
    }
    try {
      const writes = [...(plan?.writes ?? [])];
      if (alarm) {
        const alarms = [...(plan?.alarms ?? [])];
        const previous = alarms[index];
        const name = previous && editIndex.loadedName === alarmName.value ? previous.name : alarmName.value;
        alarms[index ?? alarms.length] = { name, signal: selected };
        assign(writes, alarms);
      } else {
        const issue = ownerIssue(context().draft, selected);
        if (issue) throw new Error(issue);
        const write = {time: time.valueAsNumber, target: selected, value: value.valueAsNumber};
        if (label.value !== "") write.label = label.value;
        writes[index ?? writes.length] = write;
        assign(writes, plan?.alarms);
      }
      report(`Saved the ${kind} in this plan.`);
      closeRow();
    } catch (error) {
      report(error.message, true);
    }
  });

  file.addEventListener("change", async () => {
    const source = file.files[0];
    file.value = "";
    if (!source) return;
    const request = ++readId;
    const original = context().draft;
    const current = () => dialog.open && request === readId && context().draft === original && context().canEdit;
    try {
      if (source.size > MAX_BYTES) throw new Error("Experiment plan exceeds 256 KiB.");
      const buffer = await source.arrayBuffer();
      if (!current()) return;
      const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
      const incoming = experimentPlan(JSON.parse(text));
      assign(incoming.writes, incoming.alarms);
      rowForm.hidden = true;
      editIndex = null;
      report(`Opened ${source.name}.`);
    } catch (error) {
      if (current()) report(error.message, true);
    }
  });
  save.addEventListener("click", () => {
    if (!plan) return;
    const pretty = JSON.stringify(plan, null, 2) + "\n";
    const text = bytes(pretty) <= MAX_BYTES ? pretty : JSON.stringify(plan);
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "experiment.json";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 500);
    report("Saved experiment.json.");
  });

  reviewButton.addEventListener("click", () => {
    if (!hasEntries(plan)) return;
    const draft = context().draft;
    resetPreview();
    const unique = new Map(plan.writes.map(write => [targetKey(write.target), write.target]));
    let valid = true;
    for (const target of unique.values()) {
      const issue = ownerIssue(draft, target);
      const item = document.createElement("li");
      item.textContent = controlLabel(target) + (issue ? ` · ${issue}` : "");
      if (issue) valid = false;
      preview.append(item);
    }
    const shapes = portShapes(draft.definitions);
    for (const { name, signal } of plan.alarms ?? []) {
      const available = alarmSourceAvailable(draft, signal, shapes);
      const item = document.createElement("li");
      item.textContent = `Alarm ${identifierLabel(name)} · ${alarmLabel(signal)}` + (available ? "" : " · Unavailable in this draft");
      preview.append(item);
    }
    confirmedPreview = valid ? { signature: experimentAttachmentSignature(draft, plan), plan: structuredClone(plan) } : null;
    review.hidden = false;
    attachButton.disabled = !valid;
    if (valid) attachButton.focus();
    else report("Resolve the unavailable owners before attaching.", true);
  });
  attachButton.addEventListener("click", () => {
    if (!confirmedPreview || confirmedPreview.signature !== experimentAttachmentSignature(context().draft, confirmedPreview.plan)) {
      report("The diagram changed. Review the attachment again.", true);
      return;
    }
    setAttachment(confirmedPreview);
    close();
  });
  detachButton.addEventListener("click", () => {
    readId += 1;
    attached = null;
    needsReview = false;
    resetPreview();
    renderAttachment();
    report("Detached the plan from this draft.");
    refresh();
    reviewButton.focus();
  });

  return { open, openCase, update, draftChanged, replaced, runPlan, attachPreset, attached: () => Boolean(attached) };
}
