import { findMimicSources, mimicSource, mimicSourceLabel } from "./bindings.js";
import { pumpCheckLimit } from "./model.js";

export function createDiagnosticsEditor(root, { documentNow, commit }) {
  root.innerHTML = `
    <summary>Pump diagnostics</summary>
    <label class="mimic-field">Check <select id="mimic-diagnostics-row"></select></label>
    <div class="actions">
      <button id="mimic-diagnostics-add" type="button">Add check</button>
      <button id="mimic-diagnostics-up" type="button">Move up</button>
      <button id="mimic-diagnostics-down" type="button">Move down</button>
      <button id="mimic-diagnostics-remove" type="button">Remove check</button>
    </div>
    <div id="mimic-diagnostics-fields">
      <label class="mimic-field">Label <input id="mimic-diagnostics-label" type="text"></label>
      <label class="mimic-field">Blocked summary <input id="mimic-diagnostics-block-text" type="text"></label>
      <label class="mimic-field">Pass at <select id="mimic-diagnostics-pass"><option>1</option><option>0</option></select></label>
      <label><input id="mimic-diagnostics-when" type="checkbox"> Apply only when a prerequisite matches</label>
      <label id="mimic-diagnostics-when-fields" class="mimic-field">Apply at
        <select id="mimic-diagnostics-expected"><option>1</option><option>0</option></select></label>
      <label><input id="mimic-diagnostics-context" type="checkbox"> Show a contextual reading</label>
      <div id="mimic-diagnostics-context-fields" class="mimic-fields">
        <label class="mimic-field">Reading label <input id="mimic-diagnostics-context-label" type="text"></label>
        <label class="mimic-field">Unit <input id="mimic-diagnostics-unit" type="text"></label>
      </div>
    </div>
    <div id="mimic-diagnostics-picker">
      <label class="mimic-field">Bind output for <select id="mimic-diagnostics-target"></select></label>
      <p id="mimic-diagnostics-source"></p>
      <label class="mimic-field">Find source <input id="mimic-diagnostics-search" type="search" autocomplete="off"></label>
      <select id="mimic-diagnostics-results" size="4" aria-label="Matching diagnostic outputs"></select>
      <div class="actions">
        <button id="mimic-diagnostics-bind" type="button">Use selected source</button>
        <button id="mimic-diagnostics-clear" type="button">Clear source</button>
      </div>
    </div>
    <button id="mimic-diagnostics-save" type="button">Save diagnostics</button>
    <p id="mimic-diagnostics-status" role="status"></p>`;
  const get = id => root.querySelector(`#mimic-diagnostics-${id}`);
  const selectedSource = () => choices[get("results").selectedIndex]?.source;
  const status = text => { get("status").textContent = text; };
  let item;
  let revision;
  let staged;
  let selected = 0;
  let choices = [];
  const row = () => staged?.checks[selected];
  const owner = () => {
    const target = get("target").value;
    if (target === "command") return staged;
    if (target === "check") return row();
    return row()?.[target];
  };
  const source = () => get("target").value === "command" ? staged.command : owner()?.source;

  function showBinding() {
    const binding = source();
    get("source").textContent = binding ? mimicSourceLabel(binding) : "Unbound";
    get("clear").disabled = !binding;
    get("bind").disabled = !owner() || !selectedSource();
  }

  function search() {
    if (!staged || !root.open || root.hidden) return;
    choices = findMimicSources(documentNow(), get("search").value, "output");
    get("results").replaceChildren(...choices.map(({ label }, index) => new Option(label, index)));
    showBinding();
  }

  function showTargets(preferred = get("target").value) {
    const control = get("target");
    const check = row();
    control.replaceChildren(new Option("Pump command", "command"));
    if (check) control.add(new Option("Check", "check"));
    if (check?.when) control.add(new Option("Prerequisite", "when"));
    if (check?.context) control.add(new Option("Contextual reading", "context"));
    if ([...control.options].some(option => option.value === preferred)) control.value = preferred;
    showBinding();
  }

  function showRows() {
    const checks = staged.checks;
    get("row").replaceChildren(...checks.map(({ label }, index) => new Option(label || "Untitled check", index)));
    get("row").value = selected;
    get("row").disabled = get("remove").disabled = !checks.length;
    get("add").disabled = checks.length >= pumpCheckLimit;
    get("up").disabled = selected <= 0;
    get("down").disabled = selected + 1 >= checks.length;
  }

  function showRow(preferred) {
    const check = row();
    get("picker").hidden = get("fields").hidden = !check;
    get("save").disabled = !check && !item.diagnostics;
    if (check) {
      get("label").value = check.label;
      get("block-text").value = check.block_text ?? "";
      get("pass").value = check.pass_value;
      get("when").checked = Boolean(check.when);
      get("expected").value = check.when?.value ?? 1;
      get("context").checked = Boolean(check.context);
      get("context-label").value = check.context?.label ?? "";
      get("unit").value = check.context?.unit ?? "";
    }
    get("when-fields").hidden = !check?.when;
    get("context-fields").hidden = !check?.context;
    showRows();
    showTargets(preferred);
  }

  function save() {
    if (root.hidden || !item || get("save").disabled) return;
    try {
      if (staged.checks.length && [staged.command, ...staged.checks.flatMap(check => [check.source, check.when?.source, check.context?.source])]
          .some(binding => binding && !mimicSource(documentNow(), binding))) throw new Error("A bound output is no longer available.");
      commit(item, staged.checks.length ? staged : null);
      status(staged.checks.length ? "Diagnostics saved." : "Diagnostics removed.");
    } catch (error) {
      status(error.message);
    }
  }

  function update(next, nextRevision) {
    root.hidden = next?.kind !== "pump";
    const switched = next?.id !== item?.id;
    const changed = switched || revision !== nextRevision;
    item = next;
    revision = nextRevision;
    if (root.hidden) {
      root.open = false;
      staged = null;
      return;
    }
    if (!staged || changed) {
      staged = structuredClone(item.diagnostics ?? { checks: [] });
      selected = switched ? 0 : Math.max(0, Math.min(selected, staged.checks.length - 1));
      get("search").value = "";
      status("");
      showRow(switched ? "command" : undefined);
      search();
    }
  }

  function change(id, apply, event = "change") {
    get(id).addEventListener(event, () => {
      const check = row();
      if (root.hidden || !check) return;
      status("");
      apply(check, get(id));
    });
  }

  root.addEventListener("toggle", search);
  get("search").addEventListener("input", search);
  get("target").addEventListener("change", showBinding);
  get("results").addEventListener("change", showBinding);
  get("row").addEventListener("change", () => {
    selected = Number(get("row").value);
    showRow();
  });
  get("label").addEventListener("input", () => {
    if (!row()) return;
    row().label = get("label").value;
    get("row").selectedOptions[0].textContent = row().label || "Untitled check";
    status("");
  });
  change("block-text", (check, field) => {
    if (field.value) check.block_text = field.value;
    else delete check.block_text;
  }, "input");
  change("pass", (check, field) => { check.pass_value = Number(field.value); });
  change("when", (check, field) => {
    if (field.checked) check.when = { value: 1 };
    else delete check.when;
    showRow(field.checked ? "when" : "check");
  });
  change("expected", (check, field) => { check.when.value = Number(field.value); });
  change("context", (check, field) => {
    if (field.checked) check.context = { label: "" };
    else delete check.context;
    showRow(field.checked ? "context" : "check");
  });
  change("context-label", (check, field) => { check.context.label = field.value; }, "input");
  change("unit", (check, field) => {
    if (field.value) check.context.unit = field.value;
    else delete check.context.unit;
  }, "input");

  function bind(binding) {
    const target = owner();
    if (root.hidden || !target) return;
    const key = target === staged ? "command" : "source";
    if (binding) target[key] = binding;
    else delete target[key];
    status("");
    showBinding();
  }
  get("bind").addEventListener("click", () => { if (selectedSource()) bind(selectedSource()); });
  get("clear").addEventListener("click", () => bind(null));
  get("add").addEventListener("click", () => {
    if (root.hidden || staged.checks.length >= pumpCheckLimit) return;
    selected = staged.checks.length;
    staged.checks.push({ label: "", pass_value: 1 });
    status("");
    showRow("check");
    get("label").focus();
  });
  get("remove").addEventListener("click", () => {
    if (root.hidden || !row()) return;
    staged.checks.splice(selected, 1);
    selected = Math.max(0, Math.min(selected, staged.checks.length - 1));
    status("");
    showRow();
    (row() ? get("row") : get("add")).focus();
  });
  for (const [id, delta] of [["up", -1], ["down", 1]]) get(id).addEventListener("click", () => {
    if (root.hidden || get(id).disabled) return;
    const next = selected + delta;
    const checks = staged.checks;
    [checks[selected], checks[next]] = [checks[next], checks[selected]];
    selected = next;
    status("");
    showRows();
    if (get(id).disabled) get("row").focus();
  });
  get("save").addEventListener("click", save);
  return { update };
}
