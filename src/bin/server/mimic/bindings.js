import { identifierLabel, portShapes } from "../editor/model.js";
import { findOutputs, findStates, occurrenceLabel, resolveTarget } from "../editor/navigation.js";
import { groupedSourcePath, outputSource, sourceLabel } from "../panel/model.js";
import { validateMimic } from "./model.js";
import { mimicCapabilities, resolveMimicControl } from "./controls.js";

export function mimicSourceLabel(source) {
  return source.kind === "state"
    ? `${occurrenceLabel(source.path)} / ${identifierLabel(source.member)} · State`
    : `${sourceLabel(source)} · Output`;
}

export function mimicSource(document, source, shapes) {
  if (!source) return null;
  if (source.kind === "output") return outputSource(document, source, shapes);
  const placed = resolveTarget(document, source);
  if (!placed || placed.definition.kind === "subsystem" || !Object.hasOwn(placed.definition.initial_state, source.member)) {
    return null;
  }
  return { instance: source.path, member: source.member };
}

export function findMimicSources(document, query, namespace) {
  if (namespace === "state") {
    return findStates(document, query).found.map(({ source }) => ({ source, label: mimicSourceLabel(source) }));
  }
  const lanePattern = /(?:^|\s)lane\s+([0-9]+)$/iu;
  const lane = query.match(lanePattern);
  const search = lane ? query.slice(0, lane.index).trim() : query;
  const shapes = portShapes(document.definitions);
  const found = [];
  for (const { source } of findOutputs(document, search, undefined, true).found) {
    const placed = resolveTarget(document, { ...source, side: "outputs" });
    if (!placed) continue;
    const width = shapes(placed.instance.definition, "outputs", source.port);
    const output = { kind: "output", ...source };
    if (width === "scalar" && !lane) found.push({ source: output, label: mimicSourceLabel(output) });
    if (typeof width !== "number") continue;
    const first = lane ? Number(lane[1]) : 1;
    if (!Number.isSafeInteger(first) || first < 1 || first > width) continue;
    for (let index = first; index <= (lane ? first : width) && found.length < 120; index += 1) {
      const member = { ...output, lane: index };
      found.push({ source: member, label: mimicSourceLabel(member) });
    }
    if (found.length >= 120) break;
  }
  return found;
}

function rewrite(scene, transform, transformControl = item => item.control) {
  if (!scene) return scene;
  const changed = [];
  const items = scene.items.map(item => {
    function rewriteSource(owner) {
      if (!owner.source) return owner;
      const source = transform(owner.source);
      if (source === owner.source) return owner;
      const next = { ...owner, source };
      if (!source) delete next.source;
      return next;
    }
    const equipment = rewriteSource(item);
    const bindings = item.bindings?.map(rewriteSource);
    const details = item.details?.map(rewriteSource);
    let next = equipment;
    if (bindings?.some((binding, index) => binding !== item.bindings[index])) next = { ...next, bindings };
    if (details?.some((row, index) => row !== item.details[index])) next = { ...next, details };
    for (const key of ["rotation", "travel"]) {
      if (!item[key]) continue;
      const motion = rewriteSource(item[key]);
      if (motion !== item[key]) next = { ...next, [key]: motion };
    }
    if (item.diagnostics) {
      const { diagnostics } = item;
      const command = diagnostics.command ? transform(diagnostics.command) : undefined;
      const checks = diagnostics.checks.map(check => {
        let row = rewriteSource(check);
        for (const key of ["when", "context"]) {
          if (!check[key]) continue;
          const source = rewriteSource(check[key]);
          if (source !== check[key]) row = { ...row, [key]: source };
        }
        return row;
      });
      if (command !== diagnostics.command || checks.some((check, index) => check !== diagnostics.checks[index])) {
        next = { ...next, diagnostics: { checks, ...(command ? { command } : {}) } };
      }
    }
    if (item.control) {
      const control = transformControl(item);
      if (control !== item.control) next = { ...next, control };
    }
    if (next !== item) changed.push(item.name);
    return next;
  });
  if (!changed.length) return scene;
  try {
    return validateMimic({ ...scene, items });
  } catch (error) {
    const names = changed.slice(0, 3).map(identifierLabel).join(", ");
    throw new Error(`Mimic binding ${names}${changed.length > 3 ? ", …" : ""}. ${error.message}`);
  }
}

export function groupedMimic(document, graph, selection, wrapper) {
  const capabilities = document.mimic?.items.some(item => item.control) ? mimicCapabilities(document) : null;
  return rewrite(document.mimic, source => {
    const path = groupedSourcePath(document, graph, selection, wrapper, source.path);
    return path === source.path ? source : { ...source, path };
  }, item => {
    const control = item.control;
    if (control.target.kind !== "parameter" || !resolveMimicControl(item, capabilities)) return control;
    const path = groupedSourcePath(document, graph, selection, wrapper, control.target.path);
    return path === control.target.path ? control : { ...control, target: { ...control.target, path } };
  });
}

export function renamedMimic(document, definition, renames) {
  return rewrite(document.mimic, source => {
    if (source.kind !== "output") return source;
    const placed = resolveTarget(document, { ...source, side: "outputs" });
    if (placed?.instance.definition !== definition) return source;
    const port = renames.get(source.port);
    return port === undefined ? null : port === source.port ? source : { ...source, port };
  });
}

export function pruneMimicSources(document) {
  if (!document.mimic?.items.some(item => item.source || item.bindings?.some(rule => rule.source)
      || item.details?.some(row => row.source) || item.rotation?.source || item.travel?.source || item.diagnostics)) return;
  const shapes = portShapes(document.definitions);
  document.mimic = rewrite(document.mimic, source => mimicSource(document, source, shapes) ? source : null);
}
