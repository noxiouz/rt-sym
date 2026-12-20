import { mountPlaybackTransport } from "../playback/transport.js";
import { numericText } from "./model.js";

const byId = id => document.getElementById(id);

// A pending seek is a request, never a new clock reading.
export function runReadout({ snapshot, mode, frame }) {
  const recorded = mode === "playback";
  const state = recorded ? `Server ${snapshot.mode}` : snapshot.mode === "running" ? "Running" : "Paused";
  const time = recorded ? frame?.time : snapshot.time;
  const index = recorded ? frame?.index : snapshot.sample_count - 1;
  return {
    status: state + (snapshot.pace_pending ? " · Final pacing wait" : ""),
    position: time === undefined ? null : `Index ${index} · ${numericText(time)} s`,
    serverTime: recorded ? `${numericText(snapshot.time)} s` : null,
  };
}

function showText(id, text) {
  const label = byId(id);
  if (label.textContent !== text) label.textContent = text;
}

function clock(id, text, exact) {
  showText(id, text);
  const field = byId(id);
  if (field.title === exact) return;
  field.title = exact;
  field.setAttribute("aria-label", exact);
}

// Keep the shared cursor and its controls together under the transport. Only
// their placement differs in the editor, where History is an optional tool.
export function mountRunStrip(cursor) {
  const root = byId("playback-transport");
  const render = mountPlaybackTransport(root, cursor, { showOrigin: false });
  const readout = byId("run-readout");
  const opener = byId("history-toggle");
  const history = byId("history-panel");
  const actions = root.querySelector(".playback-actions");
  const play = byId("playback-play");
  const live = byId("playback-live");
  const serverTime = byId("run-server-time");
  readout.append(byId("playback-pending"), byId("playback-status"));
  history.append(...root.children);
  root.append(readout, opener, history, live);
  live.className = "primary";

  return function update(view, options) {
    const focused = document.activeElement;
    render(view, options);
    if (root.hidden) {
      if (history.matches(":popover-open")) history.hidePopover();
      return;
    }

    const { session, snapshot, playing } = view;
    const reading = runReadout(view);
    showText("run-name", `Run ${session.id}`);
    showText("run-title", `Editor run ${session.id}`);
    showText("run-status", reading.status);
    readout.classList.toggle("running", snapshot.mode === "running");
    serverTime.hidden = reading.serverTime === null;
    if (!serverTime.hidden) clock("run-server-time", reading.serverTime, `Server time ${snapshot.time} s`);
    const exact = byId("playback-position").textContent;
    clock("run-position", reading.position ?? exact, exact);
    live.hidden = view.mode !== "playback";

    // A single Play control follows the activity out of History. Closing the
    // tool never starts, stops or seeks the local clock.
    if (playing !== (play.parentElement === root)) {
      if (playing) live.before(play);
      else actions.prepend(play);
      if (focused === play) {
        const visible = playing || history.matches(":popover-open");
        (visible ? play : opener).focus({ preventScroll: true });
      }
    }
    if (focused === live && live.hidden) opener.focus({ preventScroll: true });
  };
}
