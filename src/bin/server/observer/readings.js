import { disabledMembership, identifierLabel } from "/editor/model.js";

const number = new Intl.NumberFormat("en-US", {maximumSignificantDigits: 10, useGrouping: false});
export function displayNumber(value) {
  if (!Number.isFinite(value)) return "—";
  const absolute = Math.abs(value);
  return absolute >= 1e8 || (absolute > 0 && absolute < 1e-6)
    ? value.toExponential(6)
    : number.format(value);
}

export const labelOf = (signal) => [...signal.instance, signal.member]
  .map(identifierLabel)
  .join(" / ");

const byId = (id) => document.getElementById(id);

export function renderState(states, disabled = []) {
  byId("no-state").hidden = states.length !== 0;
  byId("state-table").hidden = states.length === 0;
  byId("state-values").replaceChildren(...states.map((state) => {
    const row = document.createElement("tr");
    const name = document.createElement("th");
    name.scope = "row";
    name.textContent = labelOf(state) + (disabledMembership(disabled, state.instance) ? " · Inactive" : "");
    const value = document.createElement("td");
    value.textContent = state.unavailable === "state_not_recorded" ? "State not recorded"
      : state.unavailable === "inactive" ? "Inactive"
      : state.unavailable ? "Unavailable" : displayNumber(state.value);
    row.append(name, value);
    return row;
  }));
}
