// The same controls sit inline when there is room and in a popover at smaller widths.
export function installEditorTools() {
  const byId = id => document.getElementById(id);
  const current = () => document.querySelector(".tool-panel:popover-open");
  const trigger = panel => document.querySelector(`[popovertarget="${panel.id}"]:not([popovertargetaction="hide"])`);
  const library = byId("block-library");
  const bar = document.querySelector(".drawing-bar");
  const runBar = byId("run-tools");
  let origin = null;

  function position(panel) {
    const anchor = panel === library ? bar : trigger(panel);
    const bounds = anchor.getBoundingClientRect();
    // Keep the active Pause control reachable while an app-bar tool is open.
    const bottom = Math.max(bounds.bottom, runBar.getBoundingClientRect().bottom);
    const below = innerHeight - bottom;
    const above = below < 180 && bounds.top > below;
    panel.style.setProperty("--tool-left", `${Math.round(bounds.left)}px`);
    panel.style.setProperty("--tool-space", `${Math.floor(above ? bounds.top : below) - 12}px`);
    panel.style.top = above ? "auto" : `${Math.round(bottom) + 4}px`;
    panel.style.bottom = above ? `${innerHeight - Math.round(bounds.top) + 4}px` : "auto";
    if (panel === library) panel.style.setProperty("--tool-width", `${bounds.width - 16}px`);
  }

  for (const panel of document.querySelectorAll(".tool-panel")) {
    panel.addEventListener("beforetoggle", event => {
      if (event.newState !== "open") return;
      origin = event.source ?? trigger(panel);
      position(panel);
    });
  }

  function toggleInline(id) {
    const panel = byId(id);
    const button = trigger(panel);
    if (!button.parentElement.getClientRects().length) return;
    const collapsed = button.getClientRects().length > 0;
    if (collapsed === panel.hasAttribute("popover")) return;
    const focused = document.activeElement;
    if (panel.matches(":popover-open")) panel.hidePopover();
    panel.toggleAttribute("popover", collapsed);
    if (panel.contains(focused)) (collapsed ? button : focused).focus({ preventScroll: true });
    else if (focused === button) panel.querySelector("[aria-pressed=true]")?.focus({ preventScroll: true });
  }

  const resize = new ResizeObserver(() => {
    toggleInline("workspace-view");
    toggleInline("drawing-view");
    const panel = current();
    if (panel) position(panel);
  });
  resize.observe(document.querySelector(".app-bar"));
  resize.observe(runBar);
  resize.observe(bar);
  resize.observe(document.querySelector(".drawing-options"));
  resize.observe(document.body);
  const phone = matchMedia("(max-width: 540px)");
  const moveHistory = () => {
    const parent = phone.matches ? byId("file-menu") : document.querySelector(".app-start");
    parent.append(byId("history-tools"));
  };
  moveHistory();
  phone.addEventListener("change", moveHistory);

  function close() {
    current()?.hidePopover();
  }

  function open(panel, source = trigger(panel)) {
    if (!panel.matches(":popover-open")) panel.showPopover({ source });
  }

  byId("workspace-scroll").addEventListener("scroll", close);

  // showModal dismisses auto popovers. Return to the invoking command, or its
  // trigger if the command is now hidden. A saved definition can replace its row.
  document.addEventListener("beforetoggle", event => {
    if (!(event.target instanceof HTMLDialogElement) || event.newState !== "open") return;
    const panel = current();
    if (!panel) return;
    const command = document.activeElement;
    const source = origin;
    const dialog = event.target;
    dialog.addEventListener("close", () => {
      const focused = document.activeElement;
      if (document.querySelector("dialog:modal") || current()
          || (focused !== document.body && focused !== source && !dialog.contains(focused))) return;
      if (panel === library && !library.hidden) {
        open(library, source);
        if (command.isConnected && panel.contains(command)) command.focus();
      } else if (source.getClientRects().length) source.focus({ preventScroll: true });
      else if (command.isConnected) command.focus({ preventScroll: true });
    }, { once: true });
  }, true);

  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing || document.querySelector("dialog:modal")) return;
    const panel = current();
    if (!panel && !event.repeat) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!panel) return;
    panel.hidePopover();
    origin.focus({ preventScroll: true });
  }, true);

  // A light-dismiss press on the canvas must not also select, wire or place.
  let dismissPress = false;
  document.addEventListener("pointerdown", event => {
    dismissPress = Boolean(current() && event.target.closest("#diagram-extent") && !document.querySelector("dialog:modal"));
    if (!dismissPress) return;
    close();
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  document.addEventListener("click", event => {
    if (dismissPress && event.detail) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    dismissPress = false;
  }, true);

  document.addEventListener("click", event => {
    const panel = current();
    if (!panel || !event.composedPath().includes(panel)) return;
    if (panel.matches(".command-menu, #workspace-view, #diagram-check")
        && event.target.closest("button, a, input[type=file]")) panel.hidePopover();
  });
  return { close, open };
}
