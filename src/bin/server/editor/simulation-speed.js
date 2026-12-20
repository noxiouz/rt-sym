import { simulationSpeedLabel, simulationSpeedTarget } from "../playback/transport.js";

export function speedChoice(speed) {
  if (speed === "max" || speed === undefined) return "max";
  if (typeof speed !== "number") return "interval";
  return [0.1, 1, 10].includes(speed) ? String(speed) : "custom";
}

export function speedPreview(choice, value) {
  if (choice === "custom") {
    if (!Number.isFinite(value) || value < 0.01 || value > 10) return { error: "Enter a rate from 0.01 to 10." };
    return { speed: value, target: `Target ${value}× real time` };
  }
  if (!Number.isInteger(value) || value < 1 || value > 60000) {
    return { error: "Enter whole milliseconds from 1 to 60000." };
  }
  const speed = { step_interval_ms: value };
  return { speed, target: simulationSpeedTarget(speed) };
}

export function createSimulationSpeed(send) {
  const byId = id => document.getElementById(`simulation-${id}`);
  const selector = byId("speed");
  const form = byId("speed-form");
  const rate = byId("rate");
  const slider = byId("rate-slider");
  const interval = byId("interval");
  const apply = byId("speed-apply");
  const cancel = byId("speed-cancel");
  const pace = document.getElementById("pace");
  let session, generation, locked, editing, pending, rejection;

  function status(id, text, error = false) {
    const node = byId(id);
    if (node.textContent !== text) node.textContent = text;
    node.hidden = !text;
    node.toggleAttribute("data-error", error);
  }

  function initialize(choice, speed) {
    selector.value = choice;
    if (choice === "custom") rate.value = typeof speed === "number" ? speed : 1;
    if (choice === "interval") interval.value = speed?.step_interval_ms ?? 500;
  }

  function preview() {
    const field = selector.value === "custom" ? rate : interval;
    return speedPreview(selector.value, field.valueAsNumber);
  }

  function render() {
    const speed = session?.snapshot.speed ?? "max";
    const uncertain = session?.speedUncertain || session?.equipmentStale;
    selector.disabled = !session || locked || Boolean(uncertain || pending);
    if (!editing) initialize(speedChoice(pending?.speed ?? speed), speed);
    const custom = selector.value === "custom";
    const timed = selector.value === "interval";
    form.hidden = !custom && !timed;
    byId("rate-fields").hidden = !custom;
    byId("interval-field").hidden = !timed;
    rate.disabled = slider.disabled = selector.disabled || !custom;
    interval.disabled = selector.disabled || !timed;
    cancel.hidden = !editing;
    cancel.disabled = selector.disabled;
    if (!form.hidden) {
      const { error, target } = preview();
      // The range rounds to a tick. Only a slider gesture may replace the exact input.
      if (custom && !error) slider.value = rate.value;
      (custom ? rate : interval).setAttribute("aria-invalid", String(Boolean(error)));
      apply.disabled = selector.disabled || Boolean(error);
      status("speed-preview", error ?? target, Boolean(error));
    }
    const label = simulationSpeedLabel(speed);
    status("speed-confirmed", `Confirmed ${label}`);
    const notice = uncertain ? "Checking current speed…"
      : pending ? `Applying ${simulationSpeedLabel(pending.speed)}…` : rejection;
    status("speed-pending", notice, Boolean(rejection && !uncertain));
    if (pace.textContent !== label) pace.textContent = label;
    pace.parentElement.title = `Simulation speed · Confirmed ${label}${notice ? ` · ${notice}` : ""}`;
    pace.parentElement.toggleAttribute("data-pending", Boolean(pending || uncertain));
    pace.parentElement.toggleAttribute("data-error", Boolean(rejection && !uncertain));
  }

  async function submit(speed) {
    const request = pending = { generation, speed };
    rejection = "";
    const accepted = await send(session, request);
    if (pending !== request) return;
    pending = null;
    if (accepted || session.speedUncertain) editing = false;
    else rejection = `Could not apply ${simulationSpeedLabel(speed)}.`;
    render();
  }

  selector.addEventListener("change", () => {
    if (selector.disabled) return;
    const choice = selector.value;
    const speed = session.snapshot.speed ?? "max";
    editing = choice === "custom" || choice === "interval";
    rejection = "";
    if (editing) initialize(choice, speed);
    else if (choice !== speedChoice(speed)) return submit(choice === "max" ? choice : Number(choice));
    render();
  });
  form.addEventListener("input", event => {
    if (selector.disabled) return;
    editing = true;
    rejection = "";
    if (event.target === slider) rate.value = slider.value;
    render();
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (form.hidden || selector.disabled) return;
    const { speed, error } = preview();
    if (!error) submit(speed);
  });
  cancel.addEventListener("click", () => {
    editing = false;
    rejection = "";
    render();
    selector.focus();
  });
  byId("pacing").addEventListener("beforetoggle", event => {
    if (event.newState !== "closed" || pending || !editing) return;
    editing = false;
    rejection = "";
    render();
  });
  byId("pacing").addEventListener("keydown", event => {
    if (event.isComposing || selector.disabled) return;
    if (event.key === "Enter" && (event.repeat || event.target === slider)) {
      event.preventDefault();
      if (!event.repeat) form.requestSubmit();
    }
  });

  return function update(run, disabled) {
    if (run !== session || run?.snapshot.generation !== generation) {
      session = run;
      generation = run?.snapshot.generation;
      pending = null;
      editing = false;
      rejection = "";
    }
    locked = disabled;
    render();
  };
}
