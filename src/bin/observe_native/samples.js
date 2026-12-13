export const payloadLimit = 1024 * 1024;
export const rowLimit = 512;

export function rowSize(names) {
  const size = 16 + 8 * (names.signals.length + names.states.length);
  if (size > payloadLimit) throw new Error("Native sample width exceeds the observation limit.");
  return size;
}

export function appendSamples(retained, buffer, size) {
  if (!Number.isInteger(size) || size < 16 || size > payloadLimit || size % 8 ||
      buffer.byteLength > payloadLimit || buffer.byteLength % size ||
      buffer.byteLength / size > rowLimit) {
    throw new Error("Invalid native sample payload.");
  }
  const additions = [];
  let previous = retained.at(-1);
  for (let offset = 0; offset < buffer.byteLength; offset += size) {
    // Copy only the row so eviction releases its storage even if another row
    // from the same response is still present.
    const view = new DataView(buffer.slice(offset, offset + size));
    const index = Number(view.getBigUint64(0, true));
    const time = view.getFloat64(8, true);
    if (!Number.isSafeInteger(index) || !Number.isFinite(time) ||
        (previous && (index <= previous.index || time <= previous.time))) {
      throw new Error("Invalid native capture index or time.");
    }
    for (let column = 16; column < size; column += 8) {
      if (!Number.isFinite(view.getFloat64(column, true))) throw new Error("Invalid native sample value.");
    }
    previous = { index, time, view };
    additions.push(previous);
  }
  const limit = Math.min(rowLimit, Math.floor(payloadLimit / size));
  retained.push(...additions);
  if (retained.length > limit) retained.splice(0, retained.length - limit);
}

export const sampleValue = (sample, slot) => sample?.view.getFloat64(16 + 8 * slot, true);
export const breakBefore = (rows, position) => position > 0 &&
  rows[position].index - rows[position - 1].index !== 1;

export function missingRanges(rows) {
  const ranges = [];
  let next = 0;
  for (const { index } of rows) {
    if (index > next) ranges.push([next, index - 1]);
    next = index + 1;
  }
  return ranges;
}

export function mergeAuthority(previous, update) {
  if (previous.link === "lost") return previous;
  if (update.link === "lost") {
    const latest = update.revision >= previous.revision ? update : previous;
    return { ...latest, link: "lost", granted: false, leased: false };
  }
  if (update.revision < previous.revision) return previous;
  return update;
}
