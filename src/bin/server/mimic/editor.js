import { validateMimic } from "./model.js";
import { createMimicView } from "./view.js";

const defaultBoard = { width: 1200, height: 720, background: "#f4f7fa" };
const kinds = { label: "Label", rectangle: "Rectangle", separator: "Separator" };
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export function mimicItemGeometry(item, artboard, dx, dy, { snap, resize }) {
  const { width, height } = artboard;
  const grid = snap ? 10 : 1;
  function axis(start, delta, minimum, maximum) {
    const target = Math.round(clamp(start + delta, minimum, maximum));
    if (target === start || target === minimum || target === maximum) return target;
    return clamp(Math.round(target / grid) * grid, minimum, maximum);
  }
  return resize ? {
    ...item,
    width: axis(item.x + item.width, dx, item.x + 1, width) - item.x,
    height: axis(item.y + item.height, dy, item.y + 1, height) - item.y,
  } : {
    ...item,
    x: axis(item.x, dx, 0, width - item.width),
    y: axis(item.y, dy, 0, height - item.height),
  };
}

export function createMimicEditor(root, context, commit) {
  root.innerHTML = `
    <div class="mimic-empty" id="mimic-empty">
      <h2>Mimic</h2>
      <p>Arrange a process overview on a separate artboard.</p>
      <button id="mimic-create" type="button">Create artboard</button>
    </div>
    <div class="mimic-editor" id="mimic-editor" hidden>
      <div id="mimic-preview" class="mimic-preview"></div>
      <aside id="mimic-inspector" class="mimic-inspector" aria-label="Mimic authoring">
        <section id="mimic-palette">
          <div class="mimic-heading"><h2>Items <span id="mimic-cap" hidden>256 / 256</span></h2>
            <label><input id="mimic-grid" type="checkbox"> Grid and snap</label></div>
          <div class="actions" role="group" aria-label="Add item">
            ${Object.entries(kinds).map(([kind, label]) => `<button type="button" id="mimic-add-${kind}">${label}</button>`).join("")}
          </div>
          <div id="mimic-notices"></div>
          <label class="mimic-field" id="mimic-search">Find item <input type="search" id="mimic-find" autocomplete="off"></label>
          <ol id="mimic-item-list" aria-label="Layer order, front to back"></ol>
          <p id="mimic-items-empty">Add a label, rectangle, or separator.</p>
        </section>
        <section id="mimic-item-inspector" hidden>
          <h2>Selected item</h2>
          <label class="mimic-field">Name <input id="mimic-item-name" type="text" data-item-field="name"></label>
          <div class="mimic-fields">${[
            ["x", "X"], ["y", "Y"], ["width", "Width"], ["height", "Height"],
          ].map(([field, label]) => `<label class="mimic-field">${label}
            <input id="mimic-item-${field}" type="number" min="${field.length === 1 ? 0 : 1}" max="4096" step="1" data-item-field="${field}">
          </label>`).join("")}</div>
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
  const art = createMimicView(get("preview"), { interactive: true, select, start });
  let scene = null;
  let editable = false;
  let selected = null;
  let shownItem;
  let shownBoard;
  let listedScene;
  let drag = null;
  let invalidField;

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

  function find() {
    return scene?.items.find(item => item.id === selected);
  }

  function syncSelection() {
    const item = find();
    art.select(selected);
    const first = [...layerList.children].find(row => !row.hidden)?.firstElementChild;
    const active = listNodes.get(selected);
    const tabStop = active && !active.hidden ? active.firstElementChild : first;
    for (const [id, row] of listNodes) {
      const button = row.firstElementChild;
      button.setAttribute("aria-pressed", String(id === selected));
      button.tabIndex = button === tabStop ? 0 : -1;
    }
    get("item-inspector").hidden = !item;
    if (item !== shownItem) {
      shownItem = item;
      if (item) {
        for (const field of itemFields) field.value = item[field.dataset.itemField] ?? "";
        get("label-fields").hidden = item.kind !== "label";
        get("fill-field").hidden = item.kind === "label";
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
    if (invalidField?.dataset.itemField) status();
    syncSelection();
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
    if (reset || latest.scene !== scene || !latest.visible || latest.editable !== editable) cancel();
    if (latest.scene !== scene || !latest.editable) status();
    if (reset) {
      selected = null;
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
    if (scene !== listedScene || reset) syncList();
    if (scene?.artboard !== shownBoard) {
      shownBoard = scene?.artboard;
      if (shownBoard) for (const field of boardFields) field.value = shownBoard[field.dataset.boardField];
    }
    syncSelection();
    for (const kind in kinds) get(`add-${kind}`).disabled = scene?.items.length >= 256;
  }

  function apply(proposal, label, selection = selected, field) {
    const latest = context();
    if (!latest.editable || !latest.visible || latest.scene !== scene) return false;
    let next;
    try {
      next = proposal === null ? null : validateMimic(proposal);
    } catch (error) {
      status(error.message, field);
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

  function start(event, id, resize) {
    if (!editable || drag) return;
    if (document.activeElement?.matches("[data-item-field], [data-board-field]")) document.activeElement.blur();
    const item = scene.items.find(item => item.id === id);
    if (!item) return;
    select(id);
    if (resize) event.preventDefault();
    drag = { item, resize, pointer: event.pointerId, x: event.clientX, y: event.clientY, scale: art.scale, preview: null };
  }

  function gestureGeometry(event, gesture) {
    const { item, scale } = gesture;
    const dx = (event.clientX - gesture.x) / scale;
    const dy = (event.clientY - gesture.y) / scale;
    return mimicItemGeometry(item, scene.artboard, dx, dy, { snap: get("grid").checked, resize: gesture.resize });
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
    if (changed && replace(changed, gesture.resize ? "resize Mimic item" : "move Mimic item")) art.focus(changed.id);
  });
  for (const type of ["pointercancel", "lostpointercapture"]) {
    document.addEventListener(type, event => { if (drag?.pointer === event.pointerId) cancel(); });
  }

  function newId() {
    let id;
    do {
      id = `item-${Array.from(crypto.getRandomValues(new Uint8Array(16)),
        byte => byte.toString(16).padStart(2, "0")).join("")}`;
    } while (scene.items.some(item => item.id === id));
    return id;
  }

  function add(kind, original) {
    if (!editable || !scene || scene.items.length >= 256) return;
    const id = newId();
    const { width: boardWidth, height: boardHeight } = scene.artboard;
    const width = original?.width ?? (kind === "separator" ? 270 : 220);
    const height = original?.height ?? (kind === "rectangle" ? 126 : kind === "separator" ? 4 : 52);
    const bounds = art.board.getBoundingClientRect();
    const visible = art.viewport.getBoundingClientRect();
    const offset = (scene.items.length % 5 - 2) * 16;
    const middle = (start, end, low, high) => (Math.max(start, low) + Math.min(end, high)) / 2;
    const x = original ? original.x + 16 : (middle(bounds.left, bounds.right, visible.left, visible.right) - bounds.left) / art.scale - width / 2 + offset;
    const y = original ? original.y + 16 : (middle(bounds.top, bounds.bottom, visible.top, visible.bottom) - bounds.top) / art.scale - height / 2 + offset;
    const properties = original ?? (kind === "label"
      ? { text: "Label", color: "#234452", font_size: 28, alignment: "left", weight: "semibold" }
      : { fill: kind === "separator" ? "#547887" : "#d9e9ec" });
    const name = original?.name ?? kinds[kind];
    const item = { ...properties, id, name, kind, width, height,
      x: clamp(Math.round(x), 0, boardWidth - width),
      y: clamp(Math.round(y), 0, boardHeight - height) };
    if (apply({ ...scene, items: [...scene.items, item] }, original ? "duplicate Mimic item" : "add Mimic item", id)) {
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
  get("duplicate").addEventListener("click", () => { const item = find(); if (item) add(item.kind, item); });
  get("delete").addEventListener("click", removeItem);
  get("grid").addEventListener("change", event => art.grid(event.target.checked));
  get("find").addEventListener("input", filterList);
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
      if (!replace({ ...item, [key]: field.type === "number" ? field.valueAsNumber : field.value }, "edit Mimic item", field)) {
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

  return { update, cancel, get gesturing() { return drag !== null; } };
}
