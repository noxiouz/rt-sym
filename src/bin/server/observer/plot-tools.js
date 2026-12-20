const byId = id => document.getElementById(id);

export function plotLegend(series, baseline, axes) {
  const entries = axes ? axes.map(axis => ({
    ...axis, ...series.find(info => info.channel === axis.channel),
  })) : [...series];
  if (baseline && !axes) {
    const selected = new Set(series.map(info => info.channel));
    for (const info of baseline.series) {
      if (!selected.has(info.channel)) entries.push({ ...info, pinned: true });
    }
  }
  const visible = entries.slice(0, 3).map(({ name, axisName, color, pinned, axis }) =>
    ({ name, axisName, color, pinned, axis }));
  // Keep the warning visible even if the affected trace is beyond the first three.
  const affected = entries.filter(info => info.condition);
  const conditions = new Set(affected.map(info => info.condition));
  const notice = affected.length === 1
    ? `${affected[0].condition} · ${affected[0].axisName}`
    : affected.length ? `${[...conditions].join(" / ")} · ${affected.length} signals` : "";
  return { visible, more: entries.length - visible.length, notice };
}

function legendItem({ name, axisName, color, pinned, axis }) {
  const item = document.createElement("span");
  item.className = "legend-item";
  item.title = name ?? "Choose a channel";
  const swatch = document.createElement("span");
  if (axis) {
    swatch.className = "axis-badge";
    swatch.textContent = axis;
  } else {
    swatch.className = `swatch series-${color}`;
    swatch.classList.toggle("pinned", Boolean(pinned));
  }
  const label = document.createElement("span");
  label.textContent = axisName ?? item.title;
  item.append(swatch, label);
  return item;
}

export function createPlotTools({ measurements, fillRangeFields, cancelDrag, redraw }) {
  const toolbar = document.querySelector(".plot-toolbar");
  const tools = byId("plot-tools");
  const buttons = [...toolbar.querySelectorAll("[data-tool]")];
  const panels = [...tools.querySelectorAll("[data-panel]")];
  const filter = byId("signal-filter");
  const list = byId("signal-list");
  const legend = byId("plot-legend");
  const close = byId("close-plot-tool");
  let current = null;
  let restoreMeasurements = false;
  let legendKey;

  function filterSignals() {
    const query = filter.value.trim().toLowerCase();
    let matches = 0;
    for (const label of list.children) {
      label.hidden = !label.textContent.toLowerCase().includes(query);
      if (!label.hidden) matches++;
    }
    byId("no-signal-matches").hidden = matches > 0;
  }
  filter.addEventListener("input", filterSignals);
  filter.addEventListener("keydown", event => {
    if (!event.isComposing && (event.key === "ArrowDown" || event.key === "Enter")) {
      event.preventDefault();
      list.querySelector("label:not([hidden]) input")?.focus();
    }
  });

  function show(name) {
    if (current === name) return;
    cancelDrag();
    const previous = current;
    current = name;
    tools.hidden = !name;
    for (const panel of panels) panel.hidden = panel.dataset.panel !== name;
    for (const button of buttons) button.setAttribute("aria-expanded", String(button.dataset.tool === name));
    if (name) byId("plot-tool-title").textContent = byId(`${name}-toggle`).title;
    if (name === "signals") filterSignals();
    if (name === "range") fillRangeFields();
    if (previous === "range") byId("plot-feedback").textContent = "";
    if (name === "measurements" || previous === "measurements") measurements.refresh();
    redraw();
  }

  function dismiss() {
    if (!current) return;
    const button = byId(`${current}-toggle`);
    show(null);
    button.focus({ preventScroll: true });
  }

  for (const button of buttons) button.addEventListener("click", event => {
    const name = button.dataset.tool;
    if (current === name) return dismiss();
    show(name);
    if (name === "signals") filter.focus();
    else if (!event.detail) close.focus();
  });
  close.addEventListener("click", dismiss);
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    if (!toolbar.getClientRects().length || document.querySelector(":popover-open")) return;
    if (cancelDrag()) redraw();
    else if (current) dismiss();
    else return;
    event.preventDefault();
  }, true);

  function phase(xy) {
    byId("measurements-toggle").hidden = xy;
    byId("axes-toggle").hidden = !xy;
    if (xy) {
      restoreMeasurements = current === "measurements";
      if (restoreMeasurements) show("axes");
    } else if (current === "axes") {
      show(restoreMeasurements ? "measurements" : null);
    }
  }

  function updateLegend(series, baseline, axes) {
    const { visible, more, notice } = plotLegend(series, baseline, axes);
    const key = JSON.stringify([visible, more, notice, Boolean(baseline)]);
    if (key === legendKey) return;
    legendKey = key;
    const shown = visible.map(legendItem);
    if (more) {
      const count = document.createElement("span");
      count.textContent = `+${more}`;
      shown.push(count);
    }
    legend.replaceChildren(...shown);
    byId("signal-condition").textContent = notice;
    byId("compare-toggle").toggleAttribute("data-pinned", Boolean(baseline));
  }

  return { dismiss, phase, updateLegend, filterSignals,
    reset() {
      filter.value = "";
      show(null);
    },
  };
}
