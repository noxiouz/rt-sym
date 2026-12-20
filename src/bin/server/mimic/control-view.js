import { controlLabel, controlNotice, exactControlNumber, switchPositions } from "../panel/model.js";
import { resolveMimicControl } from "./controls.js";

function make(tag, className, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

const text = (node, content) => { if (node.textContent !== content) node.textContent = content; };
const queries = ".mimic-command, .mimic-control-retry";

export function createMimicControlView(viewport, hooks = {}) {
  const widgets = new WeakMap();
  const permissions = new WeakMap();
  const candidate = target => target instanceof Element ? target.closest(queries) : null;
  let press = null;
  const cancel = () => { press = null; };

  function visibleButton(button) {
    const box = button.getBoundingClientRect();
    const clip = viewport.getBoundingClientRect();
    const left = Math.max(box.left, clip.left, 0);
    const top = Math.max(box.top, clip.top, 0);
    const right = Math.min(box.right, clip.right, document.documentElement.clientWidth);
    const bottom = Math.min(box.bottom, clip.bottom, document.documentElement.clientHeight);
    if (right <= left || bottom <= top) return false;
    for (const y of [.5, .15, .85]) {
      for (const x of [.5, .15, .85]) {
        const hit = document.elementFromPoint(left + x * (right - left), top + y * (bottom - top));
        if (candidate(hit) === button) return true;
      }
    }
    return false;
  }

  function authority(button) {
    if (!button || hooks.panning?.() || !viewport.contains(button)) return null;
    return permissions.get(button) ?? null;
  }

  function activate(button, stamp) {
    if (!stamp || authority(button) !== stamp || !visibleButton(button)) return;
    const { id, setting, expected } = stamp;
    if (setting) hooks.apply?.(id, setting, expected);
    else if (hooks.retry?.(id, expected)) {
      widgets.get(button.closest(".mimic-item"))?.positions.get(stamp.position)?.focus({ preventScroll: true });
    }
  }

  if (hooks.apply) {
    viewport.addEventListener("pointerdown", event => {
      cancel();
      if (!event.isTrusted || !event.isPrimary || event.button !== 0) return;
      const button = candidate(event.target);
      const stamp = authority(button);
      if (stamp) press = { button, stamp, pointer: event.pointerId, x: event.clientX, y: event.clientY };
    });
    document.addEventListener("pointermove", event => {
      if (press?.pointer === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) cancel();
    });
    document.addEventListener("pointerup", event => {
      if (press?.pointer !== event.pointerId) return;
      const hit = candidate(document.elementFromPoint(event.clientX, event.clientY));
      if (!event.isTrusted || candidate(event.target) !== press.button || hit !== press.button
          || authority(press.button) !== press.stamp) cancel();
      else press.released = true;
    });
    document.addEventListener("pointercancel", cancel);
    document.addEventListener("lostpointercapture", event => {
      if (press?.pointer === event.pointerId && !press.released) cancel();
    });
    viewport.addEventListener("focusout", event => {
      if (press?.button === event.target) cancel();
    });
    window.addEventListener("blur", cancel);
    window.addEventListener("resize", cancel);
    document.addEventListener("visibilitychange", () => { if (document.hidden) cancel(); });
    viewport.addEventListener("keydown", event => {
      if (event.key === "Escape") cancel();
      if (!event.isTrusted || !["Enter", " "].includes(event.key)) return;
      const button = candidate(event.target);
      if (!button) return;
      event.preventDefault();
      if (event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const stamp = authority(button);
      press = stamp && visibleButton(button) ? { button, stamp, key: event.key } : null;
    });
    viewport.addEventListener("keyup", event => {
      if (!event.isTrusted || !["Enter", " "].includes(event.key)) return;
      const button = candidate(event.target);
      if (!button) return;
      event.preventDefault();
      const before = press;
      cancel();
      if (before?.key === event.key && before.button === button && !event.altKey && !event.ctrlKey && !event.metaKey) {
        activate(button, before.stamp);
      }
    });
    viewport.addEventListener("click", event => {
      const button = candidate(event.target);
      if (!button) return;
      const before = press;
      cancel();
      if (!event.isTrusted) return;
      event.preventDefault();
      if (event.detail > 0) {
        if (before?.button === button && before.released) activate(button, before.stamp);
      } else if (!before) {
        // Assistive technology can activate a native button without a pointer or key sequence.
        activate(button, authority(button));
      }
    });
  }

  function populate(node, item, editable) {
    const heading = make("span", "mimic-control-name", item.name);
    if (editable) {
      const caption = make("span", "mimic-control-status", item.control ? "Assigned · Draft" : "Unbound");
      node.replaceChildren(heading, caption);
      return;
    }
    const owner = make("p", "mimic-control-owner");
    const setting = make("p", "mimic-control-setting");
    const status = make("p", "mimic-control-status");
    status.setAttribute("role", "status");
    const retry = make("button", "mimic-control-retry", "Retry setting");
    retry.type = "button";
    retry.hidden = true;
    const group = make("div", "mimic-control-buttons");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", item.name);
    const positions = new Map();
    for (const position of item.kind === "button" ? [item.position] : switchPositions) {
      const button = make("button", "mimic-command");
      button.type = "button";
      button.dataset.position = position;
      button.setAttribute("aria-disabled", "true");
      button.tabIndex = -1;
      positions.set(position, button);
      group.append(button);
    }
    node.replaceChildren(heading, group, owner, setting, status, retry);
    widgets.set(node, { owner, setting, status, retry, positions });
  }

  function stampFor(button, next) {
    const previous = permissions.get(button);
    if (!next) permissions.delete(button);
    else if (!previous || previous.id !== next.id || previous.expected.session !== next.expected.session
        || previous.expected.generation !== next.expected.generation || previous.expected.revision !== next.expected.revision
        || previous.expected.request_id !== next.expected.request_id || !Object.is(previous.value, next.value)
        || previous.assignment !== next.assignment) permissions.set(button, next);
    if (press?.button === button && authority(button) !== press.stamp) cancel();
  }

  function render(node, item, capabilities, state = {}) {
    const widget = widgets.get(node);
    if (!widget) return;
    const resolved = resolveMimicControl(item, capabilities);
    const proof = resolved?.mirror ?? item.control;
    const card = resolved?.card;
    const live = !state.playback && Boolean(state.session);
    const row = live && card ? state.current?.controls.find(row => row.card_id === card.id) : null;
    const value = row?.value;
    const finite = Number.isFinite(value);
    const selected = card && finite ? switchPositions.find(key => Object.is(card[key].value, value)) : null;
    const owner = proof ? controlLabel(proof.target) : "Unbound";
    const provenance = card && card.label !== item.name ? `${card.label} · ${owner}` : owner;
    text(widget.owner, provenance);
    widget.owner.title = provenance;
    text(widget.setting, finite
      ? `${state.unavailable || state.refreshing ? "Last confirmed" : "Confirmed"}${selected ? ` · ${card[selected].label}` : " custom"} · ${exactControlNumber(value)}${card.units ? ` ${card.units}` : ""}`
      : state.playback ? "Live setting hidden" : "No confirmed setting");
    widget.setting.title = widget.setting.textContent;
    const pending = card && state.pending?.body.card_id === card.id ? state.pending : null;
    const notice = card && state.notice?.card === card.id ? state.notice : null;
    const panning = hooks.panning?.();
    const writable = live && !panning && state.writable && !state.pending && row && !row.blocker && finite && Boolean(hooks.apply);
    const expected = { session: state.session, generation: state.current?.generation, revision: state.current?.revision };
    for (const [position, button] of widget.positions) {
      const entry = card?.[position] ?? proof?.[position];
      const numeric = entry ? (card ? exactControlNumber(entry.value) : entry.value) : "";
      const caption = entry ? `${entry.label} · ${numeric}${card?.units ? ` ${card.units}` : ""}`
        : position === "off" ? "Off" : "On";
      text(button, caption);
      button.title = caption;
      button.setAttribute("aria-disabled", String(!writable));
      if (item.kind === "switch") button.setAttribute("aria-pressed", String(selected === position));
      button.tabIndex = hooks.apply && live && card ? 0 : -1;
      stampFor(button, writable ? { id: card.id, assignment: item.control, setting: { position }, expected, value } : null);
    }
    const pendingPosition = pending?.body.setting.position;
    const pendingAction = card?.[pendingPosition];
    const onPlacement = item.kind === "switch" || item.position === pendingPosition;
    const replay = Boolean(live && !panning && pendingAction && onPlacement && pending.phase === "uncertain"
      && state.canRetry && finite && !row.blocker && hooks.retry);
    if (replay) {
      text(widget.retry, `Retry ${pendingAction.label}`);
      widget.retry.title = `Retry ${pendingAction.label} · ${exactControlNumber(pendingAction.value)}`;
    }
    widget.retry.hidden = !replay;
    stampFor(widget.retry, replay ? {
      id: card.id, assignment: item.control, position: pendingPosition,
      expected: { ...expected, request_id: pending.body.request_id }, value,
    } : null);
    const acknowledgement = card && controlNotice(card, notice);
    const description = !proof ? "Unbound"
      : !resolved ? "Saved assignment unavailable"
      : state.playback ? "Playback · Read-only"
      : panning && hooks.apply ? "Pan active · Controls paused"
      : pending ? `${pendingAction ? `${pendingAction.label} · ${exactControlNumber(pendingAction.value)} · ` : ""}${pending.phase === "uncertain" ? "Outcome unconfirmed" : "Applying…"}`
      : row?.blocker ? row.blocker
      : state.unavailable ? "Setting readback unavailable"
      : acknowledgement ? acknowledgement
      : state.refreshing || !state.current ? "Waiting for confirmed setting…"
      : !row ? "Saved capability unavailable"
      : state.pending ? "Another command is pending"
      : hooks.apply ? "Live command" : "Live · Read-only";
    text(widget.status, description);
    widget.status.title = description;
    widget.status.toggleAttribute("data-error", Boolean(row?.blocker || notice?.error || proof && !resolved));
    node.dataset.controlState = writable ? "ready" : pending ? pending.phase : "readonly";
  }

  return { populate, render, cancel };
}
