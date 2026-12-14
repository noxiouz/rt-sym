import { draftDisabledMembership, entries, identifierLabel, observationKey } from "./model.js";
import { findParameterOwners, resolveTarget } from "./navigation.js";
import { controlLabel, controlTarget } from "../panel/model.js";

const KIND = "rt-sym-experiment";
const MAX_BYTES = 256 * 1024;
const MAX_WRITES = 1024;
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
  if (!shape(value, ["kind", "version", "writes"]) || value.kind !== KIND || value.version !== 1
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

function ownerIssue(document, target) {
  if (!controlTarget(document, target)) return "Choose the existing writable owner rather than a bound member.";
  if (target.kind === "project_variable") return "";
  const placed = resolveTarget(document, target);
  if (draftDisabledMembership(document, target.path)) return "The target is disabled.";
  if (fixed.has(placed.definition.operation)) return "The target is fixed for a run.";
  return "";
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
  const rowForm = byId("experiment-row");
  const time = byId("experiment-time");
  const value = byId("experiment-value");
  const label = byId("experiment-label");
  const query = byId("experiment-query");
  const picker = byId("experiment-owner");
  const owner = byId("experiment-selected-owner");
  const searchHint = byId("experiment-search-hint");
  const status = byId("experiment-dialog-status");
  const review = byId("experiment-review");
  const preview = byId("experiment-preview");
  const reviewButton = byId("review-experiment");
  const attachButton = byId("attach-experiment");
  const detachButton = byId("detach-experiment");
  let plan = null;
  let attached = null;
  let needsReview = false;
  let confirmedPreview = null;
  let editIndex = null;
  let selected = null;
  let candidates = [];
  let readId = 0;

  function report(text = "", error = false) {
    status.textContent = text;
    status.toggleAttribute("data-error", error);
    if (error) status.scrollIntoView({ block: "nearest" });
  }

  function attachmentText() {
    if (attached) return `Experiment attached · ${attached.plan.writes.length} writes`;
    return needsReview ? "Experiment needs review" : "No experiment attached";
  }

  function renderAttachment() {
    attachmentStatus.textContent = attachmentText();
    locateEvents.disabled = !context().canEdit || Boolean(attached);
    const editing = editIndex !== null;
    add.disabled = editing || (plan?.writes.length ?? 0) >= MAX_WRITES;
    reviewButton.disabled = editing || !plan?.writes.length;
    detachButton.disabled = editing || (!attached && !needsReview);
    file.disabled = editing;
    save.disabled = !plan;
    for (const button of list.querySelectorAll("button")) button.disabled = editing;
  }

  function update(run, busy) {
    launcher.disabled = busy;
    const progress = run?.snapshot.experiment;
    progressStatus.hidden = !progress;
    if (progress) {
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
    if (attached && attached.signature !== experimentOwnerSignature(context().draft)) invalidate();
  }

  function replaced() {
    readId += 1;
    invalidate();
    if (dialog.open) dialog.close();
  }

  function choose(target) {
    selected = target;
    owner.textContent = target ? controlLabel(target) : "No owner selected.";
  }

  function search() {
    const draft = context().draft;
    const { found, truncated } = findParameterOwners(draft, query.value);
    candidates = found;
    picker.replaceChildren(new Option("Choose a parameter owner", ""));
    for (const [index, item] of found.entries()) {
      const issue = ownerIssue(draft, item.source);
      const option = new Option(item.label, String(index));
      option.disabled = Boolean(issue);
      if (issue) option.textContent += ` · ${issue}`;
      picker.add(option);
    }
    searchHint.textContent = truncated ? "Refine the search to see more matches." : found.length ? "" : "No matching owners.";
  }

  function openRow(index, origin) {
    if (editIndex) return;
    readId += 1;
    resetPreview();
    editIndex = { index, origin };
    renderAttachment();
    const row = plan?.writes[index];
    time.value = row?.time ?? "";
    value.value = row?.value ?? "";
    label.value = row?.label ?? "";
    query.value = "";
    choose(row?.target ?? null);
    search();
    rowForm.hidden = false;
    time.focus();
  }

  function closeRow() {
    rowForm.hidden = true;
    const origin = editIndex?.origin;
    editIndex = null;
    renderAttachment();
    (origin?.isConnected ? origin : add).focus();
  }

  function renderList() {
    list.replaceChildren();
    const writes = plan?.writes ?? [];
    list.hidden = !writes.length;
    for (const [index, write] of writes.entries()) {
      const item = document.createElement("li");
      const text = document.createElement("span");
      text.textContent = `${write.time} s · ${controlLabel(write.target)} = ${write.value}`
        + (write.label ? ` · ${write.label}` : "");
      const edit = document.createElement("button");
      edit.type = "button";
      edit.textContent = "Edit";
      edit.setAttribute("aria-label", `Edit write ${index + 1}`);
      edit.addEventListener("click", () => openRow(index, edit));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove write ${index + 1}`);
      remove.addEventListener("click", () => {
        if (editIndex) return;
        assign(writes.filter((_, position) => position !== index));
        add.focus();
      });
      item.append(text, edit, remove);
      list.append(item);
    }
    renderAttachment();
  }

  function assign(writes) {
    plan = experimentPlan({kind: KIND, version: 1, writes});
    readId += 1;
    invalidate();
    needsReview = Boolean(plan.writes.length);
    renderList();
  }

  function open() {
    if (dialog.open) return;
    report();
    resetPreview();
    rowForm.hidden = true;
    editIndex = null;
    renderList();
    dialog.showModal();
    add.focus();
  }

  function runPlan() {
    draftChanged();
    return attached?.plan ?? null;
  }

  query.addEventListener("input", search);
  picker.addEventListener("change", () => {
    if (picker.value !== "") choose(candidates[Number(picker.value)].source);
  });
  dialog.addEventListener("keydown", event => {
    protectKeys(event);
    if (event.target === query && event.key === "Enter") event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    readId += 1;
    refresh();
    launcher.focus({ preventScroll: true });
  });
  byId("close-experiment").addEventListener("click", () => dialog.close());
  add.addEventListener("click", () => openRow(undefined, add));
  byId("cancel-experiment-row").addEventListener("click", closeRow);
  rowForm.addEventListener("submit", event => {
    event.preventDefault();
    if (!editIndex || !selected) {
      report("Choose a parameter owner for the write.", true);
      return;
    }
    const issue = ownerIssue(context().draft, selected);
    if (issue) {
      report(issue, true);
      return;
    }
    try {
      const writes = [...(plan?.writes ?? [])];
      const write = {time: time.valueAsNumber, target: selected, value: value.valueAsNumber};
      if (label.value !== "") write.label = label.value;
      if (editIndex.index === undefined) writes.push(write);
      else writes[editIndex.index] = write;
      assign(writes);
      report("Saved the write in this plan.");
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
      assign(incoming.writes);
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
    if (!plan?.writes.length) return;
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
    confirmedPreview = valid ? { signature: experimentOwnerSignature(draft), plan: structuredClone(plan) } : null;
    review.hidden = false;
    attachButton.disabled = !valid;
    if (valid) attachButton.focus();
    else report("Resolve the unavailable owners before attaching.", true);
  });
  attachButton.addEventListener("click", () => {
    if (!confirmedPreview || confirmedPreview.signature !== experimentOwnerSignature(context().draft)) {
      report("The diagram changed. Review the owners again.", true);
      return;
    }
    attached = confirmedPreview;
    needsReview = false;
    locateEvents.checked = true;
    renderAttachment();
    dialog.close();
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

  return { open, update, draftChanged, replaced, runPlan, attached: () => Boolean(attached) };
}
