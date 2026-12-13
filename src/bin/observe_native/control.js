import { mergeAuthority, payloadLimit } from "./samples.js";

const byId = (id) => document.getElementById(id);
const panel = byId("host-control");
const form = byId("control-form");
const password = byId("control-credential");
const actions = byId("control-actions");
const pause = byId("pause-host");
const step = byId("step-host");
const retry = byId("retry-host");
let active = null;

panel.addEventListener("keydown", (event) => {
  if (event.repeat && (event.key === "Enter" ||
      (event.key === " " && event.target instanceof HTMLButtonElement))) {
    event.preventDefault();
  }
});

function status(setup, message) {
  if (active === setup) byId("control-status").textContent = message;
}

function render(setup) {
  const { authority, lease, pending, busy, healthy } = setup;
  byId("control-link").textContent = authority.link === "lost" ? "Disconnected"
    : !healthy ? "Unavailable" : authority.link === "live" ? "Connected" : "Connecting";
  byId("host-mode").textContent = authority.mode === "paused" ? "Paused"
    : authority.mode === "running" ? "Local host" : "Unknown";
  byId("control-authority").textContent = authority.link === "lost" ? "Unavailable"
    : !healthy ? "Unconfirmed" : lease ? "Lease active" : authority.leased ? "Lease in use"
    : authority.granted ? "Grant available" : authority.revision >= 0 ? "Revoked" : "Waiting for host";
  form.hidden = !healthy || !authority.granted || authority.leased || Boolean(lease);
  form.querySelector("button").disabled = setup.acquiring;
  actions.hidden = !lease;
  pause.disabled = !healthy || busy || Boolean(pending) || authority.mode === "paused";
  step.disabled = !healthy || busy || Boolean(pending) || authority.mode !== "paused";
  retry.hidden = !pending || busy;
  retry.disabled = !healthy;
}

export function stopNativeControl() {
  if (active) {
    active.token = "";
    clearTimeout(active.pollTimer);
    clearTimeout(active.renewTimer);
  }
  active = null;
  password.value = "";
  panel.hidden = true;
  byId("control-status").textContent = "";
}

export function startNativeControl({ url, token, abort }, onBoundary) {
  stopNativeControl();
  const setup = {
    url, view: token, abort, onBoundary, lease: 0, token: "", pending: null, next: 0,
    authority: { revision: -1, epoch: 0, link: "waiting", granted: false, leased: false, leaseRevision: 0 },
    busy: false, acquiring: false, healthy: true,
  };
  active = setup;
  panel.hidden = false;
  render(setup);
  poll(setup);
}

async function send(setup, path, token, data) {
  const headers = { Authorization: `Bearer ${token}` };
  if (data) headers["Content-Type"] = "application/json";
  return fetch(setup.url + path, {
    method: data ? "POST" : "GET",
    headers,
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.any([setup.abort.signal, AbortSignal.timeout(1700)]),
  });
}

function forgetLease(setup) {
  setup.lease = 0;
  setup.token = "";
  setup.pending = null;
  setup.busy = false;
  clearTimeout(setup.renewTimer);
}

async function confirmed(setup, response) {
  const headers = response.headers;
  const health = headers.get("X-RT-Sym-Control");
  const length = Number(headers.get("Content-Length") ?? NaN);
  if (headers.get("X-RT-Sym-Session") !== setup.url.split("/").at(-1) ||
      !health || !Number.isInteger(length) || length < 0 || length > payloadLimit) {
    throw new Error("Invalid control confirmation.");
  }
  const buffer = await response.arrayBuffer();
  if (active !== setup) return false;
  if (buffer.byteLength !== length) throw new Error("Incomplete control confirmation.");
  const revision = Number(headers.get("X-RT-Sym-Revision") ?? -1);
  const epoch = Number(headers.get("X-RT-Sym-Grant") ?? 0);
  const leaseRevision = Number(headers.get("X-RT-Sym-Lease-Revision") ?? 0);
  if (![revision, epoch, leaseRevision].every(Number.isSafeInteger)) throw new Error("Invalid owner revision.");
  const update = {
    revision,
    epoch,
    link: health,
    mode: headers.get("X-RT-Sym-Mode"),
    granted: headers.get("X-RT-Sym-Authority") === "granted",
    leased: leaseRevision > 0,
    leaseRevision,
  };
  const previous = setup.authority;
  setup.authority = mergeAuthority(previous, update);
  setup.healthy = true;
  if (setup.lease && (!setup.authority.granted ||
      setup.leaseRevision !== setup.authority.leaseRevision || setup.epoch !== setup.authority.epoch)) {
    forgetLease(setup);
    status(setup, setup.authority.link === "lost" ? "The control link closed. The host keeps its mode."
      : "Browser authority ended. The host controls what happens next.");
  }
  if (length) setup.onBoundary(buffer);
  render(setup);
  return true;
}

async function poll(setup) {
  try {
    const response = await send(setup, "/host", setup.view);
    if (active !== setup) return;
    if (response.status === 401 || response.status === 404) {
      stopNativeControl();
      return;
    }
    if (!response.ok) throw new Error("Cannot confirm host control status.");
    await confirmed(setup, response);
  } catch {
    if (active !== setup) return;
    setup.healthy = false;
    render(setup);
  }
  if (active === setup && setup.authority.link !== "lost") {
    setup.pollTimer = setTimeout(() => poll(setup), 250);
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const setup = active;
  const token = password.value.trim();
  password.value = "";
  if (!setup || !token || setup.acquiring || !setup.authority.granted) return;
  setup.acquiring = true;
  render(setup);
  try {
    const response = await send(setup, "/control/lease", token, {});
    if (active !== setup) return;
    if (!response.ok) {
      status(setup, response.status === 401 ? "Control credential rejected."
        : response.status === 409 ? "Another controller holds the lease."
        : "The host did not confirm a lease. Try again when it is available.");
      return;
    }
    if (!await confirmed(setup, response)) return;
    const epoch = Number(response.headers.get("X-RT-Sym-Grant"));
    const lease = response.headers.get("X-RT-Sym-Lease");
    const leaseRevision = Number(response.headers.get("X-RT-Sym-Lease-Revision"));
    if (!/^[0-9a-f]{32}$/.test(lease ?? "") || !setup.authority.granted ||
        setup.authority.leaseRevision !== leaseRevision || setup.authority.epoch !== epoch) return;
    setup.lease = lease;
    setup.epoch = epoch;
    setup.leaseRevision = leaseRevision;
    setup.token = token;
    setup.next = 0;
    status(setup, "Control granted. Resume from the host terminal.");
    setup.renewTimer = setTimeout(() => renew(setup), 850);
  } catch {
    status(setup, "The host did not confirm a lease.");
  } finally {
    if (active === setup) {
      setup.acquiring = false;
      render(setup);
      if (setup.lease) (setup.authority.mode === "paused" ? step : pause).focus();
    }
  }
});

async function renew(setup) {
  const lease = setup.lease;
  if (active !== setup || !lease) return;
  try {
    const response = await send(setup, "/control/renew", setup.token, { lease });
    if (active !== setup || setup.lease !== lease) return;
    if (response.headers.has("X-RT-Sym-Control")) {
      await confirmed(setup, response);
    } else if (response.status === 401) {
      forgetLease(setup);
      status(setup, "Browser authority ended.");
      render(setup);
    }
  } catch {
    // A network failure cannot extend the owner deadline. The view status
    // confirms whether this lease survived and the next renewal can retry.
  }
  if (active === setup && setup.lease === lease) setup.renewTimer = setTimeout(() => renew(setup), 850);
}

function request(action) {
  const setup = active;
  if (!setup?.lease || setup.pending || setup.busy || !setup.healthy) return;
  setup.pending = { lease: setup.lease, request: ++setup.next, action };
  submit(setup);
}

async function submit(setup) {
  const request = setup.pending;
  if (!request || setup.busy || !setup.healthy) return;
  setup.busy = true;
  status(setup, request.action === "pause" ? "Requesting Pause…" : "Requesting one step…");
  render(setup);
  try {
    const response = await send(setup, "/control/command", setup.token, request);
    if (active !== setup || setup.pending !== request) return;
    if (response.status === 401) {
      forgetLease(setup);
      status(setup, "Browser authority ended.");
      return;
    }
    const result = response.headers.get("X-RT-Sym-Result");
    if (!result) throw new Error("No owner receipt");
    if (!await confirmed(setup, response) || setup.pending !== request) return;
    if (Number(response.headers.get("X-RT-Sym-Request")) !== request.request ||
        Number(response.headers.get("X-RT-Sym-Grant")) !== setup.epoch ||
        response.headers.get("X-RT-Sym-Lease") !== setup.lease) return;
    setup.pending = null;
    if (result === "ok") {
      status(setup, request.action === "pause" ? "Paused at an accepted boundary." : "One step accepted. Host paused.");
    } else if (result === "step-failed") {
      status(setup, `Step failed (status ${response.headers.get("X-RT-Sym-ABI-Status")}). The accepted boundary is unchanged.`);
    } else {
      status(setup, "The owner rejected the request.");
    }
  } catch {
    if (active === setup && setup.pending === request) {
      status(setup, "No receipt yet. Retry the same request to confirm its result.");
    }
  } finally {
    if (active === setup) {
      setup.busy = false;
      render(setup);
    }
  }
}

pause.addEventListener("click", () => request("pause"));
step.addEventListener("click", () => request("step"));
retry.addEventListener("click", () => { if (active) submit(active); });
