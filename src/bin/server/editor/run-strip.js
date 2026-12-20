import { mountPlaybackTransport } from "../playback/transport.js";
import { numericText } from "./model.js";

const byId = id => document.getElementById(id);

// A pending seek is a request, never a new clock reading.
export function runReadout({ snapshot, mode, frame }) {
  const recorded = mode === "playback";
  const state = !snapshot ? "Waiting for server" : recorded ? `Server ${snapshot.mode}`
    : snapshot.mode === "running" ? "Running" : "Paused";
  const accepted = recorded ? frame : snapshot && { index: snapshot.sample_count - 1, time: snapshot.time };
  return {
    status: state + (snapshot?.pace_pending ? " · Final pacing wait" : ""),
    position: accepted ? `Index ${accepted.index} · ${numericText(accepted.time)} s` : null,
    serverTime: recorded && snapshot ? `${numericText(snapshot.time)} s` : null,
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

// Keep History and the visible controls under the shared transport so each
// viewer has one cursor, including a Scope following its editor.
export function mountRunStrip(cursor, { observer = false, onFollow } = {}) {
  const root = byId("playback-transport");
  const render = mountPlaybackTransport(root, cursor, { showOrigin: observer, onFollow });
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
  if (observer) readout.prepend(byId("playback-mode"));
  if (onFollow) opener.before(byId("playback-follow-label"));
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
    if (!observer) {
      showText("run-name", `Run ${session.id}`);
      showText("run-title", `Editor run ${session.id}`);
    }
    showText("run-status", reading.status);
    readout.classList.toggle("running", snapshot?.mode === "running");
    serverTime.hidden = reading.serverTime === null;
    if (!serverTime.hidden) clock("run-server-time", reading.serverTime, `Server time ${snapshot.time} s`);
    const exact = byId("playback-position").textContent;
    clock("run-position", reading.position ?? exact, exact);
    live.hidden = view.mode !== "playback" || view.following;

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
