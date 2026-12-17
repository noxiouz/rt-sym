import { portShapes } from "../editor/model.js";
import { findOutputs, findParameterOwners, resolveTarget } from "../editor/navigation.js";
import { controlLabel, controlTarget, instrumentKinds, isControl, knobGrid, outputSource, sourceLabel, trimPanelLabel, validSwitch } from "./model.js";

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
  let controls = false;

  for (const [id, label] of Object.entries(instrumentKinds)) kind.add(new Option(label, id));

  function updateSource() {
    source.textContent = picked ? (controls ? controlLabel(picked) : sourceLabel(picked))
      : controls ? "No parameter owner selected." : "No output selected.";
    width = undefined;
    if (picked && !controls) {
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
    const { found, truncated } = (controls ? findParameterOwners : findOutputs)(active.document, query.value);
    candidates = found;
    output.replaceChildren(new Option(controls ? "Choose a parameter owner" : "Choose an output", ""));
    for (const [index, { label }] of found.entries()) {
      output.add(new Option(label, String(index)));
    }
    output.disabled = !found.length;
    hint.textContent = truncated ? "Refine the search to see more matches."
      : found.length ? "" : controls ? "No matching parameter owners." : "No matching outputs.";
  }

  function updateKind() {
    lookup("range").hidden = kind.value !== "gauge";
    lookup("limit").hidden = kind.value !== "lamp";
    lookup("knob-settings").hidden = kind.value !== "knob";
    lookup("switch-settings").hidden = kind.value !== "switch";
    controls = isControl({ kind: kind.value });
    lookup("source-legend").textContent = controls ? "Parameter owner" : "Output source";
    lookup("query-label").textContent = controls ? "Search parameter owners" : "Search outputs";
    lookup("output-label").textContent = controls ? "Matching owners" : "Matching outputs";
  }

  function reject(text) {
    status.textContent = text;
    status.scrollIntoView({ block: "nearest" });
  }

  function rejectDraftChange() {
    if (active) active.draftConflict = true;
    reject("The draft changed. Close this editor and try again.");
  }

  function clearSwitchValidation() {
    if (active?.mimicItemId && !active.draftConflict) status.textContent = "";
  }

  form.addEventListener("input", event => {
    if (event.target.matches("input:not(#instrument-query)")) clearSwitchValidation();
  });
  query.addEventListener("input", search);
  output.addEventListener("change", () => {
    if (output.value === "") return;
    const option = candidates[Number(output.value)];
    if (!option) return;
    picked = { ...option.source };
    clearSwitchValidation();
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
  kind.addEventListener("change", () => {
    const previous = controls;
    updateKind();
    if (previous !== controls) {
      picked = null;
      query.value = "";
    }
    updateSource();
    search();
  });
  lookup("clear-source").addEventListener("click", () => {
    picked = null;
    output.value = "";
    clearSwitchValidation();
    updateSource();
    query.focus();
  });
  lookup("cancel").addEventListener("click", () => dialog.close());
  lookup("remove").addEventListener("click", () => {
    if (active && commit(active, null)) dialog.close();
    else rejectDraftChange();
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
    if (!active || (active.mimicItemId && active.draftConflict)) return;
    const label = trimPanelLabel(lookup("label").value);
    const units = lookup("units").value.trim();
    if (!label) return reject("Enter an instrument label.");
    if (picked && controls && !controlTarget(active.document, picked)) return reject("Choose a parameter owner that still exists.");
    if (picked && !controls && !outputSource(active.document, picked, active.shapes)) {
      return reject(width === undefined ? "Choose an available output." : `Choose a lane from 1 through ${width}.`);
    }
    const value = { ...active.card, kind: kind.value, label };
    if (units) value.units = units;
    else delete value.units;
    for (const key of ["source", "target", "minimum", "maximum", "threshold", "increment", "increments", "off", "on"]) delete value[key];
    if (picked) value[controls ? "target" : "source"] = picked;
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
    if (value.kind === "knob") {
      value.minimum = lookup("knob-minimum").valueAsNumber;
      value.increment = lookup("increment").valueAsNumber;
      value.increments = lookup("increments").valueAsNumber;
      if (!knobGrid(value)) return reject("Enter a finite minimum, a positive increment, and 1–1,000 increments with distinct finite settings.");
    }
    if (value.kind === "switch") {
      for (const position of ["off", "on"]) {
        value[position] = { label: lookup(`${position}-label`).value, value: lookup(`${position}-value`).valueAsNumber };
      }
      if (!validSwitch(value)) return reject("Enter different position labels and distinct finite values.");
    }
    try {
      if (commit(active, value)) dialog.close();
      else rejectDraftChange();
    } catch (error) {
      reject(error.message);
    }
  });

  return {
    open(index, origin, options = {}) {
      if (dialog.open) return;
      const { document, revision, cards } = context();
      const card = cards[index];
      active = { document, revision, card, index, origin, mimicItemId: options.mimicItemId,
        shapes: portShapes(document.definitions) };
      const binding = isControl(card) ? card.target : card?.source;
      picked = binding ? structuredClone(binding) : null;
      form.reset();
      lookup("title").textContent = options.mimicItemId ? "Create saved switch" : card ? "Edit instrument" : "Add instrument";
      lookup("remove").hidden = !card;
      lookup("label").value = card?.label ?? options.label ?? "";
      lookup("units").value = card?.units ?? "";
      kind.value = options.mimicItemId ? "switch" : card?.kind ?? "numeric";
      kind.disabled = Boolean(options.mimicItemId);
      lookup("minimum").value = card?.minimum ?? 0;
      lookup("maximum").value = card?.maximum ?? 1;
      lookup("threshold").value = card?.threshold ?? 0;
      lookup("knob-minimum").value = card?.kind === "knob" ? card.minimum : 0;
      lookup("increment").value = card?.increment ?? 1;
      lookup("increments").value = card?.increments ?? 10;
      for (const position of ["off", "on"]) {
        lookup(`${position}-label`).value = card?.[position]?.label ?? (position === "off" ? "Off" : "On");
        lookup(`${position}-value`).value = card?.[position]?.value ?? (position === "off" ? 0 : 1);
      }
      status.textContent = "";
      updateKind();
      updateSource();
      search();
      dialog.showModal();
      lookup("label").focus();
    },
  };
}
