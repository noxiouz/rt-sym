import { observationKey } from "../editor/model.js";

export const equipmentHistoryLimit = 512;
const interval = 250;

const keyOf = selector => observationKey(selector.instance, selector.member);

function reading(sample, key) {
  const match = sample.signals?.find(signal => keyOf(signal) === key);
  return Number.isFinite(match?.value) ? match.value : null;
}

export function equipmentHistoryPage(page, { generation, index, limit, signals: [selector] }, running) {
  if (page.reset || page.generation !== generation) throw new Error("The accepted trace changed.");
  if (!Array.isArray(page.samples) || page.samples.length !== limit || page.next_index !== index + limit) {
    throw new Error("The server returned an incomplete history window.");
  }
  const key = keyOf(selector);
  const runningKey = running && keyOf(running);
  let previous = -Infinity;
  return page.samples.map((sample, offset) => {
    if (sample.index !== index + offset || !Number.isFinite(sample.time) || sample.time < previous) {
      throw new Error("The server returned inconsistent history positions.");
    }
    previous = sample.time;
    const row = { index: sample.index, time: sample.time, value: reading(sample, key) };
    if (runningKey) row.running = runningKey === key ? row.value : reading(sample, runningKey);
    return row;
  });
}

// The page has consecutive accepted positions. A missing value can hide a later stop.
export function lastMeasuredStop(rows, threshold) {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (!Number.isFinite(rows[i].running)) return null;
    const next = rows[i + 1];
    if (next && rows[i].running >= threshold && next.running < threshold) {
      return { status: "found", index: next.index, time: next.time };
    }
  }
  return { status: "none", first: rows[0].index, last: rows.at(-1).index };
}

const sameSeries = (left, right) => left?.session === right?.session && left?.generation === right?.generation
  && left?.key === right?.key;

export function createEquipmentHistory({ read, publish, rejected, now = () => performance.now(),
  schedule = setTimeout, cancel = clearTimeout }) {
  let wanted = null;
  let request = null;
  let timer = null;
  let lastStart = -Infinity;
  let attempted = null;
  let rows = null;
  let stop = null;
  let error = null;

  function show() {
    const pending = Boolean(wanted && attempted !== wanted.index);
    // A refreshing chart can keep its labelled endpoint. A seek requires the current window.
    publish(wanted?.selector ? rows : null, pending, error, pending && wanted.running ? { status: "pending" } : stop);
  }

  function next() {
    if (!wanted || request || timer !== null || attempted === wanted.index) return;
    const when = interval - (now() - lastStart);
    if (when > 0) {
      timer = schedule(() => {
        timer = null;
        next();
      }, Math.ceil(when));
      return;
    }
    const target = wanted;
    const index = Math.max(0, target.index - equipmentHistoryLimit + 1);
    const signals = target.selector ? [target.selector] : [];
    if (target.running && (!target.selector || keyOf(target.selector) !== keyOf(target.running))) signals.push(target.running);
    const body = { generation: target.generation, index, limit: target.index - index + 1, signals };
    const controller = new AbortController();
    request = controller;
    lastStart = now();
    const eligible = () => !controller.signal.aborted && sameSeries(target, wanted);
    Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return read(target.session, body, controller.signal);
    }).then(page => {
      if (!eligible()) return;
      if (page.reset || page.generation !== target.generation) {
        rows = null;
        rejected?.({ status: 409, generation: page.generation }, target.session);
        if (!eligible()) return;
      }
      rows = equipmentHistoryPage(page, body, target.running);
      stop = target.running ? lastMeasuredStop(rows, target.threshold) : null;
      error = null;
      attempted = target.index;
    }).catch(failure => {
      if (!eligible()) return;
      stop = null;
      error = failure;
      attempted = target.index;
    }).finally(() => {
      request = null;
      show();
      next();
    });
  }

  function update(target) {
    if (!sameSeries(wanted, target) || target && wanted && target.index < wanted.index) {
      request?.abort();
      if (timer !== null) cancel(timer);
      timer = null;
      attempted = rows = stop = error = null;
    }
    wanted = target;
    show();
    next();
  }

  return { update };
}
