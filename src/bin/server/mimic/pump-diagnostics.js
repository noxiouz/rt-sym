import { disabledMembership, draftParameterReading } from "../editor/model.js";
import { occurrenceLabel, resolveTarget } from "../editor/navigation.js";
import { formatMimicNumber } from "./equipment.js";

export function diagnosticSources(item) {
  const diagnostics = item.diagnostics;
  if (!diagnostics) return [];
  const entries = [{ id: "command", source: diagnostics.command }];
  diagnostics.checks.forEach((check, index) => {
    entries.push({ id: `check-${index}`, source: check.source });
    if (check.when) entries.push({ id: `when-${index}`, source: check.when.source });
    if (check.context) entries.push({ id: `context-${index}`, source: check.context.source });
  });
  return entries.map(entry => ({ ...entry, requireActive: true }));
}

const controlParameters = {
  hysteresis_relay: ["upper", "lower"],
  sr_latch: [],
  on_delay_timer: ["duration"],
};

function sampledControl(document, source) {
  if (source?.port !== "y" || source.lane !== undefined) return null;
  const definition = resolveTarget(document, { ...source, side: "outputs" })?.definition;
  if (definition?.kind !== "built_in" || !Object.hasOwn(controlParameters, definition.operation)) return null;
  const { operation } = definition;
  const values = controlParameters[operation].map(key => draftParameterReading(document, source.path, key)?.value);
  let settings = "";
  if (values.every(Number.isFinite)) {
    if (operation === "hysteresis_relay") {
      settings = `Relay thresholds · On ${values[0]} or above · Off ${values[1]} or below`;
    } else if (operation === "on_delay_timer") settings = `Configured delay · ${values[0]} s`;
  }
  return { source, operation, settings };
}

export function planPumpDiagnostics(document, item) {
  const diagnostics = item?.diagnostics;
  return diagnostics ? {
    ...diagnostics, runningSource: item.source, runningThreshold: Number(item.threshold),
    checks: diagnostics.checks.map(check => ({ ...check, control: sampledControl(document, check.source) })),
  } : null;
}

const empty = { status: "loading" };
const binary = reading => reading.status === "current" && (reading.value === 0 || reading.value === 1)
  ? reading.value : null;
const quantity = (value, unit) => unit ? `${value} ${unit}` : String(value);
const conditionText = (value, positive, negative) => value === 1 ? positive : value === 0 ? negative : "unavailable";

export function evaluatePumpDiagnostics(plan, readings, disabled, confirmed) {
  const get = id => readings.get(id) ?? empty;
  const command = get("command");
  const measured = get("primary");
  const commanded = confirmed ? binary(command) : null;
  const running = confirmed && measured.status === "current" && Number.isFinite(measured.value)
    ? Number(measured.value >= plan.runningThreshold) : null;
  const checks = plan.checks.map((check, index) => {
    const reading = get(`check-${index}`);
    const prerequisite = get(`when-${index}`);
    const context = get(`context-${index}`);
    const actual = confirmed ? binary(reading) : null;
    const applicable = check.when && confirmed ? binary(prerequisite) : null;
    let state = "Unavailable";
    if (check.when && applicable !== null && applicable !== check.when.value) state = "Not applicable";
    else if (actual !== null && (!check.when || applicable !== null)) state = actual === check.pass_value ? "Pass" : "Block";
    return { ...check, index, state, actual, reading, prerequisite, contextReading: context };
  });
  const observed = `Command ${conditionText(commanded, "On", "Off")} · Measured ${conditionText(running, "Running", "Stopped")}`;
  const placement = confirmed && plan.runningSource && disabledMembership(disabled, plan.runningSource.path);
  let summary = "Waiting for confirmed readings";
  let context = "";
  let tone = "";
  if (placement) {
    summary = "Running source disabled";
    context = `${occurrenceLabel(placement.path)} · ${placement.mode}`;
    if (placement.direct && measured.status === "current") context += ` · Effective output ${formatMimicNumber(measured.value)}`;
    tone = "block";
  } else if (confirmed) {
    if (running === 0 && commanded === 1) {
      summary = "Command on, pump stopped";
      tone = "block";
    } else if (running === 1) {
      summary = "Pump running";
      tone = "pass";
    } else if (running === 0 && commanded === 0) {
      const first = checks.findIndex(check => check.state === "Block");
      const incomplete = checks.some((check, index) => (first < 0 || index < first) && check.state === "Unavailable");
      if (first >= 0) {
        const { label, block_text: wording, context: measurement, contextReading } = checks[first];
        summary = wording ?? `${label} blocked`;
        if (incomplete) summary = `Reported block · ${summary}`;
        if (measurement && contextReading.status === "current" && Number.isFinite(contextReading.value)) {
          context = `${measurement.label} ${quantity(Number(contextReading.value.toPrecision(6)), measurement.unit)}`;
        }
        tone = "block";
      } else summary = incomplete ? "Pump stopped · Checks incomplete" : "Pump stopped · No active block";
    } else summary = running === 0 ? "Pump stopped · Command unavailable" : "Pump operation unavailable";
  }
  return { plan, checks, command, measured, running, summary, observed, context, tone, confirmed };
}

const samePath = (actual, expected) => Array.isArray(actual) && actual.length === expected.length
  && expected.every((part, index) => part === actual[index]);

// Capture the retained journal head once. Stop on a gap or an incomplete scan.
export async function findRecordedTransition(read, { generation, index, historical }, { source, operation }, actual, signal) {
  let head;
  let sequence = 0;
  let candidate;
  for (let count = 0; count < 4; count += 1) {
    const query = new URLSearchParams({ generation, sequence, limit: 128 });
    const page = await read(query, signal);
    if (signal?.aborted || page?.reset !== false || page.generation !== generation) return null;
    const { oldest_sequence: oldest, head_sequence: pageHead, next_sequence: next, records } = page;
    if (![oldest, pageHead, next].every(Number.isSafeInteger) || oldest < 0 || oldest > pageHead
        || !Array.isArray(records) || records.length > 128) return null;
    if (count === 0) {
      head = pageHead;
      sequence = oldest;
    } else if (oldest > sequence || pageHead < head) return null;
    if (candidate?.sequence < oldest) candidate = null;
    if (next !== sequence + records.length || next > pageHead) return null;
    for (const record of records) {
      if (record?.sequence !== sequence) return null;
      if (sequence++ >= head) break;
      if (record.kind !== "control_transition") continue;
      if (!Number.isSafeInteger(record.index) || record.index < 0) return null;
      if (record.index > index || historical && record.index === index && record.basis === "live") continue;
      if (record.omitted_details) {
        candidate = null;
        continue;
      }
      if (record.operation !== operation || !record.targets?.some(target =>
        target.member === source.port && samePath(target.instance, source.path))) continue;
      const mode = record.current?.mode;
      const value = mode === "on" ? 1 : mode === "off" || mode === "armed" && operation === "on_delay_timer" ? 0 : null;
      candidate = record.basis === "accepted" && Number.isFinite(record.time) && value === actual ? record : null;
    }
    if (next >= head) return candidate ?? null;
    if (!records.length) return null;
    sequence = next;
  }
  return null;
}
