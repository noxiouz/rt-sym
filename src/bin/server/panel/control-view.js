import { controlNotice, exactControlNumber, gaugeFraction, knobGrid, switchPositions } from "./model.js";

function node(tag, attrs, text) {
  const result = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) result.setAttribute(key, value);
  if (text !== undefined) result.textContent = text;
  return result;
}

const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 10, useGrouping: false });
function numeric(value) {
  const size = Math.abs(value);
  return size >= 1e9 || (size > 0 && size < 1e-6) ? value.toExponential(6) : number.format(value);
}
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };

export function controlWidget(article, card, { target, duplicate, apply, retry }) {
  const grid = card.kind === "knob" ? knobGrid(card) : null;
  let preview = null;
  let pointer = null;
  let confirmed;
  let revision;
  let writable = false;
  const top = node("p", { class: "control-confirmed" });
  const value = node("strong", {}, "—");
  top.append(value);
  if (card.units) top.append(node("span", { class: "instrument-units" }, card.units));
  const status = node("p", { class: "instrument-quality control-status", role: "status" });
  const staged = node("p", { class: "control-preview", hidden: "" });
  const retryButton = node("button", { class: "control-retry", type: "button", hidden: "" }, "Retry setting");
  retryButton.addEventListener("click", () => retry?.(card.id));

  function commit(setting) {
    if (!writable) return;
    preview = null;
    paint();
    apply?.(card.id, setting);
  }

  const face = grid ? node("div", { class: "control-knob", tabindex: apply ? "0" : "-1", role: "slider", "aria-label": card.label,
    "aria-valuemin": grid[0], "aria-valuemax": grid.at(-1) }) : null;
  const handle = face && node("span", { class: "control-knob-handle", "aria-hidden": "true" });
  const limits = grid ? node("p", { class: "control-limits" }) : null;
  const positionButtons = new Map();
  const switchBox = !grid && node("div", { class: "control-positions", role: "group", "aria-label": card.label });
  if (face) {
    face.append(node("span", { class: "control-knob-track", "aria-hidden": "true" }), handle);
    const lower = node("span", {}, numeric(grid[0]));
    const upper = node("span", {}, numeric(grid.at(-1)));
    if (lower.textContent === upper.textContent) {
      lower.textContent = String(grid[0]);
      upper.textContent = String(grid.at(-1));
    }
    limits.append(lower, upper);
    article.append(face, limits);
    if (apply) {
      face.setAttribute("aria-describedby", `knob-help-${article.dataset.cardIndex}`);
      const help = node("p", { id: `knob-help-${article.dataset.cardIndex}`, class: "control-help" }, "Drag to set, or use arrows then Enter.");
      article.append(help);
    }
  } else {
    for (const position of switchPositions) {
      const { label, value } = card[position];
      const control = node("button", { type: "button", "data-position": position, tabindex: apply ? "0" : "-1" });
      control.append(node("strong", {}, label), node("span", {}, exactControlNumber(value)));
      control.addEventListener("click", () => commit({ position }));
      control.addEventListener("keydown", event => {
        if (event.repeat && ["Enter", " "].includes(event.key)) event.preventDefault();
      });
      positionButtons.set(position, control);
      switchBox.append(control);
    }
    article.append(switchBox);
  }
  article.append(top, status, staged, retryButton);

  function nearestTick() {
    if (!Number.isFinite(confirmed) || confirmed <= grid[0]) return 0;
    if (confirmed >= grid.at(-1)) return grid.length - 1;
    for (let tick = 1; tick < grid.length; tick += 1) {
      if (confirmed <= grid[tick]) return grid[tick] - confirmed < confirmed - grid[tick - 1] ? tick : tick - 1;
    }
    return 0;
  }

  function paint() {
    if (face) {
      const position = preview === null ? confirmed : grid[preview];
      const fraction = gaugeFraction(position, grid[0], grid.at(-1));
      handle.hidden = fraction === null;
      if (fraction !== null) handle.style.transform = `rotate(${270 * fraction - 135}deg)`;
      face.setAttribute("aria-disabled", String(!writable));
      face.setAttribute("aria-valuenow", grid[preview ?? nearestTick()]);
      face.setAttribute("aria-valuetext", preview !== null ? `Preview ${grid[preview]}`
        : Number.isFinite(confirmed) ? `Confirmed ${confirmed}` : "No setting");
    } else {
      for (const [position, control] of positionButtons) {
        control.setAttribute("aria-pressed", String(Object.is(confirmed, card[position].value)));
        control.setAttribute("aria-disabled", String(!writable));
      }
    }
    staged.hidden = preview === null;
    if (preview !== null) setText(staged, `Preview · ${numeric(grid[preview])}`);
  }

  function cancelPreview() {
    preview = null;
    if (pointer !== null) {
      const captured = pointer;
      pointer = null;
      if (face.hasPointerCapture(captured)) face.releasePointerCapture(captured);
    }
  }

  function point(event) {
    const rect = face.getBoundingClientRect();
    const x = event.clientX - (rect.left + rect.width / 2);
    const y = (rect.top + rect.height / 2) - event.clientY;
    if (Math.hypot(x, y) < 5) return;
    const angle = Math.atan2(x, y) * 180 / Math.PI;
    const fraction = Math.max(0, Math.min(1, (angle + 135) / 270));
    preview = Math.round(fraction * (grid.length - 1));
    paint();
  }

  if (face && apply) {
    face.addEventListener("pointerdown", event => {
      if (!writable || !event.isPrimary || event.button !== 0 || pointer !== null) return;
      event.preventDefault();
      face.focus({ preventScroll: true });
      pointer = event.pointerId;
      face.setPointerCapture(pointer);
      point(event);
    });
    face.addEventListener("pointermove", event => {
      if (writable && event.pointerId === pointer) point(event);
    });
    face.addEventListener("pointerup", event => {
      if (event.pointerId !== pointer) return;
      pointer = null;
      if (writable && preview !== null) commit({ tick: preview });
    });
    for (const type of ["pointercancel", "lostpointercapture"]) {
      face.addEventListener(type, event => {
        if (event.pointerId !== pointer) return;
        pointer = preview = null;
        paint();
      });
    }
    face.addEventListener("keydown", event => {
      if (!writable || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (pointer !== null && event.key !== "Escape") return;
      const before = typeof preview === "number" ? preview : nearestTick();
      switch (event.key) {
        case "ArrowRight": case "ArrowUp": preview = Math.min(grid.length - 1, before + 1); break;
        case "ArrowLeft": case "ArrowDown": preview = Math.max(0, before - 1); break;
        case "Home": preview = 0; break;
        case "End": preview = grid.length - 1; break;
        case "Escape": cancelPreview(); break;
        case " ": case "Enter":
          if (!event.repeat && preview !== null) commit({ tick: preview });
          break;
        default: return;
      }
      event.preventDefault();
      paint();
    });
    face.addEventListener("blur", () => {
      if (pointer === null && preview !== null) { preview = null; paint(); }
    });
  }

  return (session, state = {}) => {
    article.toggleAttribute("data-playback-control", Boolean(state.playback));
    if (state.playback) {
      writable = false;
      cancelPreview();
      confirmed = revision = undefined;
      retryButton.hidden = true;
      setText(value, "—");
      value.title = "";
      setText(status, "Go Live to use this control.");
      status.removeAttribute("data-error");
      paint();
      return;
    }
    const { current, pending, notice, unavailable } = state;
    const row = target && !duplicate ? current?.controls.find(row => row.card_id === card.id) : null;
    const next = row?.value ?? (session ? undefined : target?.value);
    writable = Boolean(session && state.writable && !pending && row && !row.blocker && Number.isFinite(next));
    const authorityChanged = revision !== current?.revision || !writable || !Object.is(next, confirmed);
    if (authorityChanged) cancelPreview();
    confirmed = next;
    revision = current?.revision;
    const selected = !grid && Number.isFinite(next) ? switchPositions.find(id => Object.is(card[id].value, next)) : null;
    const usesGrid = Number.isFinite(next) && (grid ? grid.includes(next) : Boolean(selected));
    const samePending = pending?.body.card_id === card.id;
    const sameNotice = notice?.card === card.id;
    const position = samePending && pending.body.setting.position;
    const action = switchPositions.includes(position) ? card[position] : null;
    const applying = pending?.phase === "uncertain" ? "Outcome unconfirmed" : "Applying…";
    const description = duplicate ? "Duplicate card ID" : !target ? "Unbound"
      : samePending ? action ? `${action.label} · ${exactControlNumber(action.value)} · ${applying}` : applying
      : row?.blocker || (unavailable ? "Setting readback unavailable."
        : state.refreshing ? "Refreshing confirmed settings…"
        : sameNotice ? controlNotice(card, notice) : !session ? "Saved setting · Create run to adjust"
        : !current ? "Waiting for confirmed setting…" : !row ? "Saved control unavailable"
        : usesGrid ? "Confirmed setting" : "Confirmed custom setting");
    const prefix = Number.isFinite(next) && session && (sameNotice || samePending || row?.blocker || unavailable || state.refreshing)
      ? state.refreshing ? "Last confirmed · " : usesGrid ? "Confirmed · " : "Confirmed custom · " : "";
    const exact = Number.isFinite(next) ? exactControlNumber(next) : "";
    setText(value, selected ? `${card[selected].label} · ${exact}` : exact ? grid ? numeric(next) : exact : "—");
    value.title = exact;
    setText(status, (!apply && session ? "Read-only · " : "") + prefix + description);
    status.toggleAttribute("data-error", Boolean(row?.blocker || sameNotice && notice.error));
    retryButton.hidden = !(samePending && pending.phase === "uncertain" && state.canRetry && row && !row.blocker && Number.isFinite(next));
    if (!retryButton.hidden) setText(retryButton, action ? `Retry ${action.label}` : "Retry setting");
    paint();
  };
}
