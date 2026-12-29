const host = document.getElementById("tournaments");
const MODULE_VERSION = "20261229-tournament-link-v2";
let requested = false;
let loading = null;
let waitTimer = null;
let liveLoading = null;
let afterLoading = null;
let playoffLoading = null;

function token() {
  return localStorage.getItem("bd:token") || "";
}

function clubReady() {
  return Number(document.getElementById("clubSelect")?.value || localStorage.getItem("bd:selectedClubId") || 0) > 0;
}

function adminVisible() {
  return !document.getElementById("adminApp")?.classList.contains("hidden");
}

function tournamentRouteRequested() {
  const hash = String(window.location.hash || "");
  return hash === "#tournaments"
    || hash === "#tournament-admin"
    || hash.endsWith("/tournament-admin")
    || document.body.dataset.portalActive === "tournaments";
}

function moduleUrl(path) {
  const url = new URL(path, import.meta.url);
  url.searchParams.set("v", path === "./tournament-checkin-admin.js" ? "20261229-full-runtime-01" : path === "./tournament-wizard-v2.js" ? "20261229-create-elo-01" : path === "./tournament-projection-status.js" ? "20261229-full-runtime-01" : MODULE_VERSION);
  return url.href;
}

function ensurePolishCss() {
  if (document.getElementById("tournamentMobilePolish")) return;
  const link = document.createElement("link");
  link.id = "tournamentMobilePolish";
  link.rel = "stylesheet";
  link.href = moduleUrl("./tournament-mobile-polish.css");
  document.head.appendChild(link);
}

function showLoading() {
  if (!host || document.getElementById("tournamentModuleLoading")) return;
  const node = document.createElement("div");
  node.id = "tournamentModuleLoading";
  node.className = "message";
  node.textContent = "Åpner turneringsrom …";
  host.querySelector(":scope > .panel-head")?.insertAdjacentElement("afterend", node);
}

function hideLoading() {
  document.getElementById("tournamentModuleLoading")?.remove();
}

function announceToolsReady() {
  window.dispatchEvent(new CustomEvent("bd:tournament-tools-ready", {
    detail: window.__bdTournamentContext || null,
  }));
}

async function loadLiveTools() {
  if (liveLoading) return liveLoading;
  liveLoading = Promise.all([
    import(moduleUrl("./tournament-operations-admin.js")),
    loadPlayoffTool(),
  ]).then(() => announceToolsReady());
  return liveLoading;
}

function loadPlayoffTool() {
  if (!playoffLoading) playoffLoading = import(moduleUrl("./tournament-playoff-admin.js")).catch(error=>{playoffLoading=null;throw error;});
  return playoffLoading;
}

async function loadAfterTools() {
  if (afterLoading) return afterLoading;
  afterLoading = Promise.all([loadPlayoffTool(), import(moduleUrl("./tournament-summary-admin.js"))])
    .then(() => announceToolsReady()).catch(error=>{afterLoading=null;throw error;});
  return afterLoading;
}

function loadToolsForContext(context) {
  const view = String(context?.view || "");
  if (view === "live") loadLiveTools().catch(() => undefined);
  if (view === "after" && ["completed","archived"].includes(String(context?.status))) loadAfterTools().catch(() => undefined);
}

async function loadModules() {
  if (!host) return;
  if (loading) return loading;

  showLoading();
  ensurePolishCss();
  host.dataset.tournamentModules = "loading";

  loading = (async () => {
    // Diagnostics is deliberately lightweight and observes the same requests
    // without owning the room lifecycle.
    await import(moduleUrl("./tournament-diagnostics.js"));

    // Use the proven all-at-once module order again. The recent lazy/deferred
    // bootstrap made unrelated admin sections and the tournament room depend on
    // timing between portal navigation, club context and dynamically injected scripts.
    await import(moduleUrl("./tournament-admin.js"));

    await Promise.all([
      import(moduleUrl("./test-tournament-tools.js")),
      import(moduleUrl("./tournament-checkin-admin.js")),
      import(moduleUrl("./tournament-wizard-v2.js")),
      import(moduleUrl("./tournament-flow-ux.js")),
      import(moduleUrl("./tournament-desktop-rail.js")),
      import(moduleUrl("./tournament-board-selection.js")),
      import(moduleUrl("./tournament-delete-admin.js")),
      import(moduleUrl("./tournament-start-format.js")),
      import(moduleUrl("./tournament-format-guard.js")),
      import(moduleUrl("./tournament-elo-admin.js")),
      ...(location.hostname.startsWith("test.") || location.hostname==="blindleiadarts.ingenting.org" ? [import(moduleUrl("./tournament-projection-status.js"))] : []),
      import(moduleUrl("./tournament-season-admin.js")),
      import(moduleUrl("./admin-ux-bootstrap.js")),
    ]);

    await import(moduleUrl("./tournament-workspace-ux.js"));
    await Promise.all([
      import(moduleUrl("./tournament-canonical-ux.js")),
      import(moduleUrl("./tournament-empty-state.js")),
      import(moduleUrl("./tournament-leader-v2.js")),
      import(moduleUrl("./tournament-admin-focus.js")),
    ]);


    host.dataset.tournamentModules = "ready";
    hideLoading();
    announceToolsReady();
    loadToolsForContext(window.__bdTournamentContext);
  })().catch((error) => {
    host.dataset.tournamentModules = "error";
    hideLoading();
    const message = document.createElement("div");
    message.className = "message error";
    message.textContent = `Turneringsrommet kunne ikke lastes: ${error.message}`;
    host.querySelector(":scope > .panel-head")?.insertAdjacentElement("afterend", message);
    throw error;
  });

  return loading;
}

function tryLoad() {
  if (!requested || !host) return;
  if (token() && clubReady() && adminVisible()) {
    if (waitTimer) {
      window.clearInterval(waitTimer);
      waitTimer = null;
    }
    loadModules().catch(() => undefined);
    return;
  }

  if (!waitTimer) {
    waitTimer = window.setInterval(() => {
      if (token() && clubReady() && adminVisible()) {
        window.clearInterval(waitTimer);
        waitTimer = null;
        loadModules().catch(() => undefined);
      }
    }, 120);
  }
}

function requestTournamentRoom() {
  requested = true;
  tryLoad();
}

window.addEventListener("bd:portal-view", (event) => {
  if (event.detail?.target === "tournaments") requestTournamentRoom();
});

window.addEventListener("bd:tournament-context", (event) => {
  loadToolsForContext(event.detail);
});

window.addEventListener("hashchange", () => {
  if (tournamentRouteRequested()) requestTournamentRoom();
});

document.getElementById("clubSelect")?.addEventListener("change", tryLoad);

if (tournamentRouteRequested()) {
  requestTournamentRoom();
}



