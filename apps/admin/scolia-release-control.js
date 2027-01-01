const stateCache = new Map();
let syncTimer = null;
let syncRunning = false;
let syncQueued = false;

function authToken() {
  return localStorage.getItem("bd:token") || "";
}

function selectedClubId() {
  return Number(document.getElementById("clubSelect")?.value || localStorage.getItem("bd:selectedClubId") || 0);
}

function cacheKey(clubId, kioskId) {
  return `${clubId}:${kioskId}`;
}

async function requestState(kioskId, { method = "GET", attached } = {}) {
  const clubId = selectedClubId();
  if (!clubId || !kioskId) throw new Error("Mangler klubb eller skive.");
  const url = new URL(`../api/v1/clubs/${encodeURIComponent(String(clubId))}/kiosks/${encodeURIComponent(String(kioskId))}/scolia`, window.location.href);
  const headers = { Authorization: `Bearer ${authToken()}` };
  let body;
  if (method !== "GET") {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify({ bridge_attached: Boolean(attached) });
  }
  const response = await fetch(url, { method, headers, body, cache: "no-store" });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.ok) {
    throw new Error(payload?.error?.message || `Forespørselen feilet (${response.status})`);
  }
  const state = payload.data?.board || null;
  if (!state) throw new Error("Scolia-status mangler.");
  stateCache.set(cacheKey(clubId, kioskId), { state, loadedAt: Date.now() });
  return state;
}

async function getState(kioskId, force = false) {
  const clubId = selectedClubId();
  const cached = stateCache.get(cacheKey(clubId, kioskId));
  if (!force && cached && Date.now() - cached.loadedAt < 2500) return cached.state;
  return requestState(kioskId);
}

function ensureStyles() {
  if (document.getElementById("scoliaReleaseControlStyles")) return;
  const style = document.createElement("style");
  style.id = "scoliaReleaseControlStyles";
  style.textContent = `
    .scolia-release-quick{white-space:nowrap}
    .scolia-bridge-quick-status{flex-basis:100%;font-size:13px;color:var(--muted)}
    .scolia-release-quick[data-released="1"]{font-weight:800}
    .scolia-bridge-control-status{margin-top:7px;padding-top:8px;border-top:1px solid var(--line);display:grid;gap:3px}
    .scolia-bridge-control-status strong{color:var(--text)}
    .scolia-bridge-control-status.released strong{font-weight:900}
    .scolia-bridge-prod-note{font-size:12px;color:var(--muted)}
  `;
  document.head.appendChild(style);
}

function editorMessage(text, tone = "good") {
  const message = document.getElementById("boardEditorMessage");
  if (!message) return;
  const className = `board-editor-message ${tone}`;
  if (message.className !== className) message.className = className;
  if (message.textContent !== text) message.textContent = text;
}

function usageCopy(state) {
  switch (state.bridge_usage) {
    case "idle": return { label: "Ledig til trening", detail: "Skiva kan brukes direkte i Scolia når ingen startet turnering reserverer skiva. Blindleia kobler til automatisk ved turneringsstart." };
    case "tournament": return { label: "Reservert av Blindleia", detail: "Skiva er reservert under turneringen, også mellom kampene." };
    case "test": return { label: "Reservert av TEST", detail: "Skiva er reservert til testing." };
    case "manual_disabled": return { label: "Automatisk tilkobling av", detail: "Skiva kan brukes direkte i Scolia. Serienummer og skiveoppsett er beholdt. Aktiver igjen før Blindleia skal bruke skiva." };
    case "unconfigured": return { label: "Scolia ikke konfigurert", detail: "Fullfør skiveoppsettet før Blindleia kan bruke Scolia." };
    default: return { label: state.bridge_released ? "Frikoblet fra Blindleia" : "Blindleia kan bruke Scolia", detail: "Se skivedetaljer for tilkoblingsstatus." };
  }
}

function actionCopy(state) {
  if (state.bridge_released) {
    return {
      label: state.tournament_demand ? "Koble til Blindleia" : "Aktiver automatisk tilkobling",
      confirm: "Koble Scolia-skiva tilbake til Blindleia? Blindleia kan da bruke skiva automatisk når den trengs.",
      attached: true,
    };
  }
  return {
    label: state.bridge_usage === "idle" ? "Deaktiver automatisk tilkobling" : "Frikoble Scolia",
    confirm: "Frikoble Scolia fra Blindleia? En pågående kamp på skiva går over til manuell scoring. Vent til forbindelsen er lukket før du bruker Scolia direkte. Automatisk tilkobling forblir av til du aktiverer den igjen.",
    attached: false,
  };
}

async function changeOwnership(kioskId, button, currentState) {
  const action = actionCopy(currentState);
  if (!currentState.can_change_bridge) {
    editorMessage("Frikobling av fysisk Scolia gjøres i PROD Utstyr.", "bad");
    return;
  }
  if (!window.confirm(action.confirm)) return;

  const oldText = button.textContent;
  button.disabled = true;
  button.textContent = action.attached ? "Kobler til …" : "Frikobler …";
  try {
    const next = await requestState(kioskId, { method: "PATCH", attached: action.attached });
    renderAllForBoard(kioskId, next);
    if (next.bridge_released) {
      editorMessage(`Scolia er frikoblet fra Blindleia. Vent opptil ca. ${Number(next.release_effective_within_seconds || 12)} sekunder før du åpner skiva direkte i Scolia.`, "good");
    } else {
      editorMessage("Scolia kan brukes av Blindleia igjen. Tilkobling skjer automatisk når skiva trengs.", "good");
    }
  } catch (error) {
    button.textContent = oldText;
    editorMessage(error.message || "Kunne ikke endre Scolia-frikoblingen.", "bad");
  } finally {
    button.disabled = false;
    scheduleSync(100);
  }
}

function renderQuickButton(row, kioskId, state) {
  let button = row.querySelector(".scolia-release-quick");
  let status = row.querySelector(".scolia-bridge-quick-status");
  if (!state.is_scolia) {
    button?.remove();
    status?.remove();
    return;
  }
  const controls = row.querySelector(".board-controls") || row;
  if (!status) {
    status = document.createElement("span");
    status.className = "scolia-bridge-quick-status";
    controls.appendChild(status);
  }
  const usage = usageCopy(state);
  if (status.textContent !== usage.label) status.textContent = usage.label;
  if (status.title !== usage.detail) status.title = usage.detail;
  if (!state.can_change_bridge || state.bridge_usage === "idle" || state.bridge_usage === "unconfigured") {
    button?.remove();
    return;
  }
  if (!button) {
    button = document.createElement("button");
    button.type = "button";
    button.className = "button secondary scolia-release-quick";
    button.addEventListener("click", async () => {
      const latest = await getState(kioskId, true).catch(() => null);
      if (latest) await changeOwnership(kioskId, button, latest);
    });
    controls.appendChild(button);
  }
  const action = actionCopy(state);
  const released = state.bridge_released ? "1" : "0";
  const title = state.bridge_released
    ? "Skiva er frikoblet og kan brukes direkte i Scolia."
    : "Slipp Blindleia sin Scolia-forbindelse slik at skiva kan brukes direkte i Scolia.";
  if (button.textContent !== action.label) button.textContent = action.label;
  if (button.dataset.released !== released) button.dataset.released = released;
  if (button.title !== title) button.title = title;
}

function renderEditor(kioskId, state) {
  const backdrop = document.getElementById("boardEditorBackdrop");
  if (!backdrop || backdrop.classList.contains("hidden")) return;
  if (Number(document.getElementById("boardEditorId")?.value || 0) !== Number(kioskId)) return;

  const actions = document.getElementById("boardScoliaActions");
  const runtime = document.getElementById("boardScoliaRuntime");
  const save = document.getElementById("boardEditorSave");
  if (!actions || !runtime || !state.is_scolia) return;

  let button = actions.querySelector("[data-scolia-bridge-control]");
  if (!button) {
    button = document.createElement("button");
    button.type = "button";
    button.className = "button secondary";
    button.dataset.scoliaBridgeControl = "1";
    button.addEventListener("click", async () => {
      const latest = await getState(kioskId, true).catch((error) => {
        editorMessage(error.message || "Kunne ikke lese Scolia-status.", "bad");
        return null;
      });
      if (latest) await changeOwnership(kioskId, button, latest);
    });
    actions.appendChild(button);
  }

  const action = actionCopy(state);
  const buttonText = state.can_change_bridge ? action.label : (state.bridge_released ? "Koble til i PROD" : "Frikoble i PROD");
  const buttonTitle = state.can_change_bridge ? action.confirm : "Fysisk Scolia-frikobling styres fra PROD Utstyr.";
  if (button.textContent !== buttonText) button.textContent = buttonText;
  if (button.disabled !== !state.can_change_bridge) button.disabled = !state.can_change_bridge;
  if (button.title !== buttonTitle) button.title = buttonTitle;

  actions.querySelectorAll("[data-scolia-action]").forEach((existing) => {
    const hidden = Boolean(state.bridge_released);
    if (existing.hidden !== hidden) existing.hidden = hidden;
  });

  let status = runtime.querySelector(".scolia-bridge-control-status");
  if (!status) {
    status = document.createElement("div");
    status.className = "scolia-bridge-control-status";
    runtime.appendChild(status);
  }
  const released = Boolean(state.bridge_released);
  if (status.classList.contains("released") !== released) status.classList.toggle("released", released);
  const usage = usageCopy(state);
  const statusHtml = `<strong>${usage.label}</strong><span class="muted">${usage.detail}</span>${!state.can_change_bridge ? '<span class="scolia-bridge-prod-note">Endres i PROD Utstyr.</span>' : ''}`;
  if (status.innerHTML !== statusHtml) status.innerHTML = statusHtml;

  // The ordinary board-save path intentionally activates live Scolia. Prevent an
  // unrelated sponsor/name edit from silently reclaiming a deliberately released
  // board; reconnect first, then edit.
  if (save) {
    const saveDisabled = Boolean(state.bridge_released);
    const saveTitle = saveDisabled ? "Koble Scolia til Blindleia før du lagrer skiveendringer." : "";
    if (save.disabled !== saveDisabled) save.disabled = saveDisabled;
    if (save.title !== saveTitle) save.title = saveTitle;
  }
}

function renderAllForBoard(kioskId, state) {
  document.querySelectorAll(`.board-row[data-kiosk-id="${CSS.escape(String(kioskId))}"]`).forEach((row) => {
    renderQuickButton(row, kioskId, state);
  });
  renderEditor(kioskId, state);
}

async function syncRows() {
  const rows = [...document.querySelectorAll("#kioskList .board-row")];
  for (const row of rows) {
    const kioskId = Number(row.dataset.kioskId || row.querySelector("[data-kiosk-id]")?.dataset.kioskId || 0);
    if (!kioskId || row.dataset.scoliaReleaseLoading === "1") continue;
    row.dataset.scoliaReleaseLoading = "1";
    try {
      const state = await getState(kioskId);
      renderQuickButton(row, kioskId, state);
    } catch {
      row.querySelector(".scolia-release-quick")?.remove();
      row.querySelector(".scolia-bridge-quick-status")?.remove();
    } finally {
      row.dataset.scoliaReleaseLoading = "0";
    }
  }
}

async function syncEditor() {
  const backdrop = document.getElementById("boardEditorBackdrop");
  if (!backdrop || backdrop.classList.contains("hidden")) return;
  const kioskId = Number(document.getElementById("boardEditorId")?.value || 0);
  if (!kioskId) return;
  try {
    const state = await getState(kioskId);
    renderEditor(kioskId, state);
  } catch {
    // The normal board editor remains usable if this optional control cannot load.
  }
}

async function runSync() {
  if (syncRunning) {
    syncQueued = true;
    return;
  }
  syncRunning = true;
  try {
    await syncRows();
    await syncEditor();
  } finally {
    syncRunning = false;
    if (syncQueued) {
      syncQueued = false;
      scheduleSync(80);
    }
  }
}

function scheduleSync(delay = 80) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => void runSync(), delay);
}

function mutationIsInternal(mutation) {
  const target = mutation.target;
  if (target instanceof Element && target.closest(".scolia-release-quick, .scolia-bridge-control-status, .scolia-bridge-quick-status")) return true;
  if (mutation.type !== "childList") return false;
  const changedElements = [...mutation.addedNodes, ...mutation.removedNodes].filter((node) => node.nodeType === Node.ELEMENT_NODE);
  return changedElements.length > 0 && changedElements.every((node) => node.matches?.(".scolia-release-quick, .scolia-bridge-control-status, .scolia-bridge-quick-status"));
}

function boot() {
  ensureStyles();
  const observer = new MutationObserver((mutations) => {
    if (mutations.length && mutations.every(mutationIsInternal)) return;
    scheduleSync();
  });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "data-kiosk-id"] });
  document.getElementById("refreshAllButton")?.addEventListener("click", () => {
    stateCache.clear();
    scheduleSync(250);
  });
  document.getElementById("clubSelect")?.addEventListener("change", () => {
    stateCache.clear();
    scheduleSync(250);
  });
  setInterval(() => {
    if (!document.hidden && ([...document.querySelectorAll("#kioskList .board-row")].some((row) => row.getClientRects().length) || document.getElementById("boardEditorBackdrop")?.classList.contains("hidden") === false)) scheduleSync();
  }, 20000);
  scheduleSync(200);
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();
}
