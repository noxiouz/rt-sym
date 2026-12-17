import { findMimicSources, mimicSource, mimicSourceLabel } from "./bindings.js";
import { equipmentDetailLimit, supportsEquipmentDetails } from "./model.js";

export function createDetailEditor(root, { documentNow, commit }) {
  root.innerHTML = `
    <summary>Equipment card</summary>
    <label class="mimic-field">Supplemental reading <select id="mimic-detail-row"></select></label>
    <div class="mimic-fields">
      <label class="mimic-field">Label <input id="mimic-detail-label" type="text"></label>
      <label class="mimic-field">Unit <input id="mimic-detail-unit" type="text"></label>
    </div>
    <p id="mimic-detail-source"></p>
    <div class="mimic-fields">
      <label class="mimic-field">Kind <select id="mimic-detail-kind">
        <option value="output">Output</option><option value="state">Continuous state</option>
      </select></label>
      <label class="mimic-field">Find source <input id="mimic-detail-search" type="search" autocomplete="off"></label>
    </div>
    <select id="mimic-detail-results" size="4" aria-label="Matching equipment card sources"></select>
    <div class="actions">
      <button id="mimic-bind-detail" type="button" disabled>Use selected source</button>
      <button id="mimic-clear-detail" type="button">Clear source</button>
    </div>
    <div class="actions">
      <button id="mimic-save-detail" type="button">Save reading</button>
      <button id="mimic-remove-detail" type="button">Remove reading</button>
    </div>
    <p id="mimic-detail-status" role="status"></p>`;
  const get = id => root.querySelector(`#mimic-detail-${id}`);
  const button = id => root.querySelector(`#mimic-${id}-detail`);
  const notice = get("status");
  let item = null;
  let revision;
  let saved = [];
  let selected = 0;
  let choices = [];
  let source = null;

  function showSource() {
    get("source").textContent = source ? mimicSourceLabel(source) : "Unbound";
    button("clear").disabled = !source;
  }

  function selectedSource() {
    return choices[get("results").selectedIndex]?.source;
  }

  function updateBind() {
    button("bind").disabled = !selectedSource();
  }

  function search() {
    if (!root.open || root.hidden) return;
    choices = findMimicSources(documentNow(), get("search").value, get("kind").value);
    get("results").replaceChildren(...choices.map(({ label }, index) => new Option(label, index)));
    updateBind();
  }

  function showRow() {
    const row = saved[selected];
    get("label").value = row?.label ?? "";
    get("unit").value = row?.unit ?? "";
    source = row?.source;
    get("kind").value = source?.kind ?? "output";
    get("search").value = "";
    notice.textContent = "";
    button("remove").disabled = !row;
    showSource();
    search();
  }

  function update(next, nextRevision) {
    root.hidden = !next || !supportsEquipmentDetails(next.kind);
    const readings = next?.details ?? [];
    const switched = next?.id !== item?.id;
    const changed = switched || JSON.stringify(readings) !== JSON.stringify(saved);
    item = next;
    saved = readings;
    if (root.hidden) {
      root.open = false;
      return;
    }
    if (changed || !get("row").options.length) {
      selected = switched ? 0 : Math.min(selected, Math.min(saved.length, equipmentDetailLimit - 1));
      get("row").replaceChildren(...saved.map(({ label }, index) => new Option(label, index)));
      if (saved.length < equipmentDetailLimit) get("row").append(new Option("New reading", saved.length));
      get("row").value = selected;
      showRow();
    } else if (nextRevision !== revision) search();
    revision = nextRevision;
  }

  function apply(remove) {
    if (root.hidden || !item) return;
    try {
      const next = [...saved];
      if (remove) next.splice(selected, 1);
      else {
        if (source && !mimicSource(documentNow(), source)) throw new Error("That source is no longer available.");
        next[selected] = { label: get("label").value,
          ...(source ? { source } : {}), ...(get("unit").value ? { unit: get("unit").value } : {}) };
      }
      commit(item, next, remove ? "remove equipment reading" : "save equipment reading");
      notice.textContent = "";
    } catch (error) {
      notice.textContent = error.message;
    }
  }

  root.addEventListener("toggle", search);
  for (const id of ["search", "kind"]) get(id).addEventListener(id === "search" ? "input" : "change", search);
  for (const id of ["label", "unit"]) get(id).addEventListener("input", () => { notice.textContent = ""; });
  get("row").addEventListener("change", () => {
    selected = Number(get("row").value);
    showRow();
  });
  get("results").addEventListener("change", updateBind);
  button("bind").addEventListener("click", () => {
    const next = selectedSource();
    if (!next) return;
    source = next;
    notice.textContent = "";
    showSource();
  });
  button("clear").addEventListener("click", () => {
    source = null;
    notice.textContent = "";
    showSource();
  });
  button("save").addEventListener("click", () => apply(false));
  button("remove").addEventListener("click", () => apply(true));
  return { update };
}
