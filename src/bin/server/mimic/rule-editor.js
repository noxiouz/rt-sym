import { findMimicSources, mimicSource, mimicSourceLabel } from "./bindings.js";
import { decimal, mimicProperties, validateMimicBinding } from "./model.js";
import { bindingLabels, evaluateMimicBinding } from "./presentation.js";

const modes = {
  ranges: "Ranges", number: "Formatted number", linear: "Linear",
};
const offset = property => property === "offset_x" || property === "offset_y";

function makeValue(property, id, label, value) {
  const wrapper = document.createElement("label");
  wrapper.className = "mimic-field";
  wrapper.append(label);
  const control = document.createElement(property === "visible" ? "select" : property === "text" ? "textarea" : "input");
  control.id = id;
  if (property === "visible") {
    control.append(new Option("Shown", "true"), new Option("Hidden", "false"));
  } else if (property === "text") control.rows = 2;
  else {
    control.type = offset(property) ? "number" : "text";
    control.spellcheck = false;
    if (offset(property)) {
      control.min = "-4096";
      control.max = "4096";
      control.step = "1";
    }
  }
  control.value = String(value);
  if (property === "color") {
    const pair = document.createElement("span");
    pair.className = "mimic-color-input";
    const picker = document.createElement("input");
    picker.type = "color";
    picker.setAttribute("aria-label", `Choose ${label.toLowerCase()} color`);
    picker.value = control.value;
    control.addEventListener("input", () => {
      if (/^#[0-9a-fA-F]{6}$/u.test(control.value) && control.value.length === 7) picker.value = control.value;
    });
    picker.addEventListener("input", () => { control.value = picker.value; });
    pair.append(control, picker);
    wrapper.append(pair);
  } else wrapper.append(control);
  return wrapper;
}

function initialRule(item, property) {
  const source = item.source ? { source: item.source } : {};
  if (offset(property)) {
    return { property, mode: "linear", default: 0, minimum: "0", maximum: "1", start: 0, end: 100, ...source };
  }
  const value = property === "color"
    ? item.color ?? item.fill ?? item.tint ?? "#A42B36" : property === "text" ? item.text ?? item.name : false;
  const active = property === "color" ? "#18814E" : property === "visible" ? true : value;
  const threshold = property === "color" && item.kind === "valve" ? item.maximum : item.threshold ?? "0.5";
  return { property, mode: "ranges", default: value, bands: [{ from: threshold, value: active }], ...source };
}

export function createRuleEditor(root, { documentNow, commit, preview }) {
  root.innerHTML = `
    <summary>Presentation bindings <span id="mimic-binding-count"></span></summary>
    <ul id="mimic-bindings" aria-label="Presentation bindings"></ul>
    <div class="actions" id="mimic-binding-add">
      <label class="mimic-field">Property <select id="mimic-binding-property"></select></label>
      <button id="mimic-add-binding" type="button">Add binding</button>
    </div>
    <div id="mimic-rule-form" class="mimic-rule-form" hidden>
      <h3 id="mimic-rule-heading"></h3>
      <label class="mimic-field">Mode <select id="mimic-rule-mode"></select></label>
      <div id="mimic-rule-default-field"></div>
      <details id="mimic-rule-source-picker">
        <summary>Rule source</summary>
        <p id="mimic-rule-source-current"></p>
        <div class="mimic-fields">
          <label class="mimic-field">Source kind <select id="mimic-rule-source-kind">
            <option value="output">Output</option><option value="state">Continuous state</option>
          </select></label>
          <label class="mimic-field">Find source <input id="mimic-rule-source-search" type="search" autocomplete="off"></label>
        </div>
        <select id="mimic-rule-source-options" aria-label="Matching rule sources" size="4"></select>
        <div class="actions">
          <button id="mimic-rule-bind-source" type="button">Use source</button>
          <button id="mimic-rule-clear-source" type="button">Clear source</button>
        </div>
      </details>
      <div id="mimic-rule-ranges">
        <p class="mimic-rule-hint">From is inclusive. To is exclusive. Leave an open endpoint blank.</p>
        <ol id="mimic-rule-bands"></ol>
        <button id="mimic-rule-add-band" type="button">Add range</button>
      </div>
      <div id="mimic-rule-number" class="mimic-fields" hidden>
        <label class="mimic-field">Fractional digits <input id="mimic-rule-precision" type="number" min="0" max="9" step="1"></label>
        <label class="mimic-field">Unit <input id="mimic-rule-unit" type="text" spellcheck="false"></label>
      </div>
      <div id="mimic-rule-linear" class="mimic-fields" hidden>
        <label class="mimic-field">Input minimum <input id="mimic-rule-minimum" type="text" spellcheck="false"></label>
        <label class="mimic-field">Input maximum <input id="mimic-rule-maximum" type="text" spellcheck="false"></label>
        <label class="mimic-field">Start offset <input id="mimic-rule-start" type="number" min="-4096" max="4096" step="1"></label>
        <label class="mimic-field">End offset <input id="mimic-rule-end" type="number" min="-4096" max="4096" step="1"></label>
      </div>
      <div class="mimic-rule-preview-box">
        <label class="mimic-field">Trial reading <input id="mimic-rule-preview-value" type="text" value="1" spellcheck="false"></label>
        <div class="actions">
          <button id="mimic-rule-preview-default" type="button">Preview default</button>
          <button id="mimic-rule-preview" type="button">Preview reading</button>
          <button id="mimic-rule-stop-preview" type="button" disabled>End preview</button>
        </div>
        <output id="mimic-rule-preview-result" aria-live="polite"></output>
      </div>
      <p id="mimic-rule-error" role="alert" hidden></p>
      <div class="actions">
        <button id="mimic-rule-apply" type="button" class="primary">Apply binding</button>
        <button id="mimic-rule-cancel" type="button">Cancel</button>
      </div>
    </div>`;
  const get = id => root.querySelector(`#mimic-${id}`);
  const list = get("bindings");
  const form = get("rule-form");
  const rows = get("rule-bands");
  let selected;
  let stage;
  let available = [];

  function report(text = "") {
    get("rule-error").textContent = text;
    get("rule-error").hidden = !text;
  }

  function endPreview() {
    get("rule-stop-preview").disabled = true;
    get("rule-preview-result").textContent = "";
    preview(null);
  }

  function cancel() {
    if (!stage) return;
    stage = null;
    form.hidden = true;
    get("binding-add").hidden = !get("binding-property").options.length;
    report();
    endPreview();
  }

  function sync(item, editable) {
    root.hidden = !item || !editable;
    if (!item || !editable) {
      cancel();
      selected = undefined;
      return;
    }
    if (item === selected) return;
    if (item.id !== selected?.id || stage && stage.original !== item.bindings?.find(rule => rule.property === stage.property)) {
      cancel();
    }
    selected = item;
    const bindings = item.bindings ?? [];
    get("binding-count").textContent = bindings.length ? String(bindings.length) : "";
    const unused = mimicProperties(item.kind).filter(property => !bindings.some(rule => rule.property === property));
    const menu = get("binding-property");
    const before = menu.value;
    menu.replaceChildren(...unused.map(property => new Option(bindingLabels[property], property)));
    if (unused.includes(before)) menu.value = before;
    get("binding-add").hidden = Boolean(stage) || !unused.length;
    list.replaceChildren(...bindings.map(rule => {
      const row = document.createElement("li");
      row.dataset.property = rule.property;
      const title = document.createElement("strong");
      title.textContent = `${bindingLabels[rule.property]} · ${modes[rule.mode]}`;
      const info = document.createElement("span");
      info.textContent = rule.source ? mimicSourceLabel(rule.source) : "Unbound";
      const fallback = document.createElement("span");
      fallback.textContent = `Default ${displayValue(rule.property, rule.default)}`;
      const actions = document.createElement("div");
      actions.className = "actions";
      for (const [label, id, run] of [
        ["Edit", "edit", () => begin(rule, rule)],
        ["Remove", "remove", () => {
          cancel();
          commit(bindings.filter(other => other !== rule), "remove Mimic presentation binding");
          get("add-binding").focus();
        }],
      ]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `mimic-binding-${id}`;
        button.setAttribute("aria-label", `${label} ${bindingLabels[rule.property].toLowerCase()} binding`);
        button.textContent = label;
        button.addEventListener("click", run);
        actions.append(button);
      }
      row.append(title, info, fallback, actions);
      return row;
    }));
  }

  function displayValue(property, value) {
    if (property === "visible") return value ? "Shown" : "Hidden";
    if (property === "text" && !value) return "(empty text)";
    return String(value);
  }

  function syncSource() {
    get("rule-source-current").textContent = stage.source ? mimicSourceLabel(stage.source) : "Unbound";
    get("rule-clear-source").disabled = !stage.source;
  }

  function sourceChoices() {
    if (!stage) return;
    available = findMimicSources(documentNow(), get("rule-source-search").value, get("rule-source-kind").value);
    const options = get("rule-source-options");
    options.replaceChildren(...available.map(({ label }, index) => new Option(label, String(index))));
    options.selectedIndex = available.length ? 0 : -1;
    get("rule-bind-source").disabled = !available.length;
  }

  function numberRows() {
    for (const [index, row] of [...rows.children].entries()) {
      row.dataset.bandIndex = String(index);
      row.querySelector("legend").textContent = `Band ${index + 1}`;
      row.querySelector(".mimic-remove-band").disabled = rows.children.length <= 1;
    }
    get("rule-add-band").disabled = rows.children.length >= 8;
  }

  function bandRow(band) {
    const row = document.createElement("li");
    row.innerHTML = `<fieldset><legend></legend>
      <div class="mimic-fields">
        <label class="mimic-field">From <input class="mimic-band-from" type="text" spellcheck="false"></label>
        <label class="mimic-field">To <input class="mimic-band-to" type="text" spellcheck="false"></label>
      </div>
      <button type="button" class="mimic-remove-band">Remove range</button>
    </fieldset>`;
    row.querySelector(".mimic-band-from").value = band.from ?? "";
    row.querySelector(".mimic-band-to").value = band.to ?? "";
    const field = makeValue(stage.property, "", "Band value", band.value);
    field.querySelector("textarea, input, select").classList.add("mimic-band-value");
    const remove = row.querySelector(".mimic-remove-band");
    remove.before(field);
    remove.addEventListener("click", () => {
      endPreview();
      report();
      const next = row.nextElementSibling ?? row.previousElementSibling;
      row.remove();
      numberRows();
      next?.querySelector("input").focus();
    });
    rows.append(row);
    numberRows();
    return row;
  }

  function showMode() {
    for (const mode of ["ranges", "number", "linear"]) get(`rule-${mode}`).hidden = get("rule-mode").value !== mode;
  }

  function begin(rule, original) {
    if (!selected) return;
    cancel();
    stage = { property: rule.property, source: rule.source, original };
    form.hidden = false;
    get("binding-add").hidden = true;
    get("rule-heading").textContent = `${bindingLabels[rule.property]} binding`;
    const allowed = rule.property === "text" ? ["ranges", "number"] : [rule.mode];
    get("rule-mode").replaceChildren(...allowed.map(mode => new Option(modes[mode], mode)));
    get("rule-mode").value = rule.mode;
    get("rule-default-field").replaceChildren(makeValue(rule.property, "mimic-rule-default", "Default", rule.default));
    get("rule-source-kind").value = rule.source?.kind ?? "output";
    get("rule-source-search").value = "";
    get("rule-source-picker").open = false;
    syncSource();
    rows.replaceChildren();
    if (!offset(rule.property)) {
      const starter = initialRule(selected, rule.property);
      for (const band of rule.bands ?? starter.bands) bandRow(band);
    }
    for (const [field, fallback] of Object.entries({ precision: 2, unit: "", minimum: "0", maximum: "1", start: 0, end: 100 })) {
      get(`rule-${field}`).value = rule[field] ?? fallback;
    }
    get("rule-preview-value").value = "1";
    showMode();
    get("rule-default").focus();
  }

  function typed(field) {
    if (stage.property === "visible") return field.value === "true";
    if (offset(stage.property)) return field.valueAsNumber;
    return field.value;
  }

  function readRule() {
    const { property, source } = stage;
    const mode = get("rule-mode").value;
    const code = { property, mode, default: typed(get("rule-default")), ...(source ? { source } : {}) };
    if (mode === "ranges") code.bands = [...rows.children].map(row => {
      const from = row.querySelector(".mimic-band-from").value;
      const to = row.querySelector(".mimic-band-to").value;
      return { ...(from ? { from } : {}), ...(to ? { to } : {}), value: typed(row.querySelector(".mimic-band-value")) };
    });
    else if (mode === "number") {
      code.precision = get("rule-precision").valueAsNumber;
      const unit = get("rule-unit").value;
      if (unit || stage.original?.unit === "") code.unit = unit;
    } else {
      code.minimum = get("rule-minimum").value;
      code.maximum = get("rule-maximum").value;
      code.start = get("rule-start").valueAsNumber;
      code.end = get("rule-end").valueAsNumber;
    }
    return validateMimicBinding(code, selected.kind);
  }

  function candidate(rule) {
    const previous = selected.bindings ?? [];
    return previous.some(binding => binding.property === rule.property)
      ? previous.map(binding => binding.property === rule.property ? rule : binding) : [...previous, rule];
  }

  function tryPreview(useReading) {
    if (!stage) return;
    try {
      const rule = readRule();
      if (useReading && !rule.source) throw new Error("Choose a rule source before trying a reading.");
      const reading = useReading ? { status: "current", value: decimal(get("rule-preview-value").value, "Trial reading") } : null;
      preview({ id: selected.id, bindings: candidate(rule), source: rule.source, reading });
      const result = evaluateMimicBinding(rule, reading);
      get("rule-preview-result").textContent = `${useReading ? "Trial result" : "Default"} · ${displayValue(rule.property, result.value)}`;
      get("rule-stop-preview").disabled = false;
      report();
    } catch (error) {
      endPreview();
      report(error.message);
    }
  }

  get("add-binding").addEventListener("click", () => {
    if (selected && get("binding-property").value) begin(initialRule(selected, get("binding-property").value));
  });
  get("rule-cancel").addEventListener("click", () => {
    const property = stage?.property;
    cancel();
    const row = [...list.children].find(row => row.dataset.property === property);
    (row?.querySelector(".mimic-binding-edit") ?? get("add-binding")).focus();
  });
  get("rule-mode").addEventListener("change", () => { showMode(); endPreview(); });
  form.addEventListener("input", event => {
    if (event.target.closest("#mimic-rule-source-picker")) return;
    endPreview();
    report();
  });
  form.addEventListener("change", event => {
    if (event.target.matches("select") && !event.target.closest("#mimic-rule-source-picker")) {
      endPreview();
      report();
    }
  });
  get("rule-source-picker").addEventListener("toggle", () => { if (get("rule-source-picker").open) sourceChoices(); });
  get("rule-source-kind").addEventListener("change", sourceChoices);
  get("rule-source-search").addEventListener("input", sourceChoices);
  get("rule-bind-source").addEventListener("click", () => {
    const source = available[get("rule-source-options").selectedIndex]?.source;
    if (!stage || !source || !mimicSource(documentNow(), source)) return;
    stage.source = source;
    syncSource();
    endPreview();
  });
  get("rule-clear-source").addEventListener("click", () => {
    if (!stage) return;
    stage.source = undefined;
    syncSource();
    endPreview();
  });
  get("rule-add-band").addEventListener("click", () => {
    if (!stage || rows.children.length >= 8) return;
    endPreview();
    report();
    const lower = rows.lastElementChild?.querySelector(".mimic-band-to").value || "";
    const value = typed(get("rule-default"));
    bandRow({ from: lower, value }).querySelector("input").focus();
  });
  get("rule-preview").addEventListener("click", () => tryPreview(true));
  get("rule-preview-default").addEventListener("click", () => tryPreview(false));
  get("rule-stop-preview").addEventListener("click", endPreview);
  get("rule-apply").addEventListener("click", () => {
    if (!stage) return;
    try {
      const rule = readRule();
      commit(candidate(rule), stage.original ? "edit Mimic presentation binding" : "add Mimic presentation binding");
      cancel();
      const row = [...list.children].find(row => row.dataset.property === rule.property);
      row?.querySelector(".mimic-binding-edit").focus();
    } catch (error) {
      report(error.message);
    }
  });
  form.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    get("rule-cancel").click();
  });

  return { sync, cancel, endPreview };
}
