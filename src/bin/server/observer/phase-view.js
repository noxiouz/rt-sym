import { drawPhaseChart } from "./phase-chart.js";
import { exactNumber, readingPair } from "./measurements.js";
import { completePhasePair, createPhaseCache, phaseInspection, phaseKey } from "./phase.js";

const byId = (id) => document.getElementById(id);
const axes = ["X", "Y"];
const exactKey = (_, value) => Object.is(value, -0) ? "-0" : value;

function axisLabel(channel, width) {
  const text = channel?.axisName ?? "Channel";
  const limit = Math.max(8, Math.floor((width - 120) / 8));
  const letters = [...text];
  if (letters.length <= limit) return text;
  const tail = Math.floor(limit / 3);
  return letters.slice(0, limit - tail - 1).join("") + "…" + letters.slice(-tail).join("");
}

function inspectionRow({ pinned, status, point }, timeLabel, coordinateLabels) {
  const row = document.createElement("tr");
  row.setAttribute("role", "row");
  const name = document.createElement("th");
  name.scope = "row";
  name.setAttribute("role", "rowheader");
  name.append(pinned ? "Baseline" : "Current");
  row.append(name);
  if (status === "accepted") {
    const sample = document.createElement("span");
    sample.className = "measurement-index";
    sample.textContent = `Index ${point.index} · ${timeLabel} s`;
    sample.title = `Index ${point.index} · ${exactNumber(point.time)} s`;
    name.setAttribute("aria-label", `${name.textContent}, index ${point.index}, ${exactNumber(point.time)} s`);
    name.append(sample);
    for (const [index, value] of [point.x, point.y].entries()) {
      const cell = document.createElement("td");
      cell.setAttribute("role", "cell");
      const label = document.createElement("span");
      label.className = "phase-coordinate";
      label.setAttribute("aria-hidden", "true");
      label.textContent = axes[index];
      cell.append(label, coordinateLabels[index]);
      cell.title = exactNumber(value);
      cell.setAttribute("aria-label", exactNumber(value));
      row.append(cell);
    }
  } else {
    const cell = document.createElement("td");
    cell.setAttribute("role", "cell");
    cell.colSpan = 2;
    cell.textContent = ({
      uncaptured: "The pinned baseline did not capture both channels.",
      outside: "Outside the baseline time range.",
      missing: "No complete pair at this sample.",
      waiting: "Waiting for a current accepted sample.",
    })[status];
    row.append(cell);
  }
  return row;
}

export function createPhaseView(onPairChange) {
  const inputs = [byId("phase-x"), byId("phase-y")];
  const swap = byId("swap-phase-axes");
  const notice = byId("phase-notice");
  const readings = byId("phase-values");
  const cachedTrace = createPhaseCache();
  let pair = [null, null];
  let choices = new Map();
  let selectionKey = "";
  let readingsKey = "";

  const ready = () => pair.every((choice) => choice && choices.has(phaseKey(choice)));

  function showChoices() {
    for (const [axis, input] of inputs.entries()) {
      const chosen = pair[axis];
      const other = pair[1 - axis];
      const key = chosen ? phaseKey(chosen) : "";
      const options = [];
      if (!choices.has(key)) {
        const missing = new Option(chosen ? `${chosen.name} · not selected` : "Choose a channel", key);
        missing.disabled = true;
        options.push(missing);
      }
      for (const [value, channel] of choices) {
        const option = new Option(channel.name, value);
        option.disabled = other && value === phaseKey(other);
        options.push(option);
      }
      input.replaceChildren(...options);
      input.value = key;
      input.disabled = !choices.size;
      input.title = chosen?.name ?? "";
    }
    swap.disabled = !ready();
  }

  for (const [axis, input] of inputs.entries()) {
    input.addEventListener("change", () => {
      const choice = choices.get(input.value);
      if (!choice || phaseKey(choice) === (pair[axis] && phaseKey(pair[axis]))) return;
      pair[axis] = choice;
      showChoices();
      onPairChange();
    });
  }
  swap.addEventListener("click", () => {
    if (!ready()) return;
    pair.reverse();
    showChoices();
    onPairChange();
  });

  function showReadings(inspections) {
    byId("phase-inspection").hidden = inspections.length === 0;
    const key = JSON.stringify(inspections, exactKey);
    if (readingsKey === key) return;
    readingsKey = key;
    const current = inspections.find(({ pinned }) => !pinned)?.point;
    const prior = inspections.find(({ pinned }) => pinned)?.point;
    const times = readingPair(current?.time, prior?.time);
    const xs = readingPair(current?.x, prior?.x);
    const ys = readingPair(current?.y, prior?.y);
    readings.replaceChildren(...inspections.map((inspection) => {
      const index = Number(inspection.pinned);
      return inspectionRow(inspection, times[index], [xs[index], ys[index]]);
    }));
  }

  return {
    axes: () => pair.map((channel, index) => ({ ...channel, axis: axes[index] })),
    setChannels(channels) {
      const available = channels.map(({ channel, title, axisName, source }) => ({ channel, name: title, axisName, source }));
      const key = JSON.stringify(available.map(phaseKey));
      if (key === selectionKey) return;
      selectionKey = key;
      choices = new Map(available.map((channel) => [phaseKey(channel), channel]));
      pair = completePhasePair(pair, available);
      showChoices();
    },
    reset() {
      pair = [null, null];
      choices.clear();
      selectionKey = "";
      showChoices();
      showReadings([]);
      notice.textContent = "";
    },
    draw(canvas, empty, datasets, inspected, options) {
      const missing = pair.flatMap((choice, index) => choice && !choices.has(phaseKey(choice)) ? [axes[index]] : []);
      const valid = ready();
      const labels = pair.map((choice, index) => `${axes[index]} · ${axisLabel(choice, options.size.width)}`);
      const traces = valid ? datasets.map((dataset) => cachedTrace(dataset, pair)).filter(Boolean) : [];
      const current = datasets.find(({ pinned }) => !pinned);
      const prior = datasets.find(({ pinned }) => pinned);
      const inspections = [];
      if (valid && current && inspected) {
        const selected = {
          series: current.series, count: 1, indexAt: () => inspected.index,
          timeAt: () => inspected.time, valueAt: (_, source) => inspected.values.get(source),
        };
        inspections.push(phaseInspection(selected, pair, 0, inspected.time));
      }
      if (valid && prior) inspections.push({ ...phaseInspection(prior, pair, null, inspected?.time), pinned: true });
      for (const reading of inspections) reading.pinned ??= false;
      showReadings(inspections);
      const messages = [];
      if (missing.length) {
        messages.push(`${missing.join(" and ")} ${missing.length === 1 ? "channel is" : "channels are"} no longer selected. Reselect the channel or choose another.`);
      }
      if (traces.some(({ simplified }) => simplified)) {
        messages.push("The drawing is simplified. Playback inspects every accepted sample.");
      }
      if (valid && prior && !traces.some(({ pinned }) => pinned)) {
        messages.push("The pinned baseline did not capture both channels.");
      }
      const status = messages.join(" ");
      if (notice.textContent !== status) notice.textContent = status;
      const label = valid ? `${pair[1].name} versus ${pair[0].name}, in accepted sample order` : "XY phase portrait";
      canvas.setAttribute("aria-label", label);
      const message = !valid ? "Choose two selected channels for the XY plot."
        : current?.count ? "The chosen channels have no complete accepted pairs." : "Waiting for accepted pairs.";
      return drawPhaseChart(canvas, empty, traces, inspections, { ...options, labels, message });
    },
  };
}
