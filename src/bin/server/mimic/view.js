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

// Keep a single picker and a single set of view controls at every width.
// Container queries expose the corresponding toggle when the group no longer fits.
function mimicTools(toolbar) {
  const groups = Array.from(toolbar.querySelectorAll("[popovertarget]"), button => ({
    button, panel: toolbar.querySelector("#" + button.getAttribute("popovertarget")),
  }));
  const current = () => groups.find(({ panel }) => panel.matches(":popover-open"));

  function position({ button, panel }) {
    const anchor = button.getBoundingClientRect();
    const bottom = toolbar.getBoundingClientRect().bottom;
    const below = innerHeight - bottom;
    const above = below < 160 && anchor.top > below;
    panel.style.setProperty("--mimic-tool-left", `${anchor.left}px`);
    panel.style.setProperty("--mimic-tool-space", `${(above ? anchor.top : below) - 12}px`);
    panel.style.top = above ? "auto" : `${bottom + 4}px`;
    panel.style.bottom = above ? `${innerHeight - anchor.top + 4}px` : "auto";
  }

  function update() {
    for (const group of groups) {
      const { button, panel } = group;
      const compact = getComputedStyle(button).display !== "none";
      if (panel.matches(":popover-open")) {
        if (!button.getClientRects().length) panel.hidePopover();
        else position(group);
      }
      if (button.classList.contains("mimic-toggle") && panel.hasAttribute("popover") !== compact) {
        const focused = document.activeElement;
        panel.toggleAttribute("popover", compact);
        if (compact && panel.contains(focused)) button.focus({ preventScroll: true });
        if (!compact && focused === button) panel.querySelector("select, button:enabled")?.focus({ preventScroll: true });
      }
    }
  }

  for (const group of groups) {
    group.panel.addEventListener("beforetoggle", event => {
      if (event.newState === "open") position(group);
    });
  }
  new ResizeObserver(update).observe(toolbar);
  window.addEventListener("scroll", () => current()?.panel.hidePopover());
  toolbar.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing) return;
    const group = current();
    if (!group) return;
    event.preventDefault();
    event.stopPropagation();
    group.panel.hidePopover();
    group.button.focus({ preventScroll: true });
  });
  return () => current()?.panel.hidePopover();
}

// Both surfaces use the same board, item elements and viewport transform.
export function createMimicView(root, hooks = {}) {
  root.innerHTML = `
    <div class="mimic-tools">
      <div class="mimic-authoring"></div>
      <div id="mimic-control-nav" hidden>
        <button type="button" class="mimic-toggle" id="mimic-control-toggle" popovertarget="mimic-control-panel">
          Control<svg class="mimic-icon mimic-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </button>
        <div id="mimic-control-panel" class="mimic-picker">
          <label>Control <select id="mimic-control-focus"></select></label>
          <button id="mimic-control-zoom" type="button">Zoom to control</button>
        </div>
      </div>
      <div id="mimic-equipment-nav" hidden>
        <button type="button" class="mimic-toggle" id="mimic-equipment-toggle" popovertarget="mimic-equipment-panel">
          Equipment<svg class="mimic-icon mimic-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </button>
        <div id="mimic-equipment-panel" class="mimic-picker">
          <label>Equipment <select id="mimic-equipment-select"></select></label>
          <button id="mimic-open-equipment" type="button">Inspect</button>
        </div>
      </div>
      <button type="button" id="mimic-status-toggle" popovertarget="mimic-status-panel" title="Reading status" aria-label="Reading status" hidden>
        <svg class="mimic-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg><span>Readings</span>
      </button>
      <div id="mimic-status-panel" popover role="group" aria-label="Reading status">
        <p id="mimic-basis" hidden></p>
        <details id="mimic-fallbacks" hidden>
          <summary>Presentation fallbacks</summary>
          <ul id="mimic-fallback-list"></ul>
        </details>
      </div>
      <div class="mimic-navigation">
        <button type="button" class="mimic-toggle" id="mimic-view-toggle" popovertarget="mimic-view-panel">
          View<svg class="mimic-icon mimic-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </button>
        <div id="mimic-view-panel" role="group" aria-label="Artboard view">
          <div class="mimic-magnification">
            <button id="mimic-zoom-out" type="button" aria-label="Zoom out" title="Zoom out"><svg class="mimic-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg></button>
            <output id="mimic-zoom" aria-label="Artboard zoom"></output>
            <button id="mimic-zoom-in" type="button" aria-label="Zoom in" title="Zoom in"><svg class="mimic-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg></button>
          </div>
          <button id="mimic-fit" type="button" title="Fit artboard"><svg class="mimic-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/></svg>Fit</button>
          <button id="mimic-pan" type="button" aria-pressed="false"><svg class="mimic-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2"/><path d="M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2"/><path d="M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/></svg>Pan</button>
          <button id="mimic-center" type="button" aria-label="Center item" title="Center item" hidden>
            <svg class="mimic-icon" viewBox="0 0 24 24" aria-hidden="true"><line x1="2" x2="5" y1="12" y2="12"/><line x1="19" x2="22" y1="12" y2="12"/><line x1="12" x2="12" y1="2" y2="5"/><line x1="12" x2="12" y1="19" y2="22"/><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="3"/></svg><span>Center item</span>
          </button>
        </div>
      </div>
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
  const closeTool = mimicTools(root.querySelector(".mimic-tools"));
  const surface = root.querySelector(".mimic-surface");
  const cardPanel = get("equipment-card");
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
  function syncEquipmentSheet() {
    const covered = !cardPanel.hidden && getComputedStyle(cardPanel).position === "absolute";
    if (covered && viewport.contains(document.activeElement)) get("card-title").focus({ preventScroll: true });
    viewport.inert = covered;
  }
  const card = createEquipmentCard(cardPanel, {
    select(next, retry) {
      commands.cancel();
      syncEquipmentSheet();
      for (const node of nodes.values()) {
        if (node.hasAttribute("data-equipment-card")) node.setAttribute("aria-expanded", String(node.dataset.itemId === next?.item));
      }
      hooks.inspect?.(next, retry);
    },
    viewSource: hooks.viewSource, seekTransition: hooks.seekTransition, seekStop: hooks.seekStop,
    returnFocus(origin) {
      const control = [origin, get("equipment-toggle"), get("equipment-select"), get("view-toggle"), get("fit")]
        .find(node => node?.getClientRects().length);
      control?.focus({ preventScroll: !viewport.contains(control) });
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
    fitting = true;
    if (!scene || !viewport.clientWidth || !viewport.clientHeight || pan || hooks.gesturing?.()) return;
    const { width, height } = scene.artboard;
    scale = clamp(Math.min((viewport.clientWidth - fittedPadding) / width,
      (viewport.clientHeight - fittedPadding) / height), 0.01, 4);
    layout();
    viewport.scrollTo(0, 0);
  }

  function zoom(factor) {
    if (!scene || pan || hooks.gesturing?.()) return;
    commands.cancel();
    revealDrawing();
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
      closeTool();
      if (editable !== authored) {
        nodes.clear();
        layer.replaceChildren();
      }
      editable = authored;
      root.querySelector(".mimic-authoring").hidden = !editable;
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
    if (scene && (reset || replaced)) {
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
    if (fitting) fit();
  }

  function revealDrawing() {
    if (editable) hooks.reveal?.();
    else if (viewport.inert) card.close();
  }

  get("fit").addEventListener("click", () => {
    commands.cancel();
    closeTool();
    revealDrawing();
    fit();
  });
  get("zoom-in").addEventListener("click", () => zoom(1.25));
  get("zoom-out").addEventListener("click", () => zoom(0.8));
  get("center").addEventListener("click", () => {
    closeTool();
    revealDrawing();
    center();
    nodes.get(selected)?.focus({ preventScroll: true });
  });
  get("control-zoom").addEventListener("click", () => {
    const item = scene?.items.find(item => item.id === get("control-focus").value);
    if (!item) return;
    closeTool();
    revealDrawing();
    commands.cancel();
    fitting = false;
    scale = clamp(Math.min((viewport.clientWidth - 24) / item.width,
      (viewport.clientHeight - 24) / item.height), 0.125, 1.35);
    layout();
    centerAt(item.x + item.width / 2, item.y + item.height / 2);
  });
  get("pan").addEventListener("click", () => {
    closeTool();
    revealDrawing();
    commands.cancel();
    const on = get("pan").getAttribute("aria-pressed") !== "true";
    get("pan").setAttribute("aria-pressed", String(on));
    viewport.classList.toggle("mimic-panning", on);
    paintControls();
  });

  // A light dismissal over the drawing must not also press a switch or start a drag.
  let dismissed = false;
  surface.addEventListener("pointerdown", event => {
    dismissed = false;
    if (cardPanel.contains(event.target) || event.target.closest(".mimic-inspector")) return;
    const popover = document.querySelector(":popover-open");
    if (popover) popover.hidePopover();
    else if (card.item && viewport.inert) card.close(true);
    else return;
    dismissed = true;
    commands.cancel();
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  surface.addEventListener("click", event => {
    if (dismissed && event.detail) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    dismissed = false;
  }, true);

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
  document.addEventListener("keydown", event => {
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
  function reflow() {
    commands.cancel();
    equipmentPress = null;
    if (card.item) syncEquipmentSheet();
    if (fitting) fit();
  }
  new ResizeObserver(reflow).observe(viewport);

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
    const status = get("status-toggle");
    status.hidden = editable || !basis && !failures.length;
    status.title = basis || "Reading status";
    status.toggleAttribute("data-warning", Boolean(failures.length || basis.includes("Stale")));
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

  get("open-equipment").addEventListener("click", event => {
    closeTool();
    openEquipment(get("equipment-select").value, event.currentTarget);
  });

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

  return { viewport, board, render, preview, center, select, cancelPan, readings, previewBindings, updateControls, reflow,
    equipmentContext, diagnosticsNotice: card.diagnosticsNotice, equipmentReadings: card.readings, equipmentHistory: card.history,
    get scale() { return scale; },
    get gesturing() { return Boolean(pan); },
    grid(on) { board.classList.toggle("mimic-grid", on); },
    focus(id) { nodes.get(id)?.focus({ preventScroll: true }); },
  };
}
