import { identifierLabel } from "./model.js";
import { alarmLabel, createPlanPicker } from "./experiment.js";
import { exactControlNumber } from "../panel/model.js";
import {
  readScenario, scenarioBindings, scenarioCases, scenarioChecks, scenarioDocument, scenarioJson, scenarioReport,
} from "./scenario-model.js";

const byId = id => document.getElementById(id);
const emptyPlan = () => ({ kind: "rt-sym-experiment", version: 1, writes: [] });
const count = (number, noun) => `${number} ${noun}${number === 1 ? "" : "s"}`;
const exactNumber = value => value === undefined ? "" : exactControlNumber(value);
// Chrome's valueAsNumber loses the sign of zero even for an untouched field.
const readNumber = input => input.value === "" ? NaN : Number(input.value);

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function action(key, text, name, handler) {
  const button = element("button", text);
  button.type = "button";
  button.dataset.action = key;
  button.setAttribute("aria-label", `${text} ${name}`);
  button.addEventListener("click", handler);
  return button;
}

function download(name, text, type) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 500);
}

function checkLabel({ kind, signal, trigger, seconds, min, max }) {
  const output = alarmLabel(signal);
  if (kind === "response") return `Trigger ${alarmLabel(trigger)} → Response ${output} within ${exactNumber(seconds)} s`;
  if (kind === "min_high") return `${output} · Minimum high ${seconds} s`;
  return (min === undefined ? "" : `${exactNumber(min)} ≤ `) + output + (max === undefined ? "" : ` ≤ ${exactNumber(max)}`);
}

function checkEditor(context, protectKeys) {
  const dialog = byId("scenario-check-dialog");
  const form = byId("scenario-check-form");
  const kind = byId("scenario-check-kind");
  const name = byId("scenario-check-name");
  const seconds = byId("scenario-seconds");
  const error = byId("scenario-check-error");
  const picker = role => {
    const field = suffix => byId(`scenario-${role}-${suffix}`);
    return createPlanPicker(context, field("query"), field("output"), field("lane"), field("selected"), field("hint"));
  };
  const signal = picker("signal");
  const trigger = picker("trigger");
  let edit;

  function showFields() {
    const response = kind.value === "response";
    const range = kind.value === "range";
    byId("scenario-trigger").hidden = !response;
    byId("scenario-signal-title").textContent = response ? "Response" : "Signal";
    byId("scenario-signal-label").textContent = response ? "Response output" : "Output";
    byId("scenario-bounds").hidden = !range;
    seconds.closest("label").hidden = range;
    byId("scenario-seconds-label").textContent = response ? "Respond within (s)" : "Minimum high time (s)";
    byId("scenario-check-help").textContent = range ? "Include at least one bound. Both limits are inclusive."
      : response ? "Each trigger rise needs a high response by the deadline. Both outputs must read 0 or 1."
      : "Each rise must stay high for at least this long. The output must read 0 or 1.";
    error.textContent = "";
  }

  kind.addEventListener("change", showFields);
  form.addEventListener("input", () => { error.textContent = ""; });
  dialog.addEventListener("keydown", event => {
    protectKeys(event);
    if (event.target.type === "search" && event.key === "Enter") event.preventDefault();
  });
  byId("cancel-scenario-check").addEventListener("click", () => dialog.close());
  form.addEventListener("submit", event => {
    event.preventDefault();
    try {
      const check = {
        name: edit.item && name.value === edit.loadedName ? edit.item.name : name.value,
        kind: kind.value, signal: signal.selection(),
      };
      if (check.kind === "response") {
        check.trigger = trigger.selection();
        if (!check.trigger) throw new Error("Choose a trigger output and a valid lane for a vector.");
      }
      if (!check.signal) throw new Error("Choose an output and a valid lane for a vector.");
      if (check.kind === "range") {
        for (const key of ["min", "max"]) {
          const field = byId(`scenario-${key}`);
          if (field.validity.badInput || field.value !== "") check[key] = readNumber(field);
        }
      } else check.seconds = readNumber(seconds);
      const focus = edit.commit(check);
      dialog.close();
      focus.focus();
    } catch (problem) {
      error.textContent = problem.message;
      error.scrollIntoView({ block: "nearest" });
    }
  });

  return (item, commit) => {
    byId("scenario-check-title").textContent = item ? "Edit check" : "Add check";
    name.value = item?.name ?? "";
    edit = { item, loadedName: name.value, commit };
    kind.value = item?.kind ?? "range";
    byId("scenario-min").value = exactNumber(item?.min);
    byId("scenario-max").value = exactNumber(item?.max);
    seconds.value = exactNumber(item?.seconds);
    signal.reset(item?.signal);
    trigger.reset(item?.trigger);
    showFields();
    dialog.showModal();
    name.focus();
  };
}

const outcomes = { pass: "Pass", fail: "Fail", not_exercised: "Not exercised", inconclusive: "Inconclusive" };

function summary(reports) {
  const results = reports.flatMap(report => report.checks);
  const parts = [`${count(reports.length, "case")} evaluated`];
  if (reports.some(report => !report.complete) || results.some(result => result.reason)) parts.push("Incomplete coverage");
  for (const [status, text] of Object.entries({ fail: "failed", pass: "passed", not_exercised: "not exercised", inconclusive: "inconclusive" })) {
    const total = results.filter(result => result.status === status).length;
    if (total) parts.push(`${count(total, "check")} ${text}`);
  }
  return parts.join(" · ");
}

function renderResult({ check, status, activations, violations, reason, first_violation: evidence }) {
  const row = element("section");
  const label = element("strong", outcomes[status], "scenario-outcome");
  label.dataset.outcome = status;
  const heading = element("h4");
  heading.append(label, " ", identifierLabel(check.name));
  row.append(heading, element("p", checkLabel(check)),
    element("p", `Activations ${activations} · Violations ${violations}`, "scenario-note"));
  if (reason) row.append(element("p", `Incomplete coverage · ${reason}`, "scenario-warning"));
  if (!evidence) return row;

  const { origin, failure, duration, deadline } = evidence;
  const labels = {
    range: ["Previous", "Out of range"], min_high: ["Rise", "First low"], response: ["Trigger", "Response"],
  }[check.kind];
  const detail = element("div", undefined, "scenario-violation");
  let title = violations > 1 ? "First violation" : "Violation";
  if (duration !== undefined) {
    const short = duration > 0 && duration < 1;
    title += " · High for " + (short ? `≈ ${Number((duration * 1000).toPrecision(6))} ms` : `${duration} s`);
  }
  if (deadline !== undefined) title += ` · Deadline ${deadline} s`;
  detail.append(element("strong", title));
  [origin, failure].forEach((sample, index) => {
    if (sample) detail.append(element("p",
      `${labels[index]} · Row ${sample.index} at ${sample.time} s · ${alarmLabel(sample.signal)} = ${exactNumber(sample.value)}`));
  });
  if (duration > 0 && duration < 1) detail.append(element("p", `Recorded duration ${duration} s`, "scenario-note"));
  row.append(detail);
  return row;
}

function renderReport(report, inspect) {
  const row = element("li");
  const heading = element("div", undefined, "actions");
  const name = identifierLabel(report.name);
  heading.append(element("h3", name), action("inspect", "Inspect case", name, inspect));
  row.append(heading, element("p", `${count(report.sample_count, "sample")} · End time ${report.end_time} s`, "scenario-note"));
  if (!report.complete) {
    const reason = report.stop_reason === "step_limit" ? "Step limit" : "Execution failed";
    row.append(element("p", `${reason} · Incomplete · ${report.reason}`, "scenario-warning"));
  }
  for (const result of report.checks) row.append(renderResult(result));
  return row;
}

export function createScenarios({ context, settings, saveModel, replace, experiment, request, inspect, protectKeys, refresh }) {
  const dialog = byId("scenarios-dialog");
  const openFile = byId("open-scenario");
  const save = byId("save-scenario");
  const saveReport = byId("save-scenario-report");
  const endTime = byId("scenario-end-time");
  const maxSteps = byId("scenario-max-steps");
  const addCase = byId("scenario-add-case");
  const addCheck = byId("scenario-add-check");
  const run = byId("run-scenarios");
  const cancel = byId("cancel-scenarios");
  const status = byId("scenario-status");
  const results = byId("scenario-results");
  const editCheck = checkEditor(context, protectKeys);
  let suite = null;
  let approved;
  let needsReview = false;
  let evaluation = null;
  let pending = null;

  function report(text = "", error = false) {
    status.textContent = text;
    status.toggleAttribute("data-error", error);
    if (error) status.scrollIntoView({ block: "nearest" });
  }

  function controls() {
    const blocked = !suite?.cases.length || !suite.checks.length || needsReview;
    save.disabled = blocked;
    run.disabled = blocked || Boolean(pending);
    cancel.hidden = !pending || pending.kind === "open";
    cancel.textContent = pending?.kind === "inspect" ? "Cancel inspection" : "Cancel run";
    saveReport.disabled = !evaluation;
    for (const button of results.querySelectorAll("button")) button.disabled = Boolean(pending);
  }

  function stop() {
    if (!pending) return;
    pending.controller.abort();
    if (pending.kind === "inspect") report("Inspection cancelled. The server may have retained a run.", true);
    else report(pending.kind === "open" ? "Open cancelled." : "Run cancelled. Results cleared.");
    pending = null;
    controls();
  }

  function begin(kind) {
    stop();
    const { draft, revision } = context();
    const job = {
      kind, controller: new AbortController(),
      current() {
        const now = context();
        return pending === job && dialog.open && now.canEdit && now.draft === draft && now.revision === revision;
      },
    };
    pending = job;
    controls();
    return job;
  }

  function invalidate() {
    report();
    stop();
    evaluation = null;
    results.replaceChildren();
    controls();
  }

  function edit(group, index, copy = false) {
    stop();
    const item = suite[group][index];
    const position = copy ? suite[group].length : index;
    const commit = updated => {
      const items = [...suite[group]];
      items[position] = updated;
      const validated = group === "cases" ? scenarioCases(items) : scenarioChecks(items);
      const binding = scenarioBindings(context().draft, group === "cases" ? [updated] : [],
        group === "checks" ? [updated] : [])[group][0];
      if (binding.issue) throw new Error(binding.issue);
      suite[group] = validated;
      approved[group][position] = binding;
      invalidate();
      render();
      return byId(`scenario-${group}`).children[position].querySelector("button");
    };
    if (group === "checks") editCheck(item, commit);
    else experiment.openCase(copy ? { name: `${item.name} copy`, experiment: item.experiment }
      : item ?? { name: "", experiment: emptyPlan() }, commit);
  }

  function remove(group, index) {
    suite[group].splice(index, 1);
    approved[group].splice(index, 1);
    invalidate();
    render();
    (group === "cases" ? addCase : addCheck).focus();
  }

  function renderList(group, bindings) {
    const cases = group === "cases";
    const list = byId(`scenario-${group}`);
    list.replaceChildren();
    for (const [index, item] of suite[group].entries()) {
      const { signature, issue } = bindings[index];
      const warning = issue || (signature !== approved[group][index]?.signature
        ? "The source or owner changed. Review it before saving." : "");
      const row = element("li");
      const summary = element("div");
      const name = identifierLabel(item.name);
      summary.append(element("strong", name));
      const detail = cases ? `${count(item.experiment.writes.length, "write")} · ${count(item.experiment.alarms?.length ?? 0, "alarm")}`
        : checkLabel(item);
      summary.append(element("p", detail, "scenario-note"));
      if (warning) {
        needsReview = true;
        summary.append(element("p", warning, "scenario-warning"));
      }
      const actions = element("div", undefined, "actions");
      const change = action("edit", warning ? "Review" : "Edit", name, () => edit(group, index));
      change.setAttribute("aria-haspopup", "dialog");
      actions.append(change);
      if (cases) {
        const copy = action("copy", "Copy", name, () => edit(group, index, true));
        copy.setAttribute("aria-haspopup", "dialog");
        copy.disabled = suite.cases.length >= 16;
        actions.append(copy);
      }
      actions.append(action("remove", "Remove", name, () => remove(group, index)));
      row.append(summary, actions);
      list.append(row);
    }
  }

  function render() {
    const { solver, step_size, record_states, adaptive } = settings();
    const method = { euler: "Forward Euler", rk4: "RK4", dopri5: "Dopri5" }[solver];
    byId("scenario-solver").textContent = `${method} · ${adaptive ? "Initial step" : "Step"} ${step_size} s`;
    byId("scenario-options").textContent = "Locate events required · " + (record_states ? "Record states" : "Outputs only")
      + (adaptive ? ` · Steps ${adaptive.min_step}–${adaptive.max_step} s · Abs. tolerance ${adaptive.abs_tol} · Rel. tolerance ${exactNumber(adaptive.rel_tol)}` : "");
    const bindings = scenarioBindings(context().draft, suite.cases, suite.checks);
    needsReview = false;
    renderList("cases", bindings.cases);
    renderList("checks", bindings.checks);
    addCase.disabled = suite.cases.length >= 16;
    addCheck.disabled = suite.checks.length >= 32;
    byId("scenario-empty").hidden = Boolean(suite.checks.length);
    controls();
  }

  function load({ cases, checks, settings }) {
    suite = { cases, checks };
    approved = scenarioBindings(context().draft, cases, checks);
    endTime.value = settings?.end_time ?? 4;
    maxSteps.value = settings?.max_steps ?? byId("run-steps").value;
    invalidate();
  }

  function open() {
    if (dialog.open) return;
    stop();
    if (!suite) {
      const baseline = experiment.runPlan() ?? emptyPlan();
      load({ cases: [{ name: "Baseline", experiment: structuredClone(baseline) }], checks: [] });
    }
    render();
    dialog.showModal();
    dialog.scrollTop = 0;
    endTime.focus({ preventScroll: true });
  }

  function draftChanged(modelChanged) {
    if (!suite) return;
    invalidate();
    if (modelChanged) {
      // Once an owner or alias disappears, recreating its path cannot restore approval.
      const bindings = scenarioBindings(context().draft, suite.cases, suite.checks);
      for (const group of ["cases", "checks"]) {
        for (const [index, binding] of bindings[group].entries()) {
          const previous = approved[group][index];
          if (binding.issue || previous?.issue || binding.signature !== previous?.signature) approved[group][index] = null;
        }
      }
    }
    if (dialog.open) render();
  }

  function replaced() {
    invalidate();
    suite = approved = null;
    byId("scenario-check-dialog").close();
    dialog.close();
  }

  function snapshot() {
    if (needsReview) throw new Error("Review all changed owners and outputs first.");
    return scenarioDocument({
      ...suite, model: saveModel(),
      settings: { ...settings(), end_time: endTime.valueAsNumber, max_steps: maxSteps.valueAsNumber },
    }, context().sections);
  }

  async function read() {
    const source = openFile.files[0];
    openFile.value = "";
    if (!source) return;
    const job = begin("open");
    try {
      if (source.size > 2 * 1024 * 1024) throw new Error("Scenario exceeds 2 MiB.");
      const bytes = await source.arrayBuffer();
      if (!job.current()) return;
      const parsed = readScenario(new TextDecoder("utf-8", { fatal: true }).decode(bytes), context().sections);
      const bindings = scenarioBindings(parsed.model, parsed.cases, parsed.checks);
      const issues = [];
      for (const group of ["cases", "checks"]) {
        for (const [index, { issue }] of bindings[group].entries()) {
          if (issue) issues.push(`${identifierLabel(parsed[group][index].name)} · ${issue}`);
        }
      }
      const warning = issues.length ? `\n\nRepair before running or saving\n${issues.join("\n")}` : "";
      if (!confirm(`Replace the diagram, settings, cases and checks with ${source.name}? The current plan will detach.${warning}`)) return;
      if (!job.current()) return;
      replace(parsed);
      pending = null;
      load(parsed);
      render();
      report(`Opened ${source.name}.`);
      dialog.scrollTop = 0;
      endTime.focus({ preventScroll: true });
    } catch (error) {
      if (job.current()) report(`Could not open scenario. ${error.message}`, true);
    } finally {
      if (pending === job) {
        pending = null;
        controls();
      }
    }
  }

  async function runCases() {
    if (pending) return;
    invalidate();
    const job = begin("run");
    cancel.focus();
    try {
      // A single immutable body drives every private evaluation and any explicit replay.
      const scenario = snapshot();
      const body = scenarioJson(scenario);
      const reports = [];
      for (const [index, item] of scenario.cases.entries()) {
        report(`Running case ${index + 1} of ${scenario.cases.length} · ${identifierLabel(item.name)}`);
        const reply = await request(body, index, false, job.controller.signal);
        if (!job.current()) return;
        reports.push(scenarioReport(reply, scenario, index));
      }
      evaluation = { scenario, body, reports };
      for (const result of reports) results.append(renderReport(result, () => inspectCase(result)));
      report(summary(reports));
      run.closest("section").scrollIntoView({ block: "start" });
    } catch (error) {
      if (job.current()) report(`Could not finish evaluation. ${error.message}`, true);
    } finally {
      if (pending === job) {
        pending = null;
        controls();
        run.focus({ preventScroll: true });
      }
    }
  }

  async function inspectCase(result) {
    const index = result.case_index;
    if (pending || evaluation?.reports[index] !== result) return;
    const name = identifierLabel(result.name);
    if (!confirm(`Replay ${name}? Each inspection creates a new paused run. The run stays available until the server exits.`)) return;
    const { scenario, body } = evaluation;
    const job = begin("inspect");
    report(`Replaying ${name} for inspection…`);
    cancel.focus();
    try {
      const reply = await request(body, index, true, job.controller.signal);
      if (!job.current()) return;
      scenarioReport(reply, scenario, index, result);
      await inspect(reply, scenario, job.controller.signal);
      pending = null;
      report(summary(evaluation.reports));
      controls();
      dialog.close();
      const evidence = byId("scenario-evidence");
      byId("run-details").showPopover({ source: byId("run-details-toggle") });
      (evidence.querySelector("button:enabled") ?? evidence).focus();
    } catch (error) {
      if (job.current()) {
        report(`Could not verify inspection. ${error.message} The server may have retained a run. No retry was sent.`, true);
      }
    } finally {
      if (pending === job) {
        pending = null;
        controls();
        results.children[index].querySelector("button").focus({ preventScroll: true });
      }
    }
  }

  dialog.addEventListener("keydown", protectKeys);
  dialog.addEventListener("cancel", stop);
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    stop();
    refresh();
  });
  byId("close-scenarios").addEventListener("click", () => {
    stop();
    dialog.close();
  });
  for (const field of [endTime, maxSteps]) field.addEventListener("input", invalidate);
  openFile.addEventListener("change", read);
  save.addEventListener("click", () => {
    try {
      download("scenario.json", scenarioJson(snapshot()), "application/json");
    } catch (error) {
      report(error.message, true);
    }
  });
  saveReport.addEventListener("click", () => {
    if (evaluation) download("scenario.txt", evaluation.reports.map(item => item.text).join(""), "text/plain");
  });
  addCase.addEventListener("click", () => edit("cases", suite.cases.length));
  addCheck.addEventListener("click", () => edit("checks", suite.checks.length));
  run.addEventListener("click", runCases);
  cancel.addEventListener("click", () => {
    stop();
    run.focus();
  });

  return { open, replaced, draftChanged, update(run, busy) { byId("draft-scenarios").disabled = busy; } };
}
