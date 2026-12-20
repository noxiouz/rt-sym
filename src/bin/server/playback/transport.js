const keyboard = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);
const scale = 1_000_000;

export function simulationSpeedLabel(speed) {
  if (speed === "max" || speed === undefined) return "Max";
  return typeof speed === "number" ? `×${speed}` : `${speed.step_interval_ms} ms/step`;
}

export function simulationSpeedTarget(speed) {
  const label = simulationSpeedLabel(speed);
  if (speed === "max" || speed === undefined) return label;
  if (typeof speed === "number") return `${label} target`;
  const rate = Number((1000 / speed.step_interval_ms).toPrecision(4));
  return `${label} · ${rate} ${rate === 1 ? "step" : "steps"}/s target`;
}

export function mountPlaybackTransport(root, cursor, { onFollow, showOrigin = true } = {}) {
  root.innerHTML = `
    <div class="playback-meta">
      <strong id="playback-mode">Live</strong>
      <span id="playback-position"></span>
      <span id="playback-server-status"></span>
    </div>
    <div class="playback-actions">
      <button id="playback-play" type="button">Play</button>
      <label>Playback speed
        <select id="playback-speed"><option value="0.1">×0.1</option><option value="1" selected>×1</option><option value="10">×10</option></select>
      </label>
      <button id="playback-live" type="button">Go Live</button>
      <label id="playback-follow-label" hidden><input id="playback-follow" type="checkbox" checked> Follow editor</label>
    </div>
    <p id="playback-origin" hidden></p>
    <div class="playback-timeline">
      <div class="playback-position-controls">
        <button id="playback-first" type="button">Beginning</button>
        <input id="playback-scrubber" type="range" min="0" max="${scale}" value="0" aria-label="Scrub model time" aria-describedby="playback-extent">
        <button id="playback-last" type="button">End</button>
      </div>
      <span id="playback-extent"></span>
      <form class="playback-seek-form">
        <label for="playback-time">Model time (s)</label>
        <input id="playback-time" type="number" step="any" required>
        <button id="playback-seek" type="submit">Seek</button>
      </form>
    </div>
    <p id="playback-follow-status" hidden>Following the editor’s playback position.</p>
    <p id="playback-pending" hidden></p>
    <p id="playback-status" role="status"></p>`;
  const el = id => root.querySelector(`#playback-${id}`);
  const input = el("time");
  const range = el("scrubber");
  const seekForm = root.querySelector("form");
  const follow = el("follow");
  const play = el("play");
  const speed = el("speed");
  const first = el("first");
  const last = el("last");
  const live = el("live");
  let timeShown;
  let wasVisible = false;

  play.addEventListener("click", () => cursor.view.playing ? cursor.pause() : cursor.play());
  live.addEventListener("click", () => cursor.goLive());
  first.addEventListener("click", () => cursor.step("Home"));
  last.addEventListener("click", () => cursor.step("End"));
  speed.addEventListener("change", () => cursor.setSpeed(Number(speed.value)));
  follow.addEventListener("change", () => onFollow?.(follow.checked));
  seekForm.addEventListener("submit", event => {
    event.preventDefault();
    if (input.disabled || !input.value || !Number.isFinite(input.valueAsNumber)) return;
    cursor.seek({ time: input.valueAsNumber });
  });
  range.addEventListener("keydown", event => {
    if (!keyboard.has(event.key) || range.disabled) return;
    event.preventDefault();
    event.stopPropagation();
    cursor.step(event.key);
  });
  range.addEventListener("input", () => {
    const extent = cursor.view.extent;
    if (!extent || range.disabled) return;
    const fraction = range.valueAsNumber / scale;
    cursor.seek(fraction === 0 ? { index: extent.first_index } : fraction === 1 ? { index: extent.last_index }
      : { time: extent.first_time + (extent.last_time - extent.first_time) * fraction });
  });
  root.addEventListener("keydown", event => event.stopPropagation());

  function wording(id, text) {
    const node = el(id);
    if (node.textContent !== text) node.textContent = text;
  }

  return function render(view, { visible = true, canFollow = false, wantsFollow = true } = {}) {
    const { snapshot, extent, mode, frame, playing, pending, following, message } = view;
    root.hidden = !view.session || !visible;
    if (root.hidden) {
      wasVisible = false;
      return;
    }
    root.dataset.mode = mode;
    root.dataset.index = frame?.index ?? "";
    root.dataset.generation = view.generation ?? "";
    const local = Boolean(extent) && !following;
    const playback = mode === "playback";
    const time = playback ? frame?.time : snapshot?.time;
    const index = playback ? frame?.index : snapshot ? snapshot.sample_count - 1 : undefined;
    const position = time === undefined ? "Awaiting an accepted frame" : `Index ${index} · ${time} s`;
    wording("mode", playback ? "Playback" : "Live");
    wording("position", position);
    wording("server-status", snapshot
      ? `Run ${snapshot.mode === "running" ? "running" : "paused"} at ${snapshot.time} s · ${simulationSpeedTarget(snapshot.speed)}${snapshot.pace_pending ? " · Final pacing wait" : ""}`
      : "Waiting for run status");
    const origin = showOrigin && snapshot?.origin;
    el("origin").hidden = !origin;
    wording("origin", origin ? `Branched from Run ${origin.source_run_id} at ${origin.time} s · ${origin.label}` : "");
    wording("extent", extent ? `Recorded ${extent.first_time}–${extent.last_time} s · indices ${extent.first_index}–${extent.last_index}` : "");
    wording("play", playing ? "Pause playback" : "Play");
    const seeking = pending && !pending.automatic ? ("time" in pending
      ? `Seeking ${pending.time} s…` : `Seeking index ${pending.index}…`) : "";
    wording("pending", seeking);
    wording("status", seeking || message);
    el("status").classList.toggle("playback-announcement", !message.startsWith("Frame unavailable."));
    el("pending").hidden = !pending || pending.automatic;
    el("follow-label").hidden = !onFollow;
    el("follow-status").hidden = !following;
    follow.checked = wantsFollow;
    follow.disabled = !canFollow;
    play.disabled = !local || Boolean(pending && !playing);
    speed.disabled = first.disabled = last.disabled = range.disabled = input.disabled = el("seek").disabled = !local;
    speed.value = String(view.speed);
    live.disabled = !playback || following;
    range.setAttribute("aria-valuetext", position);
    if (extent && !range.matches(":active")) {
      const duration = extent.last_time - extent.first_time;
      range.value = String(duration && time !== undefined ? (time - extent.first_time) / duration * scale : 0);
    }
    if (!wasVisible || time !== timeShown) {
      if (document.activeElement !== input) input.value = time === undefined ? "" : String(time);
      timeShown = time;
    }
    wasVisible = true;
  };
}
