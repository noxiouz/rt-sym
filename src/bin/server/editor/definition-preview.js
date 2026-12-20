import { identifierLabel } from "./model.js";
import { occurrenceLabel } from "./navigation.js";

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

export function definitionUsesView(id, { uses, unplaced, truncated }, expanded = true) {
  const name = id === null ? "" : `${identifierLabel(id)} · `;
  const count = `${uses.length} existing ${uses.length === 1 ? "placement" : "placements"}`;
  const references = unplaced.length ? ` · ${unplaced.length} unplaced ${unplaced.length === 1 ? "reference" : "references"}` : "";
  if (!uses.length && !references && !truncated) return node("p", name + count);
  const details = node("details", undefined, "definition-uses");
  details.open = expanded;
  details.append(node("summary", name + (truncated ? "Partial list of placements" : count) + references));
  for (const paths of [uses, unplaced]) {
    if (!paths.length) continue;
    if (paths === unplaced) details.append(node("strong", "References in unplaced graphs"));
    const list = node("ul");
    for (const path of paths) list.append(node("li", occurrenceLabel(path)));
    details.append(list);
  }
  if (truncated) details.append(node("p", "Some uses could not be shown."));
  return details;
}

function fieldLabel(path) {
  const [field, key, ...rest] = path;
  if (field === "source" && typeof key === "number") return `Equation line ${key + 1}`;
  if (field === "layout") return occurrenceLabel([key === "compact" ? "Compact layout" : "Full layout", ...rest]);
  return path.map(part => typeof part === "number" ? `[${part}]` : identifierLabel(part)).join(" / ");
}

function changedFields(item) {
  const fields = node("dl", undefined, "definition-changes");
  for (const change of item.changes) {
    const existing = item.source_id === item.id ? "Existing" : `Existing ${identifierLabel(change.id)}`;
    fields.append(node("dt", fieldLabel(change.path)));
    for (const [label, key] of [[existing, "old"], ["Incoming", "new"]]) {
      const value = node("dd");
      value.append(node("span", label), node("code", JSON.stringify(change[key]) ?? "Absent"));
      fields.append(value);
    }
  }
  return fields;
}

const labels = { add: "Add", reuse: "Reuse", "definition conflict": "Definition conflict",
  "full layout conflict": "Full layout conflict", "compact layout conflict": "Compact layout conflict" };

// Keep the destination fields mounted while a rename changes the preview of its parents.
function createRow(list, source) {
  const row = node("li");
  const heading = node("div", undefined, "import-heading");
  const title = node("strong", identifierLabel(source));
  const status = node("span");
  const target = node("input");
  target.dataset.sourceId = source;
  target.autocomplete = "off";
  target.autocapitalize = "off";
  target.spellcheck = false;
  target.placeholder = "Keep ID";
  target.setAttribute("aria-label", `Destination ID for ${identifierLabel(source)}`);
  const body = node("div");
  heading.append(title, status, target);
  row.append(heading, body);
  list.append(row);

  function render(item, alongside) {
    target.hidden = !alongside;
    const mapped = item && item.id !== source;
    title.textContent = identifierLabel(source) + (mapped ? ` → ${identifierLabel(item.id)}` : "");
    status.textContent = item ? labels[item.status] : "";
    status.toggleAttribute("data-error", Boolean(item && item.status !== "add" && item.status !== "reuse"));
    body.replaceChildren();
    if (!item) return;
    if (item.changes.length) body.append(changedFields(item));
    if (item.uses.length || item.unplaced.length || item.truncated) {
      body.append(definitionUsesView(mapped ? source : null, item, Boolean(item.changes.length)));
    }
    if (item.target_uses) body.append(definitionUsesView(item.id, item.target_uses));
  }

  return { target, render };
}

export function definitionImportPreview() {
  const list = document.getElementById("import-preview");
  const mode = document.getElementById("import-mode");
  const alongside = document.getElementById("import-alongside");
  const rows = new Map();
  return {
    clear() {
      list.hidden = mode.hidden = true;
      alongside.checked = false;
      rows.clear();
      list.replaceChildren();
    },
    rename() {
      const rename = new Map();
      if (alongside.checked) {
        for (const [id, { target }] of rows) if (target.value) rename.set(id, target.value);
      }
      return rename;
    },
    show(plan, selected) {
      if (!plan) {
        for (const row of rows.values()) row.render(null, alongside.checked);
        return;
      }
      list.hidden = mode.hidden = false;
      if (!rows.size) {
        const priority = item => item.changes.length ? 0 : item.source_id === selected ? 1 : 2;
        for (const { source_id } of [...plan].sort((a, b) => priority(a) - priority(b))) {
          rows.set(source_id, createRow(list, source_id));
        }
      }
      for (const item of plan) rows.get(item.source_id).render(item, alongside.checked);
    },
  };
}
