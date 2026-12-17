import { identifierLabel, disabledMembership, draftParameterReading, portShapes } from "../editor/model.js";
import { occurrenceLabel, resolveTarget } from "../editor/navigation.js";

export const instrumentKinds = {
  numeric: "Numeric display", gauge: "Needle gauge", lamp: "Threshold lamp", knob: "Rotary knob", switch: "Two-position switch",
};
export const panelCards = (document) => Array.isArray(document?.operator_panel?.cards)
  ? document.operator_panel.cards : [];

const exact = value => typeof value === "string" && !/[\uD800-\uDFFF]/u.test(value);
export const trimPanelLabel = value => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
const isKind = value => typeof value === "string" && Object.hasOwn(instrumentKinds, value);
export const isControl = card => card?.kind === "knob" || card?.kind === "switch";

export function knobGrid({ minimum, increment, increments }) {
  if (!Number.isFinite(minimum) || !Number.isFinite(increment) || increment <= 0
      || !Number.isInteger(increments) || increments < 1 || increments > 1000) return null;
  const grid = [minimum];
  for (let tick = 1; tick <= increments; tick += 1) {
    const value = minimum + increment * tick;
    if (!Number.isFinite(value) || value <= grid.at(-1)) return null;
    grid.push(value);
  }
  return grid;
}

export const switchPositions = ["off", "on"];
export const exactControlNumber = value => Object.is(value, -0) ? "-0" : String(value);

export function controlNotice(card, notice) {
  const receipt = notice?.receipt;
  const position = receipt?.setting?.position;
  if (card.kind !== "switch" || !switchPositions.includes(position) || notice.superseded) return notice?.text;
  return receipt.error ? `${card[position].label} rejected · ${receipt.error}`
    : `${card[position].label} acknowledged · Index ${receipt.index} · ${receipt.time} s`;
}

export const validSwitch = ({ off, on }) => [off, on].every(position => exact(position?.label) && trimPanelLabel(position.label)
  && Number.isFinite(position.value)) && off.value !== on.value && trimPanelLabel(off.label) !== trimPanelLabel(on.label);

export function instrument(card) {
  if (!card || !exact(card.id) || !card.id || !isKind(card.kind)
      || !exact(card.label) || !trimPanelLabel(card.label) || (card.units !== undefined && !exact(card.units))) return null;
  if (card.kind === "gauge" && (!Number.isFinite(card.minimum) || !Number.isFinite(card.maximum)
      || card.maximum <= card.minimum)) return null;
  if (card.kind === "lamp" && !Number.isFinite(card.threshold)) return null;
  if (isControl(card) && !trimPanelLabel(card.id)) return null;
  if (card.kind === "knob" && !knobGrid(card)) return null;
  if (card.kind === "switch" && !validSwitch(card)) return null;
  return card;
}

export function sourceLabel({ path, port, lane }) {
  return `${occurrenceLabel(path)} / ${identifierLabel(port)}${lane === undefined ? "" : ` · lane ${lane}`}`;
}

export const selectorKey = ({ instance, member }) => JSON.stringify([instance, member]);

export function sameInstrument(before, after) {
  const sameFields = keys => keys.every(key => Object.is(before[key], after[key]));
  if (!sameFields(["kind", "label", "units"])) return false;
  const a = isControl(before) ? before.target : before.source;
  const b = isControl(after) ? after.target : after.source;
  if (Boolean(a) !== Boolean(b) || (a && (
    a.kind !== b.kind || a.name !== b.name || a.member !== b.member || a.port !== b.port || a.lane !== b.lane
      || JSON.stringify(a.path) !== JSON.stringify(b.path)
  ))) return false;
  if (before.kind === "knob") return sameFields(["minimum", "increment", "increments"]);
  if (before.kind === "gauge") return sameFields(["minimum", "maximum"]);
  if (before.kind === "lamp") return sameFields(["threshold"]);
  if (before.kind === "switch") return ["off", "on"].every(key => before[key]?.label === after[key]?.label
    && Object.is(before[key]?.value, after[key]?.value));
  return true;
}

export function controlLabel(target) {
  return target.kind === "project_variable" ? `Project variable ${identifierLabel(target.name)}`
    : `${occurrenceLabel(target.path)} / ${identifierLabel(target.member)}`;
}

export function controlTarget(document, target) {
  if (target?.kind === "project_variable" && exact(target.name) && Object.keys(target).length === 2
      && Object.hasOwn(document.project_variables ?? {}, target.name)) {
    return { value: document.project_variables[target.name] };
  }
  if (target?.kind !== "parameter" || Object.keys(target).length !== 3 || !exact(target.member)
      || !Array.isArray(target.path) || !target.path.length || !target.path.every(exact)) return null;
  const placed = resolveTarget(document, target);
  if (!placed || !Object.hasOwn(placed.definition.parameters ?? {}, target.member)) return null;
  const reading = draftParameterReading(document, target.path, target.member);
  if (!reading) return null;
  if (!reading.owner || (reading.owner.kind === "subsystem_parameter" && reading.owner.member === target.member
      && JSON.stringify(reading.owner.instance) === JSON.stringify(target.path))) return { value: reading.value };
  return null;
}

export function outputSource(document, source, shapes = portShapes(document.definitions)) {
  if (!Array.isArray(source?.path) || !source.path.length || !source.path.every(exact) || !exact(source.port)) return null;
  const target = resolveTarget(document, { path: source.path, side: "outputs", port: source.port });
  if (!target) return null;
  const shape = shapes(target.instance.definition, "outputs", source.port);
  if (shape === "scalar" && source.lane === undefined) return { instance: source.path, member: source.port };
  if (typeof shape !== "number" || !Number.isSafeInteger(source.lane) || source.lane < 1 || source.lane > shape) return null;
  return { instance: source.path, member: `${source.port}[${source.lane}]` };
}

export function prunePanelSources(document) {
  const shapes = portShapes(document.definitions);
  for (const card of panelCards(document)) {
    if (!instrument(card)) continue;
    if (isControl(card)) {
      if (Object.hasOwn(card, "target") && !controlTarget(document, card.target)) delete card.target;
    } else if (Object.hasOwn(card, "source") && !outputSource(document, card.source, shapes)) {
      delete card.source;
    }
  }
}

export function renamePanelOutputs(document, definition, renames) {
  for (const card of panelCards(document)) {
    if (!instrument(card) || isControl(card) || !card.source) continue;
    const { path, port } = card.source;
    const target = resolveTarget(document, { path, side: "outputs", port });
    if (target?.instance.definition !== definition) continue;
    if (renames.has(port)) card.source.port = renames.get(port);
    else delete card.source;
  }
}

export function movePanelSources(document, graph, selected, wrapper) {
  for (const card of panelCards(document)) {
    if (!instrument(card)) continue;
    const binding = isControl(card) ? card.target : card.source;
    if (!Array.isArray(binding?.path)) continue;
    binding.path = groupedSourcePath(document, graph, selected, wrapper, binding.path);
  }
}

export function groupedSourcePath(document, graph, selected, wrapper, path) {
  let parent = document.root;
  for (const [index, id] of path.entries()) {
    if (parent === graph && selected.has(id)) return [...path.slice(0, index), wrapper, ...path.slice(index)];
    const placed = Object.hasOwn(parent?.instances ?? {}, id) ? parent.instances[id] : null;
    const definition = placed && Object.hasOwn(document.definitions, placed.definition)
      ? document.definitions[placed.definition] : null;
    if (definition?.kind !== "subsystem") break;
    parent = definition.graph;
  }
  return path;
}

export function panelPlan(document) {
  const shapes = portShapes(document.definitions);
  const cards = panelCards(document);
  const counts = new Map();
  for (const card of cards) counts.set(card?.id, (counts.get(card?.id) ?? 0) + 1);
  return cards.flatMap((raw, index) => {
    const card = instrument(raw);
    if (!card) return [];
    if (isControl(card)) return [{ card, index, selector: null, target: controlTarget(document, card.target), duplicate: counts.get(card.id) > 1 }];
    return [{ card, index, selector: card.source ? outputSource(document, card.source, shapes) : null }];
  });
}

export function availableSelectors(plan, snapshot) {
  if (!plan.length) return { quality: [], sources: new Map() };
  const valid = new Set(snapshot.signals.map(selectorKey));
  const sources = new Map();
  const quality = plan.map(({ card, selector }) => {
    if (!card.source) return "Unbound";
    if (!selector) return "Unknown source";
    const disabled = disabledMembership(snapshot.disabled_paths ?? [], selector.instance);
    if (disabled && !disabled.direct) return "Inactive source";
    if (!valid.has(selectorKey(selector))) return "Unknown source";
    sources.set(selectorKey(selector), selector);
    return null;
  });
  return { quality, sources };
}

export function decodePanelRow(page, request, sources) {
  if (page?.reset || page?.generation !== request.generation) return null;
  const row = page.samples?.[0];
  if (page.samples?.length !== 1 || row?.index !== request.index
      || page.next_index !== request.index + 1 || !Number.isFinite(row.time)
      || !Array.isArray(row.signals)) throw new Error("The server returned an inconsistent panel sample.");
  const values = new Map();
  for (const reading of row.signals) {
    const key = selectorKey(reading);
    if (!sources.has(key) || values.has(key) || !Number.isFinite(reading.value)) {
      throw new Error("The server returned an invalid panel reading.");
    }
    values.set(key, reading.value);
  }
  if (values.size !== sources.size) throw new Error("The server returned an incomplete panel sample.");
  return { index: row.index, time: row.time, values };
}

export function gaugeFraction(value, minimum, maximum) {
  if (!Number.isFinite(value)) return null;
  if (value <= minimum) return 0;
  if (value >= maximum) return 1;
  if (Number.isFinite(maximum - minimum)) return (value - minimum) / (maximum - minimum);
  return (value / 2 - minimum / 2) / (maximum / 2 - minimum / 2);
}
