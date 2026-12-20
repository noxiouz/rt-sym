import { isMimicControl, symbolByteLimit, validateMimic } from "./model.js";
import { createMimicView } from "./view.js";
import { importMimicSvg } from "./symbol-svg.js";
import { drawMimicSymbol } from "./symbol-view.js";
import { findMimicSources, mimicSource, mimicSourceLabel } from "./bindings.js";
import { createRuleEditor } from "./rule-editor.js";
import { createDetailEditor } from "./detail-editor.js";
import { createDiagnosticsEditor } from "./diagnostics-editor.js";
import { createMotionEditor } from "./motion-editor.js";
import { mimicCapabilities, resolveMimicControl } from "./controls.js";
import { controlLabel } from "../panel/model.js";

const defaultBoard = { width: 1200, height: 720, background: "#f4f7fa" };
const shapes = {
  tank: ["Tank", 165, 175, { minimum: "0", maximum: "1" }],
  pump: ["Pump", 136, 118, { threshold: "0.5" }],
  valve: ["Valve", 140, 114, { minimum: "0", maximum: "1" }],
  pipe: ["Pipe", 240, 88, { points: [{ x: 0, y: 24 }, { x: 118, y: 24 }, { x: 118, y: 62 }, { x: 240, y: 62 }] }],
  reading: ["Reading", 180, 76, {}],
  gauge: ["Gauge", 146, 132, { minimum: "0", maximum: "1" }],
  lamp: ["Lamp", 115, 110, { mode: "boolean" }],
};
const kinds = { label: "Label", rectangle: "Rectangle", separator: "Separator", button: "Button", switch: "Switch",
  ...Object.fromEntries(Object.entries(shapes).map(([kind, [label]]) => [kind, label])) };
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const symbolTint = "#23695F";

function symbolName(filename) {
  const encoder = new TextEncoder();
  let name = "";
  for (const character of filename.replace(/\.svg$/iu, "").trim()) {
    if (encoder.encode(name + character).length > 96) break;
    name += character;
  }
  return /[^\p{White_Space}]/u.test(name) ? name : "Imported symbol";
}

export function mimicItemGeometry(item, artboard, dx, dy, { snap, resize, point = null }) {
  const { width, height } = artboard;
  const grid = snap ? 10 : 1;
  function axis(start, delta, minimum, maximum) {
    const target = Math.round(clamp(start + delta, minimum, maximum));
    if (target === start || target === minimum || target === maximum) return target;
    return clamp(Math.round(target / grid) * grid, minimum, maximum);
  }
  if (point !== null) return { ...item, points: item.points.map((previous, index) => index === point ? {
    x: axis(item.x + previous.x, dx, item.x, item.x + item.width) - item.x,
    y: axis(item.y + previous.y, dy, item.y, item.y + item.height) - item.y,
  } : previous) };
  const minWidth = item.points ? Math.max(1, ...item.points.map(point => point.x)) : 1;
  const minHeight = item.points ? Math.max(1, ...item.points.map(point => point.y)) : 1;
  return resize ? {
    ...item,
    width: axis(item.x + item.width, dx, item.x + minWidth, width) - item.x,
    height: axis(item.y + item.height, dy, item.y + minHeight, height) - item.y,
  } : {
    ...item,
    x: axis(item.x, dx, 0, width - item.width),
    y: axis(item.y, dy, 0, height - item.height),
  };
}

export function createMimicEditor(root, context, commit, commands = {}) {
  root.innerHTML = `
    <div class="mimic-empty" id="mimic-empty">
      <h2>Mimic</h2>
      <p>Arrange a process overview on a separate artboard.</p>
      <button id="mimic-create" type="button">Create artboard</button>
    </div>
    <div class="mimic-editor" id="mimic-editor" hidden>
      <div id="mimic-preview" class="mimic-preview"></div>
      <aside id="mimic-inspector" class="mimic-inspector" aria-label="Mimic authoring">
        <section id="mimic-symbols" aria-label="Symbols">
          <div class="mimic-heading"><h2>Symbols <span id="mimic-symbol-cap" hidden>32 / 32</span></h2>
            <button id="mimic-import-symbol" type="button">Import SVG</button></div>
          <input id="mimic-symbol-file" type="file" accept=".svg,image/svg+xml" hidden>
          <div id="mimic-symbol-library" hidden>
            <label class="mimic-field">Saved symbol <select id="mimic-symbol-list"></select></label>
            <div id="mimic-symbol-preview" role="img"></div>
            <p id="mimic-symbol-usage"></p>
            <div class="actions">
              <button id="mimic-symbol-place" type="button">Place symbol</button>
              <button id="mimic-symbol-remove" type="button" aria-describedby="mimic-symbol-usage">Remove symbol</button>
            </div>
          </div>
          <p id="mimic-symbol-status" class="mimic-status" role="status" hidden></p>
        </section>
        <section id="mimic-palette">
          <div class="mimic-heading"><h2>Items <span id="mimic-cap" hidden>256 / 256</span></h2>
            <label><input id="mimic-grid" type="checkbox"> Grid and snap</label></div>
          <div class="actions" role="group" aria-label="Add item">
            ${Object.entries(kinds).map(([kind, label]) => `<button type="button" id="mimic-add-${kind}">${label}</button>`).join("")}
          </div>
          <div id="mimic-notices"></div>
          <label class="mimic-field" id="mimic-search">Find item <input type="search" id="mimic-find" autocomplete="off"></label>
          <ol id="mimic-item-list" aria-label="Layer order, front to back"></ol>
          <p id="mimic-items-empty">Add artwork or process equipment.</p>
        </section>
        <section id="mimic-item-inspector" hidden>
          <h2>Selected item</h2>
          <label class="mimic-field">Name <input id="mimic-item-name" type="text" data-item-field="name"></label>
          <div class="mimic-fields">${[
            ["x", "X"], ["y", "Y"], ["width", "Width"], ["height", "Height"],
          ].map(([field, label]) => `<label class="mimic-field">${label}
            <input id="mimic-item-${field}" type="number" min="${field.length === 1 ? 0 : 1}" max="4096" step="1" data-item-field="${field}">
          </label>`).join("")}</div>
          <details id="mimic-presentation"></details>
          <section id="mimic-control" aria-label="Control assignment" hidden>
            <h2>Control assignment</h2>
            <p id="mimic-control-assignment">Unbound</p>
            <label id="mimic-position-field" class="mimic-field" hidden>
              Button position <select id="mimic-item-position" data-item-field="position">
                <option value="off">Off position</option><option value="on">On position</option>
              </select>
            </label>
            <label class="mimic-field">Saved switch <select id="mimic-control-card"></select></label>
            <div class="actions">
              <button id="mimic-attach-control" type="button">Attach switch</button>
              <button id="mimic-new-control" type="button" aria-haspopup="dialog">Create switch</button>
              <button id="mimic-clear-control" type="button">Clear assignment</button>
            </div>
          </section>
          <div id="mimic-label-fields" hidden>
            <label class="mimic-field">Text <textarea id="mimic-item-text" rows="3" data-item-field="text"></textarea></label>
            <div class="mimic-fields">
              <label class="mimic-field">Text color <input id="mimic-item-color" type="text" data-item-field="color" spellcheck="false"></label>
              <label class="mimic-field">Font size <input id="mimic-item-font_size" type="number" min="10" max="96" step="1" data-item-field="font_size"></label>
              <label class="mimic-field">Alignment <select id="mimic-item-alignment" data-item-field="alignment">
                <option value="left">Left</option><option value="center">Center</option><option value="right">Right</option>
              </select></label>
              <label class="mimic-field">Weight <select id="mimic-item-weight" data-item-field="weight">
                <option value="normal">Normal</option><option value="semibold">Semibold</option>
              </select></label>
            </div>
          </div>
          <label id="mimic-fill-field" class="mimic-field">Fill color <input id="mimic-item-fill" type="text" data-item-field="fill" spellcheck="false"></label>
          <label id="mimic-tint-field" class="mimic-field" hidden>Tint <input id="mimic-item-tint" type="text" data-item-field="tint" spellcheck="false"></label>
          <div id="mimic-process-fields" hidden>
            <div class="mimic-fields">
              ${[["unit","Unit"],["minimum","Minimum"],["maximum","Maximum"],["threshold","Threshold"]].map(([field, label]) =>
                `<label id="mimic-${field}-field" class="mimic-field">${label}
                  <input id="mimic-item-${field}" type="text" data-item-field="${field}" spellcheck="false">
                </label>`).join("")}
              <label id="mimic-mode-field" class="mimic-field">Lamp mode <select id="mimic-item-mode" data-item-field="mode">
                <option value="boolean">Boolean</option><option value="threshold">Threshold</option>
              </select></label>
            </div>
            <details id="mimic-source-editor">
              <summary>Reading source</summary>
              <p id="mimic-source-current"></p>
              <div class="mimic-fields">
                <label class="mimic-field">Kind <select id="mimic-source-kind">
                  <option value="output">Output</option><option value="state">Continuous state</option>
                </select></label>
                <label class="mimic-field">Find source <input type="search" id="mimic-source-search" autocomplete="off"></label>
              </div>
              <select id="mimic-source-options" size="4" aria-label="Matching sources"></select>
              <div class="actions">
                <button id="mimic-bind-source" type="button">Bind source</button>
                <button id="mimic-clear-source" type="button">Clear source</button>
              </div>
            </details>
          </div>
          <details id="mimic-equipment-details" hidden></details>
          <details id="mimic-motion-editor" hidden></details>
          <details id="mimic-diagnostics-editor" hidden></details>
          <section id="mimic-pipe-editor" hidden aria-label="Pipe waypoints">
            <h2>Waypoints</h2>
            <ol id="mimic-points"></ol>
            <div><button type="button" id="mimic-add-point">Add waypoint</button></div>
          </section>
          <div class="actions" role="group" aria-label="Selected item actions">
            <button id="mimic-duplicate" type="button">Duplicate</button>
            <button id="mimic-delete" type="button">Delete item</button>
            <button id="mimic-forward" type="button">Bring forward</button>
            <button id="mimic-backward" type="button">Send backward</button>
          </div>
        </section>
        <details id="mimic-settings">
          <summary>Artboard settings</summary>
          <div class="mimic-fields">
            <label class="mimic-field">Width <input id="mimic-board-width" type="number" min="320" max="4096" step="1" data-board-field="width"></label>
            <label class="mimic-field">Height <input id="mimic-board-height" type="number" min="240" max="4096" step="1" data-board-field="height"></label>
          </div>
          <label class="mimic-field">Background <input id="mimic-board-background" type="text" data-board-field="background" spellcheck="false"></label>
          <button id="mimic-remove" type="button">Remove artboard</button>
        </details>
      </aside>
    </div>
    <p id="mimic-status" class="mimic-status" role="status" hidden></p>`;
  const get = id => root.querySelector(`#mimic-${id}`);
  const layerList = get("item-list");
  const itemFields = [...root.querySelectorAll("[data-item-field]")];
  const boardFields = [...root.querySelectorAll("[data-board-field]")];
  const listNodes = new Map();
  const art = createMimicView(get("preview"), { interactive: true, select, start,
    applyControl: commands.apply, retryControl: commands.retry, inspect: commands.inspect,
    viewSource: commands.viewSource, seekTransition: commands.seekTransition, seekStop: commands.seekStop });
  const ruleEditor = createRuleEditor(get("presentation"), {
    documentNow: () => context().document,
    commit(bindings, label) {
      const item = find();
      if (!item || !replace({ ...item, bindings }, label)) {
        throw new Error(get("status").textContent || "The selected item is no longer editable.");
      }
    },
    preview: art.previewBindings,
  });
  const detailEditor = createDetailEditor(get("equipment-details"), {
    documentNow: () => context().document,
    commit(item, details, label) {
      if (item !== find() || !replace({ ...item, details }, label)) {
        throw new Error(get("status").textContent || "The selected item is no longer editable.");
      }
    },
  });
  const motionEditor = createMotionEditor(get("motion-editor"), {
    documentNow: () => context().document,
    commit(item, next) {
      if (item !== find() || !replace(next, "change equipment motion")) {
        throw new Error(get("status").textContent || "The selected item is no longer editable.");
      }
    },
  });
  const diagnosticsEditor = createDiagnosticsEditor(get("diagnostics-editor"), {
    documentNow: () => context().document,
    commit(item, diagnostics) {
      const next = { ...item };
      if (diagnostics) next.diagnostics = diagnostics;
      else delete next.diagnostics;
      if (item !== find() || !replace(next, diagnostics ? "save pump diagnostics" : "remove pump diagnostics")) {
        throw new Error(get("status").textContent || "The selected item is no longer editable.");
      }
    },
  });
  let scene = null;
  let editable = false;
  let selected = null;
  let shownItem;
  let shownBoard;
  let listedScene;
  let drag = null;
  let invalidField;
  let sourceChoices = [];
  let sourceRevision;
  let controlRevision;
  let capabilities = new Map();
  let symbolSelection = "";
  let listedSymbols;
  let previewedSymbol;
  let importSequence = 0;

  function status(text = "", field) {
    const note = get("status");
    invalidField?.removeAttribute("aria-invalid");
    invalidField?.removeAttribute("aria-describedby");
    invalidField = field;
    if (field) {
      field.setAttribute("aria-invalid", "true");
      field.setAttribute("aria-describedby", note.id);
      field.closest("label").append(note);
    } else {
      get("notices").append(note);
    }
    note.textContent = text;
    note.hidden = !text;
  }

  function refreshSources() {
    const options = get("source-options");
    const { document, revision } = context();
    sourceRevision = revision;
    sourceChoices = document
      ? findMimicSources(document, get("source-search").value, get("source-kind").value)
      : [];
    options.replaceChildren(...sourceChoices.map(({ label }, index) => new Option(label, String(index))));
    options.selectedIndex = sourceChoices.length ? 0 : -1;
    get("bind-source").disabled = !sourceChoices.length;
  }

  function changePoints(transform, label, field) {
    const item = find();
    if (!item?.points || !editable) return false;
    return replace({ ...item, points: transform(item.points) }, label, field);
  }

  function syncPoints(item) {
    const list = get("points");
    const points = item?.points ?? [];
    get("pipe-editor").hidden = !item?.points;
    get("add-point").disabled = points.length >= 64;
    while (list.children.length > points.length) list.lastElementChild.remove();
    for (const [index, point] of points.entries()) {
      let row = list.children[index];
      if (!row) {
        row = document.createElement("li");
        row.dataset.pointIndex = index;
        row.innerHTML = `<div>
          <label class="mimic-field">X <input type="number" min="0" step="1" data-point-field="x" aria-label="Waypoint ${index + 1} X"></label>
          <label class="mimic-field">Y <input type="number" min="0" step="1" data-point-field="y" aria-label="Waypoint ${index + 1} Y"></label>
          <button type="button" aria-label="Remove waypoint ${index + 1}">Remove</button>
        </div>`;
        list.append(row);
        for (const input of row.querySelectorAll("input")) {
          input.addEventListener("change", () => {
            const axis = input.dataset.pointField;
            if (!changePoints(points => points.map((previous, position) => position === index
              ? { ...previous, [axis]: input.valueAsNumber } : previous), "edit pipe waypoint", input)) {
              input.value = find()?.points[index][axis];
            }
          });
        }
        row.querySelector("button").addEventListener("click", () => {
          if (changePoints(points => points.filter((_, position) => position !== index), "remove pipe waypoint")) {
            (list.children[Math.min(index, list.children.length - 1)]?.querySelector("button") ?? get("add-point")).focus();
          }
        });
      }
      for (const input of row.querySelectorAll("input")) {
        const axis = input.dataset.pointField;
        const value = String(point[axis]);
        if (input.value !== value) input.value = value;
        input.max = axis === "x" ? item.width : item.height;
      }
      row.querySelector("button").disabled = points.length <= 2;
    }
  }

  function find() {
    return scene?.items.find(item => item.id === selected);
  }

  function syncControl(item) {
    const command = editable && isMimicControl(item);
    get("control").hidden = !command;
    if (!command) return;
    const { document, revision } = context();
    if (revision !== controlRevision) {
      capabilities = mimicCapabilities(document);
      controlRevision = revision;
    }
    const match = resolveMimicControl(item, capabilities);
    get("control-assignment").textContent = match
      ? `${match.card.label} · ${controlLabel(match.card.target)}`
      : item.control ? "Saved assignment unavailable" : "Unbound";
    get("position-field").hidden = item.kind !== "button";
    const select = get("control-card");
    select.replaceChildren(new Option("Choose a saved switch", ""),
      ...Array.from(capabilities.values(), ({ card }) => new Option(`${card.label} · ${controlLabel(card.target)}`, card.id)));
    select.value = match?.card.id ?? "";
    get("attach-control").disabled = !select.value;
    get("clear-control").disabled = !item.control;
  }

  function syncSelection() {
    const item = find();
    art.select(selected);
    ruleEditor.sync(isMimicControl(item) ? null : item, editable);
    const first = [...layerList.children].find(row => !row.hidden)?.firstElementChild;
    const active = listNodes.get(selected);
    const tabStop = active && !active.hidden ? active.firstElementChild : first;
    for (const [id, row] of listNodes) {
      const button = row.firstElementChild;
      button.setAttribute("aria-pressed", String(id === selected));
      button.tabIndex = button === tabStop ? 0 : -1;
    }
    get("item-inspector").hidden = !item;
    detailEditor.update(editable ? item : null, context().revision);
    motionEditor.update(editable ? item : null, context().revision);
    diagnosticsEditor.update(editable ? item : null, context().revision);
    if (item !== shownItem) {
      const switched = shownItem?.id !== item?.id;
      shownItem = item;
      syncControl(item);
      if (item) {
        for (const field of itemFields) field.value = item[field.dataset.itemField] ?? "";
        get("label-fields").hidden = item.kind !== "label";
        get("fill-field").hidden = !Object.hasOwn(item, "fill");
        get("tint-field").hidden = item.kind !== "symbol";
        get("process-fields").hidden = !Object.hasOwn(shapes, item.kind);
        for (const key of ["minimum", "maximum", "threshold", "mode"]) {
          get(`${key}-field`).hidden = !Object.hasOwn(item, key);
        }
        get("source-current").textContent = item.source ? mimicSourceLabel(item.source) : "Unbound";
        get("clear-source").disabled = !item.source;
        if (switched) {
          get("source-kind").value = item.source?.kind ?? "output";
          get("source-search").value = "";
          if (get("source-editor").open && Object.hasOwn(shapes, item.kind)) refreshSources();
        }
        syncPoints(item);
      }
    }
    const index = item ? scene.items.indexOf(item) : -1;
    get("forward").disabled = index < 0 || index === scene.items.length - 1;
    get("backward").disabled = index <= 0;
    get("duplicate").disabled = scene?.items.length >= 256;
  }

  function select(id) {
    if (selected === id) return;
    selected = id;
    if (invalidField?.dataset.itemField || invalidField?.dataset.pointField) status();
    syncSelection();
  }

  function symbolStatus(text = "") {
    const note = get("symbol-status");
    note.textContent = text;
    note.hidden = !text;
  }

  function syncSymbols() {
    const library = scene?.symbols;
    const select = get("symbol-list");
    if (library !== listedSymbols) {
      select.replaceChildren(...(library ?? []).map(symbol => new Option(symbol.name, symbol.id)));
      listedSymbols = library;
    }
    const symbol = library?.find(entry => entry.id === symbolSelection) ?? library?.[0];
    symbolSelection = symbol?.id ?? "";
    select.value = symbolSelection;
    get("symbol-library").hidden = !symbol;
    if (symbol !== previewedSymbol) {
      const preview = get("symbol-preview");
      preview.replaceChildren(...(symbol ? [drawMimicSymbol(symbol)] : []));
      if (symbol) preview.setAttribute("aria-label", `${symbol.name} preview`);
      previewedSymbol = symbol;
    }
    const used = symbol ? scene.items.filter(item => item.symbol_id === symbol.id).length : 0;
    get("symbol-usage").textContent = used ? `Used by ${used} ${used === 1 ? "item" : "items"}.` : "No placements yet.";
    get("symbol-remove").disabled = !symbol || used > 0;
    get("symbol-place").disabled = !symbol || scene.items.length >= 256;
    const full = (library?.length ?? 0) >= 32;
    get("import-symbol").disabled = full;
    get("symbol-cap").hidden = !full;
  }

  function syncList() {
    const items = scene ? [...scene.items].reverse() : [];
    const ids = new Set(items.map(item => item.id));
    for (const [id, row] of listNodes) {
      if (!ids.has(id)) {
        row.remove();
        listNodes.delete(id);
      }
    }
    items.forEach((item, index) => {
      let row = listNodes.get(item.id);
      if (!row) {
        row = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.itemId = item.id;
        button.addEventListener("click", () => select(item.id));
        button.addEventListener("focus", () => select(item.id));
        row.append(button);
        listNodes.set(item.id, row);
      }
      const button = row.firstElementChild;
      if (button.textContent !== item.name) button.textContent = item.name;
      button.title = item.name;
      if (layerList.children[index] !== row) layerList.insertBefore(row, layerList.children[index] ?? null);
    });
    get("items-empty").hidden = items.length > 0;
    get("search").hidden = !items.length;
    get("cap").hidden = items.length < 256;
    listedScene = scene;
    filterList();
  }

  function filterList() {
    const query = get("find").value.trim().toLowerCase();
    for (const row of listNodes.values()) row.hidden = !row.firstElementChild.textContent.toLowerCase().includes(query);
    syncSelection();
  }

  function update(reset = false) {
    const latest = context();
    if (reset || !latest.visible || !latest.editable || latest.scene !== scene) {
      importSequence += 1;
      symbolStatus();
    }
    if (reset || latest.scene !== scene || !latest.visible || latest.editable !== editable) cancel();
    if (reset || !latest.visible || !latest.editable) ruleEditor.cancel();
    if (latest.scene !== scene || !latest.editable) status();
    if (reset) {
      get("presentation").open = false;
      selected = null;
      symbolSelection = "";
      get("grid").checked = false;
      get("find").value = "";
      art.grid(false);
      status();
    }
    root.hidden = !latest.visible;
    scene = latest.scene;
    editable = latest.editable;
    if (!latest.visible && !reset) return;
    get("empty").hidden = Boolean(scene);
    get("create").hidden = !editable;
    get("editor").hidden = !scene;
    root.classList.toggle("mimic-readonly", !editable);
    get("empty").querySelector("p").textContent = editable
      ? "Arrange a process overview on a separate artboard."
      : "This diagram has no saved Mimic artboard.";
    if (!find()) selected = null;
    art.render(scene, { authored: editable, active: selected, reset });
    art.grid(editable && get("grid").checked);
    get("inspector").hidden = !editable;
    if (editable) syncSymbols();
    if (scene !== listedScene || reset) syncList();
    if (scene?.artboard !== shownBoard) {
      shownBoard = scene?.artboard;
      if (shownBoard) for (const field of boardFields) field.value = shownBoard[field.dataset.boardField];
    }
    syncSelection();
    if (editable && latest.revision !== controlRevision && isMimicControl(shownItem)) syncControl(shownItem);
    if (editable && latest.revision !== sourceRevision && get("source-editor").open
        && Object.hasOwn(shapes, shownItem?.kind)) refreshSources();
    for (const kind in kinds) get(`add-${kind}`).disabled = scene?.items.length >= 256;
  }

  function apply(proposal, label, selection = selected, field, report = status) {
    const latest = context();
    if (!latest.editable || !latest.visible || latest.scene !== scene) return false;
    let next;
    try {
      next = proposal === null ? null : validateMimic(proposal);
    } catch (error) {
      report(error.message, field);
      return false;
    }
    if (JSON.stringify(next) === JSON.stringify(scene)) {
      status();
      return true;
    }
    selected = selection;
    status();
    commit(next, label);
    update();
    return true;
  }

  function replace(item, caption, field) {
    return apply({ ...scene, items: scene.items.map(previous => previous.id === item.id ? item : previous) }, caption, selected, field);
  }

  function cancel() {
    const gesture = drag;
    drag = null;
    if (gesture?.preview) {
      art.preview(gesture.item);
      if (art.viewport.hasPointerCapture(gesture.pointer)) art.viewport.releasePointerCapture(gesture.pointer);
    }
    art.cancelPan();
  }

  function start(event, id, resize, point) {
    if (!editable || drag) return;
    ruleEditor.endPreview();
    if (document.activeElement?.matches("[data-item-field], [data-board-field], [data-point-field]")) document.activeElement.blur();
    const item = scene.items.find(item => item.id === id);
    if (!item) return;
    select(id);
    if (resize || point !== null) event.preventDefault();
    drag = { item, resize, point, pointer: event.pointerId, x: event.clientX, y: event.clientY, scale: art.scale, preview: null };
  }

  function gestureGeometry(event, gesture) {
    const { item, scale } = gesture;
    const dx = (event.clientX - gesture.x) / scale;
    const dy = (event.clientY - gesture.y) / scale;
    return mimicItemGeometry(item, scene.artboard, dx, dy,
      { snap: get("grid").checked, resize: gesture.resize, point: gesture.point });
  }

  document.addEventListener("pointermove", event => {
    if (drag?.pointer !== event.pointerId) return;
    if (!drag.preview) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3) return;
      art.viewport.setPointerCapture(event.pointerId);
    }
    event.preventDefault();
    drag.preview = gestureGeometry(event, drag);
    art.preview(drag.preview);
  });
  document.addEventListener("pointerup", event => {
    if (drag?.pointer !== event.pointerId) return;
    const gesture = drag;
    const changed = gesture.preview && gestureGeometry(event, gesture);
    cancel();
    const label = gesture.point !== null ? "move pipe waypoint" : gesture.resize ? "resize Mimic item" : "move Mimic item";
    if (changed && replace(changed, label)) art.focus(changed.id);
  });
  for (const type of ["pointercancel", "lostpointercapture"]) {
    document.addEventListener(type, event => { if (drag?.pointer === event.pointerId) cancel(); });
  }

  function newId(kind = "item") {
    let id;
    const existing = kind === "symbol" ? scene.symbols ?? [] : scene.items;
    do {
      id = `${kind}-${Array.from(crypto.getRandomValues(new Uint8Array(16)),
        byte => byte.toString(16).padStart(2, "0")).join("")}`;
    } while (existing.some(item => item.id === id));
    return id;
  }

  function add(kind, original, symbol) {
    if (!editable || !scene || scene.items.length >= 256) return;
    const id = newId();
    const { width: boardWidth, height: boardHeight } = scene.artboard;
    const process = shapes[kind];
    const width = original?.width ?? process?.[1] ?? ({ separator: 270, button: 220, switch: 276 }[kind] ?? 220);
    const height = original?.height ?? process?.[2] ?? ({ rectangle: 126, separator: 4, button: 155, switch: 155, symbol: 130 }[kind] ?? 52);
    const bounds = art.board.getBoundingClientRect();
    const visible = art.viewport.getBoundingClientRect();
    const offset = (scene.items.length % 5 - 2) * 16;
    const middle = (start, end, low, high) => (Math.max(start, low) + Math.min(end, high)) / 2;
    const x = original ? original.x + 16 : (middle(bounds.left, bounds.right, visible.left, visible.right) - bounds.left) / art.scale - width / 2 + offset;
    const y = original ? original.y + 16 : (middle(bounds.top, bounds.bottom, visible.top, visible.bottom) - bounds.top) / art.scale - height / 2 + offset;
    const properties = original ?? process?.[3] ?? (kind === "button" ? { position: "on" }
      : symbol ? { symbol_id: symbol.id, tint: symbolTint }
      : kind === "switch" ? {} : kind === "label"
      ? { text: "Label", color: "#234452", font_size: 28, alignment: "left", weight: "semibold" }
      : { fill: kind === "separator" ? "#547887" : "#d9e9ec" });
    const name = original?.name ?? symbol?.name ?? kinds[kind];
    const item = { ...properties, id, name, kind, width, height,
      x: clamp(Math.round(x), 0, boardWidth - width),
      y: clamp(Math.round(y), 0, boardHeight - height) };
    if (apply({ ...scene, items: [...scene.items, item] }, original ? "duplicate Mimic item" : "add Mimic item",
      id, undefined, symbol ? symbolStatus : status)) {
      if (listNodes.get(id)?.hidden) {
        get("find").value = "";
        filterList();
      }
      listNodes.get(id)?.firstElementChild.focus({ preventScroll: true });
    }
  }

  function removeItem() {
    const item = find();
    if (!item) return;
    const index = scene.items.indexOf(item);
    const items = scene.items.filter(previous => previous !== item);
    const next = items[Math.min(index, items.length - 1)]?.id ?? null;
    if (apply({ ...scene, items }, "delete Mimic item", next)) {
      (listNodes.get(next)?.firstElementChild ?? get("add-label")).focus({ preventScroll: true });
    }
  }

  for (const [id, step] of [["forward", 1], ["backward", -1]]) {
    get(id).addEventListener("click", () => {
      const index = scene.items.findIndex(item => item.id === selected);
      const other = index + step;
      if (index < 0 || other < 0 || other >= scene.items.length) return;
      const items = scene.items.slice();
      [items[index], items[other]] = [items[other], items[index]];
      apply({ ...scene, items }, "reorder Mimic layers");
    });
  }
  for (const kind in kinds) get(`add-${kind}`).addEventListener("click", () => add(kind));
  get("import-symbol").addEventListener("click", () => {
    if (editable && scene) get("symbol-file").click();
  });
  get("symbol-file").addEventListener("change", async event => {
    const file = event.target.files[0];
    event.target.value = "";
    const initial = context();
    const sequence = ++importSequence;
    if (!file || !initial.visible || !initial.editable || !initial.scene) return;
    symbolStatus();
    function current() {
      const latest = context();
      return sequence === importSequence && latest.visible && latest.editable && latest.document === initial.document
        && latest.revision === initial.revision && latest.scene === initial.scene;
    }
    try {
      if (file.size > symbolByteLimit) throw new Error("SVG file must fit in 32 KiB.");
      const bytes = await file.arrayBuffer();
      if (!current()) return;
      const symbol = importMimicSvg(bytes, { id: newId("symbol"), name: symbolName(file.name) });
      const previous = symbolSelection;
      symbolSelection = symbol.id;
      if (!apply({ ...scene, symbols: [...(scene.symbols ?? []), symbol] }, "import Mimic symbol",
        selected, undefined, symbolStatus)) symbolSelection = previous;
    } catch (error) {
      if (current()) symbolStatus(error.message);
    }
  });
  get("symbol-list").addEventListener("change", event => {
    symbolSelection = event.target.value;
    symbolStatus();
    syncSymbols();
  });
  get("symbol-place").addEventListener("click", () => {
    const symbol = scene?.symbols?.find(entry => entry.id === symbolSelection);
    if (symbol) add("symbol", undefined, symbol);
  });
  get("symbol-remove").addEventListener("click", () => {
    if (!scene?.symbols?.some(entry => entry.id === symbolSelection) || scene.items.some(item => item.symbol_id === symbolSelection)) return;
    if (apply({ ...scene, symbols: scene.symbols.filter(entry => entry.id !== symbolSelection) }, "remove Mimic symbol")) {
      (scene.symbols?.length ? get("symbol-list") : get("import-symbol")).focus();
    }
  });
  get("duplicate").addEventListener("click", () => { const item = find(); if (item) add(item.kind, item); });
  get("delete").addEventListener("click", removeItem);
  get("grid").addEventListener("change", event => art.grid(event.target.checked));
  get("find").addEventListener("input", filterList);
  get("control-card").addEventListener("change", () => { get("attach-control").disabled = !get("control-card").value; });
  get("attach-control").addEventListener("click", () => {
    const item = find();
    const capability = capabilities.get(get("control-card").value);
    if (editable && isMimicControl(item) && capability) replace({ ...item, control: capability.mirror }, "attach Mimic control");
  });
  get("new-control").addEventListener("click", event => {
    if (editable && isMimicControl(find())) commands.create?.(find(), event.currentTarget);
  });
  get("clear-control").addEventListener("click", () => {
    const item = find();
    if (!editable || !item?.control) return;
    const next = { ...item };
    delete next.control;
    replace(next, "clear Mimic control");
  });
  get("source-editor").addEventListener("toggle", () => { if (get("source-editor").open) refreshSources(); });
  get("source-search").addEventListener("input", refreshSources);
  get("source-kind").addEventListener("change", refreshSources);
  get("bind-source").addEventListener("click", () => {
    const item = find();
    const source = sourceChoices[get("source-options").selectedIndex]?.source;
    if (!item || !source) return;
    if (!mimicSource(context().document, source)) {
      status("That source is no longer available.");
      refreshSources();
      return;
    }
    replace({ ...item, source }, "bind Mimic source");
  });
  get("clear-source").addEventListener("click", () => {
    const item = find();
    if (!item?.source) return;
    const next = { ...item };
    delete next.source;
    replace(next, "clear Mimic source");
  });
  get("add-point").addEventListener("click", () => {
    const item = find();
    if (!item?.points || item.points.length >= 64) return;
    const last = item.points.at(-1);
    const prior = item.points.at(-2);
    const middle = { x: Math.round((last.x + prior.x) / 2), y: Math.round((last.y + prior.y) / 2) };
    const same = (a, b) => a.x === b.x && a.y === b.y;
    if (!same(middle, last) && !same(middle, prior)) {
      changePoints(points => [...points.slice(0, -1), middle, last], "add pipe waypoint");
    } else {
      const x = last.x === item.width ? last.x - 1 : last.x + 1;
      changePoints(points => [...points, { x, y: last.y }], "add pipe waypoint");
    }
  });
  get("create").addEventListener("click", () => {
    if (apply({ version: 1, artboard: defaultBoard, items: [] }, "create Mimic artboard")) get("add-label").focus();
  });
  get("remove").addEventListener("click", () => {
    if (confirm("Remove the Mimic artboard and its items?") && apply(null, "remove Mimic artboard", null)) get("create").focus();
  });

  for (const field of itemFields) {
    field.addEventListener("change", () => {
      const item = find();
      if (!item || !editable) return;
      const key = field.dataset.itemField;
      const next = { ...item, [key]: field.type === "number" ? field.valueAsNumber : field.value };
      if (key === "mode") {
        if (field.value === "threshold") next.threshold = "0.5";
        else delete next.threshold;
      }
      if (!replace(next, "edit Mimic item", field)) {
        field.value = item[key];
      }
    });
  }
  for (const field of boardFields) {
    field.addEventListener("change", () => {
      if (!scene || !editable) return;
      const key = field.dataset.boardField;
      const value = field.type === "number" ? field.valueAsNumber : field.value;
      if (!apply({ ...scene, artboard: { ...scene.artboard, [key]: value } }, "edit Mimic artboard", selected, field)) {
        field.value = scene.artboard[key];
      }
    });
  }

  root.addEventListener("keydown", event => {
    if (event.isComposing || event.defaultPrevented) return;
    if (event.key === "Escape" && drag) {
      cancel();
      event.preventDefault();
    }
    const id = event.target.closest("[data-item-id]")?.dataset.itemId;
    if (id && layerList.contains(event.target) && ["Home", "End", "PageUp", "PageDown"].includes(event.key)) {
      const buttons = [...layerList.children].filter(row => !row.hidden).map(row => row.firstElementChild);
      const current = buttons.indexOf(event.target);
      const destination = { Home: 0, End: buttons.length - 1, PageUp: current - 1, PageDown: current + 1 };
      buttons[clamp(destination[event.key], 0, buttons.length - 1)]?.focus();
      event.preventDefault();
      return;
    }
    if (editable && id === selected && id !== undefined && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.key === "Delete") {
        removeItem();
        event.preventDefault();
      } else if (Object.hasOwn(arrows, event.key)) {
        const item = find();
        const [dx, dy] = arrows[event.key];
        const stride = event.shiftKey ? 10 : 1;
        const x = clamp(item.x + dx * stride, 0, scene.artboard.width - item.width);
        const y = clamp(item.y + dy * stride, 0, scene.artboard.height - item.height);
        replace({ ...item, x, y }, "nudge Mimic item");
        event.preventDefault();
      }
    }
  });

  return { update, cancel, readings: art.readings, updateControls: art.updateControls,
    equipmentContext: art.equipmentContext, diagnosticsNotice: art.diagnosticsNotice, equipmentReadings: art.equipmentReadings, equipmentHistory: art.equipmentHistory,
    get gesturing() { return drag !== null; } };
}
