import { alarmDraftSource } from "./experiment.js";
import { identifierLabel, portShapes } from "./model.js";
import { occurrenceLabel } from "./navigation.js";
import { exactControlNumber } from "../panel/model.js";

function matches(snapshot, report) {
  return snapshot?.mode === "paused" && snapshot.generation === 0
    && !snapshot.origin && (snapshot.trace_start_time ?? 0) === 0
    && snapshot.sample_count === report.sample_count && snapshot.time === report.end_time
    && snapshot.solver === report.settings.solver && snapshot.events === true
    && (snapshot.record_states ?? false) === report.settings.record_states
    && Boolean(snapshot.failure) === (report.stop_reason === "failed");
}

const captions = {
  range: { origin: "Previous", failure: "Outside range" },
  min_high: { origin: "Rise", failure: "First low" },
  response: { origin: "Trigger", failure: "Missed response" },
};

// A jump belongs only to the published generation. The draft keeps the report
// separately so returning from an interactive run cannot change its evidence.
export function createScenarioInspection(container, { playback, navigate, message }) {
  let active = null;
  container.tabIndex = -1;

  function clear() {
    if (!active) return;
    active = null;
    container.hidden = true;
    container.replaceChildren();
  }

  function update(session, busy) {
    if (!active) return;
    if (active.session !== session || session.restartPending || !matches(session.snapshot, active.report)) {
      clear();
      return;
    }
    for (const button of container.querySelectorAll("button")) button.disabled = busy;
  }

  function attach(session, model, report) {
    const { snapshot, experimentPlan } = session;
    if (!matches(snapshot, report) || !Array.isArray(snapshot.signals) || !Array.isArray(snapshot.state)
        || (snapshot.experiment?.total_writes ?? 0) !== experimentPlan.writes.length) {
      throw new Error("The paused run does not match the inspected case and its recorded extent.");
    }
    const inspection = { session, report };
    const generation = snapshot.generation;
    const shapes = portShapes(model.definitions);
    const header = document.createElement("strong");
    const rows = report.sample_count === 1 ? "1 row at" : `${report.sample_count} rows to`;
    const incomplete = !report.complete || report.checks.some(result => result.reason);
    header.textContent = `Case ${identifierLabel(report.name)} · ${rows} ${report.end_time} s`
      + (incomplete ? " · Incomplete coverage" : "");
    const content = [header];
    for (const { check, first_violation: evidence } of report.checks) {
      if (!evidence) continue;
      const group = document.createElement("section");
      group.className = "actions";
      const title = document.createElement("span");
      title.textContent = identifierLabel(check.name);
      if (evidence.duration !== undefined) title.append(` · High for ${evidence.duration} s`);
      if (evidence.deadline !== undefined) title.append(` · Deadline ${evidence.deadline} s`);
      group.setAttribute("aria-label", title.textContent);
      group.append(title);
      for (const kind of ["origin", "failure"]) {
        const row = evidence[kind];
        if (!row) continue;
        const source = alarmDraftSource(model, row.signal, shapes);
        if (!source) throw new Error("A recorded output is unavailable in the inspected model.");
        const target = { ...source, side: "outputs" };
        const label = `${occurrenceLabel(source.path)} / ${identifierLabel(source.port)}`
          + (source.lane ? `[${source.lane}] · lane ${source.lane}` : "");
        const link = document.createElement("button");
        link.type = "button";
        link.dataset.kind = kind;
        link.dataset.index = row.index;
        link.textContent = `${captions[check.kind][kind]} · row ${row.index} at ${row.time} s · ${label} = ${exactControlNumber(row.value)}`;
        link.addEventListener("click", async () => {
          if (active !== inspection || link.disabled || playback.view.session !== session) return;
          if (!await playback.seek({ index: row.index }, generation) || active !== inspection) return;
          const { frame, extent } = playback.view;
          if (frame?.time !== row.time || extent.first_time !== 0
              || extent.last_index !== report.sample_count - 1 || extent.last_time !== report.end_time) {
            clear();
            message("The recorded frame does not match the inspected case. Evidence links were removed.", true);
          } else if (!navigate(target)) {
            message("Finish the current diagram action before jumping.", true);
          }
        });
        group.append(link);
      }
      content.push(group);
    }
    if (content.length === 1) header.append(" · No recorded violations");
    active = inspection;
    container.replaceChildren(...content);
    container.hidden = false;
  }

  return { attach, clear, update };
}
