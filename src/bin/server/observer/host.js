const byId = id => document.getElementById(id);
const currentTool = () => document.querySelector(".host-tool:popover-open");
const trigger = panel => document.querySelector(`button[popovertarget="${panel.id}"]:not([popovertargetaction])`);

function installTools() {
  const views = byId("observer-workspace-switch");
  const toggle = byId("workspace-toggle");
  const narrow = matchMedia("(max-width: 739px)");
  function navigation() {
    const focused = document.activeElement;
    if (views.matches(":popover-open")) views.hidePopover();
    views.toggleAttribute("popover", narrow.matches);
    if (narrow.matches && views.contains(focused)) toggle.focus();
    if (!narrow.matches && focused === toggle) views.querySelector("[aria-pressed=true]").focus();
  }
  navigation();
  narrow.addEventListener("change", navigation);
  views.addEventListener("click", event => {
    if (event.target.closest("button") && views.matches(":popover-open")) views.hidePopover();
  });

  function position(panel) {
    const rect = trigger(panel).getBoundingClientRect();
    // Leave the active clock, Follow and Pause accessible.
    const bottom = Math.max(rect.bottom, byId("playback-transport").getBoundingClientRect().bottom);
    panel.style.setProperty("--tool-top", `${Math.round(bottom) + 4}px`);
    panel.style.setProperty("--tool-left", `${Math.round(rect.left)}px`);
  }
  for (const panel of document.querySelectorAll(".host-tool")) {
    panel.addEventListener("beforetoggle", event => {
      if (event.newState === "open") position(panel);
    });
  }
  const reflow = new ResizeObserver(() => {
    const panel = currentTool();
    if (panel) position(panel);
  });
  for (const id of ["viewer-bar", "playback-transport", "viewer-feedback"]) reflow.observe(byId(id));
  reflow.observe(document.body);

  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing) return;
    const panel = currentTool();
    if (!panel) return;
    event.preventDefault();
    event.stopPropagation();
    panel.hidePopover();
    trigger(panel).focus({ preventScroll: true });
  }, true);

  // A press that dismisses a popover must not move a measurement anchor.
  byId("plot").addEventListener("pointerdown", event => {
    const panel = currentTool();
    if (!panel) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    panel.hidePopover();
  }, true);
}

export function createViewer({ standalone, embedded }) {
  const panel = byId("connection-panel");
  const connection = byId("connection");
  const toggle = byId("connection-toggle");
  const details = byId("run-details-toggle");
  const feedback = byId("viewer-feedback");
  const views = byId("observer-workspace-switch");
  let attached = false;

  if (!standalone) {
    feedback.prepend(connection);
    panel.hidden = true;
  }
  if (embedded) {
    byId("monitor-tools").append(details);
    byId("monitor-tools").hidden = false;
    connection.textContent = "Waiting for editor…";
  }
  installTools();

  function connected(runId) {
    if (attached) return;
    attached = true;
    details.hidden = false;
    details.setAttribute("aria-label", `Run ${runId} details`);
    byId("run-name").textContent = `Run ${runId}`;
    byId("run-title").textContent = `Run ${runId}`;
    document.body.classList.add("attached");
    if (!standalone) return;
    const restore = panel.contains(document.activeElement);
    feedback.prepend(connection);
    panel.popover = "auto";
    toggle.hidden = false;
    workspace();
    if (restore) {
      const signals = byId("signals-toggle");
      (signals.disabled ? byId("values-toggle") : signals).focus({ preventScroll: true });
    }
  }

  // These surfaces live outside the plot, which is hidden during a refresh.
  function suspend() {
    currentTool()?.hidePopover();
    byId("run-failure").hidden = true;
  }

  function disconnect() {
    const replacing = panel.contains(document.activeElement) && panel.matches(":popover-open");
    suspend();
    attached = false;
    details.hidden = toggle.hidden = views.hidden = true;
    document.body.classList.remove("attached");
    if (standalone) {
      panel.removeAttribute("popover");
      panel.append(connection);
      if (replacing) byId("credential").focus();
    }
  }

  function status(message, error, healthy) {
    connection.hidden = healthy;
    if (connection.textContent !== message) connection.textContent = message;
    connection.toggleAttribute("data-error", error);
    if (!standalone || !attached) return;
    const label = healthy ? "Connected" : error ? "Retrying" : "Connecting";
    const caption = toggle.querySelector("span");
    if (caption.textContent === label && toggle.hasAttribute("aria-label")) return;
    caption.textContent = label;
    toggle.toggleAttribute("data-retrying", !healthy);
    toggle.setAttribute("aria-label", `Connection · ${label}`);
  }

  function workspace() {
    if (!standalone || !attached) return;
    views.hidden = false;
    const name = views.querySelector("[aria-pressed=true] span").textContent;
    const menu = byId("workspace-toggle");
    const caption = menu.querySelector("span");
    if (caption.textContent === name && menu.hasAttribute("aria-label")) return;
    caption.textContent = name;
    menu.setAttribute("aria-label", `Observation view · ${name}`);
  }
  return { connected, disconnect, status, suspend, workspace };
}
