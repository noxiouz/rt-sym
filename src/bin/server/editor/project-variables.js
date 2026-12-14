import { identifierLabel, validVariableName } from "./model.js";

const element = (tag, text) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};

const numberText = (value) => Object.is(value, -0) ? "-0" : String(value);

export function projectVariablesEditor({ dialog, context, modifyDraft, editRun, pathLabel, updateControls, protectKeys }) {
  const list = dialog.querySelector("#project-variable-list");
  const status = dialog.querySelector("#project-variables-status");
  const add = dialog.querySelector("#add-project-variable");
  const nameField = dialog.querySelector("#new-project-variable-name");
  const valueField = dialog.querySelector("#new-project-variable-value");
  let source = null;
  let returnFocus = null;
  let pending = false;
  let rows = new Map();

  function report(text, error = false) {
    status.textContent = text;
    status.toggleAttribute("data-error", error);
    if (error) status.scrollIntoView({ block: "nearest" });
  }

  function valuesOf({ model, snapshot }) {
    return (snapshot ? snapshot.project_variables : model.project_variables) ?? {};
  }

  function update() {
    if (!dialog.open) {
      if (returnFocus && (!returnFocus.isConnected || !returnFocus.disabled)) {
        if (document.activeElement === document.body || dialog.contains(document.activeElement)) {
          returnFocus.focus({ preventScroll: true });
        }
        returnFocus = null;
      }
      return;
    }
    const current = context();
    const { snapshot, busy } = current;
    const values = valuesOf(current);
    const names = Object.keys(values).sort();
    if (rows.size !== names.length || names.some(name => !rows.has(name))) {
      rows = new Map(names.map((name, index) => [name, createRow(name, values[name], index)]));
      list.replaceChildren(...Array.from(rows.values(), row => row.form));
    }
    const blocked = snapshot?.project_variable_blockers ?? {};
    const locked = busy || pending || Boolean(snapshot && snapshot.mode !== "paused");
    add.hidden = Boolean(snapshot);
    for (const control of add.elements) control.disabled = locked;
    for (const [name, row] of rows) {
      const value = values[name];
      const blocker = Object.hasOwn(blocked, name) ? blocked[name] : null;
      const generation = snapshot?.generation;
      if (!Object.is(row.last, value) || row.generation !== generation || (snapshot && (blocker || snapshot.mode !== "paused"))) {
        const confirmed = numberText(value);
        if (row.field.value !== confirmed) row.field.value = confirmed;
      }
      row.last = value;
      row.generation = generation;
      row.field.readOnly = locked || Boolean(blocker);
      row.apply.disabled = row.field.readOnly;
      row.remove.hidden = Boolean(snapshot);
      row.remove.disabled = locked;
      row.note.textContent = blocker ? blocker.kind === "frozen"
        ? `${pathLabel(blocker.instance)} / ${identifierLabel(blocker.member)} is held by ${pathLabel(blocker.frozen_by)}.`
        : `${pathLabel(blocker.instance)} / ${identifierLabel(blocker.member)} is fixed for this run.`
        : snapshot?.mode === "running" ? "Pause the run to edit." : "";
      row.note.hidden = !row.note.textContent;
    }
  }

  function createRow(name, value, index) {
    const form = element("form");
    form.className = "project-variable-row";
    form.method = "post";
    const label = element("label", identifierLabel(name));
    const field = element("input");
    field.type = "number";
    field.step = "any";
    field.required = true;
    field.value = numberText(value);
    field.dataset.variableName = name;
    label.append(field);
    const apply = element("button", "Apply");
    apply.type = "submit";
    apply.setAttribute("aria-label", `Apply ${identifierLabel(name)}`);
    const remove = element("button", "Delete");
    remove.type = "button";
    remove.setAttribute("aria-label", `Delete ${identifierLabel(name)}`);
    const note = element("p");
    note.className = "project-variable-note";
    note.id = `project-variable-note-${index}`;
    field.setAttribute("aria-describedby", note.id);
    const row = { form, field, apply, remove, note, last: value };
    form.append(label, apply, remove, note);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (apply.disabled || !dialog.open || pending) return;
      const value = field.valueAsNumber;
      if (!Number.isFinite(value)) {
        report("Enter a finite value.", true);
        return;
      }
      const current = context();
      if (!Object.hasOwn(valuesOf(current), name) || Object.is(valuesOf(current)[name], value)) return;
      pending = true;
      update();
      try {
        if (current.snapshot) await editRun(name, value, current.snapshot.generation);
        else modifyDraft(name, value, false);
        if (dialog.open) report(`Updated ${identifierLabel(name)}.`);
      } catch (error) {
        if (dialog.open) {
          field.value = numberText(valuesOf(context())[name]);
          report(error.message, true);
        }
      } finally {
        pending = false;
        update();
        if (dialog.open && source && !field.readOnly) field.focus({ preventScroll: true });
      }
    });
    remove.addEventListener("click", () => {
      if (remove.disabled || !dialog.open || context().snapshot) return;
      try {
        modifyDraft(name, undefined, false);
        update();
        nameField.focus();
        report(`Deleted ${identifierLabel(name)}.`);
      } catch (error) {
        report(error.message, true);
      }
    });
    return row;
  }

  add.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!dialog.open || context().snapshot || context().busy) return;
    const name = nameField.value;
    const value = valueField.valueAsNumber;
    if (!validVariableName(name) || !Number.isFinite(value)) {
      report("Enter an exact nonempty name and a finite value.", true);
      return;
    }
    try {
      modifyDraft(name, value, true);
      add.reset();
      update();
      nameField.focus();
      report(`Added ${identifierLabel(name)}.`);
    } catch (error) {
      report(error.message, true);
    }
  });

  dialog.addEventListener("keydown", protectKeys);
  dialog.querySelector("#close-project-variables").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    returnFocus = source;
    source = null;
    updateControls();
  });

  return {
    open(origin) {
      if (dialog.open || pending) return;
      source = origin;
      report("");
      add.reset();
      rows.clear();
      list.replaceChildren();
      dialog.showModal();
      update();
      updateControls();
      if (!context().snapshot) nameField.focus();
    },
    update,
  };
}
