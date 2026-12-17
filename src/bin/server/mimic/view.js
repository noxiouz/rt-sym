import { paintEquipment, previewEquipment, showEquipmentCaption, showEquipmentReading } from "./equipment.js";
import { bindingLabels, fallbackLabels, presentedMimicItem, sameMimicSource } from "./presentation.js";

const fittedPadding = 28;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function box(node, item) {
  for (const field of ["width", "height"]) node.style[field] = `${item[field]}px`;
  node.style.left = `${item.x}px`;
  node.style.top = `${item.y}px`;
}
function paint(node, item) {
  box(node, item);
  if (item.kind === "label") {
    node.textContent = item.text;
    node.style.color = item.color;
    node.style.fontSize = `${item.font_size}px`;
    node.style.textAlign = item.alignment;
    node.style.fontWeight = item.weight === "semibold" ? "600" : "400";
  } else if (item.kind === "rectangle" || item.kind === "separator") {
    node.style.backgroundColor = item.fill;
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
      </div>
      <p id="mimic-basis" hidden></p>
      <details id="mimic-fallbacks" hidden>
        <summary>Presentation fallbacks</summary>
        <ul id="mimic-fallback-list"></ul>
      </details>
    </div>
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
    </div>`;
  const get = id => root.querySelector(`#mimic-${id}`);
  const viewport = get("viewport");
  const board = get("artboard");
  const stage = root.querySelector(".mimic-stage");
  const layer = board.querySelector(".mimic-items");
  const selection = board.querySelector(".mimic-selection");
  const resizeHandle = get("resize");
  const waypoints = selection.querySelector(".mimic-waypoints");
  const nodes = new Map();
  const painted = new WeakMap();
  let publication = { values: new Map(), basis: "", rules: new Map(), time: null };
  let rulePreview = null;
  let fallbacks = [];
  let fallbackKey = "";
  let scene;
  let selected;
  let editable = false;
  let scale = 1;
  let fitting = true;
  let pan = null;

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
    if (reset) {
      publication = { values: new Map(), basis: "", rules: new Map(), time: null };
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
      const alive = new Set(items.map(item => item.id));
      for (const [id, node] of nodes) {
        if (!alive.has(id)) {
          node.remove();
          nodes.delete(id);
        }
      }
      items.forEach((item, index) => {
        let node = nodes.get(item.id);
        if (!node || node.dataset.kind !== item.kind) {
          node?.remove();
          node = document.createElement(editable ? "button" : "div");
          node.className = "mimic-item";
          node.dataset.itemId = item.id;
          node.dataset.kind = item.kind;
          if (editable) node.type = "button";
          nodes.set(item.id, node);
        }
        if (editable) node.setAttribute("aria-label", item.name);
        paint(node, item);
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
    if (replaced) paintReadings();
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
  get("pan").addEventListener("click", () => {
    const on = get("pan").getAttribute("aria-pressed") !== "true";
    get("pan").setAttribute("aria-pressed", String(on));
    viewport.classList.toggle("mimic-panning", on);
  });

  viewport.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !event.isPrimary) return;
    if (get("pan").getAttribute("aria-pressed") === "true") {
      event.preventDefault();
      pan = { id: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
      viewport.setPointerCapture(event.pointerId);
      return;
    }
    if (!editable) return;
    const item = event.target.closest(".mimic-item");
    const point = event.target.closest("[data-point-index]");
    if (item || point || event.target === resizeHandle) {
      hooks.start?.(event, item?.dataset.itemId ?? selected, event.target === resizeHandle,
        point ? Number(point.dataset.pointIndex) : null);
    }
  });
  viewport.addEventListener("pointermove", event => {
    if (pan?.id === event.pointerId) viewport.scrollTo(pan.left + pan.x - event.clientX, pan.top + pan.y - event.clientY);
  });
  viewport.addEventListener("pointerup", event => {
    if (pan?.id === event.pointerId) cancelPan(false);
  });
  for (const type of ["lostpointercapture", "pointercancel"]) {
    viewport.addEventListener(type, event => {
      if (pan?.id === event.pointerId) cancelPan();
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
    if (editable && item) hooks.select?.(item.dataset.itemId);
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
    const { values, basis, rules, time } = publication;
    const label = get("basis");
    label.hidden = !basis;
    if (label.textContent !== basis) label.textContent = basis;
    const failures = [];
    for (const item of scene?.items ?? []) {
      const node = nodes.get(item.id);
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
      showEquipmentReading(node, reading, { time: hidden || editable ? null : time });
    }
    showFallbacks(failures);
  }

  function readings(values, basis, rules = new Map(), time = null) {
    publication = { values, basis, rules, time };
    paintReadings();
  }

  function previewBindings(next) {
    rulePreview = next;
    paintReadings();
  }

  return { viewport, board, render, preview, center, select, cancelPan, readings, previewBindings,
    get scale() { return scale; },
    grid(on) { board.classList.toggle("mimic-grid", on); },
    focus(id) { nodes.get(id)?.focus({ preventScroll: true }); },
  };
}
