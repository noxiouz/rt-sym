import { disabledMembership, indexObservation, observationKey, portShapes } from "../editor/model.js";
import { createFrameProjection } from "../playback/cursor.js";
import { mimicSource } from "./bindings.js";

function planItems(document, scene) {
  if (!scene?.items.some(item => item.source || item.bindings?.length)) return [];
  const shapes = portShapes(document.definitions);
  const entries = [];
  function add(id, property, source) {
    const selector = mimicSource(document, source, shapes);
    const state = source?.kind === "state";
    entries.push({ id, property, bound: Boolean(source), selector, state, namespace: state ? "states" : "signals",
      key: selector ? observationKey(selector.instance, selector.member) : null });
  }
  for (const item of scene.items) {
    if (item.source) add(item.id, null, item.source);
    for (const rule of item.bindings ?? []) add(item.id, rule.property, rule.source);
  }
  return entries;
}

function inactive(entry, disabled) {
  if (!entry.selector) return false;
  const placement = disabledMembership(disabled, entry.selector.instance);
  return placement && (entry.state || !placement.direct);
}

export function createMimicReadback({ read, publish, rejected }) {
  let context = {};
  let planned;
  let model;
  let revision;
  let planVersion = 0;
  let plan = [];
  let recorded;
  let waiting = false;
  let failure = false;
  let observedSnapshot;
  let observations;
  const projection = createFrameProjection({
    read,
    change(row, pending, error) {
      recorded = row;
      waiting = pending;
      failure = Boolean(error);
      show();
    },
    rejected,
  });

  function show() {
    if (!context.visible || !context.session || !plan.length) {
      publish(new Map(), "", new Map(), null);
      return;
    }
    const { snapshot, historical, frame, stale, waitingFrame } = context;
    const disabled = snapshot?.disabled_paths ?? [];
    const basis = historical
      ? frame ? `Playback · Index ${frame.index} · ${frame.time} s` : "Playback · Waiting for an accepted frame"
      : snapshot ? `Live · ${snapshot.time} s${stale ? " · Stale" : ""}` : "Live · Waiting for confirmation";
    if (snapshot !== observedSnapshot) {
      observedSnapshot = snapshot;
      observations = snapshot ? context.observations ?? indexObservation(snapshot) : null;
    }
    const values = new Map();
    const rules = new Map();
    for (const entry of plan) {
      let item;
      if (!entry.bound) item = { status: "unbound" };
      else if (!entry.selector) item = { status: "unavailable" };
      else if (inactive(entry, disabled)) item = { status: "inactive" };
      else if (historical) {
        const raw = recorded?.[entry.namespace].get(entry.key);
        item = !frame || waiting || waitingFrame ? { status: "loading" }
          : failure || !raw ? { status: "unavailable" }
            : raw.unavailable ? { status: raw.unavailable } : { status: "current", value: raw.value };
      } else if (stale) item = { status: "stale" };
      else if (!observations) item = { status: "loading" };
      else {
        const value = observations[entry.state ? "state" : "output"].get(entry.key);
        item = value === undefined ? { status: "unavailable" } : { status: "current", value };
      }
      if (entry.property === null) values.set(entry.id, item);
      else {
        if (!rules.has(entry.id)) rules.set(entry.id, new Map());
        rules.get(entry.id).set(entry.property, item);
      }
    }
    publish(values, basis, rules, historical ? frame?.time ?? null : snapshot?.time ?? null);
  }

  return {
    update(next) {
      const { scene, document, visible, session, view, snapshot } = next;
      if (scene !== planned || document !== model || revision !== next.revision) {
        planned = scene;
        model = document;
        revision = next.revision;
        planVersion += 1;
        plan = scene && document ? planItems(document, scene) : [];
      }
      const historical = view?.mode === "playback";
      const waitingFrame = Boolean(view?.pending && !view.pending.automatic);
      const frame = visible && session && historical && !waitingFrame && view.session === session ? view.frame : null;
      context = { ...next, historical, frame, waitingFrame };
      const selectors = { signals: [], states: [] };
      const keys = { signals: new Set(), states: new Set() };
      if (frame) {
        for (const item of plan) {
          const seen = keys[item.namespace];
          if (item.selector && !inactive(item, snapshot?.disabled_paths ?? []) && !seen.has(item.key)) {
            seen.add(item.key);
            selectors[item.namespace].push(item.selector);
          }
        }
      }
      const projected = selectors.signals.length || selectors.states.length ? frame : null;
      projection.update(visible ? session : null, projected, projected ? planVersion : null, selectors);
      show();
    },
  };
}
