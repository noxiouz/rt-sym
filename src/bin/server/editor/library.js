export function materializeStarter(catalog, id, options = {}) {
  const entry = catalog.starters.find(starter => starter.id === id);
  if (!entry) throw new Error(`Unknown starter ${JSON.stringify(id)}.`);
  const count = entry.count;
  for (const option of Object.keys(options)) {
    if (option !== count?.option) throw new Error(`Starter ${entry.label} does not accept ${option}.`);
  }
  const definition = structuredClone(entry.definition);
  if (count) {
    const bounds = catalog.counts[count.option];
    const size = Object.hasOwn(options, count.option) ? options[count.option] : bounds.default;
    if (!Number.isSafeInteger(size) || size < bounds.min || size > bounds.max) {
      throw new Error(`${bounds.label} must be an integer from ${bounds.min} to ${bounds.max}.`);
    }
    definition[count.side] = Array.from({ length: size }, (_, index) => `${count.prefix}${index + 1}`);
  }
  return definition;
}

// A copied equation may have new defaults or a new name. Only the original
// equations and declarations give the catalog's physical labels meaning.
export function matchingStarter(catalog, definition) {
  const id = definition.appearance?.starter;
  if (!id || definition.kind !== "equation") return null;
  const entry = catalog?.starters?.find(starter => starter.id === id);
  const original = entry?.definition;
  if (!entry?.hints?.caption || original?.kind !== "equation" || original.source !== definition.source) return null;
  for (const side of ["inputs", "outputs"]) {
    const ports = definition[side];
    if (original[side]?.length !== ports.length || original[side].some((name, i) => ports[i] !== name)) return null;
  }
  for (const group of ["parameters", "initial_state"]) {
    const names = Object.keys(definition[group]);
    if (!original[group] || names.length !== Object.keys(original[group]).length
        || names.some(name => !Object.hasOwn(original[group], name) || !entry.hints[group]?.[name])) return null;
  }
  return entry;
}

export function starterSummary({ definition, hints }) {
  if (!hints) return [];
  const lines = [];
  for (const group of ["parameters", "initial_state"]) {
    for (const [name, { label, unit }] of Object.entries(hints[group] ?? {})) {
      lines.push(`${label} ${definition[group][name]} ${unit}`);
    }
  }
  if (hints.flow) lines.push(hints.flow);
  return lines;
}

export function compactCaption(id, starter) {
  if (!starter || !id.startsWith(starter.id)) return id;
  const suffix = id.slice(starter.id.length);
  if (!suffix) return starter.hints.caption;
  return /^_(?:[2-9]|[1-9]\d+)$/.test(suffix) ? `${starter.hints.caption} ${suffix.slice(1)}` : id;
}
