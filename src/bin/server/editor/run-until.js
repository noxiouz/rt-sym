import { identifierLabel, observationKey } from "./model.js";
import { occurrenceLabel } from "./navigation.js";

const PAGE_SIZE = 100;
const signalLabel = ({instance, member}) => `${occurrenceLabel(instance)} / ${identifierLabel(member)}`;

export function interruptedNotice(boundary, generation) {
  if (!boundary || boundary.generation !== generation || !Number.isSafeInteger(boundary.index) ||
      boundary.index < 0 || !Number.isFinite(boundary.time) || boundary.time < 0) return "Run until was interrupted.";
  return `Run until interrupted at ${boundary.time} s · accepted sample ${boundary.index}.`;
}

export function createRunUntil({ start, readReceipt }) {
  const byId = id => document.getElementById(id);
  const toggle = byId("show-run-until");
  const panel = byId("run-target");
  const form = byId("run-until-form");
  const options = byId("run-until-options");
  const kind = byId("run-until-kind");
  const timeLabel = byId("run-until-time-label");
  const timeInput = byId("run-until-time");
  const signalFields = byId("run-until-signal-fields");
  const query = byId("run-until-search");
  const picker = byId("run-until-signal");
  const pages = byId("run-until-pages");
  const previous = byId("run-until-previous");
  const next = byId("run-until-next");
  const hits = byId("run-until-hits");
  const selectedOutput = byId("run-until-selection");
  const relation = byId("run-until-relation");
  const threshold = byId("run-until-threshold");
  const locate = byId("run-until-locate");
  const locateLabel = byId("run-until-locate-label");
  const steps = byId("run-steps");
  const status = byId("run-until-status");
  const error = byId("run-until-error");
  let current = null;
  let generation = null;
  let watching = null;
  let choices = [];
  let page = 0;

  function notify(text = "") {
    status.textContent = text;
    status.hidden = !text;
  }

  function warn(text = "") {
    error.textContent = text;
    error.hidden = !text;
  }

  function clearReceipt() {
    if (watching) {
      watching.cancel.abort();
      clearTimeout(watching.timer);
    }
    watching = null;
    notify();
  }

  function showSelection() {
    const chosen = choices.find(choice => choice.key === picker.value);
    selectedOutput.textContent = chosen ? chosen.label : "";
    selectedOutput.hidden = !chosen;
  }

  function filter() {
    const exact = query.value.trim();
    const text = exact.toLowerCase();
    const selected = picker.value;
    const matches = [], other = [];
    for (const choice of choices) {
      if (text && choice.label === exact) matches.push(choice);
      else if (choice.search.includes(text)) other.push(choice);
    }
    const matched = matches.concat(other);
    const first = page * PAGE_SIZE;
    const visible = matched.slice(first, first + PAGE_SIZE);
    picker.replaceChildren(new Option(visible.length ? "Choose an output" : "No matching outputs", ""));
    for (const choice of visible) picker.add(new Option(choice.optionLabel, choice.key));
    if (visible.some(choice => choice.key === selected)) picker.value = selected;
    picker.disabled = !visible.length;
    showSelection();
    pages.hidden = matched.length <= PAGE_SIZE;
    previous.disabled = page === 0;
    next.disabled = first + visible.length >= matched.length;
    hits.textContent = pages.hidden ? "" : `Outputs ${first + 1}–${first + visible.length} of ${matched.length}`;
  }

  function configureFields() {
    const condition = kind.value === "condition";
    const eventMode = Boolean(current?.snapshot.events);
    timeLabel.hidden = condition;
    signalFields.hidden = !condition;
    locateLabel.hidden = !eventMode;
    locate.disabled = !eventMode;
  }

  function showBudget() {
    const text = steps.validity.valid ? String(steps.valueAsNumber) : "—";
    const budget = byId("step-budget");
    if (budget.textContent !== text) budget.textContent = text;
  }

  function update(run, busy) {
    const nextGeneration = run?.snapshot.generation ?? null;
    if (run !== current || generation !== nextGeneration) {
      clearReceipt();
      warn();
      if (run !== current) {
        if (panel.matches(":popover-open")) panel.hidePopover();
        const disabled = run?.snapshot.disabled_paths ?? [];
        choices = (run?.snapshot.signals ?? []).filter(({instance}) =>
          !disabled.some(({path}) => instance.length > path.length && path.every((part, i) => part === instance[i])),
        ).map(signal => {
          const label = signalLabel(signal);
          return {
            signal: {instance: signal.instance, member: signal.member},
            key: observationKey(signal.instance, signal.member),
            label, optionLabel: `${identifierLabel(signal.member)} · ${occurrenceLabel(signal.instance)}`,
            search: `${label} ${signal.instance.join(" ")} ${signal.member}`.toLowerCase(),
          };
        });
        query.value = "";
        page = 0;
        timeInput.value = "";
        threshold.value = "";
        locate.checked = false;
        kind.value = "time";
      }
      current = run;
      generation = nextGeneration;
    }
    const paused = run?.snapshot.mode === "paused";
    showBudget();
    toggle.disabled = busy;
    options.disabled = busy || !paused;
  }

  async function check(tracked) {
    try {
      const receipt = await readReceipt(tracked.run, tracked.ack, tracked.cancel.signal);
      if (watching !== tracked || tracked.ack.generation !== generation) return;
      if (receipt.batch_id !== tracked.ack.batch_id) throw new Error("The receipt belongs to another batch.");
      if (receipt.status === "active") {
        tracked.timer = setTimeout(() => check(tracked), 160);
        return;
      }
      watching = null;
      if (receipt.status === "failed") {
        notify(`Run until failed. ${receipt.failure}`);
        return;
      }
      if (receipt.status === "interrupted") {
        notify(interruptedNotice(receipt.interrupted_at, tracked.ack.generation));
        return;
      }
      if (receipt.status !== "completed" || receipt.endpoint?.generation !== generation || !receipt.stop_reason) {
        notify();
        return;
      }

      const { endpoint, stop_reason: reason } = receipt;
      const headline = { time_reached: "Target time reached", condition_met: "Condition met", step_limit: "Step limit reached" }[reason.kind];
      const basis = reason.basis === "live" ? "Live boundary · no new sample" : `Accepted sample ${endpoint.sample_count - 1}`;
      let detail = "";
      if (tracked.signal) {
        const value = endpoint.signals.find(signal => observationKey(signal.instance, signal.member) === tracked.signal.key)?.value;
        detail = ` · ${tracked.signal.label} = ${value ?? "—"}`;
      }
      notify(`${headline} at ${endpoint.time} s · ${basis}${detail}`);
    } catch (error) {
      if (watching !== tracked) return;
      notify("Waiting for the run-until receipt…");
      tracked.timer = setTimeout(() => check(tracked), 400);
    }
  }

  panel.addEventListener("beforetoggle", event => {
    if (event.newState !== "open") return;
    configureFields();
    filter();
  });
  byId("dismiss-run-status").addEventListener("click", () => notify());
  steps.addEventListener("input", () => {
    showBudget();
    warn();
  });
  kind.addEventListener("change", () => {
    configureFields();
    warn();
  });
  query.addEventListener("input", () => {
    page = 0;
    filter();
  });
  previous.addEventListener("click", () => {
    page -= 1;
    filter();
    if (previous.disabled) picker.focus();
  });
  next.addEventListener("click", () => {
    page += 1;
    filter();
    if (next.disabled) picker.focus();
  });
  picker.addEventListener("change", showSelection);
  form.addEventListener("keydown", event => {
    if (event.key === "Enter" && (event.target === query || event.repeat)) event.preventDefault();
  });
  form.addEventListener("input", () => warn());
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!current || options.disabled) return;
    const count = steps.valueAsNumber;
    if (!Number.isSafeInteger(count) || count < 1 || count > 10000) {
      warn("Enter a Steps value from 1 to 10000.");
      steps.focus();
      return;
    }
    let until, signal;
    if (kind.value === "time") {
      const time = timeInput.valueAsNumber;
      if (!Number.isFinite(time) || time < current.snapshot.time) {
        warn(`Enter a time at or after ${current.snapshot.time} s.`);
        return;
      }
      until = { time };
    } else {
      signal = choices.find(choice => choice.key === picker.value);
      const limit = threshold.valueAsNumber;
      if (!signal || !Number.isFinite(limit)) {
        warn("Choose an output and enter a finite threshold.");
        return;
      }
      until = { condition: {
        signal: signal.signal, relation: relation.value, threshold: limit,
        locate: !locate.disabled && locate.checked,
      } };
    }
    const run = current;
    const expectedGeneration = generation;
    panel.hidePopover();
    start({ steps: count, generation: expectedGeneration, until }, ack => {
      if (run !== current || expectedGeneration !== generation || ack.generation !== generation) return;
      clearReceipt();
      watching = { run, ack, signal, cancel: new AbortController() };
      notify("Run until scheduled…");
      check(watching);
    });
  });

  return { update, clearReceipt };
}
