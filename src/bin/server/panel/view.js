import { controlLabel, gaugeFraction, instrumentKinds, isControl, selectorKey, sourceLabel } from "./model.js";
import { controlWidget } from "./control-view.js";

const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 10, useGrouping: false });
const numberText = value => {
  const magnitude = Math.abs(value);
  return magnitude >= 1e9 || (magnitude && magnitude < 1e-6) ? value.toExponential(6) : number.format(value);
};

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function svg(tag, attributes) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

const angle = fraction => 150 + 240 * fraction;
const polar = (fraction, radius) => {
  const theta = angle(fraction) * Math.PI / 180;
  return [120 + radius * Math.cos(theta), 101 + radius * Math.sin(theta)].map(value => value.toFixed(3));
};

function dial(card) {
  const face = svg("svg", { viewBox: "0 0 240 146", "aria-hidden": "true", class: "instrument-dial" });
  face.append(svg("path", { d: `M ${polar(0, 81).join(" ")} A 81 81 0 1 1 ${polar(1, 81).join(" ")}`, class: "dial-track" }));
  for (let tick = 0; tick <= 12; tick += 1) {
    const fraction = tick / 12;
    const [x1, y1] = polar(fraction, tick % 3 ? 72 : 65);
    const [x2, y2] = polar(fraction, 78);
    face.append(svg("line", {x1, y1, x2, y2, class: tick % 3 ? "dial-tick" : "dial-major"}));
  }
  const needle = svg("g", { class: "dial-needle" });
  needle.append(svg("path", { d: "M 109 98 L 187 101 L 109 104 Z" }));
  const hub = svg("circle", { cx: 120, cy: 101, r: 6, class: "dial-hub" });
  face.append(needle, hub);
  const scale = node("div", undefined, "dial-scale");
  const limits = [card.minimum, card.maximum];
  const distinct = numberText(limits[0]) !== numberText(limits[1]);
  for (const value of limits) {
    const endpoint = node("span", distinct ? numberText(value) : String(value));
    endpoint.title = String(value);
    scale.append(endpoint);
  }
  return { face, scale, needle };
}

function action(label, name, callback, disabled = false, protectKeys) {
  const button = node("button", label);
  button.type = "button";
  button.setAttribute("aria-label", name);
  button.disabled = disabled;
  if (protectKeys) button.addEventListener("keydown", protectKeys);
  button.addEventListener("click", () => callback(button));
  return button;
}

export function createPanelView(container, heading, edit = null, controls = {}) {
  const indicator = node("p", "", "panel-boundary");
  indicator.setAttribute("role", "status");
  heading.append(indicator);
  const grid = node("div", undefined, "instrument-grid");
  const empty = node("p", "", "instrument-empty");
  container.append(grid, empty);
  let views = [];
  let settings = {};
  let currentSession = null;

  function populate(plan, editable) {
    views = plan.map(({ card, index, selector, target, duplicate }, order) => {
      const article = node("article", undefined, "instrument");
      article.dataset.kind = card.kind;
      article.dataset.card = card.id;
      article.dataset.cardIndex = index;
      const title = node("h3", card.label);
      const top = node("header", undefined, "instrument-header");
      top.append(title, node("p", instrumentKinds[card.kind], "instrument-kind"));
      article.append(top);
      const control = isControl(card) ? controlWidget(article, card, { target, duplicate, ...controls }) : null;
      const illustration = card.kind === "gauge" ? dial(card) : null;
      if (illustration) article.append(illustration.face, illustration.scale);
      const lamp = card.kind === "lamp" ? node("div", undefined, "instrument-lamp") : null;
      if (lamp) article.append(lamp);
      const reading = node("p", undefined, "instrument-reading");
      const value = node("span");
      reading.append(value);
      if (card.units) reading.append(node("span", card.units, "instrument-units"));
      if (!control) article.append(reading);
      const quality = node("p", "", "instrument-quality");
      if (!control) article.append(quality);
      if (card.kind === "lamp") {
        const threshold = node("p", `On at ≥ ${numberText(card.threshold)}${card.units ? ` ${card.units}` : ""}`, "instrument-threshold");
        article.append(threshold);
      }
      const source = control ? target ? controlLabel(card.target) : "Choose a parameter owner"
        : card.source ? selector ? sourceLabel(card.source) : "Unresolved output" : "Choose an output";
      if (selector && edit?.navigate) {
        const jump = action(source, `Go to ${source}`, () => edit.navigate(card.source));
        jump.className = "instrument-source instrument-link";
        article.append(jump);
      } else article.append(node("p", source, "instrument-source"));
      if (editable) {
        const controls = node("div", undefined, "instrument-actions");
        controls.append(
          action("Edit", `Edit ${card.label}`, (button) => edit.open(index, button), false, edit.protectKeys),
          action("↑", `Move ${card.label} earlier`, () => edit.move(index, plan[order - 1].index, "earlier"), order === 0, edit.protectKeys),
          action("↓", `Move ${card.label} later`, () => edit.move(index, plan[order + 1].index, "later"), order === plan.length - 1, edit.protectKeys),
        );
        article.append(controls);
      }
      return { article, card, selector, value, quality, lamp, illustration, control };
    });
    grid.replaceChildren(...views.map(view => view.article));
    empty.hidden = views.length !== 0;
    empty.textContent = editable
      ? "Add an instrument to monitor an output or adjust a parameter."
      : "This model has no supported instruments.";
    for (const { control } of views) control?.(currentSession, settings);
  }

  function update({ row, session, stale, quality = [], generation, playback = false, notice }) {
    currentSession = session;
    indicator.setAttribute("aria-live", playback ? "off" : "polite");
    const status = !session ? "Create a run to read accepted measurements."
      : row ? `Index ${row.index.toLocaleString("en-US")} · ${playback ? row.time : numberText(row.time)} s · generation ${generation}${stale ? " · Stale" : ""}`
      : notice !== undefined ? notice
      : !quality.length || quality.includes(null) ? stale ? "Accepted measurements unavailable." : "Waiting for an accepted sample…"
      : "";
    indicator.hidden = !status;
    setText(indicator, status);
    indicator.title = row ? `Recorded time ${row.time} s` : "";
    for (const [index, item] of views.entries()) {
      if (item.control) {
        item.control(session, playback ? { playback: true } : settings);
        continue;
      }
      const { article, card, selector, value, lamp, quality: qualityLabel, illustration } = item;
      const reading = selector ? row?.values.get(selectorKey(selector)) : undefined;
      const hasValue = Number.isFinite(reading);
      const state = !card.source ? "Unbound" : !selector ? "Unknown source"
        : quality[index] ?? (!session ? "No run" : stale ? "Stale" : hasValue ? "Accepted" : "Pending");
      article.dataset.quality = state;
      setText(value, hasValue ? numberText(reading) : "—");
      value.title = hasValue ? String(reading) : "";
      const scale = illustration && hasValue && (reading < card.minimum ? "below scale" : reading > card.maximum ? "above scale" : "");
      setText(qualityLabel, scale ? `${state} · ${scale}` : state);
      if (lamp) {
        const on = hasValue && reading >= card.threshold;
        lamp.dataset.state = !hasValue ? "unknown" : on ? "on" : "off";
        setText(lamp, !hasValue ? "No reading" : on ? "On" : "Off");
      }
      if (illustration) {
        const fraction = gaugeFraction(reading, card.minimum, card.maximum);
        illustration.needle.toggleAttribute("hidden", fraction === null);
        if (fraction !== null) illustration.needle.setAttribute("transform", `rotate(${angle(fraction)} 120 101)`);
      }
    }
  }

  function updateControls(next) {
    settings = next;
    for (const { control } of views) control?.(currentSession, settings);
  }

  return { populate, update, updateControls };
}
