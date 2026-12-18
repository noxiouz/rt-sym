import { disabledMembership, indexObservation, observationKey, portShapes } from "../editor/model.js";
import { createFrameProjection } from "../playback/cursor.js";
import { mimicSource } from "./bindings.js";
import { createEquipmentHistory } from "./equipment-history.js";
import { equipmentReadings } from "./model.js";

function sourceEntry(document, source, shapes) {
  const selector = mimicSource(document, source, shapes);
  const state = source?.kind === "state";
  return { bound: Boolean(source), selector, state, namespace: state ? "states" : "signals",
    key: selector ? observationKey(selector.instance, selector.member) : null };
}

function planItems(document, scene, shapes) {
  const entries = [];
  for (const item of scene.items) {
    if (item.source) entries.push({ id: item.id, property: null, ...sourceEntry(document, item.source, shapes) });
    for (const rule of item.bindings ?? []) {
      entries.push({ id: item.id, property: rule.property, ...sourceEntry(document, rule.source, shapes) });
    }
    const motion = item.travel ?? (item.rotation?.mode === "shaft_turns" ? item.rotation : null);
    if (motion) entries.push({ id: item.id, motion: true, ...sourceEntry(document, motion.source, shapes) });
  }
  return entries;
}

function inactive(entry, disabled) {
  if (!entry.selector) return false;
  const placement = disabledMembership(disabled, entry.selector.instance);
  return placement && (entry.state || !placement.direct);
}

function selectorsFor(entries, disabled, skip = new Set()) {
  const selectors = { signals: [], states: [] };
  const keys = new Set();
  for (const entry of entries) {
    const qualified = entry.namespace + entry.key;
    if (!entry.selector || inactive(entry, disabled) || keys.has(qualified) || skip.has(qualified)) continue;
    keys.add(qualified);
    selectors[entry.namespace].push(entry.selector);
  }
  return { selectors, keys };
}

export function createMimicReadback({ read, publish, rejected, readHistory, publishCard = () => {}, publishHistory = () => {} }) {
  let context = {};
  let planned;
  let model;
  let shapes;
  let revision;
  let planVersion = 0;
  let plan = [];
  let artKeys = new Set();
  let card;
  let cardPosition;
  let cardPlan = [];
  let observedSnapshot;
  let observations;
  let updating = false;
  const artwork = { row: null };
  const details = { row: null };

  function projected(state) {
    return createFrameProjection({
      read,
      change(row, pending, failure) {
        Object.assign(state, { row, pending, failure });
        if (!updating) show();
      },
      rejected,
    });
  }
  const projection = projected(artwork);
  const cardProjection = projected(details);
  const history = readHistory && createEquipmentHistory({ read: readHistory, publish: publishHistory, rejected });

  function valueFor(entry, result) {
    const { snapshot, historical, frame, stale, waitingFrame } = context;
    if (!entry.bound) return { status: "unbound" };
    if (!entry.selector) return { status: "unavailable" };
    if (inactive(entry, snapshot?.disabled_paths ?? [])) return { status: "inactive" };
    if (historical) {
      const raw = result.row?.[entry.namespace].get(entry.key);
      if (!frame || waitingFrame || result.pending) return { status: "loading" };
      if (result.failure || !raw) return { status: "unavailable" };
      return raw.unavailable ? { status: raw.unavailable } : { status: "current", value: raw.value };
    }
    if (stale) return { status: "stale" };
    if (!observations) return { status: "loading" };
    const value = observations[entry.state ? "state" : "output"].get(entry.key);
    return value === undefined ? { status: "unavailable" } : { status: "current", value };
  }

  function show() {
    if (!context.visible || !context.session || !plan.length && !cardPlan.length) {
      publish(new Map(), "", new Map(), null);
      publishCard(new Map(), "");
      return;
    }
    const { snapshot, historical, frame, stale } = context;
    const basis = historical
      ? frame ? `Playback · Index ${frame.index} · ${frame.time} s` : "Playback · Waiting for an accepted frame"
      : snapshot ? `Live · ${snapshot.time} s${stale ? " · Stale" : ""}` : "Live · Waiting for confirmation";
    if (snapshot !== observedSnapshot) {
      observedSnapshot = snapshot;
      observations = snapshot ? context.observations ?? indexObservation(snapshot) : null;
    }
    const values = new Map();
    const rules = new Map();
    const motion = new Map();
    for (const entry of plan) {
      const value = valueFor(entry, artwork);
      if (entry.motion) motion.set(entry.id, value);
      else if (entry.property === null) values.set(entry.id, value);
      else {
        if (!rules.has(entry.id)) rules.set(entry.id, new Map());
        rules.get(entry.id).set(entry.property, value);
      }
    }
    const selected = card;
    publish(values, basis, rules, historical ? frame?.time ?? null : snapshot?.time ?? null, motion);
    if (selected !== card || !card) return;
    publishCard(new Map(cardPlan.map(entry => [
      entry.id, valueFor(entry, artKeys.has(entry.namespace + entry.key) ? artwork : details),
    ])), basis);
  }

  function update(next) {
    const { scene, document, visible, session, view, snapshot } = next;
    if (scene !== planned || document !== model || revision !== next.revision) {
      planned = scene;
      model = document;
      revision = next.revision;
      planVersion += 1;
      shapes = scene && document ? portShapes(document.definitions) : null;
      plan = shapes ? planItems(document, scene, shapes) : [];
      cardPosition = null;
    }
    const historical = view?.mode === "playback";
    const waitingFrame = Boolean(view?.pending && !view.pending.automatic);
    const frame = visible && session && historical && !waitingFrame && snapshot && view.session === session
      && view.frame?.generation === snapshot.generation ? view.frame : null;
    context = { ...next, historical, frame, waitingFrame };
    const item = visible && session && card && scene?.items.find(item => item.id === card.item);
    if (item !== cardPosition) {
      cardPosition = item;
      cardPlan = item && shapes
        ? equipmentReadings(item).map(row => ({ ...row, ...sourceEntry(document, row.source, shapes) })) : [];
    }
    const disabled = snapshot?.disabled_paths ?? [];
    const art = selectorsFor(frame ? plan : [], disabled);
    artKeys = art.keys;
    const extra = selectorsFor(frame ? cardPlan : [], disabled, artKeys);
    updating = true;
    projection.update(visible ? session : null, art.keys.size ? frame : null, planVersion, art.selectors);
    cardProjection.update(visible ? session : null, extra.keys.size ? frame : null,
      cardPosition, extra.selectors);
    updating = false;

    const series = cardPlan.find(entry => entry.id === card?.reading);
    const index = historical ? frame?.index : snapshot?.sample_count - 1;
    const generation = snapshot?.generation;
    history?.update(item && series?.selector && !series.state && !inactive(series, disabled)
      && Number.isSafeInteger(index) && index >= 0 && Number.isSafeInteger(generation)
      ? { session, generation, index, selector: series.selector,
        key: JSON.stringify([item.id, series.id, series.key, historical]) } : null);
    show();
  }

  return {
    update,
    select(next, retry = false) {
      card = next;
      if (retry) history?.update(null);
      update(context);
    },
  };
}
