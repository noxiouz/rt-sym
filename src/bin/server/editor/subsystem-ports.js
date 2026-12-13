import {
  identifierLabel, portNames, prepareSubsystemPorts, sameSubsystemPortUses, subsystemPortRows,
} from "./model.js";
import { occurrenceLabel, sharedOccurrences } from "./navigation.js";

const pageSize = 24;
const sides = ["inputs", "outputs"];
const get = (id) => document.getElementById(id);
const title = (side) => side === "inputs" ? "Input" : "Output";
const node = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const button = (caption, action) => {
  const control = node("button", caption);
  control.type = "button";
  control.addEventListener("click", action);
  return control;
};

export function subsystemPortEditor({ isCurrent, apply, updateControls, protectKeys, rememberTap }) {
  const dialog = get("subsystem-ports-dialog");
  const form = get("subsystem-ports-form");
  const submit = get("subsystem-ports-submit");
  const filter = get("port-review-filter");
  const editFields = get("subsystem-ports-fields");
  const preview = get("subsystem-ports-preview");
  const cancel = get("subsystem-ports-cancel");
  const back = get("port-review-back");
  const more = get("port-review-more");
  const status = get("subsystem-ports-status");
  const addButtons = { inputs: get("add-port-input"), outputs: get("add-port-output") };
  let active = null;

  function report(message = "", error = false) {
    status.textContent = message;
    status.toggleAttribute("data-error", error);
  }

  function endpointLabel({ instance, port }) {
    return occurrenceLabel([instance, port]);
  }

  function endpointField(side, current, set) {
    const inputs = side === "inputs";
    const hint = inputs ? "Choose internal input" : "Choose internal output";
    const control = node("select");
    control.setAttribute("aria-label", inputs ? "Internal input target" : "Internal output source");
    control.append(node("option", current ? endpointLabel(current) : hint));
    control.addEventListener("focus", () => {
      const options = document.createDocumentFragment();
      const none = node("option", hint);
      none.value = "";
      options.append(none);
      for (const [index, endpoint] of active.endpoints[side].entries()) {
        const option = node("option", endpointLabel(endpoint));
        option.value = String(index);
        options.append(option);
      }
      control.replaceChildren(options);
      const index = active.endpoints[side].findIndex(({ instance, port }) =>
        instance === current?.instance && port === current?.port);
      control.value = index < 0 ? "" : String(index);
    }, { once: true });
    control.addEventListener("change", () => {
      set(control.value === "" ? null : active.endpoints[side][Number(control.value)]);
      report();
    });
    return control;
  }

  function addField(side, row, firstFocus = false) {
    const section = get(`port-${side}`);
    const box = node("fieldset", undefined, "exposed-port");
    if (row.original !== null) box.dataset.original = row.original;
    const noun = title(side);
    box.append(node("legend", row.original === null ? `New ${noun.toLowerCase()}`
      : `${noun} ${identifierLabel(row.original)}`));
    const label = node("label", `${noun} name`);
    const name = node("input");
    name.autocomplete = "off";
    name.spellcheck = false;
    name.value = /[\r\n]/u.test(row.name) ? identifierLabel(row.name) : row.name;
    name.addEventListener("input", () => { row.name = name.value; report(); });
    label.append(name);
    box.append(label);
    if (side === "inputs") {
      const bindings = node("div", undefined, "port-targets");
      function addTarget(slot, focus = false) {
        const line = node("div", undefined, "port-binding");
        const field = endpointField(side, slot.end, (next) => { slot.end = next; });
        line.append(field, button("Remove target", () => {
          const next = line.nextElementSibling ?? line.previousElementSibling;
          row.targets.splice(row.targets.indexOf(slot), 1);
          line.remove();
          (next?.querySelector("select") ?? add).focus();
          report();
        }));
        bindings.append(line);
        if (focus) field.focus();
      }
      const add = button("Add target", () => {
        const slot = { end: null };
        row.targets.push(slot);
        addTarget(slot, true);
      });
      for (const slot of row.targets) addTarget(slot);
      box.append(bindings, add);
    } else {
      box.append(endpointField(side, row.source, (next) => { row.source = next; }));
    }
    box.append(button(`Remove ${noun.toLowerCase()}`, () => {
      const next = box.nextElementSibling ?? box.previousElementSibling;
      active.rows[side].splice(active.rows[side].indexOf(row), 1);
      box.remove();
      (next?.querySelector("input") ?? addButtons[side]).focus();
      report();
    }));
    section.append(box);
    if (firstFocus) name.focus();
  }

  for (const side of sides) {
    addButtons[side].addEventListener("click", () => {
      const row = { original: null, name: "", ...(side === "inputs" ? { targets: [] } : { source: null }) };
      active.rows[side].push(row);
      addField(side, row, true);
      report();
    });
  }

  function showStep(review) {
    editFields.hidden = review;
    preview.hidden = !review;
    back.hidden = !review;
    submit.textContent = review ? "Apply to all occurrences" : "Review changes";
  }

  function showImpact() {
    const terms = filter.value.toLowerCase().trim().split(/\s+/u).filter(Boolean);
    const { occurrences, plan, limit } = active;
    const matches = (raw, label) => terms.every(term =>
      raw.toLowerCase().includes(term) || label.toLowerCase().includes(term));
    const shown = occurrences.found.map(path => ({ path, label: occurrenceLabel(path) }))
      .filter(({ path, label }) => matches(path.join(" / "), label));
    get("port-review-occurrences").replaceChildren(...shown.slice(0, limit).map(({ label }) => node("li", label)));
    const partial = occurrences.truncated ? " The occurrence search was limited; the change applies to every occurrence." : "";
    const count = terms.length ? "matching occurrences" : "occurrences";
    get("port-review-count").textContent = `Showing ${Math.min(shown.length, limit)} of ${shown.length} ${count}.${partial}`;
    const unused = plan.unused.filter(id => matches(id, identifierLabel(id)));
    get("port-review-unused-section").hidden = unused.length === 0;
    get("port-review-unused").replaceChildren(...unused.slice(0, limit).map(id => node("li", identifierLabel(id))));
    const remaining = Math.max(shown.length, unused.length) > limit;
    if (!remaining && document.activeElement === more) filter.focus();
    more.hidden = !remaining;
  }

  function beginReview(plan, refreshed = false) {
    active.plan = plan;
    active.occurrences = sharedOccurrences(active.document, active.id);
    active.limit = pageSize;
    filter.value = "";
    const changes = plan.changes.slice(0, pageSize).map(description => node("li", description));
    if (plan.changes.length > pageSize) changes.push(node("li", `And ${plan.changes.length - pageSize} more interface changes.`));
    get("port-review-changes").replaceChildren(...changes);
    const warning = get("port-review-warning");
    warning.hidden = plan.cleared === null;
    warning.textContent = plan.cleared === null ? "" :
      `Removing ${identifierLabel(plan.cleared)} clears the equipment state source. The symbol will show Unknown.`;
    showStep(true);
    showImpact();
    report(refreshed ? "The callers changed. Review the updated impact before applying." : "");
    get("port-review-heading").focus();
  }

  function open(context) {
    active = { ...context, rows: subsystemPortRows(context.definition), endpoints: {}, plan: null };
    const entries = Object.entries(context.definition.graph.instances).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    for (const side of sides) {
      active.endpoints[side] = entries.flatMap(([instance, placed]) =>
        portNames(context.document.definitions[placed.definition], side).map(port => ({ instance, port })));
      get(`port-${side}`).replaceChildren();
      for (const row of active.rows[side]) {
        if (side === "inputs") row.targets = row.targets.map(end => ({ end }));
        addField(side, row);
      }
    }
    get("subsystem-ports-context").textContent =
      `${occurrenceLabel(context.path)} · Definition ${identifierLabel(context.id)}`;
    report();
    showStep(false);
    dialog.showModal();
    updateControls();
    (editFields.querySelector("input") ?? addButtons.inputs).focus();
  }

  function close(restoreFocus = true) {
    if (!dialog.open) return;
    const origin = active?.origin;
    active = null;
    dialog.close();
    updateControls();
    if (restoreFocus) origin?.focus({ preventScroll: true });
  }

  cancel.addEventListener("click", (event) => { rememberTap(event); close(); });
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(); });
  dialog.addEventListener("keydown", protectKeys);
  submit.addEventListener("click", rememberTap);
  back.addEventListener("click", (event) => {
    rememberTap(event);
    active.plan = null;
    report();
    showStep(false);
    (editFields.querySelector("input") ?? addButtons.inputs).focus();
  });
  filter.addEventListener("input", () => { active.limit = pageSize; showImpact(); });
  filter.addEventListener("keydown", (event) => {
    if (!event.isComposing && event.key === "Enter") event.preventDefault();
  });
  more.addEventListener("click", () => { active.limit += pageSize; showImpact(); });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const context = active;
    if (!context || !dialog.open) return;
    if (!isCurrent(context)) {
      report("The subsystem changed. Close the form and start again.", true);
      return;
    }
    const rows = { inputs: context.rows.inputs.map(row => ({ ...row, targets: row.targets.map(slot => slot.end) })),
      outputs: context.rows.outputs };
    let plan;
    try {
      plan = prepareSubsystemPorts(context.document, context.id, rows);
    } catch (error) {
      report(error.message, true);
      return;
    }
    if (!plan.changed) {
      report("There are no changes to apply.");
      return;
    }
    if (!context.plan || !sameSubsystemPortUses(context.plan, plan)) {
      beginReview(plan, Boolean(context.plan));
      return;
    }
    close(false);
    apply(context, plan);
  });

  return { open, close };
}
