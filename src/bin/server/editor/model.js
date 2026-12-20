import { decimal, validateMimic } from "../mimic/model.js";

export function identifierLabel(id) {
  if (/^[\p{L}\p{M}\p{N}_.+'()-]+(?: [\p{L}\p{M}\p{N}_.+'()-]+)*$/u.test(id)) return id;
  const invisible = /[\s\p{Cc}\p{Cf}]/u;
  let space = -1;
  return JSON.stringify(id).replace(/[\s\p{Cc}\p{Cf}]/gu, (character) => {
    if (character === " ") {
      // JSON leaves ASCII spaces intact, including those next to an escaped control character.
      space = id.indexOf(" ", space + 1);
      if (space > 0 && space < id.length - 1 && !invisible.test(id[space - 1] + id[space + 1])) return " ";
    }
    return character.split("").map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
  });
}

export const endpoint = (instance, port) => ({ instance, port });
export const endpointKey = ({ instance, port }) => JSON.stringify([instance, port]);
export const emptyGraph = () => ({ instances: {}, connections: [] });
export const emptyDocument = () => ({ version: 1, definitions: {}, root: emptyGraph() });

export const comparisonRelations = [
  ["<", "Less than"], ["≤", "Less than or equal to"], ["=", "Equal to"],
  ["≠", "Not equal to"], ["≥", "Greater than or equal to"], [">", "Greater than"],
];

export const isComparison = (definition) =>
  definition?.kind === "built_in" && definition.operation === "comparison";

export function comparisonRelation(code) {
  return Number.isInteger(code) ? comparisonRelations[code] : undefined;
}

export function comparisonReading(document, path, run, historical) {
  if (run?.restartPending) return null;
  const confirmed = run?.parameterReadings.get(observationKey(path, "relation"));
  // Only active comparisons fix their owners for the whole run.
  if (historical && (confirmed?.active === false || disabledMembership(run.snapshot.disabled_paths ?? [], path))) return null;
  return confirmed ?? draftParameterReading(document, path, "relation");
}

export function comparisonSymbol(code) {
  return code === undefined ? "—" : comparisonRelation(code)?.[0] ?? "?";
}

function* savedGraphs(document) {
  yield [null, document.root];
  for (const [key, definition] of Object.entries(document.definitions ?? {})) {
    if (definition?.kind === "subsystem") yield [key, definition.graph];
  }
}

export const occurrenceBudget = { instances: 20000, results: 512 };

export function* walkOccurrences(document, start, root) {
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
    const definition = owns(document.definitions, placed.definition) ? document.definitions[placed.definition] : null;
    yield { occurrence: [...path, id], placed, definition, parent: current.owner };
    if (definition?.kind === "subsystem" && !ancestors.has(definition)) {
      ancestors.add(definition);
      path.push(id);
      stack.push(frame(definition.graph, definition));
    }
  }
}

function reachableDefinitions(document) {
  const reachable = new Set(Object.values(document.root.instances).map(instance => instance.definition));
  for (const definitionId of reachable) {
    const definition = owns(document.definitions, definitionId) ? document.definitions[definitionId] : null;
    if (definition?.kind === "subsystem") {
      for (const instance of Object.values(definition.graph.instances)) reachable.add(instance.definition);
    }
  }
  return reachable;
}

// Expand placed paths only once for the whole import. Reachability is independent
// of the path budget, so truncation cannot turn a placed graph into an unused one.
function definitionUseIndex(document, ids) {
  const result = new Map();
  for (const id of ids) result.set(id, { uses: [], unplaced: [], truncated: false });
  const reachable = reachableDefinitions(document);
  const start = { graph: document.root, ancestors: new Set() };
  let remaining = occurrenceBudget.instances;
  for (const { occurrence, placed } of walkOccurrences(document, start, [])) {
    if (remaining-- <= 0) {
      for (const [id, item] of result) if (reachable.has(id)) item.truncated = true;
      break;
    }
    const item = result.get(placed.definition);
    if (!item) continue;
    if (item.uses.length < occurrenceBudget.results) item.uses.push(occurrence);
    else item.truncated = true;
  }
  for (const [owner, definition] of entries(document.definitions)) {
    if (definition.kind !== "subsystem" || reachable.has(owner)) continue;
    for (const [name, instance] of entries(definition.graph.instances)) {
      result.get(instance.definition)?.unplaced.push([owner, name]);
    }
  }
  return result;
}

export function definitionUses(document, id) {
  return definitionUseIndex(document, [id]).get(id);
}

const exactString = value => typeof value === "string" && !/[\uD800-\uDFFF]/u.test(value);
export const validVariableName = value => exactString(value) && value !== "";

function requiredFeatures(document) {
  const variables = owns(document, "project_variables") ? document.project_variables : {};
  if (!numbers(variables)) throw new Error("Project variables must be an object with finite values.");
  if (Object.keys(variables).some(name => !validVariableName(name))) {
    throw new Error("Project variable names must be nonempty Unicode strings.");
  }
  let references = false;
  let disabled = false;
  let subsystemParameters = false;
  for (const [id, graph] of savedGraphs(document)) {
    if (id !== null) {
      const definition = document.definitions[id];
      if (Object.keys(definition.parameters ?? {}).some(name => !exactString(name))) {
        throw new Error(`Invalid Unicode parameter name in subsystem ${identifierLabel(id)}.`);
      }
      const bindings = parameterBindings(definition);
      subsystemParameters ||= Object.keys(definition.parameters ?? {}).length > 0 || Object.keys(bindings).length > 0;
    }
    if (Array.isArray(graph)) throw new Error("Graphs require named instances and connections fields.");
    for (const [id, instance] of Object.entries(graph?.instances ?? {})) {
      if (Array.isArray(instance) && instance.length > 3) {
        throw new Error(`Extended placement ${identifierLabel(id)} requires named instance fields.`);
      }
      if (!object(instance)) continue;
      if (owns(instance, "disabled")) {
        if (instance.disabled !== "zero" && instance.disabled !== "bypass") {
          throw new Error(`Disabled mode on ${identifierLabel(id)} must be zero or bypass.`);
        }
        disabled = true;
      }
      if (owns(instance, "parameter_refs")) {
        if (!object(instance.parameter_refs) || !Object.values(instance.parameter_refs).every(validVariableName)) {
          throw new Error(`Parameter references on ${identifierLabel(id)} must be an object with nonempty project variable names.`);
        }
        references ||= Object.keys(instance.parameter_refs).length > 0;
      }
    }
  }
  return [...(disabled ? ["block_disable"] : []),
    ...(references || Object.keys(variables).length ? ["project_variables"] : []),
    ...(subsystemParameters ? ["subsystem_parameters"] : [])];
}

function checkModelHeader(document) {
  if (document.version !== 1 && document.version !== 2) {
    throw new Error(`Unsupported model format version ${JSON.stringify(document.version)}.`);
  }
  const expected = requiredFeatures(document);
  const declared = document.required_features;
  if (document.version === 1 && !expected.length && !owns(document, "required_features")) return;
  if (document.version === 2 && expected.length && Array.isArray(declared)
      && declared.length === expected.length && declared.every((feature, index) => feature === expected[index])) return;
  throw new Error(`Invalid required_features. Model content requires ${JSON.stringify(expected)} in canonical order for version 2. Version 1 requires no features.`);
}

export function modelWithFeatures(document) {
  const features = requiredFeatures(document);
  const result = { ...document, version: features.length ? 2 : 1 };
  if (features.length) result.required_features = features;
  else delete result.required_features;
  if (!Object.keys(result.project_variables ?? {}).length) delete result.project_variables;
  return result;
}

export const parameterOwner = (instance, member) =>
  instance.parameter_refs && owns(instance.parameter_refs, member) ? instance.parameter_refs[member] : undefined;

export function effectiveParameters(instance, variables) {
  const refs = Object.entries(instance.parameter_refs ?? {});
  if (!refs.length) return instance.parameters;
  const values = { ...instance.parameters };
  for (const [member, name] of refs) setEntry(values, member, variables[name]);
  return values;
}

function checkParameterReferences(instance, definition, variables, location) {
  for (const [member, name] of Object.entries(instance.parameter_refs ?? {})) {
    if (!owns(definition.parameters, member)) {
      throw new Error(`${location} requires a declared parameter for ${identifierLabel(member)}.`);
    }
    if (owns(instance.parameters, member)) {
      throw new Error(`${location} has both a literal override and reference for ${identifierLabel(member)}.`);
    }
    if (!owns(variables, name)) {
      throw new Error(`${location} refers to missing project variable ${identifierLabel(name)}.`);
    }
  }
}

export function variableReference(document, name) {
  for (const [definition, graph] of savedGraphs(document)) {
    for (const [id, instance] of entries(graph.instances)) {
      for (const [member, reference] of Object.entries(instance.parameter_refs ?? {})) {
        if (reference === name) return { definition, id, member };
      }
    }
  }
  return null;
}

export function setParameterReference(instance, member, name, variables) {
  const owner = parameterOwner(instance, member);
  if (owner === name) return false;
  if (name !== undefined) {
    if (!owns(variables, name)) throw new Error(`Unknown project variable ${identifierLabel(name)}.`);
    instance.parameter_refs ??= {};
    setEntry(instance.parameter_refs, member, name);
    delete instance.parameters[member];
  } else {
    setEntry(instance.parameters, member, variables[owner]);
    delete instance.parameter_refs[member];
    if (!Object.keys(instance.parameter_refs).length) delete instance.parameter_refs;
  }
  return true;
}

const pathContains = (path, prefix) =>
  prefix.length <= path.length && prefix.every((part, index) => part === path[index]);

export function disabledMembership(paths, path) {
  const placement = paths.find((entry) => pathContains(path, entry.path));
  return placement ? { ...placement, direct: placement.path.length === path.length } : null;
}

export function draftDisabledMembership(document, path) {
  let graph = document.root;
  for (let index = 0; index < path.length; index += 1) {
    const instance = graph && owns(graph.instances, path[index]) && graph.instances[path[index]];
    if (!instance) break;
    if (owns(instance, "disabled")) return {
      path: path.slice(0, index + 1), mode: instance.disabled, direct: index === path.length - 1,
    };
    graph = document.definitions[instance.definition]?.graph;
  }
  return null;
}
export const layoutMargin = { x: 30, y: 28 };
export const maxLayoutCoordinate = 1_000_000;
export const documentLibrarySection = "Document definitions";
const sectionIndex = (names) => new Map(names.map(name => [name.toLowerCase(), name]));

export function librarySectionName(value, sections) {
  if (typeof value !== "string" || /[\r\n\v\f\u0085\u2028\u2029]/u.test(value)) return null;
  const name = value.trim();
  let length = 0;
  for (const _ of name) if (++length > 48) return null;
  const key = name.toLowerCase();
  return key === documentLibrarySection.toLowerCase() ? "" : sections?.get(key) ?? name;
}

export function readLibrarySections(definitions, builtins = []) {
  const sections = sectionIndex(builtins);
  for (const [, definition] of entries(definitions)) {
    const name = librarySectionName(definition.library_section, sections);
    if (name) sections.set(name.toLowerCase(), name);
  }
  return sections;
}

export function matchLibrary(query) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return (name, label = name) => {
    const id = name.toLowerCase();
    const visible = label.toLowerCase();
    return terms.every(term => id.includes(term) || visible.includes(term));
  };
}

export const equipmentSymbols = new Map([
  ["pump", "Pump"], ["gate_valve", "Gate valve"], ["tank", "Tank"], ["hydraulic_resistance", "Linear resistance"],
  ["motor", "Motor"], ["fan", "Fan"], ["sensor", "Sensor"], ["filter", "Filter"], ["heat_exchanger", "Heat exchanger"],
]);
export const supportsEquipmentState = symbol => symbol === "pump" || symbol === "gate_valve" || symbol === "tank";

export function equipmentTagValue(value) {
  if (typeof value !== "string" || /[\r\n\v\f\u0085\u2028\u2029]/u.test(value)) return null;
  const trimmed = value.trim();
  let length = 0;
  for (const _ of trimmed) if (++length > 24) return null;
  return trimmed;
}

export const equipmentTag = (instance) => equipmentTagValue(instance.appearance?.tag) ?? "";
export const equipmentSymbol = (definition) =>
  equipmentSymbols.has(definition.appearance?.symbol) ? definition.appearance.symbol : "";

export function equipmentBinding(definition) {
  const binding = definition.appearance?.binding;
  return object(binding) && (binding.kind === "output" || binding.kind === "state")
    && typeof binding.member === "string" ? binding : null;
}

const unitEncoder = new TextEncoder();

export function parseTankScale(scale) {
  if (!object(scale)) throw new Error("Enter a tank display range.");
  const minimum = decimal(scale.minimum, "Tank minimum");
  const maximum = decimal(scale.maximum, "Tank maximum");
  if (minimum >= maximum) throw new Error("Tank maximum must be greater than minimum.");
  const unit = owns(scale, "unit") ? scale.unit : "";
  if (typeof unit !== "string" || /[\r\n\v\f\u0085\u2028\u2029\uD800-\uDFFF]/u.test(unit)
      || unitEncoder.encode(unit).length > 48) {
    throw new Error("Enter a tank unit on one line using up to 48 UTF-8 bytes.");
  }
  return { minimum, maximum, unit };
}

export function tankScale(definition) {
  const scale = definition.appearance?.tank_scale;
  if (!object(scale)) return null;
  try {
    return parseTankScale(scale);
  } catch {
    return null;
  }
}

export function canBindEquipment(definition, binding, outputShape) {
  if (!supportsEquipmentState(equipmentSymbol(definition))) return false;
  return binding.kind === "output"
    ? definition.outputs.includes(binding.member) && outputShape(binding.member) === "scalar"
    : definition.kind !== "subsystem" && Object.hasOwn(definition.initial_state, binding.member);
}

export const observationKey = (path, member) => JSON.stringify([path, member]);

export function indexObservation(snapshot) {
  function index(records) {
    const values = new Map();
    for (const { instance, member, value } of records) {
      if (Number.isFinite(value)) values.set(observationKey(instance, member), value);
    }
    return values;
  }
  return { output: index(snapshot.signals), state: index(snapshot.state) };
}

export function equipmentReading(symbol, value) {
  if (symbol !== "gate_valve" && symbol !== "pump") return "";
  if (!Number.isFinite(value) || value < 0 || value > 1) return "Unknown";
  if (symbol === "gate_valve") return value === 0 ? "Closed" : value === 1 ? "Open" : "Partly open";
  return value === 0 ? "Stopped" : value === 1 ? "Running" : "Unknown";
}

export function setAppearance(item, field, value) {
  const appearance = object(item.appearance) ? { ...item.appearance } : {};
  if (value) appearance[field] = value;
  else delete appearance[field];
  if (Object.keys(appearance).length) item.appearance = appearance;
  else delete item.appearance;
}

export function setEquipmentBinding(definition, binding) {
  setAppearance(definition, "binding", binding);
  setAppearance(definition, "tank_scale", null);
}

export const portEdges = ["left", "right", "top", "bottom"];
export const defaultPortEdge = (side) => side === "inputs" ? "left" : "right";

function portSideMap(instance, side) {
  const appearance = instance.appearance;
  const sides = object(appearance) && owns(appearance, "port_sides") && appearance.port_sides;
  const table = object(sides) && owns(sides, side) && sides[side];
  return object(table) ? table : null;
}

export function portEdge(instance, side, name) {
  const table = portSideMap(instance, side);
  const edge = table && owns(table, name) ? table[name] : null;
  return portEdges.includes(edge) ? edge : defaultPortEdge(side);
}

function emptyPortSides(sides) {
  return Object.keys(sides).length ? sides : null;
}

function portSidesFor(instance, definition, renames = null) {
  const result = {};
  for (const side of ["inputs", "outputs"]) {
    const valid = new Set(definition[side]);
    const table = {};
    for (const [old, edge] of Object.entries(portSideMap(instance, side) ?? {})) {
      const name = renames ? renames[side].get(old) : old;
      if (valid.has(name) && portEdges.includes(edge) && edge !== defaultPortEdge(side)) {
        setEntry(table, name, edge);
      }
    }
    if (Object.keys(table).length) result[side] = table;
  }
  return result;
}

export function setPortEdge(instance, definition, side, name, edge) {
  if (!["inputs", "outputs"].includes(side) || !definition[side].includes(name)
      || !portEdges.includes(edge) || edge === portEdge(instance, side, name)) return false;
  const sides = portSidesFor(instance, definition);
  if (edge === defaultPortEdge(side)) {
    delete sides[side]?.[name];
    if (sides[side] && !Object.keys(sides[side]).length) delete sides[side];
  } else {
    sides[side] ??= {};
    setEntry(sides[side], name, edge);
  }
  setAppearance(instance, "port_sides", emptyPortSides(sides));
  return true;
}

export function updatePlacedPortSides(document, id, definition, renames = null) {
  const graphs = [document.root, ...Object.values(document.definitions)
    .filter(({ kind }) => kind === "subsystem").map(({ graph }) => graph)];
  for (const graph of graphs) {
    for (const placed of Object.values(graph.instances)) {
      if (placed.definition === id && object(placed.appearance) && owns(placed.appearance, "port_sides")) {
        setAppearance(placed, "port_sides", emptyPortSides(portSidesFor(placed, definition, renames)));
      }
    }
  }
}

export function keyboardPlacementY(scrollTop, cards) {
  let y = scrollTop + 35;
  for (const card of cards) {
    y = Math.max(y, card.y + Math.max(130, card.height + 20));
  }
  return y;
}

export function keyboardPlacementPoint(origin, cards) {
  const y = keyboardPlacementY(Math.max(0, origin.y), cards);
  if (y > maxLayoutCoordinate) return null;
  return { x: Math.min(maxLayoutCoordinate, Math.max(0, origin.x) + 32), y };
}

export function numericText(value) {
  if (value === undefined) return "—";
  if (Object.is(value, -0)) return "-0";
  const rounded = Number(value.toPrecision(11));
  return String(Number.isFinite(rounded) ? rounded : value);
}

export function rectangleBetween(a, b) {
  return {
    left: Math.min(a.x, b.x), right: Math.max(a.x, b.x),
    top: Math.min(a.y, b.y), bottom: Math.max(a.y, b.y),
  };
}

export function rectanglesOverlap(a, b) {
  return Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
    Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
}

const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export const entries = (table) => Object.entries(table).sort(([a], [b]) => order(a, b));
const owns = (table, name) => Object.hasOwn(table, name);

export function setEntry(table, name, value) {
  Object.defineProperty(table, name, { value, enumerable: true, configurable: true, writable: true });
}

export function availableName(table, base) {
  let candidate = base;
  for (let index = 2; owns(table, candidate); index += 1) candidate = `${base}_${index}`;
  return candidate;
}

const builtin = (operation, inputs, parameters, initial_state = {}) =>
  ({ kind: "built_in", operation, inputs, outputs: ["y"], parameters, initial_state });

export const isTransferFunction = (definition) =>
  definition?.kind === "built_in" && definition.operation === "transfer_function";

export function coefficientEntries(parameters, prefix) {
  return Object.entries(parameters)
    .filter(([name]) => name.startsWith(prefix) && /^(0|[1-9][0-9]*)$/.test(name.slice(1)))
    .sort(([a], [b]) => Number(b.slice(1)) - Number(a.slice(1)));
}

export function transferDefinition(numerator, denominator, prior = {}) {
  const parameters = {};
  for (const [prefix, coefficients] of [["b", numerator], ["a", denominator]]) {
    coefficients.forEach((value, index) => {
      parameters[prefix + (coefficients.length - 1 - index)] = value;
    });
  }
  const initial = Object.fromEntries(denominator.slice(1).map((_, index) => {
    const state = `x${index}`;
    return [state, prior[state] ?? 0];
  }));
  return builtin("transfer_function", ["u"], parameters, initial);
}

export const isSampledSignal = (definition) =>
  definition?.kind === "built_in" && definition.operation === "sampled_signal";

export function sampledSignalDefinition(rows, interpolation) {
  const parameters = { interpolation };
  rows.forEach(([time, value], index) => {
    parameters[`t${index}`] = time;
    parameters[`v${index}`] = value;
  });
  return builtin("sampled_signal", [], parameters);
}

export function sampledSignalRows(parameters) {
  const count = Object.keys(parameters).length - 1;
  if (!owns(parameters, "interpolation")) throw new Error("Missing interpolation parameter.");
  if (count === 0) throw new Error("Enter at least one time/value pair.");
  const rows = [];
  for (let index = 0; index < Math.ceil(count / 2); index += 1) {
    const time = `t${index}`;
    const value = `v${index}`;
    if (!owns(parameters, time) || !owns(parameters, value)) {
      throw new Error(`Row ${index + 1} requires both ${time} and ${value}.`);
    }
    rows.push([parameters[time], parameters[value]]);
  }
  return rows;
}

export function sampledSignalMode(interpolation) {
  if (interpolation === 0) return "Linear";
  if (interpolation === 1) return "Hold";
  throw new Error("Choose Linear or Hold interpolation.");
}

export function sampledSignalData(parameters) {
  const mode = sampledSignalMode(parameters.interpolation);
  const rows = sampledSignalRows(parameters);
  rows.forEach(([time, value], index) => {
    if (!Number.isFinite(time) || !Number.isFinite(value)) {
      throw new Error(`Row ${index + 1} requires a finite time and value.`);
    }
    if (index > 0 && time <= rows[index - 1][0]) {
      throw new Error(`Row ${index + 1} (t${index}) must have a strictly increasing time.`);
    }
  });
  return { mode, rows };
}

export function checkSampledSignalEdit(document, id, previous, next) {
  for (const [owner, graph] of savedGraphs(document)) {
    const graphLabel = owner === null ? "Root diagram" : `Subsystem ${identifierLabel(owner)}`;
    const enclosing = owner === null ? null : document.definitions[owner];
    for (const [name, instance] of entries(graph.instances)) {
      if (instance.definition !== id) continue;
      const overrides = effectiveParameters(instance, document.project_variables ?? {});
      const where = `${graphLabel}, instance ${identifierLabel(name)}.`;
      const bound = Object.values(enclosing?.bindings.parameters ?? {}).flat().filter(target => target.instance === name);
      try {
        for (const key of [...Object.keys(overrides), ...bound.map(target => target.member)]) {
          if (!owns(next, key)) throw new Error(`This edit would remove its override of ${key}.`);
          const point = /^[tv](\d+)$/.exec(key);
          if (point && previous[`t${point[1]}`] !== next[`t${point[1]}`]) {
            throw new Error(`Keep the default time at row ${Number(point[1]) + 1} to preserve its ${key} override.`);
          }
        }
      } catch (error) {
        throw new Error(`${where} ${error.message}`);
      }
      if (!Object.keys(overrides).length) continue;
      try {
        sampledSignalData({ ...next, ...overrides });
      } catch (error) {
        throw new Error(`${where} Invalid effective table. ${error.message}`);
      }
    }
  }
}

export function routingWidth(definition) {
  if (definition?.kind !== "built_in") return 0;
  if (definition.operation === "mux") return definition.inputs.length;
  if (definition.operation === "demux") return definition.outputs.length;
  return 0;
}

export const laneNames = (port, width) => Array.from({ length: width }, (_, index) => `${port}[${index + 1}]`);

export function portNames(definition, side) {
  const unique = [...new Set(definition[side])];
  return routingWidth(definition) ? unique.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))) : unique;
}

export function portShapes(definitions) {
  const cache = new Map();
  return (definitionId, side, port) => {
    const key = JSON.stringify([definitionId, side, port]);
    if (cache.has(key)) return cache.get(key);
    const remaining = [[definitionId, port]];
    const visited = new Set();
    let shape = null;
    while (remaining.length) {
      const [id, name] = remaining.pop();
      const visit = JSON.stringify([id, name]);
      if (visited.has(visit)) continue;
      visited.add(visit);
      const definition = definitions[id];
      if (definition.kind === "subsystem") {
        const bindings = definition.bindings[side];
        const targets = owns(bindings, name) ? (side === "inputs" ? bindings[name] : [bindings[name]]) : [];
        for (const target of targets) {
          if (target) remaining.push([definition.graph.instances[target.instance].definition, target.port]);
        }
      } else {
        const operation = definition.kind === "built_in" ? definition.operation : "";
        if (operation === "scope") continue;
        const vector = (operation === "mux" && side === "outputs") || (operation === "demux" && side === "inputs");
        const target = vector ? routingWidth(definition) : "scalar";
        if (shape !== null && shape !== target) {
          shape = "conflict";
          break;
        }
        shape = target;
      }
    }
    cache.set(key, shape);
    return shape;
  };
}

export const shapeLabel = (shape) => typeof shape === "number" ? `vector width ${shape}`
  : shape === "conflict" ? "conflicting binding shapes" : shape ?? "any shape";

export function bypassUnavailable(definition, shape) {
  const inputs = portNames(definition, "inputs");
  const outputs = portNames(definition, "outputs");
  if (inputs.length !== 1 || outputs.length !== 1) return "Bypass requires one input and one output.";
  const inlet = shape("inputs", inputs[0]);
  const outlet = shape("outputs", outputs[0]);
  if (inlet === null) return `Input ${identifierLabel(inputs[0])} has a flexible shape.`;
  if (inlet === "conflict" || inlet !== outlet) {
    return `Input ${identifierLabel(inputs[0])} (${shapeLabel(inlet)}) and output ${identifierLabel(outputs[0])} (${shapeLabel(outlet)}) need the same shape for bypass.`;
  }
  return "";
}

function checkWireShape(shapes, source, sourceId, destination, destinationId) {
  const actual = shapes(sourceId, "outputs", source.port);
  const expected = shapes(destinationId, "inputs", destination.port);
  if (actual !== "conflict" && expected !== "conflict" && (expected === null || actual === expected)) return;
  const label = (end) => `${identifierLabel(end.instance)} / ${identifierLabel(end.port)}`;
  throw new Error(`Cannot connect output ${label(source)} (${shapeLabel(actual)}) to input ${label(destination)} (${shapeLabel(expected)}).`);
}

const sameEndpoint = (a, b) => a.instance === b.instance && a.port === b.port;
const endpointLabel = ({ instance, port }) => `${identifierLabel(instance)} / ${identifierLabel(port)}`;

function* incomingDrivers(graph, enclosing) {
  for (const [index, connection] of graph.connections.entries()) {
    yield [connection.destination, { kind: "connection", index, source: connection.source }];
  }
  if (enclosing) {
    for (const [inlet, targets] of Object.entries(enclosing.bindings.inputs)) {
      for (const [index, target] of targets.entries()) {
        yield [target, { kind: "binding", index, inlet }];
      }
    }
  }
}

export function inputDriver(graph, destination, enclosing) {
  let driver = null;
  for (const [target, candidate] of incomingDrivers(graph, enclosing)) {
    if (!sameEndpoint(target, destination)) continue;
    if (driver) throw new Error(`Input ${endpointLabel(destination)} has more than one driver.`);
    driver = candidate.kind === "connection"
      ? { ...candidate, source: endpoint(candidate.source.instance, candidate.source.port) } : candidate;
  }
  return driver;
}

export function sameInputDriver(first, second) {
  if (first === null || second === null) return first === second;
  return first.kind === second.kind && first.index === second.index && (first.kind === "binding"
    ? first.inlet === second.inlet : sameEndpoint(first.source, second.source));
}

function definitionForPort(graph, definitions, end, side) {
  const placed = owns(graph.instances, end.instance) && graph.instances[end.instance];
  const definition = placed && owns(definitions, placed.definition) && definitions[placed.definition];
  if (!definition || !definition[side].includes(end.port)) {
    throw new Error(`Unknown ${side.slice(0, -1)} ${endpointLabel(end)}.`);
  }
  return placed.definition;
}

export function prepareInputEdit(graph, source, destination, enclosing, definitions, shapes) {
  const driver = inputDriver(graph, destination, enclosing);
  if (definitions) {
    const destinationId = definitionForPort(graph, definitions, destination, "inputs");
    if (driver?.kind === "connection") definitionForPort(graph, definitions, driver.source, "outputs");
    if (driver?.kind === "binding" && !enclosing.inputs.includes(driver.inlet)) {
      throw new Error(`Unknown inlet ${identifierLabel(driver.inlet)}.`);
    }
    if (source) checkWireShape(shapes ?? portShapes(definitions), source,
      definitionForPort(graph, definitions, source, "outputs"), destination, destinationId);
  }
  const unchanged = source ? driver?.kind === "connection" && sameEndpoint(driver.source, source) : !driver;
  const result = unchanged ? "unchanged" : !source ? "disconnected" : driver ? "replaced" : "connected";
  return { source, destination, driver, result };
}

export function commitInputEdit(graph, enclosing, edit) {
  const { source, destination, driver, result } = edit;
  if (!sameInputDriver(driver, inputDriver(graph, destination, enclosing))) {
    throw new Error(`The driver of ${endpointLabel(destination)} changed. Start the edit again.`);
  }
  if (result === "unchanged") return result;
  const replacement = source ? [{ source, destination }] : [];
  if (driver?.kind === "connection") {
    graph.connections.splice(driver.index, 1, ...replacement);
  } else {
    if (driver?.kind === "binding") enclosing.bindings.inputs[driver.inlet].splice(driver.index, 1);
    graph.connections.push(...replacement);
  }
  return result;
}

export function wire(graph, source, destination, enclosing, definitions) {
  return commitInputEdit(graph, enclosing, prepareInputEdit(graph, source, destination, enclosing, definitions));
}

// A reference to a shared inlet is examined once per saved graph, regardless of
// how many instances of that graph the editor can expand into occurrence paths.
function inletUsage(document, definitionId, inlet) {
  const references = new Map();
  const indexes = new Map();
  function collect(graph, owner = null) {
    for (const [id, placed] of Object.entries(graph.instances)) {
      if (!references.has(placed.definition)) references.set(placed.definition, []);
      references.get(placed.definition).push({ graph, owner, id });
    }
  }
  collect(document.root);
  for (const [id, definition] of Object.entries(document.definitions)) {
    if (definition.kind === "subsystem") collect(definition.graph, id);
  }
  const pending = [[definitionId, inlet]];
  const seen = new Set();
  const affected = [];
  while (pending.length) {
    const [id, name] = pending.pop();
    const key = JSON.stringify([id, name]);
    if (seen.has(key)) continue;
    seen.add(key);
    const routes = [];
    affected.push({ id, name, routes });
    for (const { graph, owner, id: placed } of references.get(id) ?? []) {
      if (!indexes.has(graph)) {
        const index = new Map();
        for (const [target, driver] of incomingDrivers(graph, owner === null ? null : document.definitions[owner])) {
          const endpoint = endpointKey(target);
          index.set(endpoint, index.has(endpoint) ? "ambiguous" : driver);
        }
        indexes.set(graph, index);
      }
      const target = endpoint(placed, name);
      const driver = indexes.get(graph).get(endpointKey(target));
      const where = owner === null ? "the root diagram" : `definition ${identifierLabel(owner)}`;
      if (driver === "ambiguous") throw new Error(`Input ${endpointLabel(target)} in ${where} has more than one driver.`);
      if (driver?.kind === "binding") pending.push([owner, driver.inlet]);
      if (driver?.kind === "connection") {
        const sourceId = definitionForPort(graph, document.definitions, driver.source, "outputs");
        routes.push({ driver, sourceId, target, where });
      }
    }
  }
  return affected;
}

export function branchInsertionContext(document, graph, enclosingId, destination) {
  const enclosing = enclosingId === null ? null : document.definitions[enclosingId];
  const { driver } = prepareInputEdit(graph, null, destination, enclosing, document.definitions);
  if (!driver) throw new Error(`Input ${endpointLabel(destination)} has no driver to split.`);
  const affected = driver.kind === "binding" ? inletUsage(document, enclosingId, driver.inlet) : [];
  return { document, graph, enclosing, enclosingId, destination, driver, affected };
}

function recursiveCandidate(definitions, candidate, enclosingId) {
  if (wouldRecurse(definitions, candidate, enclosingId)) return true;
  const active = new Set();
  const done = new Set();
  const pending = [[candidate, false]];
  while (pending.length) {
    const [id, closing] = pending.pop();
    if (closing) {
      active.delete(id);
      done.add(id);
    } else if (!done.has(id)) {
      if (active.has(id)) return true;
      const definition = definitions[id];
      if (definition.kind !== "subsystem") continue;
      active.add(id);
      pending.push([id, true]);
      for (const { definition: child } of Object.values(definition.graph.instances)) pending.push([child, false]);
    }
  }
  return false;
}

export function prepareBranchInsertion(context, candidate) {
  const { document, graph, enclosing, enclosingId, destination, driver, affected } = context;
  const starter = candidate.kind === "starter";
  const definitionId = starter ? availableName(document.definitions, candidate.id) : candidate.id;
  const definition = starter ? structuredClone(candidate.definition)
    : (owns(document.definitions, definitionId) ? document.definitions[definitionId] : null);
  if (!definition || definition.inputs.length !== 1 || definition.outputs.length !== 1) {
    throw new Error("Choose a definition with exactly one input and one output.");
  }
  if (!starter && recursiveCandidate(document.definitions, definitionId, enclosingId)) {
    throw new Error(`Definition ${identifierLabel(definitionId)} would make the diagram recursive.`);
  }
  const id = availableName(graph.instances, candidate.id);
  const instance = { definition: definitionId, parameters: {}, initial_state: {} };
  const input = endpoint(id, definition.inputs[0]);
  const output = endpoint(id, definition.outputs[0]);
  const next = { ...graph, instances: { ...graph.instances }, connections: [...graph.connections] };
  const definitions = { ...document.definitions };
  setEntry(next.instances, id, instance);
  if (starter) setEntry(definitions, definitionId, definition);
  const outgoing = { source: output, destination };
  let targets = null;
  if (driver.kind === "connection") {
    next.connections.splice(driver.index, 1, { source: driver.source, destination: input }, outgoing);
  } else {
    targets = [...enclosing.bindings.inputs[driver.inlet]];
    targets[driver.index] = input;
    const inputs = { ...enclosing.bindings.inputs };
    setEntry(inputs, driver.inlet, targets);
    setEntry(definitions, enclosingId, { ...enclosing, graph: next, bindings: { ...enclosing.bindings, inputs } });
    next.connections.push(outgoing);
  }
  const shape = portShapes(definitions);
  checkWireShape(shape, output, definitionId, destination, definitionForPort(graph, definitions, destination, "inputs"));
  if (driver.kind === "connection") checkWireShape(shape, driver.source,
    definitionForPort(graph, definitions, driver.source, "outputs"), input, definitionId);
  for (const { id: owner, name, routes } of affected) {
    if (shape(owner, "inputs", name) === "conflict") {
      throw new Error(`Inlet ${identifierLabel(name)} in definition ${identifierLabel(owner)} would have conflicting binding shapes.`);
    }
    for (const { driver, sourceId, target, where } of routes) {
      try {
        checkWireShape(shape, driver.source, sourceId, target, owner);
      } catch (error) {
        throw new Error(`${error.message} Driver in ${where}.`);
      }
    }
  }
  return { id, instance, definition, definitionId, graph: next, targets, shape };
}

export function canFreezeDefinition(definitions, id) {
  const pending = new Set([id]);
  for (const key of pending) {
    if (!owns(definitions, key)) continue;
    const definition = definitions[key];
    if (definition.kind === "subsystem") {
      for (const instance of Object.values(definition.graph.instances)) {
        if (instance.disabled === "bypass") return true;
        if (!instance.disabled) pending.add(instance.definition);
      }
    } else if (definition.kind !== "built_in" || definition.operation !== "scope") {
      return true;
    }
  }
  return false;
}

export function wouldRecurse(definitions, candidate, enclosingId) {
  if (enclosingId === null) return false;
  const seen = new Set();
  const pending = [candidate];
  while (pending.length) {
    const id = pending.pop();
    if (id === enclosingId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const definition = definitions[id];
    if (definition.kind === "subsystem") {
      for (const child of Object.values(definition.graph.instances)) pending.push(child.definition);
    }
  }
  return false;
}

export function copyBlocks(definitions, graph, layout, selected, enclosing) {
  if (Object.values(enclosing?.bindings.parameters ?? {}).some(targets => targets.some(target => selected.has(target.instance)))) {
    throw new Error("This selection has an incoming subsystem parameter binding. Copy the owning subsystem or detach the binding first.");
  }
  const blocks = [];
  let left = Infinity;
  let top = Infinity;
  for (const [id, instance] of entries(graph.instances)) {
    if (!selected.has(id)) continue;
    const { x, y } = layout.get(id);
    const { kind, operation } = definitions[instance.definition];
    blocks.push({ id, instance: structuredClone(instance), kind, operation, x, y });
    left = Math.min(left, x);
    top = Math.min(top, y);
  }
  for (const block of blocks) {
    block.x -= left;
    block.y -= top;
  }
  const connections = graph.connections.filter(({ source, destination }) =>
    selected.has(source.instance) && selected.has(destination.instance));
  return { blocks, connections: structuredClone(connections) };
}

export function preparePaste(definitions, graph, enclosingId, clipboard, visible, occupied, variables = {}) {
  const reserved = { ...graph.instances };
  const inserted = new Map();
  let width = 0;
  let height = 0;
  for (const block of clipboard.blocks) {
    const { id, instance, kind, operation, x, y } = block;
    const definition = owns(definitions, instance.definition) && definitions[instance.definition];
    const name = identifierLabel(id);
    const definitionName = identifierLabel(instance.definition);
    if (!definition) throw new Error(`Cannot paste ${name}. Definition ${definitionName} is missing.`);
    if (definition.kind !== kind || (kind === "built_in" && definition.operation !== operation)) {
      throw new Error(`Cannot paste ${name}. Definition ${definitionName} has changed type.`);
    }
    for (const [key, label] of [["parameters", "parameter"], ["initial_state", "state"]]) {
      const missing = Object.keys(instance[key]).find((name) => !owns(definition[key], name));
      if (missing !== undefined) {
        throw new Error(`Cannot paste ${name}. Definition ${definitionName} no longer declares ${label} ${identifierLabel(missing)}.`);
      }
    }
    checkParameterReferences(instance, definition, variables, `Cannot paste ${name}. Placement`);
    if (kind === "subsystem" && wouldRecurse(definitions, instance.definition, enclosingId)) {
      throw new Error(`Cannot paste ${name}. Definition ${definitionName} would make subsystem ${identifierLabel(enclosingId)} recursive.`);
    }
    const fresh = availableName(reserved, `${id} copy`);
    setEntry(reserved, fresh, true);
    const placement = structuredClone(instance);
    if (object(placement.appearance) && owns(placement.appearance, "tag")) setAppearance(placement, "tag", "");
    checkAppearance(placement, "port_sides", (item) => emptyPortSides(portSidesFor(item, definition)));
    inserted.set(id, { id: fresh, instance: placement, definition, x, y });
    width = Math.max(width, x);
    height = Math.max(height, y);
  }

  function remap({ instance, port }, side, label) {
    const block = inserted.get(instance);
    if (!block.definition[side].includes(port)) {
      throw new Error(`Cannot paste ${identifierLabel(instance)}. Definition ${identifierLabel(block.instance.definition)} no longer has ${label} ${identifierLabel(port)}.`);
    }
    return endpoint(block.id, port);
  }
  const shapes = portShapes(definitions);
  const connections = clipboard.connections.map(({ source, destination }) => {
    const from = remap(source, "outputs", "output");
    const to = remap(destination, "inputs", "input");
    checkWireShape(shapes, source, inserted.get(source.instance).instance.definition,
      destination, inserted.get(destination.instance).instance.definition);
    return { source: from, destination: to };
  });

  const maxX = maxLayoutCoordinate - width;
  const maxY = maxLayoutCoordinate - height;
  const insetX = Math.min(maxX, visible.x + layoutMargin.x);
  const insetY = Math.min(maxY, visible.y + layoutMargin.y);
  let origin;
  if (maxX >= 0 && maxY >= 0) {
    if (!occupied) origin = { x: Math.min(maxX, layoutMargin.x), y: Math.min(maxY, layoutMargin.y) };
    else if (occupied.bottom + layoutMargin.y <= maxY) {
      origin = { x: insetX, y: occupied.bottom + layoutMargin.y };
    } else if (occupied.right + layoutMargin.x <= maxX) {
      origin = { x: occupied.right + layoutMargin.x, y: insetY };
    }
  }
  if (!origin) throw new Error("There is no room below or beside the blocks for this paste.");
  const blocks = Array.from(inserted.values(), ({ id, instance, x, y }) => ({
    id, instance, position: { x: origin.x + x, y: origin.y + y },
  }));
  return { blocks, connections };
}

export function group(document, graph, enclosing, selected, definitionId) {
  if (!selected.size) throw new Error("Select at least one block to group.");
  if (!definitionId || owns(document.definitions, definitionId)) {
    throw new Error("Choose a new subsystem definition name.");
  }
  const wrapper = availableName(graph.instances, definitionId);
  const inner = emptyGraph();
  const inputs = {};
  const outputs = {};
  const parameters = {};
  const parameterTargets = {};
  const observed = new Set();
  const shapes = portShapes(document.definitions);
  const incoming = new Map();
  const outgoing = new Map();
  const internal = (target) => selected.has(target.instance);
  const externalPort = (port) => endpoint(wrapper, port);
  const allocInput = (name, targets) => {
    const port = availableName(inputs, name);
    setEntry(inputs, port, targets);
    return port;
  };
  const exposeOutput = (source) => {
    const key = endpointKey(source);
    if (!outgoing.has(key)) {
      const shape = shapes(graph.instances[source.instance].definition, "outputs", source.port);
      const members = (port) => typeof shape === "number" ? laneNames(port, shape) : [port];
      let port = source.port;
      for (let index = 2; owns(outputs, port) || members(port).some((member) => observed.has(member)); index += 1) {
        port = `${source.port}_${index}`;
      }
      for (const member of members(port)) observed.add(member);
      setEntry(outputs, port, source);
      outgoing.set(key, port);
    }
    return externalPort(outgoing.get(key));
  };

  for (const [id, instance] of entries(graph.instances)) {
    if (selected.has(id)) setEntry(inner.instances, id, instance);
  }
  const remaining = [];
  for (const connection of graph.connections) {
    const { source, destination } = connection;
    if (internal(source) && internal(destination)) {
      inner.connections.push(connection);
    } else if (internal(source)) {
      remaining.push({ ...connection, source: exposeOutput(source) });
    } else if (internal(destination)) {
      const key = endpointKey(source);
      if (!incoming.has(key)) {
        const port = allocInput(destination.port, []);
        incoming.set(key, port);
        remaining.push({ ...connection, destination: externalPort(port) });
      }
      inputs[incoming.get(key)].push(destination);
    } else {
      remaining.push(connection);
    }
  }

  if (enclosing) {
    for (const [name, targets] of entries(enclosing.bindings.inputs)) {
      const hidden = targets.filter(internal);
      if (!hidden.length) continue;
      const replacement = externalPort(allocInput(name, hidden));
      const unaffected = targets.filter((target) => !internal(target));
      unaffected.splice(targets.findIndex(internal), 0, replacement);
      setEntry(enclosing.bindings.inputs, name, unaffected);
    }
    for (const [name, source] of entries(enclosing.bindings.outputs)) {
      if (internal(source)) setEntry(enclosing.bindings.outputs, name, exposeOutput(source));
    }
    for (const [name, targets] of entries(enclosing.bindings.parameters ?? {})) {
      const hidden = targets.filter(internal);
      if (!hidden.length) continue;
      const unaffected = targets.filter(target => !internal(target));
      unaffected.splice(targets.findIndex(internal), 0, { instance: wrapper, member: name });
      setEntry(enclosing.bindings.parameters, name, unaffected);
      setEntry(parameters, name, enclosing.parameters[name]);
      setEntry(parameterTargets, name, hidden);
    }
  }

  for (const id of selected) delete graph.instances[id];
  graph.connections = remaining;
  setEntry(document.definitions, definitionId, {
    kind: "subsystem", inputs: Object.keys(inputs), outputs: Object.keys(outputs),
    parameters, initial_state: {}, graph: inner,
    bindings: { inputs, outputs, ...(Object.keys(parameterTargets).length ? { parameters: parameterTargets } : {}) },
  });
  setEntry(graph.instances, wrapper, { definition: definitionId, parameters: {}, initial_state: {} });
  return wrapper;
}

const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function checkAppearance(item, field, read) {
  if (!object(item.appearance)) delete item.appearance;
  else if (owns(item.appearance, field)) setAppearance(item, field, read(item));
}
const names = (value) => Array.isArray(value) && value.every((name) => typeof name === "string");
const numbers = (value) => object(value) && Object.values(value).every(Number.isFinite);

export function readDocument(text, builtins = []) {
  return checkDocument(JSON.parse(text), builtins);
}

function checkDocument(document, builtins, normalize = true) {
  if (!object(document) || !object(document.definitions)) {
    throw new Error("Open a saved rt-sym diagram.");
  }
  checkModelHeader(document);
  if (Object.hasOwn(document, "mimic")) document.mimic = validateMimic(document.mimic);
  const sections = sectionIndex(builtins);
  for (const [id, definition] of entries(document.definitions)) {
    if (!object(definition) || !names(definition.inputs) || !names(definition.outputs) ||
        !numbers(definition.parameters) || !numbers(definition.initial_state) ||
        !["built_in", "equation", "subsystem"].includes(definition.kind)) {
      throw new Error(`Invalid definition ${JSON.stringify(id)}.`);
    }
    if ((definition.kind === "built_in" && typeof definition.operation !== "string") ||
        (definition.kind === "equation" && typeof definition.source !== "string")) {
      throw new Error(`Invalid source for definition ${JSON.stringify(id)}.`);
    }
    if (normalize) {
      checkAppearance(definition, "symbol", equipmentSymbol);
      checkAppearance(definition, "binding", equipmentBinding);
      const section = librarySectionName(definition.library_section, sections);
      if (section) {
        definition.library_section = section;
        sections.set(section.toLowerCase(), section);
      } else delete definition.library_section;
    }
    if (definition.kind === "built_in" && ["mux", "demux"].includes(definition.operation)) {
      for (const [field, side] of [["inputs", "input"], ["outputs", "output"]]) {
        const seen = new Set();
        for (const port of definition[field]) {
          if (seen.has(port)) {
            throw new Error(`Definition ${identifierLabel(id)} repeats ${side} port ${identifierLabel(port)}.`);
          }
          seen.add(port);
        }
      }
      const mux = definition.operation === "mux";
      const lanes = mux ? definition.inputs : definition.outputs;
      const single = mux ? definition.outputs : definition.inputs;
      const declared = new Set(lanes);
      if (single.length !== 1 || single[0] !== (mux ? "y" : "u") ||
          !lanes.length || Object.keys(definition.parameters).length ||
          Object.keys(definition.initial_state).length ||
          lanes.some((_, index) => !declared.has((mux ? "u" : "y") + (index + 1)))) {
        throw new Error(`Invalid routing definition ${identifierLabel(id)}. Use contiguous one-based lane names.`);
      }
    }
    if (isTransferFunction(definition)) {
      const where = `Transfer Function ${identifierLabel(id)}`;
      const a = coefficientEntries(definition.parameters, "a");
      const b = coefficientEntries(definition.parameters, "b");
      const contiguous = (prefix, list) => list.length > 0
        && list.every(([key], index) => key === prefix + (list.length - 1 - index));
      if (!contiguous("a", a) || !contiguous("b", b) ||
          a.length + b.length !== Object.keys(definition.parameters).length) {
        throw new Error(`${where} requires contiguous a0, a1, … and b0, b1, … coefficients.`);
      }
      if (definition.inputs.length !== 1 || definition.inputs[0] !== "u" ||
          definition.outputs.length !== 1 || definition.outputs[0] !== "y") {
        throw new Error(`${where} requires input u and output y.`);
      }
      const states = definition.initial_state;
      if (Object.keys(states).length !== a.length - 1 ||
          a.slice(1).some((_, index) => !owns(states, `x${index}`))) {
        throw new Error(a.length === 1
          ? `${where} has order zero and must have no continuous states.`
          : `${where} requires the continuous states x0 through x${a.length - 2}.`);
      }
    }
    if (isSampledSignal(definition)) {
      const where = `Sampled Signal ${identifierLabel(id)}.`;
      if (definition.inputs.length || definition.outputs.length !== 1 ||
          definition.outputs[0] !== "y" || Object.keys(definition.initial_state).length) {
        throw new Error(`${where} Use only output y, with no inputs or continuous states.`);
      }
      try {
        sampledSignalRows(definition.parameters);
      } catch (error) {
        throw new Error(`${where} ${error.message}`);
      }
    }
  }
  function graphShape(graph, label) {
    if (!object(graph) || !object(graph.instances) || !Array.isArray(graph.connections)) {
      throw new Error(`Invalid graph in ${label}.`);
    }
    for (const [id, instance] of entries(graph.instances)) {
      if (!object(instance) || typeof instance.definition !== "string" ||
          !owns(document.definitions, instance.definition) ||
          !numbers(instance.parameters) || !numbers(instance.initial_state)) {
        throw new Error(`Invalid block ${JSON.stringify(id)} in ${label}.`);
      }
      checkParameterReferences(instance, document.definitions[instance.definition], document.project_variables ?? {},
        `Instance ${identifierLabel(id)} in ${label}`);
      if (owns(instance, "parameter_refs") && !Object.keys(instance.parameter_refs).length) delete instance.parameter_refs;
      if (normalize) {
        checkAppearance(instance, "tag", equipmentTag);
        checkAppearance(instance, "port_sides", (item) =>
          emptyPortSides(portSidesFor(item, document.definitions[item.definition])));
      }
    }
    const checkEndpoint = (entry, side) => {
      const instance = object(entry) && typeof entry.instance === "string" &&
        owns(graph.instances, entry.instance) && graph.instances[entry.instance];
      if (!instance || !document.definitions[instance.definition][side].includes(entry.port)) {
        throw new Error(`Unknown ${side === "inputs" ? "input" : "output"} port in ${label}.`);
      }
    };
    for (const connection of graph.connections) {
      if (!object(connection)) throw new Error(`Invalid connection in ${label}.`);
      checkEndpoint(connection.source, "outputs");
      checkEndpoint(connection.destination, "inputs");
    }
    return checkEndpoint;
  }
  graphShape(document.root, "the root diagram");
  for (const [id, definition] of entries(document.definitions)) {
    if (definition.kind !== "subsystem") continue;
    const label = `subsystem ${JSON.stringify(id)}`;
    const check = graphShape(definition.graph, label);
    const bindings = definition.bindings;
    if (!object(bindings) || !object(bindings.inputs) || !object(bindings.outputs)) {
      throw new Error(`Invalid bindings in ${label}.`);
    }
    for (const [name, targets] of entries(bindings.inputs)) {
      if (!definition.inputs.includes(name) || !Array.isArray(targets)) {
        throw new Error(`Invalid input binding in ${label}.`);
      }
      targets.forEach((target) => check(target, "inputs"));
    }
    if (Object.keys(bindings.outputs).length !== new Set(definition.outputs).size ||
        definition.outputs.some((name) => !owns(bindings.outputs, name))) {
      throw new Error(`Invalid output bindings in ${label}.`);
    }
    for (const source of Object.values(bindings.outputs)) check(source, "outputs");
    validateParameterBindings(id, definition, document.definitions);
    if (bindings.parameters && !Object.keys(bindings.parameters).length) delete bindings.parameters;
  }
  return document;
}

export function validPosition(point) {
  return object(point) && owns(point, "x") && owns(point, "y") && [point.x, point.y].every((value) =>
    Number.isFinite(value) && value >= 0 && value <= maxLayoutCoordinate);
}

function readLayout(document, saved) {
  const layouts = new WeakMap();
  if (!object(saved)) return layouts;

  function restore(graph, points) {
    if (!object(points)) return;
    const positions = new Map();
    for (const id of Object.keys(graph.instances)) {
      if (owns(points, id) && validPosition(points[id])) {
        const { x, y } = points[id];
        positions.set(id, { x, y });
      }
    }
    if (positions.size) layouts.set(graph, positions);
  }

  restore(document.root, saved.root);
  if (object(saved.subsystems)) {
    for (const [id, definition] of entries(document.definitions)) {
      if (definition.kind === "subsystem" && owns(saved.subsystems, id)) {
        restore(definition.graph, saved.subsystems[id]);
      }
    }
  }
  return layouts;
}

export function restoreLayouts(document, saved) {
  return {
    full: readLayout(document, saved),
    compact: readLayout(document, object(saved) ? saved.compact : null),
  };
}

function writeLayout(document, layouts) {
  function livePositions(graph) {
    const result = {};
    const positions = layouts.get(graph);
    for (const id of Object.keys(graph.instances)) {
      const point = positions?.get(id);
      if (validPosition(point)) setEntry(result, id, { x: point.x, y: point.y });
    }
    return result;
  }

  const subsystems = {};
  for (const [id, definition] of entries(document.definitions)) {
    if (definition.kind === "subsystem" && layouts.has(definition.graph)) {
      setEntry(subsystems, id, livePositions(definition.graph));
    }
  }
  return { root: livePositions(document.root), subsystems };
}

export function saveLayout(document, layouts) {
  const full = writeLayout(document, layouts.full);
  const compact = writeLayout(document, layouts.compact);
  if (Object.keys(compact.root).length || Object.keys(compact.subsystems).length) {
    full.compact = compact;
  }
  return full;
}

export function readImportSource(text) {
  const source = JSON.parse(text);
  if (!object(source) || !object(source.definitions) ||
      !object(source.root) || !object(source.root.instances) || !Array.isArray(source.root.connections)) {
    throw new Error("Choose a saved rt-sym diagram.");
  }
  checkModelHeader(source);
  return source;
}

function importClosure(definitions, selected) {
  const closure = new Map();
  const visiting = new Set();
  const remaining = [{ id: selected, leave: false }];
  while (remaining.length) {
    const { id, parent, leave } = remaining.pop();
    if (leave) {
      visiting.delete(id);
      closure.set(id, structuredClone(definitions[id]));
      continue;
    }
    if (closure.has(id)) continue;
    if (visiting.has(id)) throw new Error(`Recursive dependency ${identifierLabel(id)}.`);
    if (!owns(definitions, id)) throw new Error(parent === undefined
      ? `Definition ${identifierLabel(id)} is missing.`
      : `Missing definition ${identifierLabel(id)} referenced by ${identifierLabel(parent)}.`);
    const definition = definitions[id];
    if (!object(definition)) throw new Error(`Invalid definition ${identifierLabel(id)}.`);
    visiting.add(id);
    remaining.push({ id, leave: true });
    if (definition.kind !== "subsystem") continue;
    const instances = definition.graph?.instances;
    if (!object(instances)) throw new Error(`Invalid graph in subsystem ${identifierLabel(id)}.`);
    for (const [name, instance] of Object.entries(instances)) {
      if (!object(instance) || typeof instance.definition !== "string") {
        throw new Error(`Invalid block ${identifierLabel(name)} in subsystem ${identifierLabel(id)}.`);
      }
      remaining.push({ id: instance.definition, parent: id, leave: false });
    }
  }
  return closure;
}

function mapImportTargets(closure, rename) {
  if (!(rename instanceof Map)) throw new Error("Supply a map of definition IDs.");
  for (const [source, target] of rename) {
    if (typeof source !== "string") throw new Error("Source definition IDs must be strings.");
    if (!closure.has(source)) throw new Error(`Unknown source definition ${identifierLabel(source)} in the selected dependencies.`);
    if (!exactString(target) || !target.trim()) {
      throw new Error(`Enter a nonblank Unicode destination ID for ${identifierLabel(source)}.`);
    }
  }
  const targets = new Set();
  // The closure is in dependency order. Apply each mapping once, even when a
  // target ID is itself the source ID of another definition.
  for (const [source, definition] of closure) {
    checkImportData(source, definition);
    const id = rename.get(source) ?? source;
    if (targets.has(id)) throw new Error(`Duplicate destination ID ${identifierLabel(id)}.`);
    targets.add(id);
    if (rename.size && definition.kind === "subsystem") {
      const instances = definition.graph.instances;
      for (const [name, instance] of Object.entries(instances)) {
        const mapped = rename.get(instance.definition);
        if (mapped !== undefined) setEntry(instances, name, { ...instance, definition: mapped });
      }
    }
  }
}

function checkImportConnections(definitions) {
  const shapes = portShapes(definitions);
  for (const [id, definition] of entries(definitions)) {
    if (definition.kind !== "subsystem") continue;
    const graph = definition.graph;
    try {
      for (const [name, instance] of Object.entries(graph.instances)) {
        const declared = definitions[instance.definition];
        for (const field of ["parameters", "initial_state"]) {
          for (const member of Object.keys(instance[field])) {
            if (!owns(declared[field], member)) {
              throw new Error(`Block ${identifierLabel(name)} has an undeclared ${field === "parameters" ? "parameter" : "state"} override ${identifierLabel(member)}.`);
            }
          }
        }
      }
      const seen = new Set();
      for (const [target, driver] of incomingDrivers(graph, definition)) {
        const key = endpointKey(target);
        if (seen.has(key)) throw new Error(`Input ${endpointLabel(target)} has more than one driver.`);
        seen.add(key);
        if (driver.kind === "connection") {
          checkWireShape(shapes, driver.source, graph.instances[driver.source.instance].definition,
            target, graph.instances[target.instance].definition);
        }
      }
      for (const port of definition.inputs) {
        if (shapes(id, "inputs", port) === "conflict") {
          throw new Error(`Input ${identifierLabel(port)} has conflicting binding shapes.`);
        }
      }
    } catch (error) {
      throw new Error(`Subsystem ${identifierLabel(id)}. ${error.message}`);
    }
  }
}

export function equalJson(a, b, same = (left, right) => left === right) {
  if (same(a, b)) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((item, index) => equalJson(item, b[index], same));
  }
  return object(a) && object(b) && Object.keys(a).length === Object.keys(b).length
    && Object.keys(a).every(key => owns(b, key) && equalJson(a[key], b[key], same));
}

function comparableDefinition(definition) {
  const result = { ...definition };
  delete result.library_section;
  const section = librarySectionName(definition.library_section);
  if (section) result.library_section = section.toLowerCase();
  return result;
}

function checkImportData(id, definition) {
  const pending = [id, definition];
  // The Unicode flag treats a valid pair as one supplementary code point.
  const loneSurrogate = /[\uD800-\uDFFF]/u;
  while (pending.length) {
    const value = pending.pop();
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new Error(`Definition ${identifierLabel(id)} contains a non-finite number.`);
    }
    if (typeof value === "string" && loneSurrogate.test(value)) {
      throw new Error(`Definition ${identifierLabel(id)} contains an invalid Unicode string.`);
    }
    if (value !== null && typeof value === "object") {
      for (const [key, member] of Object.entries(value)) pending.push(key, member);
    }
  }
}

function importPoints(graph, positions) {
  const found = new Map();
  for (const id of Object.keys(graph.instances)) {
    const point = positions?.get(id);
    if (validPosition(point)) found.set(id, { x: point.x, y: point.y });
  }
  return found;
}

function importChanges(changes, id, path, before, after) {
  if (before === after) return;
  if (path.length === 1 && path[0] === "source" && typeof before === "string" && typeof after === "string") {
    before = before.split("\n");
    after = after.split("\n");
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    for (let index = 0; index < Math.max(before.length, after.length); index++) {
      importChanges(changes, id, [...path, index], before[index], after[index]);
    }
  } else if (object(before) && object(after)) {
    for (const key of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
      importChanges(changes, id, [...path, key], owns(before, key) ? before[key] : undefined,
        owns(after, key) ? after[key] : undefined);
    }
  } else {
    const change = { id, path };
    if (before !== undefined) change.old = structuredClone(before);
    if (after !== undefined) change.new = structuredClone(after);
    changes.push(change);
  }
}

function compareImport(id, definition, positions, destination, layouts, changes) {
  if (!owns(destination, id)) return "add";
  const existing = destination[id];
  const start = changes.length;
  importChanges(changes, id, [], object(existing) ? comparableDefinition(existing) : existing, comparableDefinition(definition));
  let status = changes.length > start ? "definition conflict" : "reuse";
  for (const mode of ["full", "compact"]) {
    const current = existing?.kind === "subsystem" ? importPoints(existing.graph, layouts[mode].get(existing.graph)) : [];
    importChanges(changes, id, ["layout", mode], Object.fromEntries(current), Object.fromEntries(positions[mode] ?? []));
    if (status === "reuse" && changes.length > start) status = `${mode} layout conflict`;
  }
  return status;
}

export function prepareDefinitionImport(source, selected, destination, destinationLayouts, builtins = [],
  destinationVariables = {}, rename = new Map(), destinationRoot = emptyGraph()) {
  checkModelHeader(source);
  if (typeof selected !== "string") throw new Error("Choose a definition ID.");
  const closure = importClosure(source.definitions, selected);
  const definitions = Object.fromEntries(closure);
  const variables = source.project_variables ?? {};
  const document = modelWithFeatures({ definitions, root: emptyGraph(), project_variables: variables });
  checkDocument(document, [], false);
  checkImportConnections(definitions);
  for (const [, graph] of savedGraphs(document)) {
    for (const instance of Object.values(graph.instances)) {
      for (const name of Object.values(instance.parameter_refs ?? {})) {
        if (!owns(destinationVariables, name)) {
          throw new Error(`Destination has no project variable ${identifierLabel(name)}.`);
        }
        if (destinationVariables[name] !== variables[name]) {
          throw new Error(`Project variable value conflicts for ${identifierLabel(name)}.`);
        }
      }
    }
  }
  const layouts = restoreLayouts(document, source.layout);
  const sections = readLibrarySections(destination, builtins);
  mapImportTargets(closure, rename);
  const renamed = [...rename].some(([source, target]) => source !== target);
  const references = definitionUseIndex({ root: destinationRoot, definitions: destination },
    [...closure.keys(), ...rename.values()]);
  return entries(definitions).map(([source_id, definition]) => {
    const id = rename.get(source_id) ?? source_id;
    const section = librarySectionName(definition.library_section, sections);
    if (section) {
      definition.library_section = section;
      sections.set(section.toLowerCase(), section);
    } else delete definition.library_section;
    const positions = {};
    for (const mode of ["full", "compact"]) {
      if (definition.kind === "subsystem") positions[mode] = importPoints(definition.graph, layouts[mode].get(definition.graph));
    }
    const changes = [];
    if (source_id !== id) compareImport(source_id, definition, positions, destination, destinationLayouts, changes);
    const status = compareImport(id, definition, positions, destination, destinationLayouts, changes);
    const target = references.get(id);
    if (renamed && status === "add" && (target.uses.length || target.unplaced.length || target.truncated)) {
      throw new Error(`Destination ID ${identifierLabel(id)} is already referenced by an existing block.`);
    }
    const row = { source_id, id, definition, positions, status, changes, ...references.get(source_id) };
    if (source_id !== id && status !== "add") row.target_uses = target;
    return row;
  });
}

export function applyDefinitionImport(plan, destination, layouts) {
  if (plan.some(({ id, definition, positions, status }) =>
    (status !== "add" && status !== "reuse") || compareImport(id, definition, positions, destination, layouts, []) !== status)) {
    throw new Error("Resolve the definition conflicts before importing.");
  }
  for (const { id, definition, positions, status } of plan) {
    if (status !== "add") continue;
    setEntry(destination, id, definition);
    for (const [mode, points] of Object.entries(positions)) {
      if (points.size) layouts[mode].set(definition.graph, points);
    }
  }
}

const portSides = ["inputs", "outputs"];

export function subsystemPortRows(definition) {
  return {
    inputs: portNames(definition, "inputs").map(name => ({
      original: name, name, targets: structuredClone(owns(definition.bindings.inputs, name) ? definition.bindings.inputs[name] : []),
    })),
    outputs: portNames(definition, "outputs").map(name => ({
      original: name, name, source: structuredClone(definition.bindings.outputs[name]),
    })),
  };
}

function editPortInterface(definition, graph, definitions, rows) {
  const ports = { inputs: [], outputs: [] };
  const renames = { inputs: new Map(), outputs: new Map() };
  const bindings = { ...definition.bindings, inputs: {}, outputs: {} };
  const changes = [];
  for (const side of portSides) {
    const noun = side === "inputs" ? "Input" : "Output";
    const declared = new Set();
    for (const name of definition[side]) {
      if (declared.has(name)) throw new Error(`${noun} ${identifierLabel(name)} is declared more than once in the saved interface.`);
      declared.add(name);
    }
    const names = new Set();
    for (const row of rows[side]) {
      const { original, name } = row;
      const existing = original !== null;
      if (existing && (!declared.has(original) || renames[side].has(original))) {
        throw new Error(`${noun} ${identifierLabel(original)} is out of date.`);
      }
      if (typeof name !== "string" || ((name !== original) && (!name.trim() || /[\uD800-\uDFFF]/u.test(name)))) {
        throw new Error(`Enter a name for every ${noun.toLowerCase()}.`);
      }
      if (names.has(name)) throw new Error(`${noun} ${identifierLabel(name)} is listed more than once.`);
      names.add(name);
      ports[side].push(name);
      if (existing) renames[side].set(original, name);
      const binding = side === "inputs" ? row.targets : row.source;
      if (side === "inputs") {
        if (!Array.isArray(binding)) throw new Error(`${noun} ${identifierLabel(name)} needs valid targets.`);
        for (const target of binding) {
          if (!target || typeof target.instance !== "string" || typeof target.port !== "string") {
            throw new Error(`Choose every internal target for input ${identifierLabel(name)}, or remove the empty target.`);
          }
          definitionForPort(graph, definitions, target, side);
        }
        if (binding.length || !existing || owns(definition.bindings.inputs, original)) setEntry(bindings.inputs, name, binding);
      } else {
        if (!binding) throw new Error(`${noun} ${identifierLabel(name)} needs one source.`);
        definitionForPort(graph, definitions, binding, side);
        setEntry(bindings.outputs, name, binding);
      }
      if (!existing) changes.push(`${noun} ${identifierLabel(name)} added.`);
      else {
        if (original !== name) changes.push(`${noun} ${identifierLabel(original)} renamed to ${identifierLabel(name)}.`);
        const before = owns(definition.bindings[side], original) ? definition.bindings[side][original] : [];
        if (!equalJson(before, binding)) changes.push(`${noun} ${identifierLabel(name)} rebound.`);
      }
    }
    for (const name of declared) {
      if (!renames[side].has(name)) changes.push(`${noun} ${identifierLabel(name)} removed.`);
    }
  }
  const candidate = { ...definition, ...ports, bindings };
  const symbol = equipmentBinding(definition);
  let cleared = null;
  if (symbol?.kind === "output" && definition.outputs.includes(symbol.member)) {
    const next = renames.outputs.get(symbol.member);
    if (next === undefined) {
      cleared = symbol.member;
      setEquipmentBinding(candidate, null);
    } else if (next !== symbol.member) setAppearance(candidate, "binding", { ...symbol, member: next });
  }
  return { candidate, renames, changes, cleared };
}

export function prepareSubsystemPorts(document, id, rows) {
  const definitions = document.definitions;
  const prior = owns(definitions, id) ? definitions[id] : null;
  if (prior?.kind !== "subsystem") throw new Error("This subsystem definition is no longer available.");
  const { candidate, renames, changes, cleared } = editPortInterface(prior, prior.graph, definitions, rows);
  const graphs = [{ owner: null, graph: document.root }];
  for (const [owner, definition] of Object.entries(definitions)) {
    if (definition.kind === "subsystem") graphs.push({ owner, graph: definition.graph });
  }
  const parents = new Map();
  for (const { owner, graph } of graphs) {
    for (const { definition } of Object.values(graph.instances)) {
      if (!parents.has(definition)) parents.set(definition, new Set());
      parents.get(definition).add(owner);
    }
  }
  const affected = new Set([id]);
  for (const child of affected) {
    for (const owner of parents.get(child) ?? []) if (owner !== null) affected.add(owner);
  }
  const reachable = reachableDefinitions(document);
  const unused = [...affected].filter(name => name !== id && !reachable.has(name)).sort();

  const nextDefinitions = { ...definitions };
  const patches = [];
  const uses = [];
  const used = new Map();
  setEntry(nextDefinitions, id, candidate);
  for (const { owner, graph } of graphs) {
    if (owner !== id && !Object.values(graph.instances).some(instance => affected.has(instance.definition))) continue;
    for (const [instance, placed] of Object.entries(graph.instances)) {
      if (affected.has(placed.definition)) uses.push([owner, instance, placed.definition]);
    }
    const where = owner === null ? "the root diagram" : `definition ${identifierLabel(owner)}`;
    const definition = owner === null ? null : nextDefinitions[owner];
    let modified = false;
    function rewrite(side, end) {
      const placed = owns(graph.instances, end.instance) ? graph.instances[end.instance].definition : null;
      if (!affected.has(placed)) return end;
      const key = JSON.stringify([placed, side, end.port]);
      if (!used.has(key)) used.set(key, { placed, side, old: end.port, where });
      uses.push([owner, side, end.instance, end.port]);
      if (placed !== id) return end;
      const name = renames[side].get(end.port);
      if (name === undefined) throw new Error(`Cannot remove ${side.slice(0, -1)} ${identifierLabel(end.port)}. ${endpointLabel(end)} is used in ${where}.`);
      if (name === end.port) return end;
      modified = true;
      return { ...end, port: name };
    }
    const connections = graph.connections.map(connection => {
      const source = rewrite("outputs", connection.source);
      const destination = rewrite("inputs", connection.destination);
      return source === connection.source && destination === connection.destination
        ? connection : { ...connection, source, destination };
    });
    let bindings = null;
    if (definition) {
      const inputs = Object.fromEntries(Object.entries(definition.bindings.inputs).map(([name, targets]) =>
        [name, targets.map(target => rewrite("inputs", target))]));
      const outputs = Object.fromEntries(Object.entries(definition.bindings.outputs).map(([name, source]) =>
        [name, rewrite("outputs", source)]));
      bindings = { ...definition.bindings, inputs, outputs };
      if (modified) setEntry(nextDefinitions, owner, { ...definition, bindings });
    }
    patches.push({ owner, graph, connections, bindings, modified, where });
  }

  const shapes = portShapes(nextDefinitions);
  const beforeShapes = portShapes(definitions);
  for (const { placed, side, old, where } of used.values()) {
    const name = placed === id ? renames[side].get(old) : old;
    const priorShape = beforeShapes(placed, side, old);
    const nextShape = shapes(placed, side, name);
    if ((typeof priorShape === "number" || priorShape === "scalar") && nextShape !== priorShape && nextShape !== "conflict") {
      throw new Error(`${side === "inputs" ? "Input" : "Output"} ${identifierLabel(old)} of ${identifierLabel(placed)} is used in ${where} and must stay ${shapeLabel(priorShape)}.`);
    }
  }
  for (const owner of affected) {
    const definition = nextDefinitions[owner];
    for (const name of definition.inputs) {
      if (shapes(owner, "inputs", name) === "conflict") {
        throw new Error(`Input ${identifierLabel(name)} of ${identifierLabel(owner)} has conflicting binding shapes.`);
      }
    }
    const observed = new Set();
    for (const port of portNames(definition, "outputs")) {
      const shape = shapes(owner, "outputs", port);
      for (const member of typeof shape === "number" ? laneNames(port, shape) : [port]) {
        if (observed.has(member)) {
          throw new Error(`Output name ${identifierLabel(member)} conflicts with a generated vector lane in ${identifierLabel(owner)}.`);
        }
        observed.add(member);
      }
    }
    const previousBinding = equipmentBinding(definitions[owner]);
    const binding = equipmentBinding(definition);
    if (binding?.kind === "output" && previousBinding?.kind === "output"
        && definitions[owner].outputs.includes(previousBinding.member)
        && beforeShapes(owner, "outputs", previousBinding.member) === "scalar"
        && shapes(owner, "outputs", binding.member) !== "scalar") {
      throw new Error(`Equipment state source ${identifierLabel(binding.member)} in ${identifierLabel(owner)} must stay scalar.`);
    }
  }

  for (const { owner, graph, connections, bindings, where } of patches) {
    const revision = { ...graph, connections };
    const seen = new Map();
    try {
      for (const [target, driver] of incomingDrivers(revision, bindings ? { bindings } : null)) {
        const targetId = graph.instances[target.instance]?.definition;
        const sourceId = driver.kind === "connection" ? graph.instances[driver.source.instance]?.definition : null;
        const relevant = owner === id || affected.has(targetId) || affected.has(sourceId);
        const key = endpointKey(target);
        if (seen.has(key) && (relevant || seen.get(key))) {
          throw new Error(`Input ${endpointLabel(target)} has more than one driver.`);
        }
        seen.set(key, relevant);
        if (relevant && driver.kind === "connection") checkWireShape(shapes, driver.source, sourceId, target, targetId);
      }
    } catch (error) {
      throw new Error(`${error.message} Check ${where}.`);
    }
  }
  const edited = nextDefinitions[id];
  const changed = !equalJson(prior.inputs, edited.inputs) || !equalJson(prior.outputs, edited.outputs)
    || !equalJson(prior.bindings, edited.bindings) || !equalJson(prior.appearance, edited.appearance);
  return { id, edited, renames, patches, changed, changes, cleared, unused, uses };
}

export function sameSubsystemPortUses(first, second) {
  return equalJson(first.uses, second.uses) && equalJson(first.unused, second.unused)
    && equalJson(first.changes, second.changes) && first.cleared === second.cleared;
}

export function commitSubsystemPorts(document, plan) {
  if (!plan.changed) return;
  const { id, edited, renames } = plan;
  updatePlacedPortSides(document, id, edited, renames);
  for (const { owner, graph, connections, bindings, modified } of plan.patches) {
    if (!modified) continue;
    graph.connections = connections;
    if (owner !== null && owner !== id) document.definitions[owner].bindings = bindings;
  }
  const definition = document.definitions[id];
  definition.inputs = edited.inputs;
  definition.outputs = edited.outputs;
  definition.bindings = edited.bindings;
  if (owns(edited, "appearance")) definition.appearance = edited.appearance;
  else delete definition.appearance;
}

const targetKey = ({ instance, member }) => JSON.stringify([instance, member]);
const parameterTargetLabel = ({ instance, member }) => `${identifierLabel(instance)} / ${identifierLabel(member)}`;

function parameterBindings(definition) {
  if (Array.isArray(definition.bindings)) throw new Error("Subsystem parameter bindings require named fields.");
  if (!owns(definition.bindings ?? {}, "parameters")) return {};
  const bindings = definition.bindings.parameters;
  if (!object(bindings)) throw new Error("Subsystem parameter bindings must be an object.");
  for (const [name, targets] of Object.entries(bindings)) {
    if (!exactString(name) || !Array.isArray(targets) || targets.some(target =>
        !object(target) || Object.keys(target).length !== 2 || !owns(target, "instance") || !owns(target, "member")
        || !exactString(target.instance) || !exactString(target.member))) {
      throw new Error(`Invalid child target list for subsystem parameter ${identifierLabel(name)}.`);
    }
  }
  return bindings;
}

function validateParameterBindings(id, definition, definitions) {
  const seen = new Set();
  for (const [name, targets] of Object.entries(parameterBindings(definition))) {
    if (!owns(definition.parameters, name)) throw new Error(`Subsystem ${identifierLabel(id)} has undeclared exposed parameter ${identifierLabel(name)}.`);
    for (const target of targets) {
      const placed = owns(definition.graph.instances, target.instance) && definition.graph.instances[target.instance];
      const child = placed && owns(definitions, placed.definition) && definitions[placed.definition];
      const label = parameterTargetLabel(target);
      if (!child || !owns(child.parameters, target.member)) throw new Error(`Undeclared parameter target ${label} in ${identifierLabel(id)}.`);
      const key = targetKey(target);
      if (seen.has(key)) throw new Error(`Parameter target ${label} already has a parent binding in ${identifierLabel(id)}.`);
      if (owns(placed.parameters, target.member) || parameterOwner(placed, target.member) !== undefined) {
        throw new Error(`Parameter target ${label} already has a literal override or project variable reference.`);
      }
      seen.add(key);
    }
  }
}

export function enclosingParameter(definition, instance, member) {
  for (const [name, targets] of Object.entries(definition?.bindings.parameters ?? {})) {
    if (targets.some(target => target.instance === instance && target.member === member)) return name;
  }
  return undefined;
}

export function draftParameterReading(document, path, member) {
  const placements = [];
  let graph = document.root;
  for (const instance of path) {
    if (!graph || !owns(graph.instances, instance)) return null;
    const placed = graph.instances[instance];
    const definition = document.definitions[placed.definition];
    placements.push({ instance, placed, definition });
    graph = definition.graph;
  }
  for (let index = placements.length - 1; index >= 0; index -= 1) {
    const { instance, placed, definition } = placements[index];
    const variable = parameterOwner(placed, member);
    if (variable !== undefined) return { value: document.project_variables[variable], owner: { kind: "project_variable", name: variable } };
    const enclosing = index > 0 ? enclosingParameter(placements[index - 1].definition, instance, member) : undefined;
    if (enclosing !== undefined) {
      member = enclosing;
      continue;
    }
    const value = owns(placed.parameters, member) ? placed.parameters[member] : definition.parameters[member];
    const owner = definition.kind === "subsystem" ? { kind: "subsystem_parameter", instance: path.slice(0, index + 1), member } : null;
    return { value, owner };
  }
  return null;
}

function subsystemParameterUse(document, id, name) {
  for (const [owner, graph] of savedGraphs(document)) {
    const enclosing = owner === null ? null : document.definitions[owner];
    for (const [instance, placed] of Object.entries(graph.instances)) {
      if (placed.definition !== id) continue;
      if (owns(placed.parameters, name) || parameterOwner(placed, name) !== undefined ||
          enclosingParameter(enclosing, instance, name) !== undefined) {
        return `${identifierLabel(instance)} in ${owner === null ? "the root diagram" : identifierLabel(owner)}`;
      }
    }
  }
  return "";
}

export function removeParameterTargets(definition, selected) {
  if (!definition?.bindings.parameters) return;
  for (const [name, targets] of Object.entries(definition.bindings.parameters)) {
    const remaining = targets.filter(target => !selected.has(target.instance));
    if (remaining.length === targets.length) continue;
    if (remaining.length) setEntry(definition.bindings.parameters, name, remaining);
    else delete definition.bindings.parameters[name];
  }
  if (!Object.keys(definition.bindings.parameters).length) delete definition.bindings.parameters;
}

export function subsystemParameterRows(definition) {
  return entries(definition.parameters).map(([name, value]) => ({
    name, value, targets: structuredClone(owns(definition.bindings.parameters ?? {}, name) ? definition.bindings.parameters[name] : []),
  }));
}

export function prepareSubsystemParameters(document, id, rows) {
  const definition = document.definitions[id];
  const previous = definition.bindings.parameters ?? {};
  const parameters = {};
  const bindings = {};
  const targetsSeen = new Set();
  const replacements = [];
  const detached = [];
  for (const { name, value, targets } of rows) {
    if (!exactString(name) || !Number.isFinite(value)) throw new Error("Enter a valid parameter name and finite default.");
    if (owns(parameters, name)) throw new Error(`Parameter ${identifierLabel(name)} is listed more than once.`);
    setEntry(parameters, name, value);
    if (!targets.length) continue;
    const local = [];
    for (const { instance, member, replace } of targets) {
      const placed = owns(definition.graph.instances, instance) && definition.graph.instances[instance];
      const child = placed && document.definitions[placed.definition];
      const target = { instance, member };
      const label = parameterTargetLabel(target);
      if (!child || !owns(child.parameters, member)) throw new Error(`Undeclared parameter target ${label}.`);
      const key = targetKey(target);
      if (targetsSeen.has(key)) throw new Error(`Parameter target ${label} already has a parent binding.`);
      targetsSeen.add(key);
      if (owns(placed.parameters, member) || parameterOwner(placed, member) !== undefined) {
        if (!replace) throw new Error(`Confirm replacement of the source on ${label} before binding it.`);
        replacements.push({...target, literal: placed.parameters[member], variable: parameterOwner(placed, member)});
      }
      local.push(target);
    }
    setEntry(bindings, name, local);
  }
  for (const name of Object.keys(definition.parameters)) {
    if (owns(parameters, name)) continue;
    if (owns(previous, name) && previous[name].length) {
      throw new Error(`Detach the child targets of ${identifierLabel(name)} before removing it.`);
    }
    const used = subsystemParameterUse(document, id, name);
    if (used) throw new Error(`Parameter ${identifierLabel(name)} is still used by ${used}.`);
  }
  for (const target of Object.values(previous).flat()) {
    if (!targetsSeen.has(targetKey(target))) {
      const placed = definition.graph.instances[target.instance];
      detached.push({...target, value: document.definitions[placed.definition].parameters[target.member]});
    }
  }
  return { parameters, bindings, replacements, detached, changed:
    !equalJson(definition.parameters, parameters) ||
    !equalJson(Object.fromEntries(Object.entries(previous).filter(([, targets]) => targets.length)), bindings) || replacements.length > 0 };
}

export function commitSubsystemParameters(definition, plan) {
  for (const { instance, member } of plan.replacements) {
    const placed = definition.graph.instances[instance];
    delete placed.parameters[member];
    if (placed.parameter_refs) {
      delete placed.parameter_refs[member];
      if (!Object.keys(placed.parameter_refs).length) delete placed.parameter_refs;
    }
  }
  definition.parameters = plan.parameters;
  if (Object.keys(plan.bindings).length) definition.bindings.parameters = plan.bindings;
  else delete definition.bindings.parameters;
}
