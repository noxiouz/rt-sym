import { endpointKey } from "./model.js";
import { resolveTarget } from "./navigation.js";

const own = (object, key) => object != null && Object.hasOwn(object, key);
const terminal = (path, side, port) => ({ path, side, port });
const contains = (prefix, path) => prefix.length <= path.length && prefix.every((id, i) => id === path[i]);

export const signalKey = ({ path, side, port }) => JSON.stringify([path, side, port]);

function context(document, target) {
  const node = resolveTarget(document, target);
  if (!node) return null;
  const enclosing = resolveTarget(document, { kind: "graph", path: node.scope });
  return enclosing ? { ...node, enclosing } : null;
}

function child(path, side, endpoint) {
  return terminal([...path, endpoint?.instance], side, endpoint?.port);
}

function append(index, key, entry) {
  if (!index.has(key)) index.set(key, []);
  index.get(key).push(entry);
}

// Empty yields count examined edges, including edges that do not match.
function* wireIndex(graph, cache) {
  if (cache.has(graph)) return cache.get(graph);
  const incoming = new Map();
  const outgoing = new Map();
  for (const connection of graph.connections) {
    yield;
    append(incoming, endpointKey(connection.destination), connection.source);
    append(outgoing, endpointKey(connection.source), connection.destination);
  }
  const index = { incoming, outgoing };
  cache.set(graph, index);
  return index;
}

function* bindingIndex(definition, cache) {
  if (!definition) return null;
  if (cache.has(definition)) return cache.get(definition);
  const inputs = new Map();
  const outputs = new Map();
  const inputBindings = definition.bindings?.inputs ?? {};
  const outputBindings = definition.bindings?.outputs ?? {};
  for (const port in inputBindings) {
    if (!own(inputBindings, port)) continue;
    yield;
    const targets = inputBindings[port];
    if (!Array.isArray(targets)) continue;
    for (const target of targets) {
      yield;
      if (target) append(inputs, endpointKey(target), port);
    }
  }
  for (const port in outputBindings) {
    if (!own(outputBindings, port)) continue;
    yield;
    const target = outputBindings[port];
    if (target) append(outputs, endpointKey(target), port);
  }
  const index = { inputs, outputs };
  cache.set(definition, index);
  return index;
}

function* inputDrivers(node, target, cache) {
  const key = endpointKey({ instance: node.id, port: target.port });
  const wires = yield* wireIndex(node.graph, cache.wires);
  const boundary = yield* bindingIndex(node.enclosing.definition, cache.bindings);
  return { wired: wires.incoming.get(key) ?? [], bound: boundary?.inputs.get(key) ?? [] };
}

function* originatingOutput(document, start, cache) {
  let target = start;
  const visited = new Set();
  const upstream = [];
  while (target) {
    yield;
    const key = signalKey(target);
    const node = context(document, target);
    if (!node || visited.has(key)) return { incomplete: true };
    visited.add(key);
    upstream.push(target);
    const { definition, scope, enclosing } = node;
    if (target.side === "outputs") {
      if (definition.kind !== "subsystem") return { source: target, upstream };
      const bindings = definition.bindings?.outputs;
      if (enclosing.ancestors.has(definition) || !own(bindings, target.port)) return { incomplete: true };
      target = child(target.path, "outputs", bindings[target.port]);
      continue;
    }
    const { wired, bound } = yield* inputDrivers(node, target, cache);
    if (wired.length + bound.length > 1) return { incomplete: true };
    target = wired.length ? child(scope, "outputs", wired[0])
      : bound.length ? terminal(scope, "inputs", bound[0]) : null;
  }
  return {};
}

// To project one diagram, follow all output aliases upward and only descend
// bindings whose exact occurrence leads to that diagram.
function* receivers(document, source, cache, visibleScope = null) {
  const visited = new Set();
  const queue = [source];
  for (let i = 0; i < queue.length; i += 1) {
    yield;
    const target = queue[i];
    const key = signalKey(target);
    if (visited.has(key)) continue;
    visited.add(key);
    const scope = target.path.slice(0, -1);
    const onCanvas = !visibleScope || (visibleScope.length === scope.length && contains(scope, visibleScope));
    if (visibleScope && target.side === "inputs" && !onCanvas && !contains(target.path, visibleScope)) continue;
    const node = context(document, target);
    if (!node) {
      yield { incomplete: true };
      continue;
    }
    const { definition, graph, id, enclosing } = node;
    const boundary = definition.kind === "subsystem";
    if (target.side === "inputs") {
      const { wired, bound } = yield* inputDrivers(node, target, cache);
      const ambiguous = wired.length + bound.length > 1;
      if (onCanvas) yield { target, role: boundary ? "boundary" : "receiver", ...(ambiguous ? { incomplete: true } : {}) };
      else if (ambiguous) yield { incomplete: true };
      if (!boundary || ambiguous || (visibleScope && onCanvas)) continue;
      if (enclosing.ancestors.has(definition)) {
        yield { incomplete: true };
        continue;
      }
      const bindings = definition.bindings?.inputs;
      if (!own(bindings, target.port)) continue;
      const inputs = bindings[target.port];
      if (!Array.isArray(inputs)) {
        yield { incomplete: true };
        continue;
      }
      for (const endpoint of inputs) {
        yield;
        queue.push(child(target.path, "inputs", endpoint));
      }
      continue;
    }
    if (onCanvas && i !== 0) yield { target, role: "boundary" };
    const localKey = endpointKey({ instance: id, port: target.port });
    if (!visibleScope || contains(scope, visibleScope)) {
      const wires = yield* wireIndex(graph, cache.wires);
      for (const destination of wires.outgoing.get(localKey) ?? []) {
        yield;
        queue.push(child(scope, "inputs", destination));
      }
    }
    const bindings = yield* bindingIndex(enclosing.definition, cache.bindings);
    for (const alias of bindings?.outputs.get(localKey) ?? []) {
      yield;
      queue.push(terminal(scope, "outputs", alias));
    }
  }
}

export function* signalTrace(document, start) {
  const cache = { wires: new WeakMap(), bindings: new WeakMap() };
  const origin = yield* originatingOutput(document, start, cache);
  yield origin;
  if (origin.source) yield* receivers(document, origin.source, cache);
}

export function localSignalTrace(document, source, scope) {
  return receivers(document, source, { wires: new WeakMap(), bindings: new WeakMap() }, scope);
}

export function advanceSignal(iterator, workLimit, resultLimit) {
  const events = [];
  let work = 0;
  while (work < workLimit && events.length < resultLimit) {
    const { value, done } = iterator.next();
    if (done) return { events, done: true, work };
    if (value) events.push(value);
    work += 1;
  }
  return { events, done: false, work };
}
