const byId = id => document.getElementById(id);
const encoder = new TextEncoder();
const keyFor = ({ checkpoint_id }) => String(checkpoint_id);
const position = ({ index, time }) => `Index ${index} · ${time} s`;
const runLabel = session => session.snapshot.origin
  ? `Run ${session.id} · ${session.snapshot.origin.label}`
  : `Run ${session.id}`;

export function createCheckpointTools({ context, read, operate, activate, seek, message }) {
  const tools = byId("checkpoint-tools");
  const markers = byId("checkpoint-markers");
  const selector = byId("run-family-select");
  const details = byId("checkpoint-list");
  const label = byId("checkpoint-label");
  const rows = byId("checkpoint-entries");
  const status = byId("checkpoint-status");
  const retryIds = new WeakMap();
  let current = null;
  let generation;
  let pendingList = null;
  let checkpoints = [];
  let listed = false;
  let renderedKey = "";
  let familyKey = "";

  function report(text = "", error = false) {
    status.textContent = text;
    status.hidden = !text;
    status.toggleAttribute("data-error", error);
    if (error && !tools.matches(":popover-open")) message(text, true);
  }

  function action(source, className, title, checkpoint, callback) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.dataset.checkpointId = keyFor(checkpoint);
    button.textContent = title;
    button.addEventListener("click", () => {
      const { session, locked } = context();
      if (session === source && !locked) callback(session, checkpoint);
    });
    return button;
  }

  function atCurrentGeneration(session, checkpoint) {
    return checkpoint.source_generation === session.snapshot.generation
      && checkpoint.index < session.snapshot.sample_count;
  }

  function render() {
    const { session, family, locked, canSave } = context();
    byId("checkpoints-toggle").hidden = !session;
    markers.hidden = true;
    if (!session) return;
    const choices = [...family.values()].map(entry => [entry.id, runLabel(entry)]);
    const nextFamily = JSON.stringify(choices);
    if (familyKey !== nextFamily) {
      familyKey = nextFamily;
      selector.replaceChildren(...choices.map(([id, text]) => new Option(text, String(id))));
    }
    selector.value = String(session.id);
    selector.disabled = locked || family.size < 2;
    const origin = session.snapshot.origin;
    const source = byId("run-origin");
    source.hidden = !origin;
    const caption = origin ? `Branched from Run ${origin.source_run_id} at ${origin.time} s · ${origin.label}` : "";
    if (source.textContent !== caption) source.textContent = caption;

    const saveNote = byId("checkpoint-save-note");
    saveNote.hidden = canSave;
    const note = "Pause the run in Live to save its current accepted boundary.";
    if (saveNote.textContent !== note) saveNote.textContent = note;
    byId("save-checkpoint").disabled = !canSave;
    label.disabled = !canSave;
    details.toggleAttribute("aria-busy", Boolean(pendingList));
    const nextKey = JSON.stringify([session.id, session.snapshot.generation, checkpoints]);
    if (nextKey !== renderedKey) {
      renderedKey = nextKey;
      const source = session;
      const go = (active, checkpoint) => {
        if (atCurrentGeneration(active, checkpoint)) seek(checkpoint);
      };
      rows.replaceChildren(...checkpoints.map(checkpoint => {
        const row = document.createElement("li");
        row.dataset.checkpointId = keyFor(checkpoint);
        const title = document.createElement("strong");
        title.textContent = `#${checkpoint.checkpoint_id} · ${checkpoint.label}`;
        const detail = document.createElement("span");
        detail.textContent = `Generation ${checkpoint.source_generation} · ${position(checkpoint)}`;
        const controls = document.createElement("div");
        controls.className = "actions";
        if (atCurrentGeneration(source, checkpoint)) controls.append(action(source, "checkpoint-seek", "Seek to checkpoint", checkpoint, go));
        controls.append(
          action(source, "checkpoint-restore", "Restore branch", checkpoint, restore),
          action(source, "checkpoint-delete", "Delete checkpoint", checkpoint, remove),
        );
        row.append(title, detail, controls);
        return row;
      }));
      markers.replaceChildren(...checkpoints.filter(checkpoint => atCurrentGeneration(source, checkpoint)).map(checkpoint => {
        const control = action(source, "checkpoint-marker",
          `#${checkpoint.checkpoint_id} · ${position(checkpoint)} · ${checkpoint.label}`, checkpoint, go);
        control.title = control.textContent;
        return control;
      }));
    }
    markers.hidden = !markers.childElementCount;
    byId("checkpoint-empty").hidden = !listed || checkpoints.length > 0;
    for (const control of [...rows.querySelectorAll("button"), ...markers.children]) {
      control.disabled = locked;
      if (control.classList.contains("checkpoint-restore")) {
        const retry = retryIds.get(session)?.has(control.dataset.checkpointId);
        const title = retry ? "Retry restore" : "Restore branch";
        if (control.textContent !== title) control.textContent = title;
      }
    }
  }

  async function refresh(session) {
    pendingList?.abort();
    const controller = new AbortController();
    pendingList = controller;
    render();
    try {
      const result = await read(session, "checkpoints", "GET", undefined, controller.signal);
      if (current !== session || pendingList !== controller || controller.signal.aborted) return;
      checkpoints = result.checkpoints;
      listed = true;
    } catch (error) {
      if (current === session && pendingList === controller && !controller.signal.aborted) {
        report(`Checkpoints unavailable. ${error.message}`, true);
      }
    } finally {
      if (pendingList === controller) {
        pendingList = null;
        render();
      }
    }
  }

  function update() {
    const { session } = context();
    if (generation !== session?.snapshot.generation) {
      generation = session?.snapshot.generation;
      report();
    }
    if (current !== session) {
      pendingList?.abort();
      pendingList = null;
      current = session;
      checkpoints = [];
      listed = false;
      report();
      label.value = "";
      if (session) refresh(session);
      else {
        if (tools.matches(":popover-open")) tools.hidePopover();
        rows.replaceChildren();
        markers.replaceChildren();
        renderedKey = "";
      }
    }
    render();
  }

  async function restore(session, checkpoint) {
    await operate(session, async () => {
      let attempts = retryIds.get(session);
      if (!attempts) {
        attempts = new Map();
        retryIds.set(session, attempts);
      }
      const key = keyFor(checkpoint);
      if (!attempts.has(key)) {
        attempts.set(key, Array.from(crypto.getRandomValues(new Uint8Array(16)),
          byte => byte.toString(16).padStart(2, "0")).join(""));
      }
      report(`Opening a branch from ${checkpoint.label}…`);
      let restored;
      try {
        restored = await read(session, `checkpoints/${key}/restore`, "POST", { attempt_id: attempts.get(key) });
        await activate(session, restored);
        attempts.delete(key);
        report(`Opened Run ${restored.run_id} at ${restored.origin.time} s.`);
      } catch (error) {
        // A lost response could still have published an independent branch.
        const rejected = !restored && error.status >= 400 && error.status < 500;
        if (rejected) attempts.delete(key);
        report(rejected ? `Could not restore. ${error.message}`
          : `Restore unconfirmed. Retry restore uses the same attempt. ${error.message}`, true);
      }
    });
  }

  async function remove(session, checkpoint) {
    await operate(session, async () => {
      const key = keyFor(checkpoint);
      try {
        await read(session, `checkpoints/${key}`, "DELETE");
        pendingList?.abort();
        pendingList = null;
        retryIds.get(session)?.delete(key);
        checkpoints = checkpoints.filter(item => keyFor(item) !== key);
        report(`Deleted checkpoint ${checkpoint.label}.`);
        refresh(session);
      } catch (error) {
        report(`Could not delete checkpoint. ${error.message}`, true);
      }
    });
  }

  selector.addEventListener("change", () => {
    const { family, session, locked } = context();
    const target = family.get(Number(selector.value));
    if (!session || !target || session === target || locked) return render();
    operate(session, async () => {
      report(`Opening Run ${target.id}…`);
      try {
        await activate(session, target);
        report(`Viewing Run ${target.id}.`);
      } catch (error) {
        report(`Could not open Run ${target.id}. ${error.message}`, true);
      }
    });
  });

  tools.addEventListener("toggle", event => {
    if (event.newState === "open" && current && !pendingList) refresh(current);
  });
  byId("checkpoint-form").addEventListener("submit", event => {
    event.preventDefault();
    const { session, canSave } = context();
    if (!canSave) return;
    if (!label.value.trim() || encoder.encode(label.value).length > 160) {
      report("Enter a nonblank checkpoint label of at most 160 UTF-8 bytes.", true);
      return;
    }
    operate(session, async () => {
      try {
        const snapshot = session.snapshot;
        const saved = await read(session, "checkpoints", "POST", {
          label: label.value, generation: snapshot.generation, index: snapshot.sample_count - 1,
        });
        checkpoints = [...checkpoints.filter(item => item.checkpoint_id !== saved.checkpoint_id), saved];
        listed = true;
        label.value = "";
        report(`Saved ${saved.label} at ${saved.time} s.`);
        refresh(session);
      } catch (error) {
        report(`Could not save checkpoint. ${error.message}`, true);
      }
    });
  });

  return { update };
}

async function readLeaves(read, session, generation, keys, signal) {
  const values = new Map();
  let parameters = [];
  let size = encoder.encode(JSON.stringify({ generation, parameters })).length;
  const overhead = size;
  async function fetchBatch() {
    signal.throwIfAborted();
    const result = await read(session, "parameters/query", "POST", { generation, parameters }, signal);
    if (result.generation !== generation) throw new Error("The run generation changed.");
    for (const { instance, member, value } of result.parameters) {
      if (Number.isFinite(value)) values.set(JSON.stringify([instance, member]), value);
    }
  }
  for (const key of keys) {
    const [instance, member] = JSON.parse(key);
    const selector = { instance, member };
    const bytes = encoder.encode(JSON.stringify(selector)).length + 1;
    if (overhead + bytes > 128 * 1024) continue;
    if (parameters.length === 512 || size + bytes > 128 * 1024) {
      await fetchBatch();
      parameters = [];
      size = overhead;
    }
    parameters.push(selector);
    size += bytes;
  }
  if (parameters.length) await fetchBatch();
  return values;
}

export function createLeafReadback(read, context, change) {
  let wanted;

  function update() {
    const { session, fields, busy } = context();
    if (!session || !fields.length) {
      wanted?.controller.abort();
      wanted = undefined;
      return;
    }
    const generation = session.snapshot.generation;
    const keys = Array.from(fields, field => field.dataset.parameterKey);
    const key = JSON.stringify([generation, session.revision, session.experimentApplied, session.leafRevision, keys]);
    if (wanted?.session !== session || wanted.key !== key) {
      wanted?.controller.abort();
      wanted = undefined;
      if (!busy) {
        const controller = new AbortController();
        const pending = { session, key, controller };
        wanted = pending;
        readLeaves(read, session, generation, keys, controller.signal).then(values => {
          if (wanted !== pending) return;
          pending.values = values;
          change();
        }).catch(() => {
          if (wanted !== pending) return;
          pending.values = new Map();
          change();
        });
      }
    }
    for (const field of fields) {
      const value = wanted?.values?.get(field.dataset.parameterKey);
      const text = value === undefined ? "" : Object.is(value, -0) ? "-0" : String(value);
      const typing = value !== undefined && field === document.activeElement
        && field.dataset.leafConfirmed === "true" && field.value !== field.dataset.parameterConfirmed;
      if (!typing && field.value !== text) field.value = text;
      field.dataset.parameterConfirmed = text;
      field.dataset.leafConfirmed = String(value !== undefined);
      field.placeholder = value === undefined ? wanted?.values ? "Unconfirmed" : "Checking…" : "";
    }
  }

  return { update };
}
