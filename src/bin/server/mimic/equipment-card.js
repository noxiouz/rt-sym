import { drawObservationChart } from "../observer/chart.js";
import { formatMimicNumber, processVisual } from "./equipment.js";
import { equipmentReadings } from "./model.js";
import { createPumpDiagnosticsView } from "./pump-diagnostics-view.js";

const quality = {
  unbound: "Unbound", loading: "Waiting for a confirmed reading…", inactive: "Inactive",
  state_not_recorded: "State not recorded", unavailable: "Unavailable", stale: "Stale",
};
function quantity(node, number, unit) {
  const text = `${number}${unit ? ` ${unit}` : ""}`;
  if (node.textContent === text) return;
  const scalar = document.createElement("span");
  scalar.className = "mimic-card-number";
  scalar.textContent = number;
  node.replaceChildren(scalar, unit ? ` ${unit}` : "");
}

function defaultSeries(item, rows) {
  const output = row => row.source?.kind === "output";
  if (item.kind === "tank" && output(rows[0])) return rows[0];
  return rows.find(row => row.id !== "primary" && output(row)) ?? rows.find(output)
    ?? rows.find(row => row.source) ?? rows[0];
}

export function createEquipmentCard(root, { select, returnFocus, viewSource, seekTransition, seekStop }) {
  root.innerHTML = `
    <header class="mimic-card-header">
      <div><h2 id="mimic-card-title" tabindex="-1"></h2><p id="mimic-card-basis"></p></div>
      <button id="mimic-close-equipment" type="button">Close</button>
    </header>
    <section id="mimic-pump-diagnostics" hidden></section>
    <dl id="mimic-card-readings"></dl>
    <div class="mimic-card-history">
      <label>Accepted trend <select id="mimic-card-series"></select></label>
      <p id="mimic-card-status" role="status"></p>
      <canvas id="mimic-card-chart" role="img" hidden>Accepted model-time history.</canvas>
      <p id="mimic-card-chart-empty" hidden></p>
      <p id="mimic-card-window" hidden></p>
      <p id="mimic-card-endpoint" hidden><span></span><span class="mimic-card-quantity"></span></p>
      <button id="mimic-card-retry" type="button" hidden>Retry history</button>
    </div>`;
  const get = id => root.querySelector(`#mimic-${id}`);
  const diagnostics = createPumpDiagnosticsView(get("pump-diagnostics"), { viewSource, seekTransition, seekStop });
  const chart = get("card-chart");
  const empty = get("card-chart-empty");
  const series = get("card-series");
  const title = get("card-title");
  const chartStatus = get("card-status");
  const endpoint = get("card-endpoint");
  let item = null;
  let opener = null;
  let rows = [];
  let labels = new Map();
  let data = null;
  let pending = false;
  let failure = null;

  const text = (node, value) => {
    if (node.textContent !== value) node.textContent = value;
  };

  function draw() {
    const reading = rows.find(row => row.id === series.value);
    const trend = reading?.source?.kind === "output";
    let notice = "";
    if (reading?.source?.kind === "state") notice = "Accepted trends require an output. The state reading is shown above.";
    else if (!trend) notice = "This reading needs a bound output to draw a trend.";
    else if (failure) notice = "Trend unavailable.";
    else if (pending) notice = data ? "Updating accepted trend…" : "Reading accepted trend…";
    else if (!data) notice = "No accepted trend is available for this reading.";
    text(chartStatus, item ? notice : "");
    get("card-retry").hidden = !failure;
    chart.hidden = !data;
    empty.hidden = true;
    get("card-window").hidden = endpoint.hidden = !data;
    if (!data) {
      delete chart.dataset.sampleCount;
      text(endpoint.firstElementChild, "");
      text(endpoint.lastElementChild, "");
      text(get("card-window"), "");
      return;
    }
    const first = data[0];
    const last = data.at(-1);
    const axis = reading.unit ? `${reading.label} (${reading.unit})` : reading.label;
    chart.dataset.sampleCount = data.length;
    chart.setAttribute("aria-label", `Accepted trend for ${axis} by model time in seconds`);
    const channel = { source: "value", color: 0 };
    const trace = {
      kind: "Current", series: [channel], count: data.length,
      timeAt: index => data[index].time, valueAt: index => data[index].value,
      breakBefore: index => index > 0 && !(Number.isFinite(data[index - 1].value) && Number.isFinite(data[index].value)),
    };
    drawObservationChart(chart, empty, [trace], [channel], {
      time: last.time, values: new Map([["value", last.value]]),
    }, { labels: ["Model time (s)", axis] });
    const span = first.index === last.index ? `${first.time} s` : `${first.time}–${last.time} s`;
    text(get("card-window"), `${data.length} accepted ${data.length === 1 ? "row" : "rows"} · ${span}`);
    text(endpoint.firstElementChild, `Accepted endpoint · Index ${last.index} · ${last.time} s · `);
    if (Number.isFinite(last.value)) quantity(endpoint.lastElementChild, formatMimicNumber(last.value), reading.unit);
    else text(endpoint.lastElementChild, "Unavailable");
  }

  function readings(values, basis, pump) {
    if (!item) return;
    diagnostics.render(pump);
    text(get("card-basis"), basis || "Waiting for confirmation");
    for (const row of rows) {
      const value = values.get(row.id);
      const current = value?.status === "current" && Number.isFinite(value.value);
      const hint = current && row.id === "primary" ? processVisual(item, value).cue : "";
      const view = labels.get(row.id);
      if (current) quantity(view.value, formatMimicNumber(value.value), row.unit);
      else text(view.value, "—");
      text(view.quality, current ? hint : quality[value?.status] ?? quality.loading);
      view.quality.hidden = !view.quality.textContent;
      view.element.dataset.quality = current ? "current" : value?.status ?? "loading";
    }
  }

  function history(next, waiting, error) {
    if (!item || data === next && pending === waiting && failure === error) return;
    data = next;
    pending = waiting;
    failure = error;
    draw();
  }

  function choose(retry = false) {
    data = failure = null;
    pending = Boolean(rows.find(row => row.id === series.value)?.source?.kind === "output");
    draw();
    select({ item: item.id, reading: series.value }, retry);
  }

  function open(next, origin) {
    opener = origin;
    if (item === next) {
      root.scrollTop = 0;
      title.focus();
      return;
    }
    item = next;
    rows = equipmentReadings(next);
    title.textContent = next.name;
    labels = new Map(rows.map(row => {
      const element = document.createElement("div");
      element.dataset.reading = row.id;
      const label = document.createElement("dt");
      label.textContent = row.label;
      const description = document.createElement("dd");
      const value = document.createElement("span");
      value.className = "mimic-card-value";
      const status = document.createElement("small");
      status.className = "mimic-card-quality";
      description.append(value, status);
      element.append(label, description);
      return [row.id, { element, value, quality: status }];
    }));
    get("card-readings").replaceChildren(...[...labels.values()].map(view => view.element));
    series.replaceChildren(...rows.map(row => new Option(row.unit ? `${row.label} (${row.unit})` : row.label, row.id)));
    series.value = defaultSeries(next, rows).id;
    root.hidden = false;
    readings(new Map(), "");
    choose();
    root.scrollTop = 0;
    title.focus();
  }

  function close(restoreFocus = false) {
    if (!item) return;
    const origin = opener;
    const focus = restoreFocus && root.contains(document.activeElement);
    item = opener = data = failure = null;
    root.hidden = true;
    diagnostics.render(null);
    select(null);
    if (focus) returnFocus(origin);
  }

  get("close-equipment").addEventListener("click", () => close(true));
  series.addEventListener("change", () => { if (item) choose(); });
  get("card-retry").addEventListener("click", () => {
    series.focus();
    if (item) choose(true);
  });
  root.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  });
  new ResizeObserver(() => { if (item && data) draw(); }).observe(chart);
  return { open, close, readings, history, diagnosticsNotice: diagnostics.notice, get item() { return item; } };
}
