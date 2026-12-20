import { mimicSourceLabel } from "./bindings.js";
import { formatMimicNumber } from "./equipment.js";

const set = (node, value) => {
  if (node.textContent !== value) node.textContent = value;
};

function observation(reading, confirmed, unit = "") {
  if (!confirmed) return "Waiting for confirmation";
  if (reading.status === "inactive") return "Inactive";
  if (reading.status === "unbound") return "Unbound";
  if (reading.status !== "current" || !Number.isFinite(reading.value)) return "Unavailable";
  return formatMimicNumber(reading.value) + (unit ? ` ${unit}` : "");
}

function stopStatus({ confirmed, plan, stop }) {
  if (!confirmed) return "Waiting for confirmation";
  if (plan.runningSource?.kind === "state") return "Unavailable · Running history requires an output.";
  if (stop?.status === "pending") return "Reading accepted history…";
  if (stop?.status === "found") return `Index ${stop.index} · ${stop.time} s`;
  if (stop?.status === "none") return stop.first === stop.last
    ? `Only one accepted row (index ${stop.first}). A stop needs two readings.`
    : `No stop in accepted rows ${stop.first}–${stop.last}.`;
  return "Unavailable";
}

export function createPumpDiagnosticsView(root, { viewSource, seekTransition, seekStop }) {
  root.innerHTML = `
    <h3 id="mimic-pump-conditions">Current conditions</h3>
    <p id="mimic-pump-summary" tabindex="-1"></p>
    <p id="mimic-pump-observed"></p>
    <p id="mimic-pump-context" hidden></p>
    <details id="mimic-pump-checks">
      <summary>Permissive checks</summary>
      <div class="mimic-check-observed"></div>
      <ol></ol>
      <p id="mimic-diagnostics-notice" role="status"></p>
    </details>
    <section id="mimic-pump-stop" aria-labelledby="mimic-pump-stop-title">
      <h3 id="mimic-pump-stop-title" tabindex="-1">Last measured stop</h3>
      <p id="mimic-pump-stop-source"></p>
      <div>
        <p id="mimic-pump-stop-status"></p>
        <button id="mimic-pump-seek-stop" type="button" hidden>Seek to stop</button>
      </div>
    </section>`;
  const get = id => root.querySelector(`#mimic-${id}`);
  const summary = get("pump-summary");
  const details = get("pump-checks");
  const list = details.querySelector("ol");
  const observed = details.querySelector(".mimic-check-observed");
  const stopAction = get("pump-seek-stop");
  stopAction.addEventListener("click", () => seekStop?.());
  let plan;
  let rows = [];
  let command;
  let measured;

  function displaySource(container, label, source) {
    const line = document.createElement("p");
    line.className = "mimic-check-source";
    const value = document.createElement("strong");
    const identity = document.createElement("span");
    identity.textContent = source ? mimicSourceLabel(source) : "Unbound source";
    line.append(`${label} · `, value, identity);
    if (source && viewSource) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "View source";
      button.setAttribute("aria-label", `View source for ${label}: ${mimicSourceLabel(source)}`);
      button.addEventListener("click", () => viewSource(source));
      line.append(button);
    }
    container.append(line);
    return value;
  }

  function setup(next) {
    plan = next;
    rows = [];
    list.replaceChildren();
    observed.replaceChildren();
    details.open = false;
    notice("");
    stopAction.hidden = true;
    if (!plan) return;
    set(get("pump-stop-source"), plan.runningSource ? mimicSourceLabel(plan.runningSource) : "Unbound source");
    command = displaySource(observed, "Command", plan.command);
    measured = displaySource(observed, "Measured operation", plan.runningSource);
    rows = plan.checks.map((check, index) => {
      const row = document.createElement("li");
      row.dataset.checkIndex = index;
      row.innerHTML = `<div class="mimic-check-heading"><strong></strong><span class="mimic-check-state"></span></div>`;
      const [title, state] = row.firstElementChild.children;
      title.textContent = check.label;
      const value = displaySource(row, `Reading · Pass at ${check.pass_value}`, check.source);
      const prerequisite = check.when && displaySource(row, `Applies at ${check.when.value}`, check.when.source);
      const context = check.context && displaySource(row, check.context.label, check.context.source);
      if (check.control?.settings) {
        const settings = document.createElement("p");
        settings.className = "mimic-check-settings";
        settings.textContent = check.control.settings;
        row.append(settings);
      }
      const action = document.createElement("button");
      action.className = "mimic-check-seek";
      action.type = "button";
      action.hidden = true;
      action.textContent = "Seek to recorded transition";
      action.addEventListener("click", () => seekTransition?.(index));
      row.append(action);
      list.append(row);
      return { state, value, prerequisite, context, action };
    });
  }

  function render(result) {
    root.hidden = !result;
    if (plan !== result?.plan) setup(result?.plan);
    if (!result) return;
    const { confirmed } = result;
    set(summary, result.summary);
    summary.dataset.tone = result.tone;
    set(get("pump-observed"), result.observed);
    const context = get("pump-context");
    set(context, result.context);
    context.hidden = !result.context;
    set(get("pump-stop-status"), stopStatus(result));
    const canSeek = result.stop?.status === "found";
    if (!canSeek && document.activeElement === stopAction) get("pump-stop-title").focus({ preventScroll: true });
    stopAction.hidden = !canSeek;
    set(command, observation(result.command, confirmed));
    set(measured, observation(result.measured, confirmed));
    result.checks.forEach((check, index) => {
      const row = rows[index];
      set(row.state, check.state);
      row.state.dataset.state = check.state;
      set(row.value, observation(check.reading, confirmed));
      if (row.prerequisite) set(row.prerequisite, observation(check.prerequisite, confirmed));
      if (row.context) set(row.context, observation(check.contextReading, confirmed, check.context.unit));
      if (!check.control || check.state !== "Block") {
        if (document.activeElement === row.action) summary.focus({ preventScroll: true });
        row.action.hidden = true;
      } else row.action.hidden = false;
    });
  }

  function notice(message, index) {
    set(get("diagnostics-notice"), message);
    for (const [row, view] of rows.entries()) view.action.disabled = row === index;
  }

  return { render, notice };
}
