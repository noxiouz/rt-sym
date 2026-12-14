import { portShapes } from "../editor/model.js";
import { findOutputs, resolveTarget } from "../editor/navigation.js";
import { instrumentKinds, outputSource, sourceLabel } from "./model.js";

export function createInstrumentEditor({ dialog, context, commit, protectKeys }) {
  const lookup = id => dialog.querySelector("#instrument-" + id);
  const form = lookup("form");
  const kind = lookup("kind");
  const query = lookup("query");
  const output = lookup("output");
  const lane = lookup("lane");
  const source = lookup("source");
  const hint = lookup("hint");
  const status = lookup("status");
  let active = null;
  let picked = null;
  let candidates = [];
  let width;

  for (const [id, label] of Object.entries(instrumentKinds)) kind.add(new Option(label, id));

  function updateSource() {
    source.textContent = picked ? sourceLabel(picked) : "No output selected.";
    width = undefined;
    if (picked) {
      const target = resolveTarget(active.document, { path: picked.path, side: "outputs", port: picked.port });
      if (target) {
        const shape = active.shapes(target.instance.definition, "outputs", picked.port);
        if (typeof shape === "number") width = shape;
      }
    }
    lane.closest("label").hidden = width === undefined;
    lane.disabled = width === undefined;
    lane.max = width ?? "";
    lane.value = picked?.lane ?? 1;
    lookup("clear-source").disabled = !picked;
  }

  function search() {
    const { found, truncated } = findOutputs(active.document, query.value);
    candidates = found;
    output.replaceChildren(new Option("Choose an output", ""));
    for (const [index, { source }] of found.entries()) {
      const label = sourceLabel(source);
      output.add(new Option(label, String(index)));
    }
    output.disabled = !found.length;
    hint.textContent = truncated ? "Refine the search to see more matches."
      : found.length ? "" : "No matching outputs.";
  }

  function updateKind() {
    lookup("range").hidden = kind.value !== "gauge";
    lookup("limit").hidden = kind.value !== "lamp";
  }

  function reject(text) {
    status.textContent = text;
    status.scrollIntoView({ block: "nearest" });
  }

  query.addEventListener("input", search);
  output.addEventListener("change", () => {
    if (output.value === "") return;
    const option = candidates[Number(output.value)];
    if (!option) return;
    picked = { ...option.source };
    updateSource();
    if (width !== undefined) {
      picked.lane = 1;
      updateSource();
    }
  });
  lane.addEventListener("input", () => {
    if (!picked || width === undefined) return;
    picked.lane = lane.valueAsNumber;
    source.textContent = Number.isSafeInteger(picked.lane) ? sourceLabel(picked) : "Enter a lane number.";
  });
  kind.addEventListener("change", updateKind);
  lookup("clear-source").addEventListener("click", () => {
    picked = null;
    output.value = "";
    updateSource();
    query.focus();
  });
  lookup("cancel").addEventListener("click", () => dialog.close());
  lookup("remove").addEventListener("click", () => {
    if (active && commit(active, null)) dialog.close();
    else reject("The draft changed. Close this editor and try again.");
  });

  dialog.addEventListener("keydown", (event) => {
    protectKeys(event);
    if (event.key === "Enter" && event.target === query) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    if (active?.origin.isConnected) active.origin.focus({ preventScroll: true });
    active = null;
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!active) return;
    const label = lookup("label").value.trim();
    const units = lookup("units").value.trim();
    if (!label) return reject("Enter an instrument label.");
    if (picked && !outputSource(active.document, picked, active.shapes)) {
      return reject(width === undefined ? "Choose an available output." : `Choose a lane from 1 through ${width}.`);
    }
    const value = { ...active.card, kind: kind.value, label };
    if (units) value.units = units;
    else delete value.units;
    if (picked) value.source = picked;
    else delete value.source;
    delete value.minimum;
    delete value.maximum;
    delete value.threshold;
    if (value.kind === "gauge") {
      value.minimum = lookup("minimum").valueAsNumber;
      value.maximum = lookup("maximum").valueAsNumber;
      if (!Number.isFinite(value.minimum) || !Number.isFinite(value.maximum) || value.maximum <= value.minimum) {
        return reject("Enter a finite minimum and a larger finite maximum.");
      }
    }
    if (value.kind === "lamp") {
      value.threshold = lookup("threshold").valueAsNumber;
      if (!Number.isFinite(value.threshold)) return reject("Enter a finite threshold.");
    }
    if (commit(active, value)) dialog.close();
    else reject("The draft changed. Close this editor and try again.");
  });

  return {
    open(index, origin) {
      if (dialog.open) return;
      const { document, revision, cards } = context();
      const card = cards[index];
      active = { document, revision, card, index, origin, shapes: portShapes(document.definitions) };
      picked = card?.source ? structuredClone(card.source) : null;
      form.reset();
      lookup("title").textContent = card ? "Edit instrument" : "Add instrument";
      lookup("remove").hidden = !card;
      lookup("label").value = card?.label ?? "";
      lookup("units").value = card?.units ?? "";
      kind.value = card?.kind ?? "numeric";
      lookup("minimum").value = card?.minimum ?? 0;
      lookup("maximum").value = card?.maximum ?? 1;
      lookup("threshold").value = card?.threshold ?? 0;
      status.textContent = "";
      updateKind();
      updateSource();
      search();
      dialog.showModal();
      lookup("label").focus();
    },
  };
}
