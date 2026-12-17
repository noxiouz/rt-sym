import { gaugeFraction } from "../panel/model.js";

export const bindingLabels = {
  color: "Color", text: "Text", visible: "Visibility", offset_x: "Horizontal offset", offset_y: "Vertical offset",
};

export const fallbackLabels = {
  unbound: "Unbound", unavailable: "Unavailable", loading: "Loading", inactive: "Inactive",
  state_not_recorded: "State not recorded", stale: "Stale",
};

const cache = new WeakMap();
function ruleNumbers(binding) {
  if (cache.has(binding)) return cache.get(binding);
  const numbers = binding.mode === "linear" ? [Number(binding.minimum), Number(binding.maximum)]
    : binding.mode === "ranges" ? binding.bands.map(band =>
      [Object.hasOwn(band, "from") ? Number(band.from) : -Infinity,
        Object.hasOwn(band, "to") ? Number(band.to) : Infinity]) : [];
  cache.set(binding, numbers);
  return numbers;
}

function fixedNumber(value, precision) {
  if (Object.is(value, -0)) return "-" + (0).toFixed(precision);
  return Math.abs(value) >= 1e9 ? value.toExponential(precision) : value.toFixed(precision);
}

export function evaluateMimicBinding(binding, reading) {
  if (reading?.status !== "current" || !Number.isFinite(reading.value)) {
    const status = reading?.status === "current" ? "unavailable" : reading?.status ?? "unbound";
    return { value: binding.default, status };
  }
  const numeric = reading.value;
  let value = binding.default;
  if (binding.mode === "number") {
    value = fixedNumber(numeric, binding.precision);
    if (binding.unit) value += ` ${binding.unit}`;
  } else if (binding.mode === "linear") {
    const [minimum, maximum] = ruleNumbers(binding);
    const fraction = gaugeFraction(numeric, minimum, maximum);
    value = binding.start + fraction * (binding.end - binding.start);
  } else {
    const index = ruleNumbers(binding).findIndex(([from, to]) => numeric >= from && numeric < to);
    if (index >= 0) value = binding.bands[index].value;
  }
  return { value, status: "current" };
}

export function presentedMimicItem(item, artboard, read) {
  const properties = {};
  const fallbacks = [];
  for (const binding of item.bindings ?? []) {
    const { value, status } = evaluateMimicBinding(binding, read(binding));
    properties[binding.property] = value;
    if (status !== "current") fallbacks.push({ property: binding.property, status });
  }
  const x = Math.max(0, Math.min(artboard.width - item.width, item.x + (properties.offset_x ?? 0)));
  const y = Math.max(0, Math.min(artboard.height - item.height, item.y + (properties.offset_y ?? 0)));
  return { properties, fallbacks, x, y };
}

export function sameMimicSource(a, b) {
  return Boolean(a && b && a.kind === b.kind && a.port === b.port && a.member === b.member
    && a.lane === b.lane && a.path.length === b.path.length && a.path.every((part, index) => part === b.path[index]));
}
