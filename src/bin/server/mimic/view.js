import { paintEquipment, previewEquipment, showEquipmentCaption, showEquipmentReading } from "./equipment.js";
import { bindingLabels, fallbackLabels, presentedMimicItem, sameMimicSource } from "./presentation.js";
import { isMimicControl, opensEquipmentCard } from "./model.js";
import { createMimicControlView } from "./control-view.js";
import { createEquipmentCard } from "./equipment-card.js";
import { drawMimicSymbol, showSymbolTravel } from "./symbol-view.js";

const fittedPadding = 28;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function box(node, item) {
  for (const field of ["width", "height"]) node.style[field] = `${item[field]}px`;
  node.style.left = `${item.x}px`;
  node.style.top = `${item.y}px`;
}
function paint(node, item, commands, editable, drawing) {
  box(node, item);
  if (isMimicControl(item)) commands.populate(node, item, editable);
  else if (item.kind === "label") {
    node.textContent = item.text;
    node.style.color = item.color;
    node.style.fontSize = `${item.font_size}px`;
    node.style.textAlign = item.alignment;
    node.style.fontWeight = item.weight === "semibold" ? "600" : "400";
  } else if (item.kind === "rectangle" || item.kind === "separator") {
    node.style.backgroundColor = item.fill;
  } else if (item.kind === "symbol") {
    node.style.color = item.tint;
    if (!editable && !opensEquipmentCard(item)) {
      node.setAttribute("role", "img");
      node.setAttribute("aria-label", item.name);
    }
    if (drawing) node.replaceChildren(drawing);
  } else paintEquipment(node, item);
}

// Both surfaces use the same board, item elements and viewport transform.
export function createMimicView(root, hooks = {}) {
  root.innerHTML = `
    <div class="mimic-tools">
      <div class="actions" role="group" aria-label="Artboard view">
        <button id="mimic-fit" type="button">Fit</button>
        <button id="mimic-zoom-out" type="button" aria-label="Zoom out">−</button>
        <output id="mimic-zoom" aria-label="Artboard zoom"></output>
        <button id="mimic-zoom-in" type="button" aria-label="Zoom in">+</button>
        <button id="mimic-pan" type="button" aria-pressed="false">Pan</button>
        <button id="mimic-center" type="button" hidden>Center item</button>
        <label id="mimic-control-nav" hidden>Control <select id="mimic-control-focus"></select></label>
        <button id="mimic-control-zoom" type="button" hidden>Zoom to control</button>
        <label id="mimic-equipment-nav" hidden>Equipment <select id="mimic-equipment-select"></select></label>
        <button id="mimic-open-equipment" type="button" hidden>Inspect</button>
      </div>
      <p id="mimic-basis" hidden></p>
      <details id="mimic-fallbacks" hidden>
        <summary>Presentation fallbacks</summary>
        <ul id="mimic-fallback-list"></ul>
      </details>
    </div>
    <div class="mimic-surface">
    <div id="mimic-viewport" class="mimic-viewport" tabindex="0" aria-label="Mimic artboard viewport">
      <div class="mimic-stage">
        <div id="mimic-artboard" class="mimic-artboard" aria-label="Mimic artboard">
          <div class="mimic-items"></div>
          <div class="mimic-selection" hidden>
            <div class="mimic-waypoints"></div>
            <button id="mimic-resize" type="button" tabindex="-1" aria-label="Resize selected item" title="Drag to resize"></button>
          </div>
        </div>
      </div>
    </div>
    <section id="mimic-equipment-card" aria-labelledby="mimic-card-title" hidden></section>
    </div>`;
  const get = id => root.querySelector(`#mimic-${id}`);
  const viewport = get("viewport");
  const board = get("artboard");
  const stage = root.querySelector(".mimic-stage");
  const layer = board.querySelector(".mimic-items");
  const selection = board.querySelector(".mimic-selection");
  const resizeHandle = get("resize");
  const waypoints = selection.querySelector(".mimic-waypoints");
  const commands = createMimicControlView(viewport, {
    apply: hooks.applyControl, retry: hooks.retryControl,
    panning: () => get("pan").getAttribute("aria-pressed") === "true",
  });
  const nodes = new Map();
  const card = createEquipmentCard(get("equipment-card"), {
    select(next, retry) {
      for (const node of nodes.values()) {
        if (node.hasAttribute("data-equipment-card")) node.setAttribute("aria-expanded", String(node.dataset.itemId === next?.item));
      }
      if (fitting) fit();
      hooks.inspect?.(next, retry);
    },
    viewSource: hooks.viewSource, seekTransition: hooks.seekTransition, seekStop: hooks.seekStop,
    returnFocus(origin) {
      const element = origin?.isConnected && !origin.hidden ? origin
        : !get("equipment-nav").hidden ? get("equipment-select") : get("fit");
      element.focus();
    },
  });
  const painted = new WeakMap();
  const drawnSymbols = new WeakMap();
  const reduction = matchMedia("(prefers-reduced-motion: reduce)");
  reduction.addEventListener("change", paintReadings);
  let publication = { values: new Map(), basis: "", rules: new Map(), time: null, motion: new Map() };
  let rulePreview = null;
  let fallbacks = [];
  let fallbackKey = "";
  let scene;
  let selected;
  let editable = false;
  let scale = 1;
  let fitting = true;
  let pan = null;
  let equipmentPress = null;
  let equipmentSession = null;
  let menuItems = "";
  let capabilities = new Map();
  let controlState = {};

  function layout() {
    if (!scene) return;
    const { width, height, background } = scene.artboard;
    stage.style.width = `${Math.ceil(width * scale) + fittedPadding}px`;
    stage.style.height = `${Math.ceil(height * scale) + fittedPadding}px`;
    board.style.width = `${width}px`;
    board.style.height = `${height}px`;
    board.style.setProperty("--mimic-background", background);
    board.style.setProperty("--mimic-unit-pixel", `${1 / scale}px`);
    board.style.transform = `scale(${scale})`;
    get("zoom").textContent = `${Math.round(scale * 100)}%`;
    get("zoom-in").disabled = scale >= 4;
    get("zoom-out").disabled = scale <= 0.125;
  }

  function fit() {
    if (!scene || !viewport.clientWidth || !viewport.clientHeight) return;
    fitting = true;
    const { width, height } = scene.artboard;
    scale = Math.max(0.01, Math.min(4, (viewport.clientWidth - fittedPadding) / width,
      (viewport.clientHeight - fittedPadding) / height));
    layout();
    viewport.scrollTo(0, 0);
  }

  function zoom(factor) {
    if (!scene) return;
    fitting = false;
    const bounds = board.getBoundingClientRect();
    const window = viewport.getBoundingClientRect();
    const x = (window.left + viewport.clientWidth / 2 - bounds.left) / scale;
    const y = (window.top + viewport.clientHeight / 2 - bounds.top) / scale;
    scale = clamp(scale * factor, 0.125, 4);
    layout();
    centerAt(x, y);
  }

  function centerAt(x, y) {
    viewport.scrollTo(board.offsetLeft + stage.offsetLeft + x * scale - viewport.clientWidth / 2,
      board.offsetTop + stage.offsetTop + y * scale - viewport.clientHeight / 2);
  }

  function center() {
    const item = scene?.items.find(item => item.id === selected);
    if (item) centerAt(item.x + item.width / 2, item.y + item.height / 2);
  }

  function select(id, geometry) {
    selected = id;
    const item = geometry ?? scene?.items.find(item => item.id === id);
    selection.hidden = !editable || !item;
    get("center").hidden = !hooks.interactive || !editable;
    get("center").disabled = !item;
    if (item) box(selection, item);
    if (editable) {
      const tabId = id ?? scene?.items.at(-1)?.id;
      for (const [key, node] of nodes) {
        node.setAttribute("aria-pressed", String(key === id));
        node.tabIndex = key === tabId ? 0 : -1;
      }
    }
    const points = !editable ? [] : item?.points ?? [];
    while (waypoints.children.length > points.length) waypoints.lastElementChild.remove();
    for (const [index, point] of points.entries()) {
      let handle = waypoints.children[index];
      if (!handle) {
        handle = document.createElement("button");
        handle.type = "button";
        handle.tabIndex = -1;
        handle.dataset.pointIndex = index;
        handle.setAttribute("aria-label", `Drag waypoint ${index + 1}`);
        waypoints.append(handle);
      }
      handle.style.left = `${point.x}px`;
      handle.style.top = `${point.y}px`;
    }
  }

  function render(next, { authored = false, active = null, reset = false } = {}) {
    if (reset || scene !== next || authored) card.close();
    if (reset) {
      commands.cancel();
      publication = { values: new Map(), basis: "", rules: new Map(), time: null, motion: new Map() };
      rulePreview = null;
      cancelPan();
      get("pan").setAttribute("aria-pressed", "false");
      viewport.classList.remove("mimic-panning");
      fitting = true;
    }
    const sizeChanged = scene?.artboard.width !== next?.artboard.width || scene?.artboard.height !== next?.artboard.height;
    const replaced = scene !== next || editable !== authored;
    if (replaced) {
      if (editable !== authored) {
        nodes.clear();
        layer.replaceChildren();
      }
      editable = authored;
      scene = next;
      const items = scene?.items ?? [];
      const library = new Map((scene?.symbols ?? []).map(symbol => [symbol.id, { symbol, key: JSON.stringify(symbol) }]));
      const alive = new Set(items.map(item => item.id));
      for (const [id, node] of nodes) {
        if (!alive.has(id)) {
          node.remove();
          nodes.delete(id);
        }
      }
      items.forEach((item, index) => {
        let node = nodes.get(item.id);
        const inspectable = !editable && opensEquipmentCard(item);
        if (!node || node.dataset.kind !== item.kind || inspectable !== node.hasAttribute("data-equipment-card")) {
          node?.remove();
          node = document.createElement(editable || inspectable ? "button" : "div");
          node.className = "mimic-item";
          node.dataset.itemId = item.id;
          node.dataset.kind = item.kind;
          if (editable || inspectable) node.type = "button";
          else if (item.kind === "tank") {
            node.tabIndex = 0;
            node.setAttribute("role", "img");
          }
          nodes.set(item.id, node);
        }
        if (inspectable) {
          node.dataset.equipmentCard = "";
          node.setAttribute("aria-label", `Inspect ${item.name}`);
          node.setAttribute("aria-expanded", "false");
          node.setAttribute("aria-controls", "mimic-equipment-card");
        }
        if (editable) node.setAttribute("aria-label", item.name);
        const definition = library.get(item.symbol_id);
        const drawing = definition && drawnSymbols.get(node) !== definition.key ? drawMimicSymbol(definition.symbol) : null;
        if (drawing) drawnSymbols.set(node, definition.key);
        paint(node, item, commands, editable, drawing);
        painted.delete(node);
        if (layer.children[index] !== node) layer.insertBefore(node, layer.children[index] ?? null);
      });
    }
    root.hidden = !scene;
    if (scene) {
      if (fitting && (sizeChanged || reset)) fit();
      layout();
    }
    select(active);
    if (replaced) {
      paintReadings();
      paintControls();
      const items = (scene?.items ?? []).filter(isMimicControl);
      const choices = get("control-focus");
      const current = choices.value;
      choices.replaceChildren(...items.map(item => new Option(item.name, item.id)));
      if (items.some(item => item.id === current)) choices.value = current;
      get("control-nav").hidden = editable || !items.length;
      get("control-zoom").hidden = editable || !items.length;
    }
  }

  function preview(item) {
    const node = nodes.get(item.id);
    if (node) {
      box(node, item);
      previewEquipment(node, item);
    }
    select(item.id, item);
  }

  function cancelPan(restore = true) {
    commands.cancel();
    equipmentPress = null;
    const previous = pan;
    pan = null;
    if (!previous) return;
    if (restore) viewport.scrollTo(previous.left, previous.top);
    if (viewport.hasPointerCapture(previous.id)) viewport.releasePointerCapture(previous.id);
  }

  get("fit").addEventListener("click", fit);
  get("zoom-in").addEventListener("click", () => zoom(1.25));
  get("zoom-out").addEventListener("click", () => zoom(0.8));
  get("center").addEventListener("click", center);
  get("control-zoom").addEventListener("click", () => {
    const item = scene?.items.find(item => item.id === get("control-focus").value);
    if (!item) return;
    commands.cancel();
    fitting = false;
    scale = clamp(Math.min((viewport.clientWidth - 24) / item.width,
      (viewport.clientHeight - 24) / item.height), 0.125, 1.35);
    layout();
    centerAt(item.x + item.width / 2, item.y + item.height / 2);
  });
  get("pan").addEventListener("click", () => {
    commands.cancel();
    const on = get("pan").getAttribute("aria-pressed") !== "true";
    get("pan").setAttribute("aria-pressed", String(on));
    viewport.classList.toggle("mimic-panning", on);
    paintControls();
  });

  viewport.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !event.isPrimary) return;
    if (get("pan").getAttribute("aria-pressed") === "true") {
      event.preventDefault();
      pan = { id: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
      viewport.setPointerCapture(event.pointerId);
      return;
    }
    const item = event.target.closest(".mimic-item");
    if (!editable) {
      equipmentPress = item?.hasAttribute("data-equipment-card")
        ? { item, id: event.pointerId, x: event.clientX, y: event.clientY, moved: false } : null;
      return;
    }
    const point = event.target.closest("[data-point-index]");
    if (item || point || event.target === resizeHandle) {
      hooks.start?.(event, item?.dataset.itemId ?? selected, event.target === resizeHandle,
        point ? Number(point.dataset.pointIndex) : null);
    }
  });
  viewport.addEventListener("pointermove", event => {
    if (pan?.id === event.pointerId) viewport.scrollTo(pan.left + pan.x - event.clientX, pan.top + pan.y - event.clientY);
    if (equipmentPress?.id === event.pointerId &&
        Math.hypot(event.clientX - equipmentPress.x, event.clientY - equipmentPress.y) >= 5) equipmentPress.moved = true;
  });
  viewport.addEventListener("pointerup", event => {
    if (pan?.id === event.pointerId) cancelPan(false);
  });
  for (const type of ["lostpointercapture", "pointercancel"]) {
    viewport.addEventListener(type, event => {
      if (pan?.id === event.pointerId) cancelPan();
      if (type === "pointercancel" && equipmentPress?.id === event.pointerId) equipmentPress = null;
    });
  }
  viewport.addEventListener("keydown", event => {
    if (event.key === "Escape" && pan) {
      cancelPan();
      event.preventDefault();
      event.stopPropagation();
    }
  });
  layer.addEventListener("click", event => {
    const item = event.target.closest(".mimic-item");
    if (!item) return;
    if (editable) hooks.select?.(item.dataset.itemId);
    else if (item.hasAttribute("data-equipment-card")) {
      const press = equipmentPress;
      equipmentPress = null;
      if (get("pan").getAttribute("aria-pressed") === "true" || event.detail && (press?.item !== item || press.moved)) return;
      openEquipment(item.dataset.itemId, item);
    }
  });
  layer.addEventListener("focusin", event => {
    const item = event.target.closest(".mimic-item");
    if (editable && item) hooks.select?.(item.dataset.itemId);
  });
  new ResizeObserver(() => { if (fitting) fit(); }).observe(viewport);

  function paintFallbacks() {
    const list = get("fallback-list");
    list.replaceChildren();
    if (!get("fallbacks").open) return;
    list.append(...fallbacks.map(({ name, property, status }) => {
      const row = document.createElement("li");
      row.textContent = `${name} · ${bindingLabels[property]} · ${fallbackLabels[status] ?? "Unavailable"}`;
      return row;
    }));
  }

  function showFallbacks(next) {
    const wrapper = get("fallbacks");
    const key = JSON.stringify(next);
    if (key === fallbackKey) return;
    fallbackKey = key;
    fallbacks = next;
    wrapper.hidden = !next.length;
    wrapper.querySelector("summary").textContent =
      `${next.length} presentation ${next.length === 1 ? "fallback" : "fallbacks"}`;
    paintFallbacks();
  }

  get("fallbacks").addEventListener("toggle", paintFallbacks);

  function paintPresentation(node, item, pose) {
    const { properties, x, y } = pose;
    const previous = painted.get(node);
    const hidden = properties.visible === false;
    const shownX = hidden && editable ? item.x : x;
    const shownY = hidden && editable ? item.y : y;
    if (previous?.x !== shownX) node.style.left = `${shownX}px`;
    if (previous?.y !== shownY) node.style.top = `${shownY}px`;
    if (previous?.hidden !== hidden || !previous) {
      node.hidden = hidden && !editable;
      node.classList.toggle("mimic-rule-ghost", hidden && editable);
    }
    const color = properties.color;
    const caption = properties.text;
    if (previous?.color !== color || !previous) {
      if (item.kind === "label") node.style.color = color ?? item.color;
      else if (item.kind === "symbol") node.style.color = color ?? item.tint;
      else if (item.kind === "rectangle" || item.kind === "separator") node.style.backgroundColor = color ?? item.fill;
      else if (color !== undefined) node.style.setProperty("--mimic-rule-accent", color);
      else node.style.removeProperty("--mimic-rule-accent");
      node.classList.toggle("mimic-rule-accent", color !== undefined);
    }
    if (previous?.caption !== caption || !previous) {
      if (item.kind === "label") node.textContent = caption ?? item.text;
      else showEquipmentCaption(node, caption ?? item.name);
    }
    painted.set(node, { x: shownX, y: shownY, hidden, color, caption });
  }

  function paintReadings() {
    const { values, basis, rules, time, motion } = publication;
    const label = get("basis");
    label.hidden = !basis;
    if (label.textContent !== basis) label.textContent = basis;
    const failures = [];
    for (const item of scene?.items ?? []) {
      const node = nodes.get(item.id);
      if (isMimicControl(item)) continue;
      const trial = editable && rulePreview?.id === item.id ? rulePreview : null;
      const reading = editable ? null : values.get(item.id) ?? null;
      const current = trial ? { ...item, bindings: trial.bindings } : item;
      let hidden = false;
      if (current.bindings?.length || painted.has(node)) {
        const pose = editable && !trial ? { properties: {}, fallbacks: [], x: item.x, y: item.y }
          : presentedMimicItem(current, scene.artboard, binding => trial
            ? sameMimicSource(binding.source, trial.source) ? trial.reading : null
            : rules.get(item.id)?.get(binding.property));
        paintPresentation(node, item, pose);
        hidden = pose.properties.visible === false;
        if (!editable) for (const issue of pose.fallbacks) failures.push({ ...issue, name: item.name });
      }
      const shown = !hidden && !editable;
      const measured = shown ? motion.get(item.id) : null;
      if (item.kind === "symbol") showSymbolTravel(node, item.travel, measured);
      else showEquipmentReading(node, reading, { time: shown ? time : null, motion: measured, reduced: reduction.matches });
    }
    showFallbacks(failures);
    updateEquipmentMenu();
  }

  function openEquipment(id, origin) {
    const node = nodes.get(id);
    const item = scene?.items.find(item => item.id === id);
    if (!equipmentSession || !item || !node?.hasAttribute("data-equipment-card") || node.hidden) return;
    get("equipment-select").value = id;
    card.open(item, origin);
  }

  function updateEquipmentMenu() {
    const items = !editable && equipmentSession ? (scene?.items ?? []).filter(item => {
      const node = nodes.get(item.id);
      return node?.hasAttribute("data-equipment-card") && !node.hidden;
    }) : [];
    const choices = get("equipment-select");
    const ids = JSON.stringify(items.map(item => [item.id, item.name]));
    if (ids !== menuItems) {
      const previous = choices.value;
      choices.replaceChildren(...items.map(item => new Option(item.name, item.id)));
      if (items.some(item => item.id === previous)) choices.value = previous;
      menuItems = ids;
    }
    get("equipment-nav").hidden = get("open-equipment").hidden = !items.length;
    if (card.item && !items.includes(card.item)) card.close(true);
  }

  get("open-equipment").addEventListener("click", event => openEquipment(get("equipment-select").value, event.currentTarget));

  function equipmentContext(session) {
    if (equipmentSession === session) return;
    equipmentSession = session;
    card.close();
    updateEquipmentMenu();
  }

  function readings(values, basis, rules = new Map(), time = null, motion = new Map()) {
    publication = { values, basis, rules, time, motion };
    paintReadings();
  }

  function previewBindings(next) {
    rulePreview = next;
    paintReadings();
  }

  function paintControls() {
    if (editable) return;
    for (const item of scene?.items ?? []) {
      if (isMimicControl(item)) commands.render(nodes.get(item.id), item, capabilities, controlState);
    }
  }

  function updateControls(next, state) {
    capabilities = next;
    controlState = state;
    paintControls();
  }

  return { viewport, board, render, preview, center, select, cancelPan, readings, previewBindings, updateControls,
    equipmentContext, diagnosticsNotice: card.diagnosticsNotice, equipmentReadings: card.readings, equipmentHistory: card.history,
    get scale() { return scale; },
    grid(on) { board.classList.toggle("mimic-grid", on); },
    focus(id) { nodes.get(id)?.focus({ preventScroll: true }); },
  };
}
