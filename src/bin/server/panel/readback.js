import { availableSelectors, decodePanelRow, selectorKey } from "./model.js";

const readingDeadline = 2000;

export function showRecordedPanel(view, session, plan, frame, row, pending, error) {
  const quality = plan.map(({ selector }) => {
    if (!selector) return null;
    const reading = row?.signals.get(selectorKey(selector));
    return reading?.unavailable === "inactive" ? "Inactive source"
      : reading?.unavailable || error ? "Unavailable"
      : Number.isFinite(reading?.value) ? "Recorded" : "Pending";
  });
  view.update({
    session, playback: true, generation: frame?.generation, quality,
    row: row && { ...row, values: new Map([...row.signals].map(([key, reading]) => [key, reading.value])) },
    notice: error ? `Recorded measurements unavailable. ${error.message}`
      : pending ? "Reading recorded measurements…" : frame ? "" : "Choose an accepted frame.",
  });
}

// One request is allowed to finish even as the observed head advances. The next read then skips
// straight to the latest known head. Session, generation, plan and visibility changes fence replies.
export function createPanelReadback(render, { schedule = setTimeout, cancel = clearTimeout } = {}) {
  let session = null;
  let plan = null;
  let generation = null;
  let visible = false;
  let snapshot = null;
  let priorSnapshot = null;
  let reading = null;
  let row = null;
  let failed = false;
  let disconnected = false;
  let watch = null;
  let overdue = false;
  let wanted = -1;
  let read;

  function stop() {
    cancel(watch);
    watch = null;
    reading?.abort();
    reading = null;
  }

  function show() {
    if (visible) render({ row, generation, quality: readingPlan?.quality, stale: failed || disconnected || overdue, session });
  }

  function monitor() {
    if (watch !== null || !visible || !readingPlan?.sources.size) return;
    // A confirmed paused row is immutable. Only wait for reads still outstanding or a running observation.
    if (row?.index === wanted && snapshot?.mode !== "running") return;
    watch = schedule(() => {
      watch = null;
      if (visible) {
        overdue = true;
        show();
      }
    }, readingDeadline);
  }

  let readingPlan = null;
  async function pump() {
    if (!visible || reading || !snapshot || !readingPlan?.sources.size || wanted < 0 || row?.index === wanted) return;
    const request = { generation, index: wanted, limit: 1, signals: [...readingPlan.sources.values()] };
    const sources = readingPlan.sources;
    const controller = new AbortController();
    reading = controller;
    monitor();
    let received = false;
    try {
      const page = await read(request, controller.signal);
      if (controller !== reading) return;
      const sample = decodePanelRow(page, request, sources);
      if (!sample) {
        row = null;
        if (Number.isSafeInteger(page?.generation) && page.generation > generation) {
          generation = page.generation;
          snapshot = null;
          readingPlan = null;
          wanted = -1;
        } else failed = true;
        return;
      }
      row = sample;
      overdue = failed = false;
      received = true;
      cancel(watch);
      watch = null;
    } catch {
      if (controller === reading) failed = true;
    } finally {
      if (controller === reading) {
        reading = null;
        show();
        if (received) {
          monitor();
          pump();
        }
      }
    }
  }

  return {
    update(next) {
      const replaced = session !== next.session || plan !== next.plan;
      if (replaced) {
        stop();
        session = next.session;
        plan = next.plan;
        priorSnapshot = snapshot = row = readingPlan = null;
        generation = null;
        wanted = -1;
        failed = disconnected = overdue = false;
      }
      if (visible && !next.visible) {
        stop();
        overdue = false;
      }
      visible = next.visible;
      read = next.read;
      if (!visible) return;
      const fresh = next.snapshot;
      if (fresh && (generation === null || fresh.generation >= generation)) {
        if (generation !== fresh.generation) {
          stop();
          generation = fresh.generation;
          row = readingPlan = null;
          failed = overdue = false;
        }
        if (fresh !== priorSnapshot) {
          priorSnapshot = fresh;
          disconnected = false;
          if (row?.index === fresh.sample_count - 1) {
            failed = overdue = false;
            cancel(watch);
            watch = null;
          }
        }
        snapshot = fresh;
        wanted = fresh.sample_count - 1;
        readingPlan ??= availableSelectors(plan, fresh);
      } else if (!fresh && next.reset && (snapshot || row)) {
        stop();
        priorSnapshot = snapshot = row = readingPlan = null;
        wanted = -1;
        failed = disconnected = overdue = false;
      }
      monitor();
      show();
      pump();
    },
    unavailable() {
      disconnected = true;
      show();
    },
  };
}
