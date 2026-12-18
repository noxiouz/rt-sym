import { findMimicSources, mimicSource, mimicSourceLabel } from "./bindings.js";

export function createMotionEditor(root, { documentNow, commit }) {
  root.innerHTML = `
    <summary>Motion</summary>
    <label id="mimic-rotation-field" class="mimic-field">Pump rotation
      <select id="mimic-rotation-mode">
        <option value="static">Static</option>
        <option value="running">Running cue</option>
        <option value="shaft_turns">Shaft turns</option>
      </select>
    </label>
    <p id="mimic-running-cue">Schematic rotation at 0.75 turns per model second while running.</p>
    <label id="mimic-rated-rpm-field" class="mimic-field">Rated RPM
      <input id="mimic-rated-rpm" type="text" spellcheck="false">
    </label>
    <label id="mimic-travel-field"><input id="mimic-travel-enabled" type="checkbox"> Show valve travel</label>
    <div id="mimic-travel-settings" class="mimic-fields">
      <label class="mimic-field">Minimum <input id="mimic-travel-minimum" type="text" spellcheck="false"></label>
      <label class="mimic-field">Maximum <input id="mimic-travel-maximum" type="text" spellcheck="false"></label>
      <label class="mimic-field">Track X (%) <input id="mimic-travel-x" type="number" min="5" max="95" step="1"></label>
      <label class="mimic-field">Closed Y (%) <input id="mimic-travel-closed-y" type="number" min="5" max="95" step="1"></label>
      <label class="mimic-field">Open Y (%) <input id="mimic-travel-open-y" type="number" min="5" max="95" step="1"></label>
    </div>
    <div id="mimic-motion-source">
      <p id="mimic-motion-current"></p>
      <div class="mimic-fields">
        <label class="mimic-field">Kind <select id="mimic-motion-kind">
          <option value="output">Output</option><option value="state">Continuous state</option>
        </select></label>
        <label class="mimic-field">Find source <input id="mimic-motion-search" type="search" autocomplete="off"></label>
      </div>
      <select id="mimic-motion-results" size="4" aria-label="Matching motion sources"></select>
      <div class="actions">
        <button id="mimic-bind-motion" type="button" disabled>Use selected source</button>
        <button id="mimic-clear-motion" type="button">Clear source</button>
      </div>
    </div>
    <button id="mimic-save-motion" type="button">Save motion</button>
    <p id="mimic-motion-status" role="status"></p>`;
  const get = id => root.querySelector(`#mimic-${id}`);
  const notice = get("motion-status");
  const mode = get("rotation-mode");
  const enabled = get("travel-enabled");
  const results = get("motion-results");
  const bind = get("bind-motion");
  let item;
  let revision;
  let source;
  let choices = [];

  function setSourceLabel() {
    const quantity = item?.kind === "pump" ? "Cumulative shaft turns" : "Opening";
    get("motion-current").textContent = `${quantity} · ${source ? mimicSourceLabel(source) : "Unbound"}`;
    get("clear-motion").disabled = !source;
  }

  function selectedSource() {
    return choices[results.selectedIndex]?.source;
  }

  function updateBind() {
    bind.disabled = !selectedSource();
  }

  function search() {
    if (!root.open || root.hidden || get("motion-source").hidden) return;
    choices = findMimicSources(documentNow(), get("motion-search").value, get("motion-kind").value);
    results.replaceChildren(...choices.map(({ label }, index) => new Option(label, index)));
    updateBind();
  }

  function showFields() {
    const pump = item?.kind === "pump";
    const shaft = pump && mode.value === "shaft_turns";
    get("rotation-field").hidden = !pump;
    get("running-cue").hidden = !pump || mode.value !== "running";
    get("rated-rpm-field").hidden = !shaft;
    get("travel-field").hidden = pump;
    get("travel-settings").hidden = pump || !enabled.checked;
    get("motion-source").hidden = pump ? !shaft : !enabled.checked;
    setSourceLabel();
    search();
  }

  function update(next, nextRevision) {
    root.hidden = next?.kind !== "pump" && next?.kind !== "symbol";
    const switched = next?.id !== item?.id;
    const changed = switched || JSON.stringify(next?.rotation ?? next?.travel) !== JSON.stringify(item?.rotation ?? item?.travel);
    item = next;
    if (root.hidden) {
      root.open = false;
      return;
    }
    if (changed) {
      mode.value = next.rotation?.mode ?? "static";
      enabled.checked = Boolean(next.travel);
      get("rated-rpm").value = next.rotation?.rated_rpm ?? "1440";
      get("travel-minimum").value = next.travel?.minimum ?? "0";
      get("travel-maximum").value = next.travel?.maximum ?? "1";
      get("travel-x").value = next.travel?.track.x ?? 50;
      get("travel-closed-y").value = next.travel?.track.closed_y ?? 70;
      get("travel-open-y").value = next.travel?.track.open_y ?? 30;
      source = next.rotation?.source ?? next.travel?.source;
      get("motion-kind").value = source?.kind ?? "output";
      get("motion-search").value = "";
      notice.textContent = "";
      showFields();
    } else if (revision !== nextRevision) search();
    revision = nextRevision;
  }

  function save() {
    if (!item || root.hidden) return;
    try {
      const next = { ...item };
      if (item.kind === "pump" && mode.value === "static") delete next.rotation;
      else if (item.kind === "pump" && mode.value === "running") next.rotation = { mode: "running" };
      else if (item.kind === "symbol" && !enabled.checked) delete next.travel;
      else {
        if (source && !mimicSource(documentNow(), source)) throw new Error("That source is no longer available.");
        const reading = source ? { source } : {};
        if (item.kind === "pump") {
          next.rotation = { mode: "shaft_turns", rated_rpm: get("rated-rpm").value, ...reading };
        } else {
          next.travel = { minimum: get("travel-minimum").value, maximum: get("travel-maximum").value,
            track: { x: get("travel-x").valueAsNumber, closed_y: get("travel-closed-y").valueAsNumber,
              open_y: get("travel-open-y").valueAsNumber }, ...reading };
        }
      }
      commit(item, next);
      notice.textContent = "";
    } catch (error) {
      notice.textContent = error.message;
    }
  }

  root.addEventListener("toggle", search);
  root.addEventListener("input", () => { notice.textContent = ""; });
  mode.addEventListener("change", showFields);
  enabled.addEventListener("change", showFields);
  get("motion-kind").addEventListener("change", search);
  get("motion-search").addEventListener("input", search);
  results.addEventListener("change", updateBind);
  bind.addEventListener("click", () => {
    const next = selectedSource();
    if (!next) return;
    source = next;
    notice.textContent = "";
    setSourceLabel();
  });
  get("clear-motion").addEventListener("click", () => {
    source = null;
    notice.textContent = "";
    setSourceLabel();
  });
  get("save-motion").addEventListener("click", save);
  return { update };
}
