import {
  checkSampledSignalEdit, identifierLabel, sampledSignalDefinition, sampledSignalMode, sampledSignalRows,
} from "./model.js";

const triangle = "0, 0\n0.5, 1\n1, 0";
const decimal = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;

export function parseSampledSignal(text) {
  const rows = [];
  text.split(/\r\n?|\n/).forEach((line, index) => {
    const entry = line.trim();
    if (!entry) return;
    const fields = entry.includes(",") ? entry.split(",").map((field) => field.trim()) : entry.split(/\s+/);
    const label = `Line ${index + 1}`;
    if (fields.length > 2) throw new Error(`${label} must contain one time and one value.`);
    const read = (index, field) => {
      const token = fields[index] ?? "";
      const number = Number(token);
      const roundedToZero = number === 0 && /[1-9]/.test(token.split(/[eE]/, 1)[0]);
      if (!decimal.test(token) || !Number.isFinite(number) || roundedToZero) {
        throw new Error(`${label} ${field} must be a representable finite number.`);
      }
      return number;
    };
    const time = read(0, "time");
    const value = read(1, "value");
    if (rows.length && time <= rows.at(-1)[0]) {
      throw new Error(`${label} time must be greater than the previous time.`);
    }
    rows.push([time, value]);
  });
  if (!rows.length) throw new Error("Enter at least one time/value pair.");
  return rows;
}

export function sampledSignalEditor({ canEdit, draftState, apply, updateControls }) {
  const byId = (id) => document.getElementById(id);
  const dialog = byId("sampled-dialog");
  const form = byId("sampled-form");
  const definitionId = byId("sampled-id");
  const modes = [...byId("sampled-mode").querySelectorAll("input")];
  const table = byId("sampled-table");
  const status = byId("sampled-status");
  let active = null;

  function report(text = "", control) {
    status.textContent = text;
    status.toggleAttribute("data-error", Boolean(text));
    for (const field of [definitionId, table, ...modes]) field.removeAttribute("aria-invalid");
    control?.setAttribute("aria-invalid", "true");
    control?.focus();
  }

  function finish(focus = active?.origin) {
    active = null;
    dialog.close();
    updateControls();
    focus?.focus();
  }

  byId("sampled-cancel").addEventListener("click", () => finish());
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    finish();
  });
  form.addEventListener("input", () => report());

  function open(origin, id = null) {
    if (!canEdit() || dialog.open) return;
    const draft = draftState();
    const original = id === null ? null : draft.model.definitions[id];
    byId("sampled-title").textContent = original ? "Edit Sampled Signal" : "New Sampled Signal";
    byId("sampled-shared").hidden = !original;
    definitionId.value = original ? identifierLabel(id) : "";
    definitionId.readOnly = Boolean(original);
    const interpolation = original ? original.parameters.interpolation : 0;
    for (const option of modes) option.checked = Number(option.value) === interpolation;
    const number = (value) => Object.is(value, -0) ? "-0" : String(value);
    table.value = original
      ? sampledSignalRows(original.parameters).map(([time, value]) => `${number(time)}, ${number(value)}`).join("\n")
      : triangle;
    active = { origin, id, draft, original };
    report();
    dialog.showModal();
    updateControls();
    table.setSelectionRange(0, 0);
    table.scrollTop = 0;
    (original ? table : definitionId).focus();
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!active) return;
    const { model, revision } = draftState();
    if (!canEdit() || model !== active.draft.model || revision !== active.draft.revision) {
      report("The draft changed. Reopen the Sampled Signal form.");
      return;
    }
    const id = active.id ?? definitionId.value;
    let control = definitionId;
    let definition;
    try {
      if (active.id === null && (!id.trim() || Object.hasOwn(model.definitions, id))) {
        throw new Error("Enter a unique definition ID.");
      }
      const chosen = modes.find((option) => option.checked);
      control = chosen ?? modes[0];
      const selected = chosen ? Number(chosen.value) : undefined;
      const previous = active.original?.parameters.interpolation;
      const interpolation = selected === previous ? previous : selected;
      sampledSignalMode(interpolation);
      control = table;
      definition = sampledSignalDefinition(parseSampledSignal(table.value), interpolation);
      if (active.original) {
        checkSampledSignalEdit(model, id, active.original.parameters, definition.parameters);
      }
    } catch (error) {
      report(error.message, control);
      return;
    }
    finish(apply(id, definition, active.origin));
  });
  return { open };
}
