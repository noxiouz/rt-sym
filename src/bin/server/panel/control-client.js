const duration = 3000;
const supportedRevision = x => Number.isSafeInteger(x) && x >= 0;

export function matchesRequest(receipt, request) {
  if (!receipt || !request) return false;
  return ["card_id", "request_id", "generation", "expected_revision"].every(key => receipt[key] === request[key])
    && (Object.hasOwn(request.setting, "tick") ? receipt.setting?.tick === request.setting.tick
      : receipt.setting?.position === request.setting.position)
    && receipt.revision === request.expected_revision + 1;
}

// Polling and write replies are separate. A terminal receipt answers what an attempt
// did, while current readback remains authoritative even if another owner has since edited.
export function createControlClient(render, makeId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2, "0")).join("")) {
  let context = null;
  let readToken = null;
  let pending = null;
  let current = null;
  let notice = null;
  let unavailable = false;
  let awaiting = true;
  let minimumRevision = 0;

  function show() {
    if (!context) return;
    const refreshing = awaiting || Boolean(current && current.revision < minimumRevision);
    const live = Boolean(context.visible && !context.suspended);
    const permitted = live && context.owner && !context.locked && !unavailable && !refreshing && Boolean(current);
    render({ session: context.session, current: live ? current : null, pending: live ? pending : null,
      notice: live ? notice : null, unavailable, refreshing, playback: Boolean(context.suspended),
      writable: permitted, canRetry: permitted });
  }

  function refresh(force = false, hidden = false) {
    if (context?.suspended || (!context?.visible && !pending && !hidden) || !context.session || context.generation === null) return;
    if (readToken && !force) return;
    readToken?.abort();
    const controller = new AbortController();
    const observed = context;
    readToken = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(duration)]);
    observed.read(signal).then(readback => {
      if (controller !== readToken || context.session !== observed.session || context.generation !== observed.generation) return;
      if (readback?.generation !== context.generation || !supportedRevision(readback.revision) || !Array.isArray(readback.controls)) {
        unavailable = true;
        return;
      }
      if (readback.revision < minimumRevision || (current && readback.revision < current.revision)) return;
      current = readback;
      unavailable = false;
      awaiting = false;
      observed.confirm?.(readback);
      if (notice?.revision !== undefined && readback.revision > notice.revision) notice = null;
      if (pending && matchesRequest(readback.receipt, pending.body)) {
        complete(pending, readback.receipt, readback.revision > readback.receipt.revision);
      } else if (pending && readback.revision > pending.body.expected_revision) {
        notice = { card: pending.body.card_id, text: "Another edit changed the control revision. Showing confirmed settings.", error: true };
        pending = null;
      }
    }).catch(() => {
      if (controller === readToken) unavailable = true;
    }).finally(() => {
      if (controller === readToken) {
        readToken = null;
        show();
      }
    });
  }

  function complete(attempt, receipt, superseded = false) {
    if (attempt !== pending) return;
    pending = null;
    const card = attempt.body.card_id;
    notice = {
      card, revision: superseded ? current?.revision : receipt.revision, error: Boolean(receipt.error),
      receipt, superseded,
      text: superseded ? (receipt.error ? `Earlier attempt rejected. ${receipt.error}` : "A later edit superseded this adjustment.")
        : receipt.error || `Applied at index ${receipt.index} · ${receipt.time} s`,
    };
    minimumRevision = Math.max(minimumRevision, receipt.revision);
    show();
  }

  async function send(attempt) {
    attempt.phase = "writing";
    show();
    const writer = context.write;
    try {
      const { status, result } = await writer(attempt.body,
        AbortSignal.any([attempt.abort.signal, AbortSignal.timeout(duration)]));
      if (attempt !== pending) return;
      if (status >= 500) throw new Error("Setting response unavailable.");
      if ((status === 200 || status === 422) && matchesRequest(result, attempt.body)) {
        complete(attempt, result, current?.revision > result.revision);
      } else {
        notice = { card: attempt.body.card_id, text: result?.error || "The server did not confirm this setting.", error: true };
        pending = null;
        awaiting = true;
      }
    } catch {
      if (attempt !== pending) return;
      attempt.phase = "uncertain";
    }
    if (attempt.session !== context.session || attempt.body.generation !== context.generation) return;
    show();
    refresh(true, context.syncHidden);
  }

  return {
    update(next) {
      const previous = context;
      const replaced = !previous || previous.session !== next.session || previous.generation !== next.generation;
      const fenced = previous?.fence !== next.fence;
      const leftPanel = previous?.visible && !next.visible;
      const entered = next.visible && !previous?.visible;
      const modeChanged = previous?.suspended !== next.suspended;
      context = next;
      if (replaced) {
        readToken?.abort();
        pending?.abort.abort();
        readToken = pending = current = notice = null;
        unavailable = false;
        awaiting = true;
        minimumRevision = 0;
      } else if (leftPanel || entered || fenced || modeChanged) {
        readToken?.abort();
        readToken = null;
        if (entered || modeChanged || fenced) awaiting = true;
      }
      show();
      if (next.visible) {
        if (replaced || fenced || modeChanged || leftPanel || !previous.visible || previous.snapshot !== next.snapshot) refresh();
      } else if ((next.syncHidden || pending) && !next.locked && (leftPanel || replaced || fenced || modeChanged)) {
        refresh(false, true);
      }
    },
    apply(id, setting, expected) {
      if (!context?.visible || context.suspended || !context.owner || context.locked || unavailable || awaiting || !current || current.revision < minimumRevision || pending) return false;
      if (expected && (expected.session !== context.session || expected.generation !== current.generation
          || expected.revision !== current.revision)) return false;
      const row = current.controls.find(row => row.card_id === id);
      if (!row || row.blocker || !Number.isFinite(row.value)) return false;
      pending = {
        session: context.session, abort: new AbortController(),
        body: { card_id: id, generation: current.generation, expected_revision: current.revision, request_id: makeId(), setting },
      };
      notice = null;
      send(pending);
      return true;
    },
    retry(id, expected) {
      if (!context?.visible || context.suspended || !context.owner || context.locked || unavailable || awaiting
          || !current || current.revision < minimumRevision || pending?.phase !== "uncertain" || pending.body.card_id !== id) return false;
      if (expected && (expected.session !== context.session || expected.generation !== current.generation
          || expected.revision !== current.revision || expected.request_id !== pending.body.request_id)) return false;
      const row = current.controls.find(row => row.card_id === id);
      if (!row || row.blocker || !Number.isFinite(row.value)) return false;
      send(pending);
      return true;
    },
  };
}
