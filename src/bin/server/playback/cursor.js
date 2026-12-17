// The confirmed frame, live observation and viewer clock advance independently.
const delay = 40;
const selectorLimit = 512;
const requestBytes = 128 * 1024;
const encoder = new TextEncoder();

export const frameKey = ({ instance, member }) => JSON.stringify([instance, member]);
const sameFrame = (a, b) => a?.generation === b?.generation && a?.index === b?.index && a?.time === b?.time;

export async function readPlayback(runId, credential, resource, signal, body) {
  const headers = { Accept: "application/json", Authorization: `Bearer ${credential}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`/v1/runs/${runId}/${resource}`, {
    method: body === undefined ? "GET" : "POST",
    headers, body: JSON.stringify(body), credentials: "omit", cache: "no-store", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || `HTTP ${response.status}`);
    error.status = response.status;
    error.generation = result.generation;
    throw error;
  }
  return result;
}

export function createPlayback({ read, change, generationChanged,
  now = () => performance.now(), schedule = setTimeout, cancel = clearTimeout,
}) {
  let view = {
    session: null, generation: null, snapshot: null, extent: null, frame: null,
    mode: "live", playing: false, speed: 1, following: false, pending: null, message: "",
  };
  let request = null;
  let tick = null;
  let end = null;
  let anchor = null;

  function publish(patch) {
    const previous = view;
    if (Object.keys(patch).every(key => view[key] === patch[key])) return;
    view = { ...view, ...patch };
    change(view, previous);
  }

  function stop() {
    cancel(tick);
    tick = null;
    end = anchor = null;
    request?.abort();
    request = null;
  }

  function observe(session, snapshot, expected = null) {
    const generation = snapshot?.generation ?? expected;
    if (session === view.session && generation !== null && view.generation !== null && generation < view.generation) return;
    const reset = session !== view.session || generation !== view.generation;
    if (reset) stop();
    const known = reset ? null : view.extent;
    publish({
      ...(reset ? { session, generation, mode: "live", playing: false, frame: null,
        pending: null, following: false, message: "" } : {}),
      snapshot,
      extent: snapshot && (!known || snapshot.sample_count - 1 > known.last_index)
        ? { first_index: 0, first_time: snapshot.trace_start_time ?? 0,
          last_index: snapshot.sample_count - 1, last_time: snapshot.time }
        : known,
    });
  }

  function rejectGeneration(error, session) {
    if (session !== view.session || error.status !== 409 || !Number.isSafeInteger(error.generation) ||
        error.generation <= view.generation) return false;
    generationChanged?.(session, error.generation);
    if (view.session === session && view.generation < error.generation) observe(session, null, error.generation);
    return true;
  }

  function withhold(session) {
    if (session !== view.session) return;
    stop();
    publish({ snapshot: null, extent: null, frame: null,
      mode: "live", playing: false, following: false, pending: null, message: "" });
  }

  function goLive() {
    if (view.following || !view.session) return;
    stop();
    publish({ mode: "live", frame: null, playing: false, pending: null, message: "Live view." });
  }

  function pause() {
    if (!view.playing || view.following) return;
    stop();
    publish({ playing: false, pending: null, message: "Playback paused." });
  }

  function inherit(cursor) {
    if (!cursor) {
      if (view.following) publish({ following: false, pending: null, message: "Local playback controls available." });
      return;
    }
    if (cursor.generation !== view.generation || !view.session) return;
    const incoming = cursor.mode === "playback" ? cursor.frame : null;
    const frame = incoming ? sameFrame(view.frame, incoming) ? view.frame : incoming : null;
    if (view.following && view.mode === cursor.mode && view.frame === frame) return;
    const message = !view.following || view.mode !== cursor.mode
      ? `Following the editor in ${cursor.mode === "live" ? "Live" : "Playback"}.` : view.message;
    stop();
    publish({ following: true, mode: cursor.mode, frame, playing: false, pending: null, message });
  }

  function setSpeed(speed) {
    if (view.following || ![0.1, 1, 10].includes(speed) || speed === view.speed) return;
    if (anchor) {
      const time = now();
      anchor = { time, model: targetAt(time) };
    }
    publish({ speed });
  }

  function targetAt(time) {
    return anchor.model + (time - anchor.time) * view.speed / 1000;
  }

  async function resolve(target, automatic, finishing = false) {
    const { session, generation, extent } = view;
    const controller = new AbortController();
    request = controller;
    publish({ pending: { ...target, automatic }, message: automatic ? view.message : "" });
    try {
      const result = await read(session, controller.signal, { generation, ...target });
      if (request !== controller || controller.signal.aborted) return false;
      if (result.generation !== generation ||
          ![result.first_index, result.index, result.last_index].every(Number.isSafeInteger) ||
          ![result.first_time, result.time, result.last_time].every(Number.isFinite) ||
          result.first_index !== 0 || result.index < result.first_index || result.index > result.last_index ||
          result.time < result.first_time || result.time > result.last_time ||
          ("index" in target && result.index !== target.index)) throw new Error("The server returned an inconsistent frame.");
      const frame = sameFrame(view.frame, result) ? view.frame
        : { generation, index: result.index, time: result.time };
      const newest = view.extent ?? extent;
      const updated = result.last_index >= newest.last_index
        ? { first_index: result.first_index, first_time: result.first_time,
          last_index: result.last_index, last_time: result.last_time }
        : newest;
      const nextExtent = Object.keys(updated).every(key => updated[key] === newest[key]) ? newest : updated;
      request = null;
      if (finishing) stop();
      publish({ frame, extent: nextExtent, pending: null, ...(finishing ? { playing: false } : {}),
        message: finishing ? "Playback reached the selected end." : automatic ? view.message
          : `Selected index ${frame.index} at ${frame.time} s.` });
      return true;
    } catch (error) {
      if (request !== controller || controller.signal.aborted) return false;
      stop();
      if (!rejectGeneration(error, session)) {
        publish({ pending: null, playing: false, message: `Frame unavailable. ${error.message}` });
      }
      return false;
    }
  }

  function seek(target, generation = view.generation) {
    if (view.following || !view.extent || generation !== view.generation) return;
    stop();
    publish({ mode: "playback", playing: false });
    return resolve(target, false);
  }

  async function advance(expected) {
    if (!view.playing || end !== expected) return;
    const target = targetAt(now());
    const finishing = target >= end.last_time;
    const accepted = await resolve(finishing ? { index: end.last_index } : { time: target }, true, finishing);
    if (accepted && view.playing && end === expected) tick = schedule(() => advance(expected), delay);
  }

  async function play() {
    if (view.following || !view.extent || view.pending) return;
    if (view.playing) return pause();
    stop();
    const knownEnd = end = view.extent;
    const start = view.mode === "live" ? null : view.frame;
    anchor = { time: now(), model: start?.time ?? knownEnd.first_time };
    publish({ mode: "playback", playing: true, message: "Playing recorded model time." });
    if (!start && !await resolve({ index: knownEnd.first_index }, true)) return;
    if (end !== knownEnd || !view.playing) return;
    await advance(knownEnd);
  }

  function step(key) {
    const { extent, frame, snapshot } = view;
    if (!extent || view.following) return;
    const index = (!view.pending?.automatic ? view.pending?.index : undefined)
      ?? frame?.index ?? (snapshot ? snapshot.sample_count - 1 : extent.last_index);
    const step = key === "ArrowLeft" || key === "ArrowDown" ? -1 : 1;
    const target = key === "Home" ? extent.first_index : key === "End" ? extent.last_index
      : Math.min(extent.last_index, Math.max(extent.first_index, index + step));
    return seek({ index: target });
  }

  return { get view() { return view; }, observe, withhold, rejectGeneration, inherit, goLive, pause, play, seek, setSpeed, step };
}

// A surface commits its entire projection at once. Only bad selections are isolated for retry.
async function project(read, position, selectors, signal) {
  const output = { signals: new Map(), states: new Map() };
  const unique = [];
  for (const namespace of ["signals", "states"]) {
    const names = new Map((selectors[namespace] ?? []).map(selector => [frameKey(selector), selector]));
    for (const [key, selector] of names) unique.push({ namespace, key, selector });
  }
  async function batch(group) {
    signal.throwIfAborted();
    const payload = { generation: position.generation, index: position.index, signals: [], states: [] };
    for (const { namespace, selector } of group) payload[namespace].push(selector);
    if (encoder.encode(JSON.stringify(payload)).length <= requestBytes) {
      try {
        const result = await read(payload, signal);
        if (!sameFrame(result, position)) throw new Error("The server returned a different frame.");
        for (const namespace of ["signals", "states"]) {
          for (const reading of result[namespace]) output[namespace].set(frameKey(reading), reading);
        }
        return;
      } catch (error) {
        if (error.status !== 400 && error.status !== 413) throw error;
      }
    }
    if (group.length === 1) {
      const [{ namespace, key }] = group;
      output[namespace].set(key, { value: null, unavailable: "unavailable" });
      return;
    }
    const midpoint = Math.floor(group.length / 2);
    await batch(group.slice(0, midpoint));
    await batch(group.slice(midpoint));
  }
  for (let offset = 0; offset < unique.length; offset += selectorLimit) {
    await batch(unique.slice(offset, offset + selectorLimit));
  }
  return { ...position, ...output };
}

export function createFrameProjection({ read, change, rejected }) {
  let wanted = null;
  let controller = null;

  function update(session, frame, key, selectors) {
    if (wanted?.session === session && wanted?.frame === frame && wanted?.key === key) return;
    controller?.abort();
    controller = null;
    wanted = { session, frame, key };
    change(null, Boolean(frame));
    if (!frame) return;
    const request = new AbortController();
    controller = request;
    project((body, signal) => read(session, body, signal), frame, selectors, request.signal)
      .then(row => {
        if (request === controller) change(row, false);
      })
      .catch(error => {
        if (request !== controller || request.signal.aborted) return;
        wanted = null; // A later snapshot or explicit retry may request this surface again.
        change(null, false, error);
        rejected?.(error, session);
      });
  }

  return { update };
}
