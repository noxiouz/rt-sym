import { definitionUses, entries, identifierLabel, setEntry } from "./model.js";
import { definitionUsesView } from "./definition-preview.js";

const declarationLabels = {
  inputs: { name: "input" },
  outputs: { name: "output" },
  parameters: { name: "parameter", value: "default value" },
  initial_state: { name: "state", value: "initial value" },
};

export function equationEditor({ canEdit, draftState, validate, apply, updateControls }) {
  const dialog = document.getElementById("equation-dialog");
  const form = document.getElementById("equation-form");
  const title = document.getElementById("equation-title");
  const shared = document.getElementById("equation-shared");
  const definitionId = document.getElementById("equation-id");
  const source = document.getElementById("equation-source");
  const save = document.getElementById("equation-save");
  const status = document.getElementById("equation-status");
  const groups = [...form.querySelectorAll("[data-field]")];
  let active = null;

  function report(text = "", error = false) {
    status.textContent = text;
    status.toggleAttribute("data-error", error);
  }

  function changed() {
    if (!active) return;
    active.validation?.abort();
    active.validation = null;
    save.disabled = false;
    report();
    for (const field of form.querySelectorAll("[aria-invalid]")) {
      field.removeAttribute("aria-invalid");
    }
  }

  function finish(focus = active?.origin) {
    active?.validation?.abort();
    active = null;
    dialog.close();
    updateControls();
    focus?.focus();
  }

  document.getElementById("equation-cancel").addEventListener("click", () => finish());
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    finish();
  });
  form.addEventListener("input", changed);

  function field(kind, value) {
    const control = document.createElement("input");
    control.dataset.part = kind;
    control.type = kind === "name" ? "text" : "number";
    control.placeholder = kind === "name" ? "Name" : value;
    if (kind === "value") control.step = "any";
    control.autocomplete = "off";
    control.autocapitalize = "off";
    control.spellcheck = false;
    return control;
  }

  function labelRow(row, index, labels) {
    const description = `${labels.name[0].toUpperCase()}${labels.name.slice(1)} ${index + 1}`;
    row.querySelector('[data-part="name"]').setAttribute("aria-label", `${description} name`);
    row.querySelector('[data-part="value"]')?.setAttribute("aria-label", `${description} ${labels.value}`);
    row.querySelector(".equation-remove").setAttribute("aria-label", `Remove ${labels.name} ${index + 1}`);
  }

  function addRow(group, name = "", value) {
    const rows = group.querySelector(".equation-rows");
    const labels = declarationLabels[group.dataset.field];
    const row = document.createElement("div");
    row.className = "equation-row";
    const input = field("name");
    input.value = name;
    row.append(input);
    if (labels.value) {
      const number = field("value", labels.value === "initial value" ? "Initial" : "Default");
      number.value = value === undefined ? "" : Object.is(value, -0) ? "-0" : String(value);
      row.append(number);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "equation-remove";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => {
      const neighbor = row.nextElementSibling ?? row.previousElementSibling;
      row.remove();
      [...rows.children].forEach((remaining, index) => labelRow(remaining, index, labels));
      changed();
      (neighbor?.querySelector("input") ?? group.querySelector(".equation-add")).focus();
    });
    row.append(remove);
    labelRow(row, rows.children.length, labels);
    rows.append(row);
    return input;
  }

  for (const group of groups) {
    group.querySelector(".equation-add").addEventListener("click", () => {
      changed();
      addRow(group).focus();
    });
  }

  function open(origin, id = null) {
    if (!canEdit() || dialog.open) return;
    const draft = draftState();
    const original = id === null ? null : draft.model.definitions[id];
    title.textContent = original ? "Edit equation definition" : "New equation block";
    shared.hidden = !original;
    if (original) {
      shared.replaceChildren("Changes apply to all instances of this definition.",
        definitionUsesView(id, definitionUses(draft.model, id)));
    }
    definitionId.value = original ? identifierLabel(id) : "";
    definitionId.readOnly = Boolean(original);
    const originalSource = original?.source ?? "";
    source.value = originalSource;
    active = {
      origin, id, draft, originalSource, displayedSource: source.value, validation: null,
    };
    changed();
    for (const group of groups) {
      const key = group.dataset.field;
      group.querySelector(".equation-rows").replaceChildren();
      const values = original?.[key];
      if (Array.isArray(values)) {
        for (const name of values) addRow(group, name);
      } else if (values) {
        for (const [name, value] of entries(values)) addRow(group, name, value);
      }
    }
    dialog.showModal();
    updateControls();
    (original ? source : definitionId).focus();
  }

  function reject(text, control) {
    const error = new Error(text);
    error.control = control;
    throw error;
  }

  function readDefinition(session) {
    const definition = {
      kind: "equation",
      source: source.value === session.displayedSource ? session.originalSource : source.value,
    };
    for (const group of groups) {
      const key = group.dataset.field;
      const labels = declarationLabels[key];
      const names = new Set();
      const values = labels.value ? {} : [];
      for (const row of group.querySelector(".equation-rows").children) {
        const input = row.querySelector('[data-part="name"]');
        const name = input.value;
        if (!name.trim()) reject(`Enter a name for this ${labels.name}.`, input);
        if (names.has(name)) reject(`Duplicate ${labels.name} name ${JSON.stringify(name)}.`, input);
        names.add(name);
        if (labels.value) {
          const number = row.querySelector('[data-part="value"]');
          if (!Number.isFinite(number.valueAsNumber)) {
            reject(`Enter a finite ${labels.value} for ${JSON.stringify(name)}.`, number);
          }
          setEntry(values, name, number.valueAsNumber);
        } else {
          values.push(name);
        }
      }
      definition[key] = values;
    }
    return definition;
  }

  function sourceDiagnostic(message) {
    const line = Number(message.match(/^equation definition "(?:[^"\\]|\\.)*", line (\d+)(?:[:,])/)?.[1]);
    const lines = source.value.split("\n");
    if (!(line >= 1 && line <= lines.length)) return;
    const start = lines.slice(0, line - 1).reduce((offset, text) => offset + text.length + 1, 0);
    source.setAttribute("aria-invalid", "true");
    source.focus();
    source.setSelectionRange(start, start + lines[line - 1].length);
  }

  const currentDraft = (session) => {
    const { model, revision } = draftState();
    return canEdit() && model === session.draft.model && revision === session.draft.revision;
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const session = active;
    if (!session || session.validation) return;
    if (!currentDraft(session)) {
      report("The draft changed. Reopen the equation form.", true);
      return;
    }
    changed();
    const id = session.id ?? definitionId.value;
    const draft = session.draft.model;
    let definition;
    try {
      if (session.id === null) {
        if (!id.trim()) reject("Enter a definition ID.", definitionId);
        if (Object.hasOwn(draft.definitions, id)) reject("Choose a unique definition ID.", definitionId);
      }
      definition = readDefinition(session);
    } catch (error) {
      report(error.message, true);
      error.control?.setAttribute("aria-invalid", "true");
      error.control?.focus();
      return;
    }

    const proposed = { ...draft, definitions: { ...draft.definitions } };
    setEntry(proposed.definitions, id, definition);
    const validation = new AbortController();
    session.validation = validation;
    save.disabled = true;
    report("Checking definition…");
    try {
      await validate(proposed, id, validation.signal);
      if (active !== session || session.validation !== validation) return;
      if (!currentDraft(session)) {
        report("The draft changed. Reopen the equation form.", true);
        return;
      }
      finish(apply(id, definition, session.origin));
    } catch (error) {
      if (active !== session || session.validation !== validation) return;
      const text = error.name === "TimeoutError" ? "Validation timed out. Save again to retry."
        : error instanceof TypeError ? "Could not reach the server. Save again to retry."
        : error.message;
      report(text, true);
      sourceDiagnostic(text);
    } finally {
      if (active === session && session.validation === validation) {
        session.validation = null;
        save.disabled = false;
      }
    }
  });

  return { open };
}
