import { identifierLabel, disabledMembership, portShapes } from "../editor/model.js";
import { occurrenceLabel, resolveTarget } from "../editor/navigation.js";

export const instrumentKinds = { numeric: "Numeric display", gauge: "Needle gauge", lamp: "Threshold lamp" };
export const panelCards = (document) => Array.isArray(document?.operator_panel?.cards)
  ? document.operator_panel.cards : [];

const exact = value => typeof value === "string" && !/[\uD800-\uDFFF]/u.test(value);
const isKind = value => typeof value === "string" && Object.hasOwn(instrumentKinds, value);

export function instrument(card) {
  if (!card || !exact(card.id) || !card.id || !isKind(card.kind)
      || !exact(card.label) || !card.label.trim() || (card.units !== undefined && !exact(card.units))) return null;
  if (card.kind === "gauge" && (!Number.isFinite(card.minimum) || !Number.isFinite(card.maximum)
      || card.maximum <= card.minimum)) return null;
  if (card.kind === "lamp" && !Number.isFinite(card.threshold)) return null;
  return card;
}

export function sourceLabel({ path, port, lane }) {
  return `${occurrenceLabel(path)} / ${identifierLabel(port)}${lane === undefined ? "" : ` · lane ${lane}`}`;
}

export const selectorKey = ({ instance, member }) => JSON.stringify([instance, member]);

export function sameInstrument(before, after) {
  return ["kind", "label", "units", "minimum", "maximum", "threshold"].every(key => Object.is(before[key], after[key]))
    && JSON.stringify(before.source) === JSON.stringify(after.source);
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
    if (instrument(card) && Object.hasOwn(card, "source") && !outputSource(document, card.source, shapes)) {
      delete card.source;
    }
  }
}

export function renamePanelOutputs(document, definition, renames) {
  for (const card of panelCards(document)) {
    if (!instrument(card) || !card.source) continue;
    const { path, port } = card.source;
    const target = resolveTarget(document, { path, side: "outputs", port });
    if (target?.instance.definition !== definition) continue;
    if (renames.has(port)) card.source.port = renames.get(port);
    else delete card.source;
  }
}

export function movePanelSources(document, graph, selected, wrapper) {
  for (const card of panelCards(document)) {
    if (!instrument(card) || !Array.isArray(card.source?.path)) continue;
    let parent = document.root;
    const path = card.source.path;
    for (const [index, id] of path.entries()) {
      if (parent === graph && selected.has(id)) {
        path.splice(index, 0, wrapper);
        break;
      }
      const placed = Object.hasOwn(parent?.instances ?? {}, id) ? parent.instances[id] : null;
      const definition = placed && Object.hasOwn(document.definitions, placed.definition)
        ? document.definitions[placed.definition] : null;
      if (definition?.kind !== "subsystem") break;
      parent = definition.graph;
    }
  }
}

export function panelPlan(document) {
  const shapes = portShapes(document.definitions);
  return panelCards(document).flatMap((raw, index) => {
    const card = instrument(raw);
    if (!card) return [];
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
