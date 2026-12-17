import { identifierLabel } from "/editor/model.js";
import { occurrenceLabel } from "/editor/navigation.js";

const titles = {
  schedule_applied: "Schedule",
  control_transition: "Control",
  alarm_raised: "Raised",
  alarm_cleared: "Cleared",
  batch_failed: "Failure",
};
const operations = {
  hysteresis_relay: "Hysteresis relay",
  sr_latch: "SR latch",
  on_delay_timer: "On-delay timer",
};
const phases = {
  startup: "Startup",
  accepted: "Accepted",
  live: "Live · no new sample",
  failure: "Failure · last accepted boundary",
};

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function targetLabel({ instance, member }) {
  return occurrenceLabel(instance) + (member === undefined ? "" : ` / ${identifierLabel(member)}`);
}

function mode({ mode, deadline }) {
  if (mode === "armed") return `Armed (local deadline ${deadline} s)`;
  return mode === "on" ? "On" : "Off";
}

function details(record) {
  if (record.omitted_details) {
    const hidden = record.omitted_targets ? ` · ${record.omitted_targets} targets omitted` : "";
    const failed = record.batch_id === undefined ? "" : `Batch ${record.batch_id}. `;
    const attempted = record.attempted_time === undefined ? "" : `Attempted ${record.attempted_time} s. `;
    return `${failed}${attempted}Record exceeds the size limit. Details omitted${hidden}.`;
  }
  if (record.kind === "control_transition") {
    return `${operations[record.operation] ?? record.operation} · ${mode(record.previous)} → ${mode(record.current)}`;
  }
  if (record.kind === "alarm_raised" || record.kind === "alarm_cleared") {
    return identifierLabel(record.alarm);
  }
  if (record.kind === "batch_failed") {
    const attempted = record.attempted_time === undefined ? "" : ` · Attempted ${record.attempted_time} s`;
    return `Batch ${record.batch_id}${attempted} · ${record.error}`;
  }
  return undefined;
}

function recordNode(record, jump, seek) {
  const row = element("li", undefined, "journal-record");
  row.dataset.sequence = record.sequence;
  row.dataset.kind = record.kind;
  row.dataset.index = record.index;
  row.tabIndex = -1;
  const header = element("div", undefined, "journal-record-header");
  header.append(element("span", titles[record.kind] ?? record.label, "journal-kind"),
    element("strong", `${record.time} s`), element("span", `Index ${record.index} · ${phases[record.basis] ?? record.basis}`));
  if (seek) {
    const action = element("button", "Seek to event", "journal-seek");
    action.type = "button";
    action.addEventListener("click", () => seek(record.index));
    header.append(action);
  }
  row.append(header);
  const description = details(record);
  if (description) row.append(element("p", description, "journal-detail"));
  if (record.group) {
    const settings = element("ul", undefined, "journal-settings");
    for (const { target, previous, value, label } of record.group.writes) {
      const owner = target.kind === "project_variable" ? `Project variable ${identifierLabel(target.name)}`
        : targetLabel({ instance: target.path, member: target.member });
      settings.append(element("li", `${owner} · ${previous} → ${value}${label ? ` · ${label}` : ""}`));
    }
    row.append(settings);
  }
  if (record.targets.length) {
    const list = element("ul", undefined, "journal-targets");
    for (const target of record.targets) {
      const name = targetLabel(target);
      const item = element("li");
      if (jump && target.instance.length) {
        const action = element("button", `Jump to ${name}`);
        action.type = "button";
        action.addEventListener("click", () => jump(target, record.sequence));
        item.append(action);
      } else item.textContent = name;
      list.append(item);
    }
    row.append(list);
  }
  return row;
}

export function createJournalView(section, jump, seek) {
  const records = section.querySelector(".journal-records");
  const statuses = section.querySelector(".journal-alarms");
  const alarmList = statuses.querySelector("ul");
  const alarmTitle = statuses.querySelector("h3");
  const alarmMessage = element("p", "", "journal-alarm-message");
  statuses.insertBefore(alarmMessage, alarmList);
  const updateText = section.querySelector(".journal-status");
  const gapText = section.querySelector(".journal-gap");
  const nodes = new Map();
  let context = null;
  let request = null;
  let timer = null;
  let cursor = 0;
  let alarmKey = null;
  let alarmRequest = null;
  let alarmFrame = null;

  function clearAlarms() {
    alarmRequest?.abort();
    alarmRequest = alarmFrame = null;
    alarmKey = null;
    alarmList.replaceChildren();
    alarmMessage.textContent = "";
    statuses.hidden = true;
  }

  function status(text) {
    if (updateText.textContent !== text) updateText.textContent = text;
  }

  function stop() {
    clearTimeout(timer);
    request?.abort();
    request = null;
  }

  function reset() {
    stop();
    cursor = 0;
    clearAlarms();
    nodes.clear();
    records.replaceChildren();
    gapText.hidden = true;
    gapText.textContent = "";
    status("Loading journal…");
  }

  function paintAlarms(alarms) {
    const key = JSON.stringify(alarms);
    if (alarmKey !== key) {
      alarmKey = key;
      const stateNames = { active: "Active", inactive: "Inactive", unavailable: "Unavailable" };
      alarmList.replaceChildren(...alarms.map(({ name, state }) => {
        const item = element("li");
        item.dataset.state = state;
        item.append(element("strong", identifierLabel(name)), element("span", stateNames[state]));
        return item;
      }));
      statuses.hidden = !alarms.length;
    }
    alarmMessage.textContent = "";
  }

  function filter() {
    const index = context.playback ? context.frame?.index ?? -1 : Infinity;
    for (const node of nodes.values()) node.hidden = Number(node.dataset.index) > index;
  }

  function paint(page, started) {
    if (!context.playback) paintAlarms(page.alarms);
    // Keep already-read entries until the server evicts them. Never redraw a
    // retained row, which might have keyboard focus.
    for (const [sequence, node] of nodes) {
      if (sequence >= page.oldest_sequence) break;
      nodes.delete(sequence);
      node.remove();
    }
    if (page.gap) {
      gapText.hidden = false;
      gapText.textContent = `Records ${page.gap.start}–${page.gap.end - 1} were evicted before they could be read.`;
    } else if (page.oldest_sequence && gapText.hidden) {
      gapText.hidden = false;
      gapText.textContent = `Records before sequence ${page.oldest_sequence} are no longer retained.`;
    }
    for (const record of page.records) {
      const node = recordNode(record, jump, seek && (index => {
        if (context.visible && context.session === started.session && context.generation === page.generation) {
          seek(page.generation, index);
        }
      }));
      nodes.set(record.sequence, node);
      records.append(node);
    }
    filter();
    cursor = page.next_sequence;
    status(nodes.size ? `${nodes.size} retained ${nodes.size === 1 ? "record" : "records"} · Generation ${page.generation}`
      : `No events recorded · Generation ${page.generation}`);
  }

  async function loadAlarms() {
    if (!context?.visible || !context.playback || !context.frame || document.hidden || alarmRequest || alarmFrame === context.frame) return;
    const { frame, readAlarms, rejected } = context;
    const controller = new AbortController();
    alarmRequest = controller;
    alarmTitle.textContent = "Recorded alarms";
    statuses.hidden = false;
    alarmMessage.textContent = "Reading the selected frame…";
    try {
      const { generation, index, time, alarms } = await readAlarms(`generation=${frame.generation}&index=${frame.index}`, controller.signal);
      if (alarmRequest !== controller || controller.signal.aborted) return;
      if (generation !== frame.generation || index !== frame.index || time !== frame.time || !Array.isArray(alarms)) {
        throw new Error("The server returned a different alarm frame.");
      }
      alarmFrame = frame;
      paintAlarms(alarms);
    } catch (error) {
      if (alarmRequest !== controller || controller.signal.aborted) return;
      alarmMessage.textContent = `Recorded alarms unavailable. ${error.message}`;
      rejected?.(error);
    } finally {
      if (alarmRequest === controller) alarmRequest = null;
    }
  }

  async function poll() {
    if (!context?.visible || context.generation === null || document.hidden) return;
    const started = context;
    const cancel = new AbortController();
    request = cancel;
    let delay = 350;
    try {
      const page = await started.read(`generation=${started.generation}&sequence=${cursor}&limit=128`, cancel.signal);
      if (request !== cancel || cancel.signal.aborted) return;
      if (page.generation === started.generation && !page.reset) {
        paint(page, started);
        if (cursor < page.head_sequence) delay = 0;
      } else status("Waiting for the current generation…");
    } catch (error) {
      if (request !== cancel || cancel.signal.aborted) return;
      status(`Journal unavailable. ${error.message}`);
    } finally {
      if (request === cancel) {
        request = null;
        timer = setTimeout(poll, delay);
        loadAlarms();
      }
    }
  }

  function update(next) {
    const old = context;
    const changed = old?.session !== next.session || old?.generation !== next.generation;
    context = next;
    if (changed) reset();
    else if (old?.visible !== next.visible || old?.playback !== next.playback) stop();
    if (changed || old?.visible !== next.visible || old?.playback !== next.playback || old?.frame !== next.frame) {
      clearAlarms();
      alarmTitle.textContent = next.playback ? "Recorded alarms" : "Current alarms";
      filter();
      loadAlarms();
    }
    if (next.visible && (changed || !old?.visible || old?.playback !== next.playback)) poll();
  }

  function focus(sequence) {
    const target = nodes.get(sequence);
    const control = target?.querySelector(".journal-targets button") ?? target?.querySelector(".journal-seek") ?? target;
    if (!control) {
      section.querySelector("h2").focus();
      return;
    }
    control.focus();
  }

  document.addEventListener("visibilitychange", () => {
    stop();
    clearAlarms();
    if (!document.hidden) {
      poll();
      loadAlarms();
    }
  });

  return { update, focus };
}
