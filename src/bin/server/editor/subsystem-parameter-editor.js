import { entries, identifierLabel, parameterOwner, prepareSubsystemParameters, subsystemParameterRows } from "./model.js";
import { occurrenceLabel, sharedOccurrences } from "./navigation.js";

const get = id => document.getElementById(id);
const node = (tag, text) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
};
const button = (label, action) => {
  const control = node("button", label);
  control.type = "button";
  control.addEventListener("click", action);
  return control;
};
const labelOf = ({instance, member}) => occurrenceLabel([instance, member]);
const sameTarget = (a, b) => a.instance === b.instance && a.member === b.member;
const numberText = value => Object.is(value, -0) ? "-0" : String(value);

export function subsystemParameterEditor({ isCurrent, apply, updateControls, protectKeys, rememberTap }) {
  const dialog = get("subsystem-parameter-dialog");
  const form = get("subsystem-parameter-form");
  const fields = get("subsystem-parameter-fields");
  const status = get("subsystem-parameter-status");
  const preview = get("subsystem-parameter-preview");
  const submit = get("subsystem-parameter-submit");
  const search = get("subsystem-parameter-find");
  let active = null;
  let returned = null;

  function report(message = "", error = false) {
    status.textContent = message;
    status.toggleAttribute("data-error", error);
    if (error) status.scrollIntoView({ block: "nearest" });
  }

  function syncStage() {
    fields.hidden = Boolean(active.preview);
    preview.hidden = !active.preview;
    get("subsystem-parameter-add").hidden = fields.hidden;
    get("subsystem-parameter-back").hidden = preview.hidden;
    submit.textContent = active.preview ? "Apply to all occurrences" : "Review changes";
  }

  function renderOccurrences() {
    const term = search.value.toLowerCase().trim();
    const { found } = active.occurrences;
    const matches = found.filter(path => occurrenceLabel(path).toLowerCase().includes(term));
    get("subsystem-parameter-occurrences").replaceChildren(...matches.slice(0, 32).map(path => node("li", occurrenceLabel(path))));
    get("subsystem-parameter-count").textContent =
      `Showing ${Math.min(32, matches.length)} of ${matches.length} matching occurrences${active.occurrences.truncated ? " in the available preview" : ""}.`;
  }

  function renderRow(row, focusName = false) {
    const box = node("fieldset");
    box.className = "subsystem-parameter-row";
    const legend = node("legend", "Exposed parameter");
    const name = node("input");
    name.required = !row.existing;
    name.autocomplete = "off";
    name.spellcheck = false;
    name.readOnly = row.existing;
    name.value = row.existing ? identifierLabel(row.name) : row.name;
    name.addEventListener("input", () => { row.name = name.value; report(); });
    const value = node("input");
    value.type = "number";
    value.step = "any";
    value.required = true;
    value.value = Number.isFinite(row.value) ? numberText(row.value) : "";
    value.addEventListener("input", () => { row.value = value.valueAsNumber; report(); });

    const caption = (text, control) => {
      const label = node("label", text);
      label.append(control);
      return label;
    };
    const header = node("div");
    header.className = "subsystem-parameter-controls";
    const remove = button("Remove parameter", () => {
      active.rows.splice(active.rows.indexOf(row), 1);
      box.remove();
      get("subsystem-parameter-add").focus();
    });
    header.append(caption("Name", name), caption("Default value", value), remove);

    const targets = node("ul");
    targets.className = "subsystem-parameter-targets";
    function showTargets() {
      targets.replaceChildren(...row.targets.map(target => {
        const item = node("li", labelOf(target));
        const detach = button("Detach", () => {
          row.targets.splice(row.targets.indexOf(target), 1);
          showTargets();
          chooser.focus();
        });
        detach.setAttribute("aria-label", `Detach ${labelOf(target)}`);
        item.append(detach);
        return item;
      }));
    }

    const chooser = node("select");
    const placeholder = node("option", "Choose a child parameter");
    placeholder.value = "";
    chooser.append(placeholder);
    active.choices.forEach((target,index) => {
      const option = node("option", labelOf(target));
      option.value = String(index);
      chooser.append(option);
    });
    const replace = node("input");
    replace.type = "checkbox";
    const replaceLabel = node("label");
    const replaceText = node("span");
    replaceLabel.className = "subsystem-parameter-replace";
    replaceLabel.append(replace, replaceText);
    const chosen = () => chooser.value === "" ? null : active.choices[Number(chooser.value)];
    const attach = button("Bind child", () => {
      const target = chosen();
      if (!target || (target.source && !replace.checked)) return;
      if (active.rows.some(row => row.targets.some(entry => sameTarget(entry, target)))) {
        report(`${labelOf(target)} already has a staged parent binding. Detach it first.`, true);
        return;
      }
      row.targets.push({instance:target.instance, member:target.member, replace: replace.checked});
      chooser.value = "";
      changeChoice();
      showTargets();
      report();
      chooser.focus();
    });
    const updateAttach = () => { attach.disabled = !chosen() || Boolean(chosen().source && !replace.checked); };
    function changeChoice() {
      const source = chosen()?.source;
      replaceLabel.hidden = !source;
      replace.checked = false;
      replaceText.textContent = source ? `Replace ${source}` : "";
      updateAttach();
    }
    chooser.addEventListener("change", changeChoice);
    replace.addEventListener("change", updateAttach);
    const actions = node("div");
    actions.className = "subsystem-parameter-controls";
    actions.append(caption("Child parameter", chooser), attach);
    box.append(legend, header, targets, actions, replaceLabel);
    fields.append(box);
    showTargets();
    changeChoice();
    if (focusName) name.focus();
  }

  search.addEventListener("input", renderOccurrences);
  search.addEventListener("keydown", event => {
    if (!event.isComposing && event.key === "Enter") event.preventDefault();
  });
  get("subsystem-parameter-add").addEventListener("click", () => {
    const row = {name:"", value:0, targets:[], existing:false};
    active.rows.push(row);
    renderRow(row, true);
  });
  get("subsystem-parameter-back").addEventListener("click", () => {
    active.preview = null;
    syncStage();
    report();
    submit.focus();
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!active || !isCurrent(active)) {
      report("The draft changed. Reopen this parameter editor.", true);
      return;
    }
    try {
      const plan = prepareSubsystemParameters(active.document, active.id, active.rows);
      if (!plan.changed) {
        report("No changes to apply.");
        return;
      }
      const occurrences = sharedOccurrences(active.document, active.id);
      const signature = JSON.stringify([plan, occurrences]);
      if (active.preview?.signature === signature) {
        rememberTap(event.submitter === submit ? active.tap : null);
        const context = active;
        close(false);
        apply(context, plan);
        return;
      }
      active.preview = {signature};
      active.occurrences = occurrences;
      get("subsystem-parameter-effect").textContent = plan.detached.length
        ? `Detached targets use their declaration defaults in every occurrence. ${plan.detached.map(target => `${labelOf(target)} = ${numberText(target.value)}`).join(", ")}.`
        : "The defaults and child bindings apply to every placement of this definition.";
      get("subsystem-parameter-summary").textContent = occurrences.truncated
        ? "All occurrences are affected. The preview is limited."
        : `Applies to all ${occurrences.found.length} ${occurrences.found.length === 1 ? "occurrence" : "occurrences"}.`;
      search.value = "";
      renderOccurrences();
      syncStage();
      report();
      search.focus();
    } catch (error) {
      report(error.message, true);
    }
  });
  submit.addEventListener("click", event => { if (active) active.tap = event; });
  dialog.addEventListener("keydown", protectKeys);
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  get("subsystem-parameter-cancel").addEventListener("click", event => { rememberTap(event); close(); });

  function close(restore = true) {
    returned = restore ? active?.origin : null;
    active = null;
    dialog.close();
    updateControls();
    returned?.focus({preventScroll:true});
    returned = null;
  }

  return {
    close,
    open(context) {
      const choices = entries(context.definition.graph.instances).flatMap(([instance, placed]) =>
        entries(context.document.definitions[placed.definition].parameters).map(([member]) => {
          const variable = parameterOwner(placed, member);
          const source = variable !== undefined ? `project reference ${identifierLabel(variable)}`
            : Object.hasOwn(placed.parameters, member) ? "the literal override" : "";
          return {instance,member,source};
        }));
      active = {...context, choices, preview:null,
        rows: subsystemParameterRows(context.definition).map(row => ({...row, existing:true}))};
      get("subsystem-parameter-context").textContent =
        `Definition ${identifierLabel(context.id)} · ${occurrenceLabel(context.path)}`;
      fields.replaceChildren();
      active.rows.forEach(row => renderRow(row));
      report();
      syncStage();
      dialog.showModal();
      updateControls();
      (fields.querySelector("input:not([readonly])") ?? get("subsystem-parameter-add")).focus();
    },
  };
}
