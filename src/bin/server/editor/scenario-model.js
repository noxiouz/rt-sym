import { alarmLabel, alarmSourceAvailable, experimentAttachmentSignature, experimentPlan, ownerIssue } from "./experiment.js";
import { equalJson, identifierLabel, portShapes, readDocument } from "./model.js";
import { controlLabel } from "../panel/model.js";

const kind = "rt-sym-scenario";
const encoder = new TextEncoder();
const bytes = text => encoder.encode(text).length;
const exact = value => typeof value === "string" && !/[\uD800-\uDFFF]/u.test(value);
const nonblank = value => exact(value) && /[^\p{White_Space}]/u.test(value);
const positive = value => Number.isFinite(value) && value > 0;
const integer = (value, min, max) => Number.isSafeInteger(value) && min <= value && value <= max;

function fields(value, label, required, optional = []) {
  if (!value || typeof value !== "object" || Array.isArray(value)
      || !required.every(key => Object.hasOwn(value, key))
      || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) {
    throw new Error(`Invalid ${label} fields. Expected ${required.join(", ")}.`);
  }
}

export function solverSettings(value) {
  fields(value, "solver", ["solver", "step_size"], ["adaptive"]);
  const { solver, step_size, adaptive } = value;
  if (!["euler", "rk4", "dopri5"].includes(solver)) throw new Error("Choose Euler, RK4 or Dopri5.");
  if (!positive(step_size)) throw new Error("The step must be a finite positive number.");
  if (solver === "dopri5") {
    fields(adaptive, "adaptive settings", ["min_step", "max_step", "abs_tol", "rel_tol"]);
    const { min_step, max_step, abs_tol, rel_tol } = adaptive;
    if (!positive(min_step) || !positive(max_step) || min_step > step_size || step_size > max_step) {
      throw new Error("Set a positive minimum step at or below the initial step, and a maximum step at or above it.");
    }
    if (!positive(abs_tol) || !Number.isFinite(rel_tol) || rel_tol < 0) {
      throw new Error("Enter a positive absolute tolerance and a nonnegative relative tolerance.");
    }
  } else if (Object.hasOwn(value, "adaptive")) {
    throw new Error("Adaptive settings require Dopri5.");
  }
  return structuredClone(value);
}

export function scenarioSettings(value) {
  fields(value, "scenario settings", ["solver", "step_size", "events", "record_states", "end_time", "max_steps"], ["adaptive"]);
  const { events, record_states, end_time, max_steps, ...solver } = value;
  if (events !== true || typeof record_states !== "boolean") {
    throw new Error("Scenarios require events enabled and a Boolean record_states setting.");
  }
  if (!positive(end_time)) throw new Error("Enter a finite positive end time.");
  if (!integer(max_steps, 1, 10000)) throw new Error("Enter a whole step budget from 1 to 10,000.");
  return { ...solverSettings(solver), events, record_states, end_time, max_steps };
}

function named(items, label, limit) {
  if (!Array.isArray(items) || !integer(items.length, 1, limit)) {
    throw new Error(`A scenario requires 1 to ${limit} ${label}s.`);
  }
  const names = new Set();
  for (const item of items) {
    const name = item?.name;
    if (!nonblank(name) || bytes(name) > 160) {
      throw new Error(`Each ${label} needs a nonblank name of at most 160 UTF-8 bytes.`);
    }
    if (names.has(name)) throw new Error(`Duplicate ${label} name ${identifierLabel(name)}.`);
    names.add(name);
  }
}

export function scenarioCases(cases) {
  named(cases, "case", 16);
  return cases.map(item => {
    fields(item, "case", ["name", "experiment"]);
    try {
      return { name: item.name, experiment: experimentPlan(item.experiment) };
    } catch (error) {
      throw new Error(`Case ${identifierLabel(item.name)}. ${error.message}`);
    }
  });
}

function selector(value) {
  fields(value, "output", ["instance", "member"]);
  if (!Array.isArray(value.instance) || !value.instance.length || !value.instance.every(exact) || !exact(value.member)) {
    throw new Error("Choose an exact instance path and output.");
  }
}

export function scenarioChecks(checks) {
  named(checks, "check", 32);
  for (const check of checks) {
    const required = ["kind", "name", "signal"];
    if (check.kind === "range") {
      fields(check, "range", required, ["min", "max"]);
      const bounds = ["min", "max"].filter(key => Object.hasOwn(check, key));
      if (!bounds.length || !bounds.every(key => Number.isFinite(check[key])) || check.min > check.max) {
        throw new Error("Enter at least one finite bound with minimum at or below maximum.");
      }
    } else if (check.kind === "min_high" || check.kind === "response") {
      required.push("seconds");
      if (check.kind === "response") required.push("trigger");
      fields(check, check.kind, required);
      if (check.kind === "response") selector(check.trigger);
      if (!Number.isFinite(check.seconds) || check.seconds < 0 || (check.kind === "min_high" && !check.seconds)) {
        throw new Error("Enter positive seconds for minimum high or nonnegative seconds for response.");
      }
    } else {
      throw new Error("Choose a range, minimum high or response check.");
    }
    selector(check.signal);
  }
  if (bytes(scenarioJson(checks)) > 64 * 1024) throw new Error("Scenario checks exceed 64 KiB.");
  return structuredClone(checks);
}

// Step and sampled-signal events compare the bits of their values. Keep the
// sign of zero through diagram validation, file saves and both replay requests.
export function scenarioJson(value) {
  return JSON.stringify(value, (key, item) => {
    if (typeof item === "number" && !Number.isFinite(item)) throw new Error("Non-finite number in the scenario.");
    if (!exact(key) || (typeof item === "string" && !exact(item))) throw new Error("Invalid Unicode in the scenario.");
    if (!Object.is(item, -0)) return item;
    if (typeof JSON.rawJSON !== "function") throw new Error("This browser cannot preserve negative zero in a scenario.");
    return JSON.rawJSON("-0.0");
  });
}

function checkSize(text) {
  if (bytes(text) > 2 * 1024 * 1024) throw new Error("Scenario exceeds 2 MiB.");
}

export function scenarioDocument({ model, settings, cases, checks }, builtins = []) {
  const result = {
    kind, version: 1, model: readDocument(scenarioJson(model), builtins),
    settings: scenarioSettings(settings), cases: scenarioCases(cases), checks: scenarioChecks(checks),
  };
  checkSize(scenarioJson(result));
  return result;
}

// JSON.parse drops duplicate keys and loses integer spellings. Scan the valid
// tokens once to check those and count the original checks before re-encoding.
function checkTokens(text) {
  const stack = [];
  let previous;
  let checks = "";
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\],:]|[^\s"{}\[\],:]+/g)) {
    if (previous === ":") {
      const field = stack.at(-1).key;
      const version = field === "version" && (stack.length <= 2 || stack[0].key === "cases");
      const budget = field === "max_steps" && stack[0].key === "settings";
      if ((version || budget) && !/^\d+$/.test(token)) throw new Error(`${field} must be an integer.`);
    }
    if (token === ":") {
      const key = JSON.parse(previous);
      const scope = stack.at(-1);
      if (scope.keys.has(key)) throw new Error(`Duplicate JSON field ${identifierLabel(key)}.`);
      scope.keys.add(key);
      scope.key = key;
    } else if (token === "{" || token === "[") {
      stack.push(token === "{" ? { keys: new Set() } : null);
    }
    if (stack.length > 1 && stack[0].key === "checks") checks += token;
    if (token === "}" || token === "]") stack.pop();
    previous = token;
  }
  if (bytes(checks) > 64 * 1024) throw new Error("Scenario checks exceed 64 KiB.");
}

export function readScenario(text, builtins = []) {
  checkSize(text);
  text = text.replace(/^\uFEFF/, "");
  const value = JSON.parse(text);
  fields(value, "scenario", ["kind", "version", "model", "settings", "cases", "checks"]);
  if (value.kind !== kind || value.version !== 1) throw new Error("Expected a version-1 rt-sym-scenario.");
  checkTokens(text);
  return scenarioDocument(value, builtins);
}

export function scenarioBindings(document, cases, checks) {
  const shapes = portShapes(document.definitions);
  function binding(plan) {
    const signature = experimentAttachmentSignature(document, plan);
    for (const { target } of plan.writes) {
      const issue = ownerIssue(document, target);
      if (issue) return { signature, issue: `${controlLabel(target)}. ${issue}` };
    }
    for (const { signal } of plan.alarms ?? []) {
      if (!alarmSourceAvailable(document, signal, shapes)) {
        return { signature, issue: `Output ${alarmLabel(signal)} is unavailable.` };
      }
    }
    return { signature, issue: "" };
  }
  return {
    cases: cases.map(item => binding(item.experiment)),
    // Both ends of a response follow the same aliases and disabled boundaries as alarms.
    checks: checks.map(({ trigger, signal }) => binding({
      writes: [], alarms: trigger ? [{ signal: trigger }, { signal }] : [{ signal }],
    })),
  };
}

function hasReason(value) {
  if (!Object.hasOwn(value, "reason")) return false;
  if (!nonblank(value.reason)) throw new Error("Missing reason for incomplete coverage.");
  return true;
}

function verifyEvidence(evidence, report, check) {
  const range = check.kind === "range";
  if (range) {
    fields(evidence, "range violation", ["failure"], ["origin"]);
  } else {
    const measure = check.kind === "min_high" ? "duration" : "deadline";
    fields(evidence, "temporal violation", ["origin", "failure", measure]);
    if (!Number.isFinite(evidence[measure]) || evidence[measure] < 0) throw new Error(`Invalid ${measure}.`);
  }
  for (const key of ["origin", "failure"]) {
    if (!Object.hasOwn(evidence, key)) continue;
    const row = evidence[key];
    fields(row, "evidence", ["case", "check", "signal", "index", "time", "value"]);
    const signal = key === "origin" && check.kind === "response" ? check.trigger : check.signal;
    if (row.case !== report.name || row.check !== check.name || !equalJson(row.signal, signal)
        || !integer(row.index, 0, report.sample_count - 1) || !Number.isFinite(row.value)
        || !Number.isFinite(row.time) || row.time < 0 || row.time > report.end_time
        || (row.index === 0) !== (row.time === 0)
        || (row.index === report.sample_count - 1) !== (row.time === report.end_time)) {
      throw new Error("Evidence does not match the requested check or accepted rows.");
    }
  }
  const { origin, failure } = evidence;
  if ((range && (origin?.index ?? -1) !== failure.index - 1)
      || (check.kind === "min_high" && (origin.index === failure.index || evidence.duration === 0))
      || (check.kind === "response" && (evidence.deadline < origin.time || evidence.deadline > failure.time))
      || (origin && (origin.index > failure.index || origin.time > failure.time
        || (origin.index === failure.index) !== (origin.time === failure.time)))) {
    throw new Error("Evidence rows are out of order.");
  }
}

function verifyResult(result, report, check) {
  fields(result, "check result", ["check", "status", "activations", "violations"], ["reason", "first_violation"]);
  const { activations, violations } = result;
  const incomplete = hasReason(result);
  if (!equalJson(result.check, check, Object.is) || !integer(activations, 0, report.sample_count)
      || !integer(violations, 0, activations) || (!report.complete && !incomplete)
      || (check.kind === "range" && !incomplete && activations !== report.sample_count)) {
    throw new Error("Unexpected check or invalid coverage in the scenario report.");
  }
  const status = violations ? "fail" : incomplete ? "inconclusive" : activations ? "pass" : "not_exercised";
  if (result.status !== status || Boolean(violations) !== Object.hasOwn(result, "first_violation")) {
    throw new Error("Check outcome contradicts the counts or coverage.");
  }
  if (violations) verifyEvidence(result.first_violation, report, check);
}

// Only an explicit inspection has an earlier report and may return hosted credentials.
export function scenarioReport(payload, scenario, index, expected = null) {
  fields(payload, "scenario response", expected ? ["report", "created"] : ["report"]);
  const { report, created } = payload;
  fields(report, "case report", ["case_index", "name", "settings", "stop_reason", "complete", "sample_count",
    "end_time", "checks", "text"], ["reason"]);
  const { settings, cases, checks } = scenario;
  if (!integer(index, 0, cases.length - 1) || report.case_index !== index || report.name !== cases[index].name
      || !equalJson(report.settings, settings, Object.is)) throw new Error("Report for a different case or settings.");
  const { sample_count, end_time, stop_reason, complete } = report;
  const limit = settings.max_steps + 1;
  if (!integer(sample_count, 1, limit) || !Number.isFinite(end_time) || end_time < 0 || end_time > settings.end_time
      || (sample_count === 1) !== (end_time === 0) || (stop_reason === "step_limit" && sample_count !== limit)) {
    throw new Error("Invalid accepted extent in the scenario report.");
  }
  if (!["time_reached", "step_limit", "failed"].includes(stop_reason) || complete !== (stop_reason === "time_reached")
      || complete !== (end_time === settings.end_time) || complete === hasReason(report)) {
    throw new Error("Invalid completion status in the scenario report.");
  }
  if (!nonblank(report.text) || !report.text.endsWith("\n") || !Array.isArray(report.checks)
      || report.checks.length !== checks.length) throw new Error("Missing check results or report text.");
  checks.forEach((check, position) => verifyResult(report.checks[position], report, check));
  if (expected) {
    fields(created, "inspection", ["run_id", "controller", "observer"]);
    if (!Number.isSafeInteger(created.run_id) || created.run_id < 1 || !nonblank(created.controller)
        || !nonblank(created.observer)) throw new Error("Missing inspection credentials.");
    if (!equalJson(report, expected, Object.is)) throw new Error("The inspected case differs from the saved result.");
  }
  return report;
}
