import { disabledMembership, indexObservation, observationKey, portShapes } from "../editor/model.js";
import { createFrameProjection } from "../playback/cursor.js";
import { mimicSource } from "./bindings.js";
import { createEquipmentHistory } from "./equipment-history.js";
import { equipmentReadings } from "./model.js";
import { diagnosticSources, evaluatePumpDiagnostics, findRecordedTransition, planPumpDiagnostics } from "./pump-diagnostics.js";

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
  return placement && (entry.requireActive || entry.state || !placement.direct);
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

export function createMimicReadback({ read, publish, rejected, readHistory, readJournal, seek,
  publishCard = () => {}, publishHistory = () => {}, publishTransition = () => {} }) {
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
  let diagnostics;
  let measuredStop;
  let evidence;
  let lookup;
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
  const history = readHistory && createEquipmentHistory({
    read: readHistory, rejected,
    publish(rows, pending, error, stop) {
      measuredStop = stop;
      publishHistory(rows, pending, error);
      if (!updating && cardPosition && diagnostics) showCard();
    },
  });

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
      setEvidence(null);
      publish(new Map(), "", new Map(), null);
      publishCard(new Map(), "");
      return;
    }
    const { snapshot, historical, frame, basis } = context;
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
    if (selected === card && card) showCard();
  }

  function showCard() {
    const { snapshot, historical, frame, stale, basis } = context;
    const readings = new Map(cardPlan.map(entry => [
      entry.id, valueFor(entry, artKeys.has(entry.namespace + entry.key) ? artwork : details),
    ]));
    const index = historical ? frame?.index : snapshot?.sample_count - 1;
    const confirmed = Boolean(snapshot && (historical ? frame && !artwork.pending && !details.pending : !stale));
    const result = diagnostics && evaluatePumpDiagnostics(diagnostics, readings, snapshot?.disabled_paths ?? [], confirmed);
    if (result) result.stop = confirmed ? measuredStop : null;
    setEvidence(result && confirmed && Number.isSafeInteger(index) && index >= 0
      ? { session: context.session, generation: snapshot.generation, index, historical, item: cardPosition,
        checks: result.checks, stop: result.stop }
      : null);
    publishCard(readings, basis, result);
  }

  function setEvidence(next) {
    evidence = next;
    if (!lookup) return;
    const { position, row, controller } = lookup;
    const check = next?.checks[row.index];
    if (next && next.session === position.session && next.generation === position.generation
        && next.index === position.index && next.historical === position.historical && next.item === position.item
        && check?.state === "Block" && check.actual === row.actual && check.control === row.control) return;
    lookup = null;
    controller.abort();
    publishTransition("");
  }

  async function seekTransition(index) {
    const position = evidence;
    const row = position?.checks[index];
    if (!readJournal || row?.state !== "Block" || !row.control || row.actual === null) return;
    lookup?.controller.abort();
    const controller = new AbortController();
    const request = { position, row, controller };
    lookup = request;
    publishTransition("Looking for a recorded transition…", index);
    let record = null;
    try {
      record = await findRecordedTransition((query, signal) => readJournal(position.session, query, signal),
        position, row.control, row.actual, controller.signal);
    } catch {
      // An unavailable journal leaves the current check intact.
    }
    if (lookup !== request || controller.signal.aborted) return;
    if (!record) {
      publishTransition("Recorded transition unavailable.");
      return;
    }
    lookup = null;
    publishTransition("");
    seek(position.session, position.generation, record.index);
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
    const basis = historical
      ? frame ? `Playback · Index ${frame.index} · ${frame.time} s` : "Playback · Waiting for an accepted frame"
      : snapshot ? `Live · ${snapshot.time} s${next.stale ? " · Stale" : ""}` : "Live · Waiting for confirmation";
    context = { ...next, historical, frame, waitingFrame, basis };
    const item = visible && session && card && scene?.items.find(item => item.id === card.item);
    if (item !== cardPosition) {
      cardPosition = item;
      diagnostics = item && planPumpDiagnostics(document, item);
      cardPlan = item && shapes
        ? [...equipmentReadings(item), ...diagnosticSources(item)]
          .map(row => ({ ...row, ...sourceEntry(document, row.source, shapes) })) : [];
    }
    const disabled = snapshot?.disabled_paths ?? [];
    const art = selectorsFor(frame ? plan : [], disabled);
    artKeys = art.keys;
    const extra = selectorsFor(frame ? cardPlan : [], disabled, artKeys);
    updating = true;
    projection.update(visible ? session : null, art.keys.size ? frame : null, planVersion, art.selectors);
    cardProjection.update(visible ? session : null, extra.keys.size ? frame : null,
      cardPosition, extra.selectors);

    const series = cardPlan.find(entry => entry.id === card?.reading);
    const trend = series?.selector && !series.state && !inactive(series, disabled) ? series : null;
    const primary = diagnostics && cardPlan.find(entry => entry.id === "primary");
    const running = primary?.selector && !primary.state && !disabledMembership(disabled, primary.selector.instance)
      ? primary : null;
    const index = historical ? frame?.index : snapshot?.sample_count - 1;
    const generation = snapshot?.generation;
    history?.update(item && (trend || running)
      && Number.isSafeInteger(index) && index >= 0 && Number.isSafeInteger(generation)
      ? { session, generation, index, selector: trend?.selector, running: running?.selector, threshold: diagnostics?.runningThreshold,
        key: JSON.stringify([item.id, series?.id, trend?.key, running?.key, diagnostics?.runningThreshold, historical]) } : null);
    updating = false;
    show();
  }

  return {
    update,
    seekTransition,
    seekStop() {
      if (evidence?.stop?.status === "found") seek(evidence.session, evidence.generation, evidence.stop.index);
    },
    select(next, retry = false) {
      if (next?.item !== card?.item) setEvidence(null);
      card = next;
      if (retry) history?.update(null);
      update(context);
    },
  };
}
