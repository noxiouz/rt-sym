import { coefficientEntries, identifierLabel, setEntry, transferDefinition } from "./model.js";

const decimal = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;

export function coefficientList(text, label) {
  let input = text.trim();
  if (input.startsWith("[") && input.endsWith("]")) input = input.slice(1, -1).trim();
  if (!input) throw new Error(`Enter at least one ${label} coefficient.`);
  return input.split(",").map((token, index) => {
    const coefficient = token.trim();
    const number = Number(coefficient);
    const roundedToZero = number === 0 && /[1-9]/.test(coefficient.split(/[eE]/, 1)[0]);
    if (!decimal.test(coefficient) || !Number.isFinite(number) || roundedToZero) {
      throw new Error(`${label} coefficient ${index + 1} must be a representable finite number.`);
    }
    return number;
  });
}

export function transferEditor({ canEdit, draftState, validate, apply, updateControls }) {
  const byId = (id) => document.getElementById(id);
  const dialog = byId("transfer-dialog");
  const form = byId("transfer-form");
  const definitionId = byId("transfer-id");
  const numerator = byId("transfer-numerator");
  const denominator = byId("transfer-denominator");
  const save = byId("transfer-save");
  const status = byId("transfer-status");
  let active = null;

  function report(text = "", error = false) {
    status.textContent = text;
    status.toggleAttribute("data-error", error);
  }

  function changed() {
    active?.validation?.abort();
    if (active) active.validation = null;
    save.disabled = false;
    report();
    for (const control of [definitionId, numerator, denominator]) control.removeAttribute("aria-invalid");
  }

  function finish(focus = active?.origin) {
    active?.validation?.abort();
    active = null;
    dialog.close();
    updateControls();
    focus?.focus();
  }

  byId("transfer-cancel").addEventListener("click", () => finish());
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    finish();
  });
  form.addEventListener("input", changed);

  function open(origin, id = null) {
    if (!canEdit() || dialog.open) return;
    const draft = draftState();
    const original = id === null ? null : draft.model.definitions[id];
    byId("transfer-title").textContent = original ? "Edit Transfer Function" : "New Transfer Function";
    byId("transfer-shared").hidden = !original;
    definitionId.value = original ? identifierLabel(id) : "";
    definitionId.readOnly = Boolean(original);
    const list = (prefix) => coefficientEntries(original.parameters, prefix)
      .map(([, value]) => Object.is(value, -0) ? "-0" : String(value)).join(", ");
    numerator.value = original ? list("b") : "1";
    denominator.value = original ? list("a") : "1, 1";
    active = { origin, id, draft, original, validation: null };
    changed();
    dialog.showModal();
    updateControls();
    (original ? numerator : definitionId).focus();
  }

  function currentDraft(session) {
    const { model, revision } = draftState();
    return canEdit() && model === session.draft.model && revision === session.draft.revision;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const session = active;
    if (!session || session.validation) return;
    if (!currentDraft(session)) {
      report("The draft changed. Reopen the Transfer Function form.", true);
      return;
    }
    changed();
    const id = session.id ?? definitionId.value;
    const model = session.draft.model;
    let control = definitionId;
    let definition;
    try {
      if (session.id === null && (!id.trim() || Object.hasOwn(model.definitions, id))) {
        throw new Error("Enter a unique definition ID.");
      }
      control = numerator;
      const b = coefficientList(numerator.value, "Numerator");
      control = denominator;
      const a = coefficientList(denominator.value, "Denominator");
      definition = transferDefinition(b, a, session.original?.initial_state);
    } catch (error) {
      report(error.message, true);
      control.setAttribute("aria-invalid", "true");
      control.focus();
      return;
    }
    const proposed = { ...model, definitions: { ...model.definitions } };
    setEntry(proposed.definitions, id, definition);
    const validation = new AbortController();
    session.validation = validation;
    save.disabled = true;
    report("Checking definition…");
    try {
      await validate(proposed, id, validation.signal);
      if (active !== session || session.validation !== validation) return;
      if (!currentDraft(session)) {
        report("The draft changed. Reopen the Transfer Function form.", true);
        return;
      }
      finish(apply(id, definition, session.origin));
    } catch (error) {
      if (active !== session || session.validation !== validation) return;
      report(error.name === "TimeoutError" ? "Validation timed out. Save again to retry."
        : error instanceof TypeError ? "Could not reach the server. Save again to retry."
        : error.message, true);
    } finally {
      if (active === session && session.validation === validation) {
        session.validation = null;
        save.disabled = false;
      }
    }
  });
  return { open };
}
