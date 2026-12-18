import { gaugeFraction } from "../panel/model.js";

const statusText = {
  draft: "Preview", unbound: "Unbound", loading: "Loading", inactive: "Inactive",
  state_not_recorded: "State not recorded", unavailable: "Unavailable", stale: "Stale",
};

export const motionQuality = status => statusText[status] ?? statusText.unavailable;

function fractionOfCycle(value, cycle) {
  const remainder = (value % cycle) / cycle;
  if (remainder === 0) return 0;
  const positive = remainder < 0 ? remainder + 1 : remainder;
  return positive === 1 ? 0 : positive;
}

export function pumpPhase(rotation, time, turns) {
  if (rotation?.mode === "running" && Number.isFinite(time)) return fractionOfCycle((time % 4) * 0.75, 1);
  if (rotation?.mode !== "shaft_turns" || !Number.isFinite(turns)) return null;
  const speed = Number(rotation.rated_rpm);
  return speed >= 0.01 && speed <= 1000000 ? fractionOfCycle(turns, speed / 45) : null;
}

export function travelPosition(travel, reading) {
  const value = reading?.value;
  const status = reading?.status ?? (travel.source ? "draft" : "unbound");
  if (status !== "current" || !Number.isFinite(value)) return {
    fraction: null, status: status === "current" ? "unavailable" : status,
  };
  const minimum = Number(travel.minimum);
  const maximum = Number(travel.maximum);
  const fraction = gaugeFraction(value, minimum, maximum);
  const cue = value < minimum ? "Below scale" : value > maximum ? "Above scale"
    : value === minimum ? "Closed" : value === maximum ? "Open" : "Partly open";
  return { fraction, status, value, cue };
}

export function travelTrack(viewBox, track, fraction) {
  const { x, y, width, height } = viewBox;
  const closed = y + height * track.closed_y / 100;
  const open = y + height * track.open_y / 100;
  return { x: x + width * track.x / 100, closed, open,
    y: fraction === null ? null : closed + (open - closed) * fraction,
    size: Math.min(width, height) };
}
