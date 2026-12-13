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
