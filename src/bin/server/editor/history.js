const limit = 50;

// Clone the document and layout table together so every table key still
// refers to its graph in the restored document.
export function captureDraft(draft, layouts) {
  const graphs = [draft.root];
  for (const definition of Object.values(draft.definitions)) {
    if (definition.kind === "subsystem") graphs.push(definition.graph);
  }
  const positions = graphs.filter((graph) => layouts.has(graph))
    .map((graph) => [graph, layouts.get(graph)]);
  return structuredClone({ draft, positions });
}

export function restoreDraft({ draft, positions }) {
  return { draft, layouts: new WeakMap(positions) };
}

export class DraftHistory {
  #past = [];
  #future = [];

  get canUndo() { return this.#past.length > 0; }
  get canRedo() { return this.#future.length > 0; }

  clear() {
    this.#past.length = 0;
    this.#future.length = 0;
  }

  record(entry) {
    this.#past.push(entry);
    if (this.#past.length > limit) this.#past.shift();
    this.#future.length = 0;
  }

  step(direction, current) {
    const undo = direction === "undo";
    const source = undo ? this.#past : this.#future;
    const destination = undo ? this.#future : this.#past;
    const entry = source.pop();
    if (!entry) return null;
    destination.push({ ...entry, state: current });
    return entry;
  }
}
