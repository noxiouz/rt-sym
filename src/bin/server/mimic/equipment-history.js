import { observationKey } from "../editor/model.js";

export const equipmentHistoryLimit = 512;
const interval = 250;

export function equipmentHistoryPage(page, { generation, index, limit, signals: [selector] }) {
  if (page.reset || page.generation !== generation) throw new Error("The accepted trace changed.");
  if (!Array.isArray(page.samples) || page.samples.length !== limit || page.next_index !== index + limit) {
    throw new Error("The server returned an incomplete history window.");
  }
  const key = observationKey(selector.instance, selector.member);
  let previous = -Infinity;
  return page.samples.map((sample, offset) => {
    if (sample.index !== index + offset || !Number.isFinite(sample.time) || sample.time < previous) {
      throw new Error("The server returned inconsistent history positions.");
    }
    previous = sample.time;
    const reading = sample.signals?.find(value => observationKey(value.instance, value.member) === key);
    return { index: sample.index, time: sample.time, value: Number.isFinite(reading?.value) ? reading.value : null };
  });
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
  let error = null;

  function show() {
    publish(rows, Boolean(wanted && attempted !== wanted.index), error);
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
    const body = { generation: target.generation, index, limit: target.index - index + 1, signals: [target.selector] };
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
      rows = equipmentHistoryPage(page, body);
      error = null;
      attempted = target.index;
    }).catch(failure => {
      if (!eligible()) return;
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
      attempted = rows = error = null;
    }
    wanted = target;
    show();
    next();
  }

  return { update };
}
