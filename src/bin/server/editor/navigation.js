import { enclosingParameter, equipmentTag, identifierLabel, parameterOwner, portNames, setEntry } from "./model.js";

const limits = { instances: 20000, ports: 64000, results: 120 };
const branches = ["inputs", "outputs"];
const has = (object, key) => object != null && Object.hasOwn(object, key);

export const occurrenceLabel = (path) => path.map(identifierLabel).join(" / ");

// Paths contain original IDs. A terminal adds its own side and name.
export function resolveTarget(document, { path, kind, side, port }) {
  if (!Array.isArray(path)) return null;
  let graph = document.root;
  let definition = null;
  let definitionId = null;
  const ancestors = new Set();
  for (const [index, id] of path.entries()) {
    if (typeof id !== "string" || !has(graph?.instances, id)) return null;
    const instance = graph.instances[id];
    if (!has(document.definitions, instance.definition)) return null;
    const placed = document.definitions[instance.definition];
    if (kind !== "graph" && index === path.length - 1) {
      if ((side !== undefined || port !== undefined)
          && (!branches.includes(side) || !placed[side].includes(port))) return null;
      return { graph, id, instance, definition: placed, scope: path.slice(0, -1) };
    }
    if (placed.kind !== "subsystem" || ancestors.has(placed)) return null;
    ancestors.add(placed);
    definition = placed;
    definitionId = instance.definition;
    graph = placed.graph;
  }
  return kind === "graph" ? { graph, definition, definitionId, ancestors } : null;
}

export function diagramDiagnosticTargets(document, diagnostic) {
  const missing = diagnostic?.kind === "missing_input";
  const candidates = missing ? [diagnostic.target] : diagnostic?.kind === "instantaneous_cycle" ? diagnostic.targets : [];
  if (!Array.isArray(candidates)) return [];
  const side = missing ? "inputs" : "outputs";
  return candidates.flatMap(target => {
    if (!target || target.side !== side || typeof target.port !== "string"
        || (target.lane !== undefined && (!Number.isSafeInteger(target.lane) || target.lane < 1))) return [];
    const { path, port, lane } = target;
    return resolveTarget(document, { path, side, port }) ? [{ path: [...path], side, port, lane }] : [];
  });
}

export function revalidateView(document, view) {
  if (!resolveTarget(document, { kind: "graph", path: view.path })) return null;
  const selected = view.selected.filter((id) => resolveTarget(document, { path: [...view.path, id] }));
  const focus = view.focus && (view.focus.kind === "viewport" || resolveTarget(document, view.focus))
    ? view.focus : null;
  if ((view.selected.length || view.focus?.path) && !selected.length && !focus?.path) return null;
  return { ...view, selected, focus };
}

export function subsystemForkTarget(document, path) {
  const target = resolveTarget(document, { path });
  if (target?.definition.kind !== "subsystem") return null;
  const ancestors = [];
  let graph = document.root;
  for (const id of target.scope) {
    const definitionId = graph.instances[id].definition;
    ancestors.push(definitionId);
    graph = document.definitions[definitionId].graph;
  }

  const counts = new Map(ancestors.map(id => [id, 0]));
  if (counts.size) {
    function count(graph) {
      for (const { definition } of Object.values(graph.instances)) {
        if (counts.has(definition)) counts.set(definition, counts.get(definition) + 1);
      }
    }
    count(document.root);
    for (const definition of Object.values(document.definitions)) {
      if (definition.kind === "subsystem") count(definition.graph);
    }
  }
  const shared = ancestors.findIndex(id => counts.get(id) > 1);
  return { ...target, definitionId: target.instance.definition, sharedAncestor: shared < 0 ? null : {
    path: path.slice(0, shared + 1), definitionId: ancestors[shared],
  } };
}

export function prepareSubsystemFork(document, layouts, target, id) {
  if (target.sharedAncestor) {
    const { path } = target.sharedAncestor;
    throw new Error(`Make ${occurrenceLabel(path)} independent first.`);
  }
  if (typeof id !== "string" || !id.trim()) throw new Error("Enter a new definition ID.");
  if (has(document.definitions, id)) throw new Error(`Definition ${identifierLabel(id)} already exists.`);
  const definition = structuredClone(target.definition);
  const positions = Object.entries(layouts).flatMap(([mode, table]) =>
    table.has(target.definition.graph) ? [[mode, structuredClone(table.get(target.definition.graph))]] : []);
  return { id, definition, positions };
}

export function commitSubsystemFork(document, layouts, target, plan) {
  const { id, definition, positions } = plan;
  setEntry(document.definitions, id, definition);
  for (const [mode, points] of positions) layouts[mode].set(definition.graph, points);
  target.instance.definition = id;
}

function* walkOccurrences(document, start, root) {
  const keys = new Map();
  function frame(graph, owner) {
    if (!keys.has(graph)) keys.set(graph, Object.keys(graph.instances).sort());
    return { graph, owner, keys: keys.get(graph), index: 0 };
  }
  const { ancestors } = start;
  const path = [...root];
  const stack = [frame(start.graph, null)];
  while (stack.length) {
    const current = stack.at(-1);
    const id = current.keys[current.index++];
    if (id === undefined) {
      stack.pop();
      if (current.owner) {
        ancestors.delete(current.owner);
        path.pop();
      }
      continue;
    }
    const placed = current.graph.instances[id];
    const definition = has(document.definitions, placed.definition) ? document.definitions[placed.definition] : null;
    yield { occurrence: [...path, id], placed, definition, parent: current.owner };
    if (definition?.kind === "subsystem" && !ancestors.has(definition)) {
      ancestors.add(definition);
      path.push(id);
      stack.push(frame(definition.graph, definition));
    }
  }
}

export function sharedOccurrences(document, definitionId, budget = { instances: limits.instances, results: 512 }) {
  const found = [];
  let remaining = budget.instances;
  const start = resolveTarget(document, { kind: "graph", path: [] });
  if (!start) return { found, truncated: false };
  for (const { occurrence, placed } of walkOccurrences(document, start, [])) {
    if (remaining-- <= 0) return { found, truncated: true };
    if (placed.definition !== definitionId) continue;
    if (found.length >= budget.results) return { found, truncated: true };
    found.push(occurrence);
  }
  return { found, truncated: false };
}

export function findOutputs(document, query, budget = limits, exactFirst = false) {
  return findPanelSources(document, query, false, budget, exactFirst);
}

export function findParameterOwners(document, query, budget = limits, exactFirst = false) {
  return findPanelSources(document, query, true, budget, exactFirst);
}

export function findStates(document, query, budget = limits) {
  return findPanelSources(document, query, false, budget, true, true);
}

function findPanelSources(document, query, controls, budget, exactFirst, states = false) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const start = resolveTarget(document, { kind: "graph", path: [] });
  if (!start) return { found: [], truncated: false };
  const found = [];
  const exact = [];
  const fullLabel = exactFirst ? query.trim() : "";
  let excess = false;
  function add(entry) {
    if (fullLabel && entry.label === fullLabel && exact.length < budget.results) {
      exact.push(entry);
      return true;
    }
    if (found.length < budget.results) {
      found.push(entry);
      return true;
    }
    excess = true;
    return Boolean(fullLabel);
  }
  function results(truncated = false) {
    const combined = exact.concat(found);
    return { found: combined.slice(0, budget.results), truncated: truncated || excess || combined.length > budget.results };
  }
  const matches = label => terms.every(term => label.toLowerCase().includes(term));
  if (controls) {
    for (const name of Object.keys(document.project_variables ?? {}).sort()) {
      const label = `Project variable ${identifierLabel(name)}`;
      if (!matches(`${label} ${name}`)) continue;
      if (!add({ source: { kind: "project_variable", name }, label })) return results(true);
    }
  }
  let instancesLeft = budget.instances;
  let portsLeft = budget.ports;
  for (const { occurrence, definition, parent, placed } of walkOccurrences(document, start, [])) {
    if (instancesLeft-- <= 0) return results(true);
    if (!definition) continue;
    const path = occurrenceLabel(occurrence);
    const members = controls ? Object.keys(definition.parameters)
      : states ? definition.kind === "subsystem" ? [] : Object.keys(definition.initial_state)
        : portNames(definition, "outputs");
    for (const port of members) {
      if (portsLeft-- <= 0) return results(true);
      if (controls && (parameterOwner(placed, port) !== undefined || enclosingParameter(parent, occurrence.at(-1), port) !== undefined)) continue;
      const label = `${path} / ${identifierLabel(port)}`;
      const haystack = `${label} ${occurrence.join(" / ")} / ${port}`.toLowerCase();
      if (!matches(haystack)) continue;
      const source = controls || states
        ? { kind: controls ? "parameter" : "state", path: occurrence, member: port } : { path: occurrence, port };
      if (!add({ source, label })) return results(true);
    }
  }
  return results();
}

export function findTargets(document, query, root = [], budget = limits) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const found = [];
  if (!terms.length) return { found, truncated: false };
  const start = resolveTarget(document, { kind: "graph", path: root });
  if (!start) return { found, truncated: false };

  const terminals = new Map();
  let instancesLeft = budget.instances;
  let portsLeft = budget.ports;
  const matches = (label) => {
    const text = label.toLowerCase();
    return terms.every((term) => text.includes(term));
  };
  function add(target, label, raw, detail = "", tag = "") {
    if (!matches(`${raw} ${label} ${detail}`)) return true;
    if (found.length >= budget.results) return false;
    found.push(tag ? { target, label, tag } : { target, label });
    return true;
  }
  for (const { occurrence, placed, definition } of walkOccurrences(document, start, root)) {
    if (instancesLeft-- <= 0) return { found, truncated: true };
    if (!definition) continue;
    const label = occurrenceLabel(occurrence);
    const raw = occurrence.join(" / ");
    const tag = equipmentTag(placed);
    if (!add({ path: occurrence }, label, raw, tag, tag)) return { found, truncated: true };
    if (!terminals.has(definition)) {
      terminals.set(definition, branches.map((side) => portNames(definition, side)));
    }
    for (const [index, side] of branches.entries()) {
      for (const port of terminals.get(definition)[index]) {
        if (portsLeft-- <= 0) return { found, truncated: true };
        const detail = `${side.slice(0, -1)} ${port} ${identifierLabel(port)}`;
        if (!add({ path: occurrence, side, port }, label, raw, detail)) return { found, truncated: true };
      }
    }
  }
  return { found, truncated: false };
}
