const API_ROOT = "../api/v1";
const PAIRING_URL = "../api/kiosk-pairing.php";

const state = {
  kioskCode: localStorage.getItem("bd:kioskCode") || "",
  pairingToken: localStorage.getItem("bd:kioskPairingToken") || "",
  pairingRequestCode: localStorage.getItem("bd:kioskPairingRequestCode") || "",
  pairingExpires: localStorage.getItem("bd:kioskPairingExpires") || "",
  snapshot: null,
  pollHandle: null,
  socket: null,
  // Scolia input is an ephemeral projection only. The durable bridge/worker
  // is the sole scoring writer; there is no second browser visit POST.
  scoliaInput: { code: "", sequence: 0, seen: false, lastAt: 0, turn: null, pending: [], timer: null },
  realtime: null,
  reconnectHandle: null,
  inputMode: localStorage.getItem("bd:kioskInputMode") || "sum",
  sumValue: "",
  darts: [],
  multiplier: "S",
  mutating: false,
  visitQueue: [],
  visitQueueRunning: false,
  visitQueueError: "",
  visitQueueConflict: false,
  visitRetryTimer: null,
  visitRetryAttempts: 0,
  visitStorageFailed: false,
  visitFinalPending: false,
  visitEpoch: 0,
  stateReadInFlight: null,
  toastHandle: null,
  renderedView: "",
  selectedStarter: null,
  starterMatchId: null,
  starterMethod: "manual",
  starterSpinning: false,
  starterSpinAngle: 0,
  matchStartPending: false,
  checkoutSelecting: false,
};

const el = {
  brandLogo: document.getElementById("brandLogo"), brandFallback: document.getElementById("brandFallback"), brandEyebrow: document.getElementById("brandEyebrow"), brandTitle: document.getElementById("brandTitle"), brandSponsor: document.getElementById("brandSponsor"),
  connectionPill: document.getElementById("connectionPill"), connectionText: document.getElementById("connectionText"), settingsButton: document.getElementById("settingsButton"),
  setupState: document.getElementById("setupState"), pairingQr: document.getElementById("pairingQr"), qrLoading: document.getElementById("qrLoading"), pairingCode: document.getElementById("pairingCode"), pairingExpires: document.getElementById("pairingExpires"), pairingMessage: document.getElementById("pairingMessage"), newPairingButton: document.getElementById("newPairingButton"),
  idleState: document.getElementById("idleState"), idleClub: document.getElementById("idleClub"), idleBoard: document.getElementById("idleBoard"), idleMessage: document.getElementById("idleMessage"), idleMode: document.getElementById("idleMode"),
  assignedState: document.getElementById("assignedState"), assignedBoard: document.getElementById("assignedBoard"), assignedRound: document.getElementById("assignedRound"), assignedBestOf: document.getElementById("assignedBestOf"), assignedPlayerA: document.getElementById("assignedPlayerA"), assignedPlayerB: document.getElementById("assignedPlayerB"), startMatchButton: document.getElementById("startMatchButton"),
  matchState: document.getElementById("matchState"), playerABox: document.getElementById("playerABox"), playerBBox: document.getElementById("playerBBox"), playerATurn: document.getElementById("playerATurn"), playerBTurn: document.getElementById("playerBTurn"), playerAName: document.getElementById("playerAName"), playerBName: document.getElementById("playerBName"), playerARemaining: document.getElementById("playerARemaining"), playerBRemaining: document.getElementById("playerBRemaining"), playerALegs: document.getElementById("playerALegs"), playerBLegs: document.getElementById("playerBLegs"), matchBoard: document.getElementById("matchBoard"), currentLeg: document.getElementById("currentLeg"), matchRound: document.getElementById("matchRound"), undoButton: document.getElementById("undoButton"),
  manualScoring: document.getElementById("manualScoring"), scoliaScoring: document.getElementById("scoliaScoring"), throwingPlayer: document.getElementById("throwingPlayer"), sumModeButton: document.getElementById("sumModeButton"), dartModeButton: document.getElementById("dartModeButton"), sumMode: document.getElementById("sumMode"), dartMode: document.getElementById("dartMode"), sumDisplay: document.getElementById("sumDisplay"), sumHint: document.getElementById("sumHint"),
  dart1: document.getElementById("dart1"), dart2: document.getElementById("dart2"), dart3: document.getElementById("dart3"), dartTotal: document.getElementById("dartTotal"), numberGrid: document.getElementById("numberGrid"), dartBackButton: document.getElementById("dartBackButton"), dartSubmitButton: document.getElementById("dartSubmitButton"), recentVisits: document.getElementById("recentVisits"),
  settingsOverlay: document.getElementById("settingsOverlay"), settingsDialog: document.getElementById("settingsDialog"), settingsCloseButton: document.getElementById("settingsCloseButton"), settingsMeta: document.getElementById("settingsMeta"), refreshButton: document.getElementById("refreshButton"), unpairButton: document.getElementById("unpairButton"), resetTerminalButton: document.getElementById("resetTerminalButton"),
  checkoutDialog: document.getElementById("checkoutDialog"), toast: document.getElementById("toast"),
};

async function requestJson(url, { method = "GET", body, pairing = false, timeoutMs = 0 } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if ((pairing || String(url).includes("/kiosks/") || String(url).includes("kiosk-pairing-requests")) && state.pairingToken) {
    headers["X-Kiosk-Pairing-Token"] = state.pairingToken;
  }
  const controller = timeoutMs ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  let response, payload = null;
  try {
    response = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, cache: "no-store", signal: controller?.signal });
    try { payload = await response.json(); } catch { payload = null; }
  } finally { if (timer !== null) clearTimeout(timer); }
  if (!response.ok || !payload?.ok) {
    const error = new Error(payload?.error?.message || `Forespørselen feilet (${response.status})`);
    error.status = response.status;
    error.code = payload?.error?.code || "";
    throw error;
  }
  return payload.data;
}

function api(path, options = {}) { return requestJson(`${API_ROOT}${path}`, options); }
function pairingApi(action, options = {}) { return requestJson(`${PAIRING_URL}?action=${encodeURIComponent(action)}`, { ...options, pairing: true }); }

function showToast(message) {
  clearTimeout(state.toastHandle);
  el.toast.textContent = message;
  el.toast.classList.remove("hidden");
  state.toastHandle = setTimeout(() => el.toast.classList.add("hidden"), 2600);
}

function newDeviceToken() {
  return globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `board-${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
}
function ensureToken() {
  if (!state.pairingToken) state.pairingToken = newDeviceToken();
  localStorage.setItem("bd:kioskPairingToken", state.pairingToken);
  return state.pairingToken;
}
function persistRequest(code, expiresAt = "") {
  state.pairingRequestCode = code || "";
  state.pairingExpires = expiresAt || "";
  if (code) localStorage.setItem("bd:kioskPairingRequestCode", code); else localStorage.removeItem("bd:kioskPairingRequestCode");
  if (expiresAt) localStorage.setItem("bd:kioskPairingExpires", expiresAt); else localStorage.removeItem("bd:kioskPairingExpires");
}
function persistPairing(code) {
  state.kioskCode = code;
  localStorage.setItem("bd:kioskCode", code);
  persistRequest("");
  localStorage.removeItem("bd:kioskClub");
}
function clearLocalPairing({ newToken = true } = {}) {
  resetScoliaInput();
  state.kioskCode = "";
  state.snapshot = null;
  state.renderedView = "";
  localStorage.removeItem("bd:kioskCode");
  localStorage.removeItem("bd:kioskClub");
  persistRequest("");
  if (newToken) {
    state.pairingToken = newDeviceToken();
    localStorage.setItem("bd:kioskPairingToken", state.pairingToken);
  }
}
function isKioskTestMode() {
  return localStorage.getItem("bd:kioskTestMode") === "1";
}
function clearTestBoardSelection() {
  resetScoliaInput();
  state.kioskCode = "";
  state.snapshot = null;
  state.renderedView = "";
  localStorage.removeItem("bd:kioskCode");
  localStorage.removeItem("bd:kioskTestPhysicalBoardId");
  localStorage.removeItem("bd:kioskTestBoardLabel");
  persistRequest("");
}

function currentKiosk() { return state.snapshot?.kiosk || null; }
function currentMatch() { return state.snapshot?.match || null; }
function currentPlayer() { const m = currentMatch(); if (!m) return null; return String(m.current_player_id) === String(m.player_a.id) ? m.player_a : m.player_b; }
function currentRemaining() { return Number(currentPlayer()?.remaining || 0); }
function isManual() { return (currentKiosk()?.scoring_mode || "manual") === "manual"; }
function roundLabel(match) { return match?.round_label || match?.bracket_label || "Kamp"; }
function bestOfLabel(match) {
  const legs = Number(match?.legs_to_win);
  const bestOf = Number(match?.best_of_legs);
  if (Number.isSafeInteger(bestOf) && bestOf > 0) return `Best av ${bestOf}`;
  if (Number.isSafeInteger(legs) && legs > 0) return `Best av ${legs * 2 - 1}`;
  return "Legs";
}
function escapeHtml(value) { return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;"); }

function setConnection(text, tone = "neutral") {
  if (el.connectionText.textContent !== text) el.connectionText.textContent = text;
  const nextClass = `status-pill ${tone}`;
  if (el.connectionPill.className !== nextClass) el.connectionPill.className = nextClass;
}
function applyBranding() {
  const kiosk = currentKiosk(), club = kiosk?.club || null;
  const initials = String(club?.name || "BD").split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  el.brandFallback.textContent = initials || "BD";
  el.brandEyebrow.textContent = club?.name || "Blindleia Darts";
  el.brandTitle.textContent = kiosk ? (kiosk.name || `Board ${kiosk.board_number}`) : "Board Terminal";
  const sponsor = String(kiosk?.sponsor_label || "").trim();
  if (el.brandSponsor) {
    el.brandSponsor.textContent = sponsor ? `Presentert av ${sponsor}` : "";
    el.brandSponsor.classList.toggle("hidden", !sponsor);
  }
  if (club?.logo_url) {
    if (el.brandLogo.getAttribute("src") !== club.logo_url) el.brandLogo.src = club.logo_url;
    el.brandLogo.classList.remove("hidden");
    el.brandFallback.classList.add("hidden");
    el.brandLogo.onerror = () => { el.brandLogo.classList.add("hidden"); el.brandFallback.classList.remove("hidden"); };
  } else {
    el.brandLogo.classList.add("hidden");
    el.brandFallback.classList.remove("hidden");
  }
}
function showState(view, node) {
  if (state.renderedView === view) return;
  [el.setupState, el.idleState, el.assignedState, el.matchState].forEach((candidate) => candidate.classList.add("hidden"));
  node.classList.remove("hidden");
  state.renderedView = view;
}

function adminPairingUrl(code) {
  const url = new URL("../admin/", window.location.href);
  url.searchParams.set("pairing", code);
  url.hash = "kiosks";
  return url.toString();
}
function qrUrl(code) {
  return `https://quickchart.io/qr?size=420&margin=2&text=${encodeURIComponent(adminPairingUrl(code))}`;
}
function formatExpiry(value) {
  if (!value) return "Koden er gyldig i 30 minutter.";
  const date = new Date(String(value).replace(" ", "T"));
  if (Number.isNaN(date.getTime())) return "Koden er gyldig i 30 minutter.";
  return `Koden utløper ${new Intl.DateTimeFormat("nb-NO", { hour: "2-digit", minute: "2-digit" }).format(date)}.`;
}
function renderSetup() {
  document.getElementById("kioskTestRuntimeLoading")?.remove();
  el.setupState.querySelector(".claim-layout")?.classList.remove("hidden");
  showState("setup", el.setupState);
  applyBranding();
  setConnection(state.pairingRequestCode ? "Venter på admin" : "Ikke satt opp", "neutral");
  el.pairingCode.textContent = state.pairingRequestCode || "—";
  el.pairingExpires.textContent = formatExpiry(state.pairingExpires);
  el.pairingMessage.textContent = state.pairingRequestCode ? "Venter på at en admin velger board …" : "Lager pairingkode …";
  if (state.pairingRequestCode) {
    el.pairingQr.src = qrUrl(state.pairingRequestCode);
    el.pairingQr.classList.remove("hidden");
    el.qrLoading.classList.add("hidden");
  } else {
    el.pairingQr.removeAttribute("src");
    el.pairingQr.classList.add("hidden");
    el.qrLoading.classList.remove("hidden");
  }
  renderSettings();
}
function renderTestRuntimeLoading() {
  showState("test-runtime-loading", el.setupState);
  applyBranding();
  setConnection(state.kioskCode ? "TEST · starter" : "TEST · velg skive", "neutral");
  el.setupState.querySelector(".claim-layout")?.classList.add("hidden");
  let node = document.getElementById("kioskTestRuntimeLoading");
  if (!node) {
    node = document.createElement("div");
    node.id = "kioskTestRuntimeLoading";
    node.className = "board-hero";
    el.setupState.appendChild(node);
  }
  node.innerHTML = state.kioskCode
    ? `<span class="badge neutral">TEST</span><p class="eyebrow">Testmodus</p><h2>Starter valgt testskive …</h2><p class="muted">Ingen pairing er nødvendig i testmodus.</p><span class="spinner" aria-hidden="true"></span>`
    : `<span class="badge neutral">TEST</span><p class="eyebrow">Testmodus</p><h2>Velg skiva du vil teste</h2><p class="muted">Ingen pairing er nødvendig. Velg en fysisk skive i testpanelet.</p>`;
  renderSettings();
}
function renderIdle() {
  const kiosk = currentKiosk(); showState("idle", el.idleState); applyBranding(); setConnection(`Board ${kiosk.board_number} · klar`, "good");
  el.idleClub.textContent = kiosk.club?.name || "Blindleia Dartklubb"; el.idleBoard.textContent = kiosk.name || `Board ${kiosk.board_number}`; el.idleMessage.textContent = "Venter på neste kamp på dette boardet."; el.idleMode.textContent = kiosk.scoring_mode === "scolia" ? "Scolia scoring" : "Manuell scoring"; renderSettings();
}
function renderAssigned() {
  const kiosk = currentKiosk(), match = currentMatch(); showState("assigned", el.assignedState); applyBranding(); setConnection(`Board ${kiosk.board_number} · kamp klar`, "good");
  el.assignedBoard.textContent = `Board ${kiosk.board_number}`; el.assignedRound.textContent = roundLabel(match); el.assignedBestOf.textContent = bestOfLabel(match); el.assignedPlayerA.textContent = match.player_a.display_name; el.assignedPlayerB.textContent = match.player_b.display_name; if (String(state.starterMatchId) !== String(match.id)) { state.starterMatchId = match.id; state.selectedStarter = null; state.starterMethod = "manual"; state.starterSpinning = false; state.starterSpinAngle = 0; }
  document.querySelectorAll("[data-starting-player]").forEach(button => { const player = button.dataset.startingPlayer === "a" ? match.player_a : match.player_b; button.textContent = player.display_name; button.setAttribute("aria-pressed", String(String(player.id) === state.selectedStarter)); button.disabled = state.mutating || state.starterSpinning; });
  if (!isManual() && state.starterMethod === "bull") state.starterMethod = "manual";
  document.querySelectorAll("[data-starter-method]").forEach(button => { button.setAttribute("aria-pressed", String(button.dataset.starterMethod === state.starterMethod)); button.disabled = state.mutating || state.starterSpinning; button.classList.toggle("hidden", button.dataset.starterMethod === "bull" && !isManual()); });
  const wheel = document.getElementById("starterWheelPanel");
  if (wheel) wheel.classList.toggle("hidden", state.starterMethod !== "wheel");
  const help = document.getElementById("starterHelp");
  if (help) help.textContent = state.starterSpinning ? "Hjulet spinner …" : state.selectedStarter ? `${String(match.player_a.id) === state.selectedStarter ? match.player_a.display_name : match.player_b.display_name} starter` : state.starterMethod === "bull" ? "Kast mot bull, og velg spilleren som kommer nærmest." : state.starterMethod === "wheel" ? "Trykk på Spin the wheel for å trekke startspilleren." : "Velg hvem som starter.";
  el.startMatchButton.disabled = state.mutating || state.starterSpinning || !state.selectedStarter; renderSettings();
}
function renderVisits() {
  const visits = currentMatch()?.recent_visits || [];
  el.recentVisits.innerHTML = visits.length ? visits.map((visit) => `<div class="visit-row"><div><strong>${escapeHtml(visit.player_name)}</strong><span>#${Number(visit.visit_number || 0)}</span></div><div><strong class="visit-score">${Number(visit.score || 0)}</strong><span>${Number(visit.is_bust) === 1 ? "Bust" : `→ ${Number(visit.remaining_after ?? 0)}`}</span></div></div>`).join("") : `<div class="empty-visits">Ingen kast registrert ennå.</div>`;
}
function renderMatch() {
  const kiosk = currentKiosk(), match = currentMatch(), player = currentPlayer(); showState("match", el.matchState); applyBranding(); setConnection(`Board ${kiosk.board_number} · live`, "good");
  el.playerAName.textContent = match.player_a.display_name; el.playerBName.textContent = match.player_b.display_name; el.playerARemaining.textContent = scoliaPreviewRemaining(match.player_a); el.playerBRemaining.textContent = scoliaPreviewRemaining(match.player_b); el.playerALegs.textContent = `${match.player_a.legs_won} legs`; el.playerBLegs.textContent = `${match.player_b.legs_won} legs`;
  const bust = !isManual() && Boolean(scoliaPreviewVisit()?.is_bust); const aTurn = String(match.current_player_id) === String(match.player_a.id); el.playerABox.classList.toggle("scolia-bust", aTurn && bust); el.playerBBox.classList.toggle("scolia-bust", !aTurn && bust); el.playerABox.classList.toggle("active", aTurn); el.playerBBox.classList.toggle("active", !aTurn); el.playerATurn.classList.toggle("hidden", !aTurn); el.playerBTurn.classList.toggle("hidden", aTurn);
  el.matchBoard.textContent = `Board ${kiosk.board_number}`; el.currentLeg.textContent = `Leg ${match.current_leg?.leg_number || 1}`; el.matchRound.textContent = roundLabel(match); el.throwingPlayer.textContent = player?.display_name || "—"; el.undoButton.disabled = state.mutating || hasPendingVisits() || Boolean(state.scoliaInput.turn || state.scoliaInput.pending.length);
  el.manualScoring.classList.toggle("hidden", !isManual()); el.scoliaScoring.classList.toggle("hidden", isManual()); renderInput(); renderVisits(); renderSettings(); renderVisitQueueStatus();
}
function render() {
  if (!state.kioskCode || !state.snapshot) {
    if (isKioskTestMode()) renderTestRuntimeLoading();
    else renderSetup();
    return;
  }
  document.getElementById("kioskTestRuntimeLoading")?.remove();
  el.setupState.querySelector(".claim-layout")?.classList.remove("hidden");
  if (state.snapshot.state === "idle" || !state.snapshot.match) { renderIdle(); return; }
  if (state.snapshot.state === "assigned") { renderAssigned(); return; }
  renderMatch();
}

function possibleVisitScores() {
  const singles = new Set([0, 25, 50]);
  for (let i = 1; i <= 20; i += 1) { singles.add(i); singles.add(i * 2); singles.add(i * 3); }
  const vals = [...singles], totals = new Set();
  for (const a of vals) for (const b of vals) for (const c of vals) totals.add(a + b + c);
  return totals;
}
const POSSIBLE = possibleVisitScores();
function isCheckoutNumber(value) { return value > 1 && value <= 170 && ![159, 162, 163, 165, 166, 168, 169].includes(value); }
function dartScore(dart) { if (dart.value === "BULL") return dart.multiplier === "D" ? 50 : 25; if (dart.value === 0) return 0; return dart.value * (dart.multiplier === "T" ? 3 : dart.multiplier === "D" ? 2 : 1); }
function totalDarts() { return state.darts.reduce((sum, dart) => sum + dartScore(dart), 0); }
function dartLabel(dart) { if (!dart) return "—"; if (dart.value === 0) return "MISS"; if (dart.value === "BULL") return dart.multiplier === "D" ? "BULL" : "25"; return `${dart.multiplier === "S" ? "" : dart.multiplier}${dart.value}`; }
function isDoubleOut() { const last = [...state.darts].reverse().find((dart) => dart.value !== 0); return Boolean(last && last.multiplier === "D"); }
function renderInput() {
  const setText = (node, value) => { if (node && node.textContent !== value) node.textContent = value; };
  const sumMode = state.inputMode === "sum";
  el.sumModeButton.classList.toggle("active", sumMode);
  el.dartModeButton.classList.toggle("active", !sumMode);
  el.sumMode.classList.toggle("hidden", !sumMode);
  el.dartMode.classList.toggle("hidden", sumMode);
  const score = Number(state.sumValue || 0), after = currentRemaining() - score;
  setText(el.sumDisplay, state.sumValue || "—");
  let hint;
  if (!state.sumValue) hint = "Trykk Lagre kast for 0";
  else if (!POSSIBLE.has(score)) hint = "Ugyldig sum med tre piler";
  else if (after === 0 && isCheckoutNumber(currentRemaining())) hint = "Checkout";
  else if (score > 180 || after < 0 || after === 1 || after === 0) hint = "Bust";
  else hint = `Gjenstår ${after}`;
  setText(el.sumHint, hint);
  setText(el.dart1, `Pil 1: ${dartLabel(state.darts[0])}`);
  setText(el.dart2, `Pil 2: ${dartLabel(state.darts[1])}`);
  setText(el.dart3, `Pil 3: ${dartLabel(state.darts[2])}`);
  setText(el.dartTotal, String(totalDarts()));
  setText(el.dartSubmitButton, document.body.classList.contains("kiosk-ux-v2") ? "✓" : state.darts.length ? "Lagre kast" : "Lagre kast · 0");
  document.querySelectorAll("[data-multiplier]").forEach(button => button.classList.toggle("active", button.dataset.multiplier === state.multiplier));
}
function resetInput() { state.sumValue = ""; state.darts = []; state.multiplier = "S"; renderInput(); }

async function ensurePairingRequest({ forceNew = false } = {}) {
  if (isKioskTestMode()) {
    persistRequest("");
    render();
    return;
  }
  if (state.kioskCode) return;
  if (forceNew) {
    state.pairingToken = newDeviceToken();
    localStorage.setItem("bd:kioskPairingToken", state.pairingToken);
    persistRequest("");
  }
  ensureToken();
  if (state.pairingRequestCode && !forceNew) return;
  render();
  const data = await pairingApi("create", {
    method: "POST",
    body: { device_name: `Board Terminal · ${navigator.platform || "nettbrett"}` },
  });
  persistRequest(data.request.request_code, data.request.expires_at || "");
  render();
}
async function checkPairing() {
  if (isKioskTestMode()) return;
  if (!state.pairingRequestCode) return;
  try {
    const data = await api(`/kiosk-pairing-requests/${encodeURIComponent(state.pairingRequestCode)}`);
    if (data.status === "approved" && data.kiosk?.code) {
      persistPairing(data.kiosk.code);
      state.snapshot = data.snapshot || null;
      state.renderedView = "";
      render();
      await startLive();
      showToast(`Terminalen er koblet til ${data.kiosk.name || data.kiosk.code}.`);
    }
  } catch (error) {
    if ([404, 409, 410].includes(Number(error.status))) {
      persistRequest("");
      await ensurePairingRequest({ forceNew: true });
      return;
    }
    throw error;
  }
}
async function loadState() {
  if (!state.kioskCode || hasPendingVisits()) return;
  if (state.stateReadInFlight) return state.stateReadInFlight;
  const code = state.kioskCode, epoch = state.visitEpoch;
  const isCurrent = () => code === state.kioskCode && epoch === state.visitEpoch && !state.mutating && !hasPendingVisits();
  const read = (async () => {
  try { const data = await api(`/kiosks/${encodeURIComponent(code)}/state`); if (isCurrent()) { acceptScoliaSnapshot(data); } }
  catch (error) {
    if (!isCurrent()) return;
    const status = Number(error.status);
    if (isKioskTestMode() && [401, 403, 404, 409].includes(status)) {
      clearTestBoardSelection();
      render();
      showToast("Testtilkoblingen er ikke lenger gyldig. Velg skiva på nytt.");
      window.setTimeout(() => window.location.reload(), 250);
      return;
    }
    if ([401, 403, 404].includes(status)) {
      clearLocalPairing({ newToken: true });
      await ensurePairingRequest();
      render();
      showToast("Pairingen er ikke lenger gyldig. Ny pairingkode er laget.");
      return;
    }
    throw error;
  }
  })();
  state.stateReadInFlight = read;
  try { return await read; } finally { if (state.stateReadInFlight === read) state.stateReadInFlight = null; }
}
function chooseStarterMethod(method) {
  if (state.mutating || state.starterSpinning || currentMatch()?.status !== "assigned") return;
  if (!["manual","bull","wheel"].includes(method) || (method === "bull" && !isManual())) return;
  state.starterMethod = method;
  state.selectedStarter = null;
  renderAssigned();
  if (method === "wheel") spinStarterWheel();
}
function spinStarterWheel() {
  const match = currentMatch();
  if (!match || match.status !== "assigned" || state.mutating || state.starterSpinning || state.starterMethod !== "wheel") return;
  const matchId = String(match.id);
  const kioskCode = state.kioskCode;
  const wheel = document.getElementById("starterWheel");
  if (!wheel) return;
  const random = globalThis.crypto?.getRandomValues ? globalThis.crypto.getRandomValues(new Uint32Array(1))[0] : Math.floor(Math.random() * 2 ** 32);
  const chooseA = random % 2 === 0;
  state.selectedStarter = null;
  state.starterSpinning = true;
  const target = chooseA ? 270 : 90;
  const previousAngle = state.starterSpinAngle || 0;
  state.starterSpinAngle = previousAngle + 720 + ((target - previousAngle % 360 + 360) % 360);
  // The wheel can be hidden before choosing the method. Paint the starting angle
  // first so the first press visibly animates instead of jumping to the winner.
  wheel.style.transition = "none";
  wheel.style.transform = `rotate(${previousAngle}deg)`;
  renderAssigned();
  void wheel.offsetWidth;
  wheel.style.transition = "";
  wheel.style.transform = `rotate(${state.starterSpinAngle}deg)`;
  window.setTimeout(() => {
    if (state.kioskCode !== kioskCode || String(currentMatch()?.id) !== matchId || currentMatch()?.status !== "assigned") return;
    state.starterSpinning = false;
    state.selectedStarter = String((chooseA ? match.player_a : match.player_b).id);
    renderAssigned();
    void startMatch().catch(error => showToast(error.message));
  }, window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 400 : 2450);
}
async function startMatch() {
  if (hasPendingVisits() || state.mutating || state.starterSpinning) return;
  const match = currentMatch();
  if (!match || match.status !== "assigned" || !state.selectedStarter) return;
  const starter = state.selectedStarter;
  const matchId = String(match.id);
  const code = state.kioskCode;
  const previous = state.snapshot;
  state.visitEpoch++; state.mutating = true; state.matchStartPending = true;
  resetInput();
  // Show the selected player's board immediately. The first visit cannot be
  // submitted until the server confirms this exact match and starting player.
  if (isManual()) {
    state.snapshot = { ...previous, state: "in_progress", match: { ...match, status: "in_progress", current_player_id: starter, current_leg: { ...(match.current_leg || {}), leg_number: 1, starting_player_id: starter, status: "in_progress" }, player_a: { ...match.player_a, remaining: 501 }, player_b: { ...match.player_b, remaining: 501 } } };
  }
  render();
  const isConfirmed = data => String(data?.match?.id) === matchId && data?.match?.status === "in_progress" && String(data?.match?.current_leg?.starting_player_id ?? data?.match?.current_player_id) === starter;
  try {
    let data;
    try {
      data = await api(`/kiosks/${encodeURIComponent(code)}/start-match`, { method: "POST", body: { starting_player_id: starter, expected_match_id: matchId }, timeoutMs: 15000 });
    } catch (error) {
      // A response may be lost after committing the start; read back before
      // reverting or letting the player score.
      try { data = await api(`/kiosks/${encodeURIComponent(code)}/state`, { timeoutMs: 12000 }); } catch { throw error; }
    }
    if (code !== state.kioskCode) return;
    state.snapshot = data;
    if (!isConfirmed(data)) {
      resetInput();
      showToast("Kontroller startspilleren før første kast.");
    }
  } catch {
    if (code === state.kioskCode) { state.snapshot = previous; resetInput(); showToast("Kampen kunne ikke startes. Prøv igjen."); }
  } finally { state.visitEpoch++; state.matchStartPending = false; state.mutating = false; render(); renderVisitQueueStatus(); }
}
async function undo() { if (hasPendingVisits() || state.mutating) { showToast("Vent til kastene er bekreftet før du angrer."); return; } state.visitEpoch++; state.mutating = true; try { state.snapshot = await api(`/kiosks/${encodeURIComponent(state.kioskCode)}/undo`, { method: "POST" }); resetInput(); render(); } finally { state.mutating = false; } }

function requestCheckoutDarts() {
  return new Promise((resolve) => {
    const dialog = el.checkoutDialog;
    let done = false;
    const finish = value => {
      if (done) return;
      done = true;
      dialog.removeEventListener("click", handler);
      dialog.removeEventListener("close", closed);
      if (dialog.open) dialog.close();
      resolve(value);
    };
    const handler = event => {
      const button = event.target.closest("[data-darts-used]");
      if (!button || button.disabled) return;
      const value = Number(button.dataset.dartsUsed);
      if ([1,2,3].includes(value)) finish(value);
    };
    const closed = () => finish(null);
    dialog.addEventListener("click", handler);
    dialog.addEventListener("close", closed);
    try { dialog.showModal(); } catch { finish(null); }
  });
}
// Manual scoring is optimistic locally. Writes are serialized and use stable
// request IDs; a failed or ambiguous write freezes the queue instead of losing
// a throw or applying the next one to the wrong player.
function hasPendingVisits() {
  return state.visitQueue.length > 0 || state.visitQueueRunning || Boolean(state.visitQueueError);
}
function visitInputBlocked() {
  return state.mutating || state.checkoutSelecting || state.visitFinalPending || state.visitQueueConflict || state.visitStorageFailed;
}
function minimumCheckoutDarts(score) {
  const doubles = [50, ...Array.from({ length: 20 }, (_, i) => (i + 1) * 2)];
  const singles = new Set([0, 25, 50]);
  for (let i = 1; i <= 20; i++) { singles.add(i); singles.add(i * 2); singles.add(i * 3); }
  if (doubles.includes(score)) return 1;
  if (doubles.some(d => singles.has(score - d))) return 2;
  if (doubles.some(d => [...singles].some(x => singles.has(score - d - x)))) return 3;
  return 4;
}
function optimisticVisitSnapshot(snapshot, body) {
  const match = snapshot?.match;
  if (!match || match.status !== "in_progress") return null;
  const a = { ...match.player_a }, b = { ...match.player_b };
  const active = String(match.current_player_id) === String(a.id) ? a : b;
  const other = active === a ? b : a;
  const before = Number(active.remaining);
  let after = before, recorded = 0, bust = false, checkout = false;
  if (body.input_mode === "sum") {
    recorded = Number(body.score);
    after = before - recorded;
    checkout = after === 0 && isCheckoutNumber(before);
    if (checkout && body.darts_used < minimumCheckoutDarts(before)) return null;
    bust = after < 0 || after === 1 || (after === 0 && !checkout);
  } else {
    for (const [index, dart] of body.darts.entries()) {
      const value = dartScore(dart);
      recorded += value;
      after -= value;
      if (after === 0 && dart.multiplier === "D") { if (index !== body.darts.length - 1) return null; checkout = true; break; }
      if (after < 0 || after === 1 || after === 0) { bust = true; break; }
    }
  }
  if (bust) after = before;
  active.remaining = after;
  const leg = match.current_leg || {};
  const legNumber = Number(leg.leg_number || 1);
  let nextLeg = leg, nextPlayer = other.id, final = false;
  if (checkout) {
    active.legs_won = Number(active.legs_won || 0) + 1;
    final = active.legs_won >= Number(match.legs_to_win || Math.floor(Number(match.best_of_legs || 1) / 2) + 1);
    if (final) nextPlayer = active.id;
    else {
      const starter = String(leg.starting_player_id ?? (legNumber % 2 ? a.id : b.id)) === String(a.id) ? b.id : a.id;
      nextLeg = { id: null, leg_number: legNumber + 1, starting_player_id: starter, status: "in_progress" };
      a.remaining = 501; b.remaining = 501; nextPlayer = starter;
    }
  }
  const recent = match.recent_visits || [];
  const visitNumber = recent.filter(v => String(v.player_id) === String(active.id) && (leg.id == null || String(v.leg_id) === String(leg.id))).reduce((max, v) => Math.max(max, Number(v.visit_number || 0)), 0) + 1;
  const visit = { id: null, leg_id: leg.id, player_id: active.id, player_name: active.display_name, visit_number: visitNumber, score: recorded, darts_used: body.darts_used, input_mode: body.input_mode, is_bust: bust ? 1 : 0, remaining_after: after };
  return { final, snapshot: { ...snapshot, match: { ...match, player_a: a, player_b: b, current_leg: nextLeg, current_player_id: nextPlayer, recent_visits: [visit, ...recent].slice(0, 8) } } };
}
function visitSnapshotMatches(actual, expected) {
  const a = actual?.match, b = expected.snapshot.match;
  if (expected.final) return !a || String(a.id) !== String(b.id) || a.status === "completed";
  return Boolean(a && String(a.id) === String(b.id) && String(a.current_player_id) === String(b.current_player_id)
    && Number(a.current_leg?.leg_number || 1) === Number(b.current_leg?.leg_number || 1)
    && ["player_a", "player_b"].every(key => Number(a[key]?.remaining) === Number(b[key]?.remaining) && Number(a[key]?.legs_won) === Number(b[key]?.legs_won)));
}
function visitQueueStorageKey() {
  return "bd:pendingVisits:v1:" + state.kioskCode;
}
function persistVisitQueue(queue = state.visitQueue) {
  // The queue is written before advancing the UI, and kept until the server
  // acknowledges the exact same request ID. No scoring secrets are stored here.
  try {
    if (queue.length) localStorage.setItem(visitQueueStorageKey(), JSON.stringify(queue));
    else localStorage.removeItem(visitQueueStorageKey());
    return true;
  } catch {
    state.visitStorageFailed = true;
    state.visitQueueError = "Kunne ikke lagre køen lokalt. Ikke lukk terminalen.";
    return false;
  }
}
function restoreVisitQueue() {
  if (!state.kioskCode) return false;
  try {
    const raw = localStorage.getItem(visitQueueStorageKey());
    if (!raw) return false;
    const queue = JSON.parse(raw);
    if (!Array.isArray(queue) || !queue.length || !queue.every(item => item.code === state.kioskCode && item.body?.request_id && item.before?.snapshot?.match?.id && item.expected?.snapshot?.match?.id)) throw Error("Ugyldig lokal kastkø");
    state.visitQueue = queue;
    const last = queue[queue.length - 1].expected;
    state.snapshot = last.snapshot;
    state.visitFinalPending = last.final;
    state.visitQueueError = "Synkroniserer kast i bakgrunnen";
    return true;
  } catch {
    state.visitStorageFailed = true;
    state.visitQueueError = "Lokal kastkø må avstemmes. Ikke nullstill terminalen.";
    return false;
  }
}
function scheduleVisitRetry(immediate = false) {
  if (state.visitQueueConflict || state.visitStorageFailed || !state.visitQueue.length) return;
  if (state.visitRetryTimer != null) clearTimeout(state.visitRetryTimer);
  const delay = immediate ? 0 : Math.min(15000, 1000 * 2 ** Math.min(4, state.visitRetryAttempts++)) + Math.floor(Math.random() * 250);
  state.visitRetryTimer = setTimeout(() => {
    state.visitRetryTimer = null;
    void retryPendingVisit();
  }, delay);
}
function isTransientVisitError(error) {
  const status = Number(error?.status || 0);
  return !status || status === 408 || status === 425 || status === 429 || status >= 500 || (status === 409 && error?.code === "match_not_available");
}
function renderVisitQueueStatus() {
  let node = document.getElementById("visitQueueStatus");
  if (!node) {
    node = document.createElement("button");
    node.type = "button";
    node.id = "visitQueueStatus";
    node.className = "queue-status-indicator hidden";
    node.textContent = "!";
    node.onclick = () => openSettings();
    el.connectionPill.insertAdjacentElement("afterend", node);
  }
  const problem = state.visitQueueConflict || state.visitStorageFailed;
  const text = problem ? state.visitQueueError : state.visitQueueError && state.visitQueue.length ? `${state.visitQueue.length} kast synkroniseres automatisk` : "";
  node.title = text;
  node.setAttribute("aria-label", text || "Lagringsstatus");
  node.classList.toggle("hidden", !text);
  node.classList.toggle("critical", Boolean(problem));
  const overlayBadge = document.getElementById("completionQueueIndicator");
  if (overlayBadge) {
    // While the final visit is pending the spinner is the only normal status.
    overlayBadge.classList.toggle("hidden", !text || (state.visitFinalPending && !problem));
    overlayBadge.classList.toggle("critical", Boolean(problem));
    overlayBadge.title = text;
    overlayBadge.setAttribute("aria-label", text || "Lagringsstatus");
  }
  if (!el.settingsDialog.classList.contains("hidden")) renderSettings();
  const details = document.getElementById("queueStatusDetails");
  if (details && text) details.textContent = text;
  const blocked = state.visitFinalPending || state.visitQueueConflict || state.visitStorageFailed;
  document.querySelectorAll('[data-key], [data-number], [data-special], [data-multiplier]').forEach(button => { button.disabled = blocked; });
  el.dartSubmitButton.disabled = blocked || state.matchStartPending;
  const sumConfirm = document.querySelector('[data-key="ok"]');
  if (sumConfirm) sumConfirm.disabled = blocked || state.matchStartPending;
  if (typeof window.updateMatchCompletionProgress === "function") window.updateMatchCompletionProgress();
  el.undoButton.disabled = state.mutating || hasPendingVisits();
}
function enqueueOptimisticVisit(body) {
  if (!isManual() || visitInputBlocked() || !currentMatch()) return;
  const optimistic = optimisticVisitSnapshot(state.snapshot, body);
  if (!optimistic) { showToast("Ugyldig checkout for valgt antall piler."); return; }
  state.visitEpoch++;
  const requestId = `manual:${Date.now()}:${newDeviceToken()}`.slice(0, 80);
  const nextQueue = [...state.visitQueue, { body: { ...body, request_id: requestId }, before: { final: false, snapshot: state.snapshot }, expected: optimistic, code: state.kioskCode }];
  if (!persistVisitQueue(nextQueue)) { renderVisitQueueStatus(); return; }
  state.visitQueue = nextQueue;
  state.snapshot = optimistic.snapshot;
  state.visitFinalPending = optimistic.final;
  resetInput(); render(); renderVisitQueueStatus();
  void drainVisitQueue();
}
async function retryPendingVisit() {
  if (state.visitQueueRunning || state.visitQueueConflict || state.visitStorageFailed || !state.visitQueue.length) return;
  state.visitQueueRunning = true;
  renderVisitQueueStatus();
  try {
    const item = state.visitQueue[0];
    if (item.code !== state.kioskCode) throw new Error("Skiva er endret.");
    const current = await api(`/kiosks/${encodeURIComponent(item.code)}/state`, { timeoutMs: 12000 });
    // Never retry a scoring write against an unrelated/new match. For a final
    // checkout with no active match, require manual reconciliation rather than
    // risk applying an old request to a newly assigned match.
    if (item.expected.final && (!current?.match || String(current.match.id) !== String(item.before.snapshot.match.id))) {
      const result = await api(`/kiosks/${encodeURIComponent(item.code)}/post-match`, { timeoutMs: 12000 });
      const completed = result?.last_completed_match;
      const expected = item.expected.snapshot.match;
      if (completed && String(completed.id) === String(expected.id)
        && Number(completed.legs_a) === Number(expected.player_a.legs_won)
        && Number(completed.legs_b) === Number(expected.player_b.legs_won)) {
        if (!persistVisitQueue(state.visitQueue.slice(1))) return;
        state.visitQueue.shift();
        state.visitRetryAttempts = 0;
        state.visitFinalPending = false;
        state.visitQueueError = "";
        state.snapshot = current;
        render();
        return;
      }
    }
    if (!current?.match || String(current.match.id) !== String(item.before.snapshot.match.id)
      || (!visitSnapshotMatches(current, item.before) && !visitSnapshotMatches(current, item.expected))) {
      state.visitQueueConflict = true;
      throw new Error("Kampstatus er endret. Ubekreftede kast må avstemmes manuelt.");
    }
    state.visitQueueError = "";
  } catch (error) {
    state.visitQueueError = error.message || "Kastet kunne ikke avstemmes.";
    if (!isTransientVisitError(error)) state.visitQueueConflict = true;
  } finally {
    state.visitQueueRunning = false;
    renderVisitQueueStatus();
  }
  if (!state.visitQueueError) void drainVisitQueue();
  else scheduleVisitRetry();
}
async function drainVisitQueue() {
  if (state.visitQueueRunning || state.visitQueueError || state.visitQueueConflict || state.visitStorageFailed || !state.visitQueue.length) return;
  state.visitQueueRunning = true;
  try {
    while (state.visitQueue.length && !state.visitQueueError) {
      const item = state.visitQueue[0];
      if (item.code !== state.kioskCode) {
        state.visitQueueConflict = true;
        state.visitQueueError = "Skiva er endret. Ubekreftede kast må avstemmes.";
        break;
      }
      try {
        const data = await api(`/kiosks/${encodeURIComponent(item.code)}/visit`, { method: "POST", body: item.body, timeoutMs: 20000 });
        if (!persistVisitQueue(state.visitQueue.slice(1))) break;
        state.visitQueue.shift();
        state.visitRetryAttempts = 0;
        if (!visitSnapshotMatches(data, item.expected)) {
          if (state.visitQueue.length) {
            state.visitQueueConflict = true;
            state.visitQueueError = "Serverens kampstatus avviker. Ikke registrer flere kast før køen er avstemt.";
            break;
          }
          console.info("Kampstatus er avstemt mot server.");
        }
        // Never replace a newer local score with an older write response.
        if (!state.visitQueue.length) {
          state.visitFinalPending = false;
          state.snapshot = data;
          render();
        }
      } catch (error) {
        state.visitQueueError = isTransientVisitError(error) ? "Synkroniserer kast i bakgrunnen" : "Kastet må avstemmes: " + (error.message || "Ukjent feil");
        if (!isTransientVisitError(error)) state.visitQueueConflict = true;
      }
    }
  } finally {
    state.visitQueueRunning = false;
    renderVisitQueueStatus();
    if (state.visitQueueError) scheduleVisitRetry();
  }
}
async function submitSum() {
  if (!isManual() || visitInputBlocked()) return;
  const score = Number(state.sumValue || 0);
  if (!Number.isFinite(score) || score < 0 || !POSSIBLE.has(score)) { showToast("Ugyldig score."); return; }
  const checkout = currentRemaining() - score === 0 && isCheckoutNumber(currentRemaining());
  let dartsUsed = 3;
  if (checkout) {
    const match = currentMatch();
    const context = [String(match?.id), String(match?.current_leg?.leg_number), String(match?.current_player_id), currentRemaining(), state.kioskCode];
    state.checkoutSelecting = true;
    try { dartsUsed = await requestCheckoutDarts(); }
    finally { state.checkoutSelecting = false; }
    if (dartsUsed === null) return;
    const current = currentMatch();
    const actual = [String(current?.id), String(current?.current_leg?.leg_number), String(current?.current_player_id), currentRemaining(), state.kioskCode];
    if (context.some((value,index) => value !== actual[index])) { showToast("Kampen er oppdatert. Velg kastet på nytt."); return; }
    if (dartsUsed < minimumCheckoutDarts(score)) { showToast("Ugyldig antall checkout-piler."); return; }
  }
  enqueueOptimisticVisit({ score, darts_used: dartsUsed, input_mode: "sum" });
}
async function submitDarts() {
  if (!isManual() || visitInputBlocked()) return;
  const score = totalDarts(), checkout = state.darts.length > 0 && currentRemaining() - score === 0 && isDoubleOut();
  const darts = state.darts.slice();
  if (!darts.length) { showToast("Registrer minst én pil."); return; }
  while (!checkout && darts.length < 3) darts.push({ multiplier: "S", value: 0 });
  enqueueOptimisticVisit({ input_mode: "per_dart", darts_used: checkout ? state.darts.length : 3, darts });
}

// Realtime scoring projection. Physical Scolia events are persisted by the
// bridge and processed by the backend. Only the displayed turn is optimistic.
function resetScoliaInput() {
  if (state.scoliaInput?.timer != null) clearTimeout(state.scoliaInput.timer);
  const sequence = state.scoliaInput?.code === state.kioskCode ? (state.scoliaInput?.sequence || 0) : 0;
  state.scoliaInput = { code: state.kioskCode || "", sequence, seen: false, lastAt: 0, turn: null, pending: [], timer: null };
}
window.bdRenderScoliaPreview = () => render();
function notifyScoliaInput() {
  window.dispatchEvent(new CustomEvent("bd:scolia-input"));
}
function scoliaLiveDarts() {
  const input = state.scoliaInput;
  return input.code === state.kioskCode && input.seen ? (input.turn?.darts || []) : null;
}
function scoliaHasFreshInput() {
  return state.scoliaInput.code === state.kioskCode && Date.now() - state.scoliaInput.lastAt < 30000;
}
function scoliaBool(value) {
  return value === true || value === 1 || ["1", "true", "yes", "on"].includes(String(value ?? "").trim().toLowerCase());
}
function scoliaDart(payload) {
  const sector = String(payload.sector ?? "").trim();
  if (scoliaBool(payload.bounceout) || !sector || sector.toLowerCase() === "none") return { multiplier: "S", value: 0 };
  if (sector === "25") return { multiplier: "S", value: "BULL" };
  if (sector.toLowerCase() === "bull") return { multiplier: "D", value: "BULL" };
  const match = /^([SDT])(\d{1,2})$/i.exec(sector);
  const value = Number(match?.[2]);
  return match && value >= 1 && value <= 20 ? { multiplier: match[1].toUpperCase(), value } : null;
}
function scoliaPreviewVisit(darts = state.scoliaInput.turn?.darts) {
  if (!darts?.length || !currentMatch()) return null;
  return optimisticVisitSnapshot(state.snapshot, { input_mode: "per_dart", darts_used: darts.length, darts })?.snapshot.match.recent_visits[0] || null;
}
function scoliaPreviewRemaining(player) {
  if (String(currentMatch()?.current_player_id) !== String(player.id)) return player.remaining;
  const darts = window.bdScoliaPreviewDarts?.() ?? state.scoliaInput.turn?.darts;
  return scoliaPreviewVisit(darts)?.remaining_after ?? player.remaining;
}
function confirmScoliaSnapshot(actual, expected) {
  if (!visitSnapshotMatches(actual, expected)) return false;
  if (expected.final) return true;
  const actualVisit = actual?.match?.recent_visits?.[0];
  const projected = expected.snapshot.match.recent_visits[0];
  return Boolean(actualVisit && projected && ["player_id", "visit_number", "score", "darts_used", "remaining_after", "is_bust"].every(k => Number(actualVisit[k] || 0) === Number(projected[k] || 0)));
}
function scheduleScoliaReconcile() {
  const input = state.scoliaInput;
  if (input.timer != null || !input.pending.length) return;
  input.timer = setTimeout(async () => {
    input.timer = null;
    if (state.scoliaInput !== input) return;
    await loadState().catch(() => undefined);
    if (state.scoliaInput === input) scheduleScoliaReconcile();
  }, 2000);
}
function acceptScoliaSnapshot(data) {
  const input = state.scoliaInput;
  if (input.code !== state.kioskCode) resetScoliaInput();
  else if (input.pending.length) {
    // A canonical response may confirm several visits at once. Never restore
    // an earlier player or score while a newer local visit is still pending.
    let confirmed = -1;
    for (let i = input.pending.length - 1; i >= 0; i--) {
      if (confirmScoliaSnapshot(data, input.pending[i].expected)) { confirmed = i; break; }
    }
    if (confirmed >= 0) input.pending.splice(0, confirmed + 1);
    if (input.pending.length) {
      // On an actual discrepancy, recover from canonical state after the
      // current physical turn, rather than leave the kiosk wrong indefinitely.
      if (!input.turn && Date.now() - input.pending[0].at > 30000) {
        input.pending = [];
        input.seen = false;
        state.visitFinalPending = false;
        showToast("Scolia-score avstemt mot server.");
      } else { scheduleScoliaReconcile(); return; }
    }
    state.visitFinalPending = false;
  }
  // The worker may already save the three darts before they are removed.
  // Keep the physical thrower on screen until TAKEOUT_FINISHED.
  if (state.scoliaInput.turn) return;
  const beforeId = currentMatch()?.id;
  state.snapshot = data;
  if (String(beforeId || "") !== String(data?.match?.id || "")) resetScoliaInput();
  render();
  notifyScoliaInput();
}
function handleScoliaInput(input) {
  if (state.scoliaInput.code === state.kioskCode && Number(input?.bridge_sequence) <= state.scoliaInput.sequence) return;
  const earlier = input?.message?.bdEarlier;
  const end = Number(input?.bridge_sequence);
  if (Array.isArray(earlier) && earlier.length <= 8 && Number.isSafeInteger(end)) {
    let last = 0;
    for (const frame of earlier) {
      const n = Number(frame?.bridge_sequence);
      if (!Number.isSafeInteger(n) || n <= last || n >= end || end - n > 5000) return;
      last = n;
    }
    for (const frame of earlier) applyScoliaInput(frame);
  }
  applyScoliaInput(input);
}
function applyScoliaInput(input) {
  if (isManual() || state.mutating || state.visitFinalPending || state.visitQueueConflict || state.visitStorageFailed) return;
  if (!window.bdScoliaLiveInputAllowed?.()) return;
  if (state.scoliaInput.code !== state.kioskCode) resetScoliaInput();
  const projection = state.scoliaInput, message = input?.message;
  const seq = Number(input?.bridge_sequence ?? message?.bridgeSequence);
  const type = String(message?.type || "").toUpperCase();
  if (!["THROW_DETECTED", "TAKEOUT_FINISHED"].includes(type) || !Number.isSafeInteger(seq) || seq <= projection.sequence) return;
  // Never project stale durable replay into a different live match.
  if (input.spooled_at && Date.now() - Date.parse(input.spooled_at) > 15000) return;
  projection.sequence = seq;
  projection.lastAt = Date.now();
  const payload = message.payload || {};
  if (type === "THROW_DETECTED") {
    const match = currentMatch();
    if (match?.status !== "in_progress") return;
    const dart = scoliaDart(payload);
    if (!dart) return;
    if (!projection.turn) {
      projection.turn = { matchId: match.id, playerId: match.current_player_id, darts: [], sequences: [] };
      state.visitEpoch++;
    }
    const turn = projection.turn;
    if (String(turn.matchId) !== String(match.id) || String(turn.playerId) !== String(match.current_player_id) || turn.darts.length >= 3) return;
    // Ignore physical throws after a bust or double-out, matching canonical 501.
    if (turn.darts.length) {
      const previous = optimisticVisitSnapshot(state.snapshot, { input_mode: "per_dart", darts_used: turn.darts.length, darts: turn.darts })?.snapshot.match.recent_visits[0];
      if (previous?.is_bust || previous?.remaining_after === 0) return;
    }
    turn.darts.push(dart);
    turn.sequences.push(seq);
    projection.seen = true;
    render();
    notifyScoliaInput();
    return;
  }
  if (scoliaBool(payload.falseTakeout ?? payload.false_takeout)) return;
  const turn = projection.turn;
  projection.seen = true;
  projection.turn = null;
  state.visitEpoch++;
  if (turn?.darts.length && String(turn.matchId) === String(currentMatch()?.id) && String(turn.playerId) === String(currentMatch()?.current_player_id)) {
    const expected = optimisticVisitSnapshot(state.snapshot, { input_mode: "per_dart", darts_used: turn.darts.length, darts: turn.darts });
    if (expected) {
      projection.pending.push({ expected, at: Date.now() });
      state.snapshot = expected.snapshot;
      state.visitFinalPending = expected.final;
    }
  }
  render();
  notifyScoliaInput();
  scheduleScoliaReconcile();
  if (!projection.pending.length) loadState().catch(() => undefined);
}

function startPolling() {
  clearInterval(state.pollHandle);
  state.pollHandle = setInterval(() => {
    if (state.mutating || hasPendingVisits()) return;
    if (state.kioskCode) loadState().catch(() => undefined);
    else if (!isKioskTestMode() && state.pairingRequestCode) checkPairing().catch(() => undefined);
  }, 1500);
}
async function realtimeConfig() {
  if (state.realtime) return state.realtime;
  try { state.realtime = await api("/realtime/config"); }
  catch { state.realtime = { enabled: false }; }
  return state.realtime;
}
function closeLive() {
  if (state.socket) { const socket = state.socket; state.socket = null; socket.close(); }
  clearTimeout(state.reconnectHandle);
  clearInterval(state.pollHandle);
  state.pollHandle = null;
}
async function startLive() {
  closeLive();
  if (!state.kioskCode) { startPolling(); return; }
  const config = await realtimeConfig();
  if (!config?.enabled || !config.websocket_url || typeof WebSocket !== "function") { startPolling(); return; }
  try {
    const socket = new WebSocket(config.websocket_url);
    state.socket = socket;
    socket.addEventListener("open", () => {
      if (state.socket !== socket) return;
      const channels = [`kiosk:${state.kioskCode}`];
      const clubId = Number(currentKiosk()?.club?.id || 0);
      if (clubId > 0) channels.push(`club:${clubId}`);
      socket.send(JSON.stringify({ type: "subscribe", channels }));
    });
    socket.addEventListener("message", (event) => {
      if (state.socket !== socket) return;
      try {
        const message = JSON.parse(event.data);
        // Inputs are NOT blocked by an earlier canonical write/read.
        if (message?.type === "event" && message?.event === "scolia_input") {
          handleScoliaInput(message.payload);
          return;
        }
        if (state.mutating || hasPendingVisits()) return;
        if (message?.type === "event" && message?.event === "snapshot" && message?.payload) {
          if (message.payload.refresh === true) {
            loadState().catch(() => undefined);
            return;
          }
          if (!isManual()) { loadState().catch(() => undefined); return; }
          acceptScoliaSnapshot(message.payload);
        }
      } catch {}
    });
    socket.addEventListener("close", () => {
      if (state.socket !== socket) return;
      state.socket = null;
      // Never invent a turn from a partial stream after a disconnect. The
      // canonical worker will reconcile any durable physical events.
      state.scoliaInput.seen = false;
      state.scoliaInput.turn = null;
      state.visitEpoch++;
      render();
      notifyScoliaInput();
      startPolling();
      clearTimeout(state.reconnectHandle);
      state.reconnectHandle = setTimeout(() => startLive().catch(() => undefined), 2500);
    });
    socket.addEventListener("error", () => socket.close());
  } catch { startPolling(); }
}

function setupSettings() {
  const box = el.settingsDialog;
  const style = document.createElement("style");
  style.textContent = `
    #settingsDialog {width:min(94vw,540px);max-height:90vh;max-height:90dvh;overflow:auto;overscroll-behavior:contain;background:#fff;color:#103154;padding:20px;box-sizing:border-box;border-radius:22px}
    #settingsDialog .dialog-head {position:sticky;top:-20px;background:white;z-index:2;padding:12px 0;margin:0}
    #settingsDialog .menu-group {border-top:1px solid #dce6ef;padding:13px 0;display:grid;gap:9px}
    #settingsDialog [hidden],#settingsDialog #unpairButton {display:none!important}
    #settingsDialog button {min-height:52px;font-size:17px;border-radius:13px;white-space:normal}
    #settingsDialog .menu-group button {width:100%;margin:0}
    #settingsDialog button:disabled {opacity:.52}
    #settingsDialog .menu-label {font-size:13px;font-weight:800;text-transform:uppercase;letter-spacing:.09em;color:#48647e}
    #settingsDialog summary {padding:14px 0;font-size:17px;font-weight:700;cursor:pointer}
    #settingsDialog .menu-note {color:#4b6178;font-size:15px;line-height:1.4;margin:0;overflow-wrap:anywhere}
    #settingsDialog #boardReset {background:#175792;color:white;border:0;font-weight:750}
    #settingsDialog #menuStatus {font-size:19px;font-weight:750}
    #settingsDialog #menuStatus[data-live="true"] {color:#08764e}
    #settingsDialog .settings-actions {display:grid;grid-template-columns:1fr;gap:10px}
    #settingsDialog #resetTerminalButton {order:10}
    #settingsDialog #terminalRefreshHelp {display:none}
    #settingsDialog #queueList {max-height:140px;overflow:auto;padding-left:25px}
    #settingsDialog #bdBoardStatus {grid-column:1/-1;overflow-wrap:anywhere}
  `;
  document.head.append(style);
  const main = document.createElement("div");
  main.innerHTML = `
    <div class="menu-group" id="menuScoring">
      <span class="menu-label">Scoring</span>
      <div id="menuStatus"></div>
      <button type="button" id="boardReset">Nullstill Scolia</button>
      <button type="button" class="ghost-button" id="modeChange"></button>
      <p class="menu-note" id="modeReason"></p>
    </div>
    <div class="menu-group" id="menuMatch">
      <span class="menu-label">Kamp</span>
      <button type="button" class="ghost-button" id="matchSync">Synkroniser kamp på nytt</button>
      <details id="menuQueue"><summary id="queueSummary"></summary><p class="menu-note" id="queueStatusDetails"></p><ol id="queueList"></ol></details>
    </div>
    <div class="menu-group" id="menuDevice">
      <span class="menu-label">Enhet</span>
      <p class="menu-note">Henter siste versjon og beholder koblingen til skiva.</p>
      <p class="menu-note" id="menuReason"></p>
    </div>
    <details id="menuAdvanced"><summary>Avansert</summary></details>`;
  el.settingsMeta.before(main);
  const get = id => main.querySelector("#" + id);
  get("menuAdvanced").append(el.settingsMeta, box.querySelector(".settings-actions"));
  get("boardReset").onclick = () => window.bdBoardRecovery?.().reset();
  get("modeChange").onclick = () => window.bdScoliaModeControl?.().change();
  get("matchSync").onclick = async () => {
    if (get("matchSync").disabled) return;
    get("matchSync").disabled = true;
    try { await loadState(); if (state.kioskCode && !hasPendingVisits()) showToast("Kampstatus hentet."); }
    catch (error) { showToast(error.message); }
    finally { renderSettings(); }
  };
  el.resetTerminalButton.textContent = "Fjern kobling og nullstill terminal";
  el.unpairButton.hidden = true;
}

function renderSettings() {
  if (!document.getElementById("menuAdvanced")) setupSettings();
  const get = id => document.getElementById(id);
  const kiosk = currentKiosk(), match = currentMatch();
  const mode = kiosk?.scoring_mode === "scolia" ? window.bdScoliaModeControl?.() : null;
  const recovery = mode && match?.status === "in_progress" ? window.bdBoardRecovery?.() : null;
  const pending = hasPendingVisits();
  const reason = pending ? "Vent til alle kast er lagret. Se ventende kast under Kamp." :
    visitInputBlocked() || mode?.busy ? "Vent til pågående registrering er ferdig." : "";
  const resetBlocked = !!state.scoliaInput.pending.length;
  const offline = mode?.fallback && !mode.available;
  el.settingsDialog.querySelector("h3").textContent = kiosk?.name || "Innstillinger";
  get("menuScoring").hidden = !kiosk;
  get("menuStatus").textContent = !mode ? (kiosk?.scoring_mode === "scolia" ? "Henter Scolia-status …" : "Manuell scoring") :
    mode.fallback ? "Manuell scoring" : mode.available ? "Scolia tilkoblet" : "Scolia uten kontakt";
  get("menuStatus").dataset.live = String(!!mode?.available && !mode.fallback);
  get("boardReset").hidden = !recovery;
  get("boardReset").disabled = !!reason || resetBlocked;
  get("modeChange").hidden = !mode;
  get("modeChange").textContent = mode?.fallback ? "Bruk Scolia igjen" : "Bytt til manuell scoring";
  get("modeChange").disabled = !!reason || !!offline;
  const hint = get("modeReason");
  hint.textContent = reason ? "" : [offline ? "Venter på kontakt med Scolia." : "", recovery && resetBlocked ? "Vent til pilene er bekreftet før nullstilling." : ""].filter(Boolean).join(" ");
  hint.hidden = !hint.textContent;
  get("menuMatch").hidden = !match && !pending;
  get("matchSync").hidden = !match;
  get("matchSync").disabled = !!reason || !state.kioskCode;
  get("queueSummary").textContent = "Ventende kast (" + state.visitQueue.length + ")";
  get("queueStatusDetails").textContent = state.visitQueueError || (pending ? "Lagrer kast …" : "Alle kast er lagret.");
  get("queueList").replaceChildren(...state.visitQueue.map(item => {
    const li = document.createElement("li");
    const visit = item.expected?.snapshot?.match?.recent_visits?.[0];
    li.textContent = [visit?.player_name, (item.body.score ?? visit?.score ?? "–") + " poeng"].filter(Boolean).join(" · ");
    return li;
  }));
  get("menuReason").textContent = reason;
  get("menuReason").hidden = !reason;
  if (document.readyState !== "loading" && el.refreshButton.parentElement !== get("menuDevice")) get("menuDevice").append(el.refreshButton);
  el.refreshButton.disabled = !!reason || el.refreshButton.dataset.refreshing === "1";
  el.resetTerminalButton.disabled = !!reason;
  el.settingsMeta.innerHTML = kiosk
    ? `<div><span>Klubb</span><strong>${escapeHtml(kiosk.club?.name || "—")}</strong></div><div><span>Enhet</span><strong>${escapeHtml(kiosk.paired_device_name || "Dette nettbrettet")}</strong></div>`
    : "<div><span>Status</span><strong>Ikke koblet til skive</strong></div>";
  if (recovery) {
    const info = document.createElement("p");
    info.id = "bdBoardStatus";
    info.textContent = recovery.summary;
    el.settingsMeta.append(info);
  }
}
function openSettings() { renderSettings(); document.getElementById("menuAdvanced").open = false; document.getElementById("menuQueue").open = false; el.settingsDialog.scrollTop = 0; el.settingsOverlay.classList.remove("hidden"); el.settingsDialog.classList.remove("hidden"); }
function closeSettings() { el.settingsOverlay.classList.add("hidden"); el.settingsDialog.classList.add("hidden"); }
async function resetTerminal() {
  if (!window.confirm("Fjerne koblingen til skiva og nullstille terminalen? Nettbrettet må kobles til på nytt.")) return;
  if (hasPendingVisits()) { showToast("Bekreft ventende kast før terminalen nullstilles."); return; }
  if (isKioskTestMode()) {
    if (state.kioskCode) {
      try { await api(`/kiosks/${encodeURIComponent(state.kioskCode)}/unpair`, { method: "POST" }); } catch {}
    }
    closeLive();
    clearTestBoardSelection();
    closeSettings();
    showToast("Testterminalen er nullstilt. Velg skiva på nytt.");
    window.setTimeout(() => window.location.reload(), 250);
    return;
  }
  if (state.kioskCode) {
    try { await api(`/kiosks/${encodeURIComponent(state.kioskCode)}/unpair`, { method: "POST" }); } catch {}
  }
  closeLive();
  clearLocalPairing({ newToken: true });
  closeSettings();
  await ensurePairingRequest();
  render();
  startPolling();
  showToast("Terminalen er nullstilt. Ny koblingskode er laget.");
}

function renderNumberGrid() { el.numberGrid.innerHTML = Array.from({ length: 20 }, (_, i) => 20 - i).map((value) => `<button type="button" data-number="${value}">${value}</button>`).join(""); }
function bindEvents() {
  window.addEventListener("online", () => { if (state.visitQueueError) scheduleVisitRetry(true); });
  window.addEventListener("beforeunload", event => { if (state.visitStorageFailed) { event.preventDefault(); event.returnValue = ""; } });
  el.newPairingButton.addEventListener("click", () => ensurePairingRequest({ forceNew: true }).then(() => startPolling()).catch((error) => showToast(error.message)));
  document.querySelectorAll("[data-starting-player]").forEach(button => button.addEventListener("click", () => { const match = currentMatch(); if (!match || state.mutating || state.starterSpinning) return; state.selectedStarter = String((button.dataset.startingPlayer === "a" ? match.player_a : match.player_b).id); renderAssigned(); }));
  document.querySelectorAll("[data-starter-method]").forEach(button => button.addEventListener("click", () => chooseStarterMethod(button.dataset.starterMethod)));
  el.startMatchButton.addEventListener("click", () => startMatch().catch((error) => showToast(error.message)));
  el.undoButton.addEventListener("click", () => undo().catch((error) => showToast(error.message)));
  el.sumModeButton.addEventListener("click", () => { state.inputMode = "sum"; localStorage.setItem("bd:kioskInputMode", state.inputMode); renderInput(); });
  el.dartModeButton.addEventListener("click", () => { state.inputMode = "per_dart"; localStorage.setItem("bd:kioskInputMode", state.inputMode); renderInput(); });
  document.querySelectorAll("[data-key]").forEach((button) => button.addEventListener("click", () => { const key = button.dataset.key; if (key === "del") state.sumValue = state.sumValue.slice(0, -1); else if (key === "ok") { submitSum(); return; } else if (state.sumValue.length < 3) state.sumValue += key; renderInput(); }));
  document.querySelectorAll("[data-multiplier]").forEach((button) => button.addEventListener("click", () => { state.multiplier = button.dataset.multiplier; renderInput(); }));
  el.numberGrid.addEventListener("click", (event) => { const button = event.target.closest("[data-number]"); if (!button || state.darts.length >= 3) return; state.darts.push({ multiplier: state.multiplier, value: Number(button.dataset.number) }); state.multiplier = "S"; renderInput(); });
  document.querySelectorAll("[data-special]").forEach((button) => button.addEventListener("click", () => { if (state.darts.length >= 3) return; const special = button.dataset.special; state.darts.push(special === "miss" ? { multiplier: "S", value: 0 } : { multiplier: special === "dbull" ? "D" : "S", value: "BULL" }); renderInput(); }));
  el.dartBackButton.addEventListener("click", () => { state.darts.pop(); renderInput(); });
  el.dartSubmitButton.addEventListener("click", submitDarts);
  el.settingsButton.addEventListener("click", openSettings); el.settingsCloseButton.addEventListener("click", closeSettings); el.settingsOverlay.addEventListener("click", closeSettings);
  el.refreshButton.addEventListener("click", () => (state.kioskCode ? loadState() : checkPairing()).then(() => { closeSettings(); showToast("Oppdatert."); }).catch((error) => showToast(error.message)));
  el.unpairButton.addEventListener("click", () => resetTerminal().catch((error) => showToast(error.message)));
  el.resetTerminalButton.addEventListener("click", () => resetTerminal().catch((error) => showToast(error.message)));
}

async function boot() {
  localStorage.removeItem("bd:kioskClub");
  renderNumberGrid();
  bindEvents();
  applyBranding();
  ensureToken();

  if (!state.kioskCode) {
    render();
    if (isKioskTestMode()) {
      persistRequest("");
      startPolling();
      return;
    }
    try {
      await ensurePairingRequest();
      await checkPairing();
    } catch (error) {
      showToast(error.message);
    }
    startPolling();
    return;
  }

  if (restoreVisitQueue()) { render(); startPolling(); scheduleVisitRetry(true); return; }
  if (state.visitStorageFailed) { render(); renderVisitQueueStatus(); return; }
  try { await loadState(); await startLive(); }
  catch (error) {
    render();
    showToast(error.message);
    if (isKioskTestMode()) startPolling();
  }
}

boot();
