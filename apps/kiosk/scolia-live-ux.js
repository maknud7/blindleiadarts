(() => {
  const originalCard = document.getElementById("scoliaScoring");
  const manualCard = document.getElementById("manualScoring");
  const activity = document.querySelector("#matchState .activity-card");
  if (!originalCard || !activity || !originalCard.parentNode) return;

  const API_ROOT = "../api/v1";
  const OFFLINE_FALLBACK_GRACE_MS = 30000;
  const SCOLIA_STATUS_POLL_MS = 3000;
  const SCOLIA_STATUS_MAX_BACKOFF_MS = 20000;

  const surface = document.createElement("section");
  surface.id = "scoliaLiveSurface";
  surface.className = "scoring-card scolia-live-surface hidden";
  surface.setAttribute("aria-live", "polite");
  originalCard.parentNode.insertBefore(surface, activity);

  const fallbackNotice = document.createElement("div");
  fallbackNotice.id = "scoliaFallbackNotice";
  fallbackNotice.className = "hidden";
  fallbackNotice.setAttribute("aria-live", "assertive");
  if (manualCard) manualCard.insertAdjacentElement("afterbegin", fallbackNotice);

  let current = null;
  let polling = false;
  let mutating = false;
  let consecutiveErrors = 0;
  let lastFingerprint = "";
  let offlineSince = 0;
  let autoFallbackBusy = false;
  let autoFallbackAttempted = false;
  let fallbackError = "";
  let statusError = "";

  function kioskCode() {
    return localStorage.getItem("bd:kioskCode") || "";
  }

  function pairingToken() {
    return localStorage.getItem("bd:kioskPairingToken") || "";
  }

  function testLeasePending() {
    return document.body?.dataset?.appEnv === "test"
      && localStorage.getItem("bd:kioskTestMode") === "1"
      && localStorage.getItem("bd:kioskScoliaLeasePending") === "1";
  }

  function testLeaseError() {
    return localStorage.getItem("bd:kioskScoliaLeaseError") || "";
  }

  // The old kiosk ran a Scolia GET every 750ms even on manual boards.
  // Only poll when a real Scolia mode/TEST lease requires this read.
  function shouldPollScolia() {
    if (testLeasePending() || localStorage.getItem("bd:kioskScoliaLeaseActive") === "1") return true;
    try {
      return typeof currentKiosk === "function"
        && String(currentKiosk()?.scoring_mode || "").toLowerCase() === "scolia";
    } catch {
      return false;
    }
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function dartLabel(dart) {
    if (!dart) return "—";
    const multiplier = String(dart.multiplier || dart.m || "S").toUpperCase();
    const raw = dart.value ?? dart.v ?? 0;
    if (String(raw).toUpperCase() === "BULL") return multiplier === "D" ? "BULL" : "25";
    const value = Number(raw || 0);
    if (!Number.isFinite(value) || value <= 0) return "MISS";
    return `${multiplier === "S" ? "" : multiplier}${value}`;
  }

  function dartScore(dart) {
    if (!dart) return 0;
    const multiplier = String(dart.multiplier || dart.m || "S").toUpperCase();
    const raw = dart.value ?? dart.v ?? 0;
    if (String(raw).toUpperCase() === "BULL") return multiplier === "D" ? 50 : 25;
    const value = Number(raw || 0);
    if (!Number.isFinite(value) || value <= 0) return 0;
    if (multiplier === "T") return value * 3;
    if (multiplier === "D") return value * 2;
    return value;
  }

  function isBoardOffline(board) {
    return String(board?.board_status || "").trim().toLowerCase() === "offline";
  }

  function isBoardAvailable(board) {
    return board?.connection_state === "connected" && !isBoardOffline(board);
  }

  function fallbackActive(board) {
    return Number(board?.fallback_active || 0) === 1 || Number(board?.needs_reconciliation || 0) === 1;
  }

  function shouldAutoFallback(board) {
    if (testLeasePending() || (typeof scoliaHasFreshInput === "function" && scoliaHasFreshInput())) return false;
    if (!board || board.mode !== "live") return false;
    if (board.effective_scoring_mode !== "scolia") return false;
    if (fallbackActive(board)) return false;
    if (Number(board.auto_fallback_to_manual ?? 1) !== 1) return false;
    return isBoardOffline(board)
      || board.connection_state === "disconnected"
      || board.connection_state === "error";
  }

  function isLiveAutomatic(board) {
    return board?.mode === "live"
      && board?.effective_scoring_mode === "scolia"
      && !fallbackActive(board)
      && (isBoardAvailable(board) || (typeof scoliaHasFreshInput === "function" && scoliaHasFreshInput()));
  }

  function activePlayerName() {
    return document.querySelector(".player-card.active h2")?.textContent?.trim() || "";
  }

  async function request(action, { method = "GET", body } = {}) {
    const code = kioskCode();
    const token = pairingToken();
    if (!code || !token) throw new Error("Skiveterminalen mangler pairinginformasjon.");
    const headers = { "X-Kiosk-Pairing-Token": token };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), method === "GET" ? 8000 : 15000);
    try {
      const response = await fetch(`${API_ROOT}/kiosks/${encodeURIComponent(code)}/scolia/${encodeURIComponent(action)}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
        signal: controller.signal,
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) {
        const error = new Error(payload?.error?.message || `Scolia-feil (${response.status})`); error.code = payload?.error?.code; error.status = response.status; throw error;
      }
      return payload.data;
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function runtimeAction(action, body) {
    return request(action, { method: "POST", body });
  }

  function clearManualFallbackUi() {
    if (manualCard) manualCard.style.removeProperty("display");
    originalCard.style.removeProperty("display");
    fallbackNotice.classList.add("hidden");
    fallbackNotice.innerHTML = "";
  }

  function hideLiveSurface() {
    document.body.classList.remove("scolia-live-active");
    surface.classList.add("hidden");
    lastFingerprint = "";
  }

  function renderTestLeaseTransition() {
    clearManualFallbackUi();
    offlineSince = 0;
    autoFallbackAttempted = false;
    document.body.classList.add("scolia-live-active");
    surface.classList.remove("hidden");

    const error = testLeaseError();
    const fingerprint = JSON.stringify({ testLease: true, error });
    if (fingerprint === lastFingerprint) return;
    lastFingerprint = fingerprint;

    surface.innerHTML = `
      <div class="scolia-live-header">
        <div class="scolia-live-state"><span class="scolia-live-dot" style="background:#c98016;box-shadow:0 0 0 4px rgba(201,128,22,.14)"></span><strong>Scolia</strong><span>Kobler til</span></div>
        <span class="scolia-live-auto">TEST</span>
      </div>
      <div class="scolia-live-content" style="display:grid;place-items:center;text-align:center">
        <div style="display:grid;gap:10px;max-width:560px">
          <strong style="font-size:clamp(28px,5vw,44px)">Kobler TEST til Scolia …</strong>
          <span class="muted" style="font-size:clamp(15px,2.5vw,19px)">Den fysiske skiva kobles midlertidig til den isolerte testterminalen. Vi prøver automatisk videre før eventuell fallback.</span>
          ${error ? `<span style="font-weight:800">${escapeHtml(error)} · prøver igjen …</span>` : ""}
        </div>
      </div>
      <div class="scolia-live-footer"><span class="scolia-live-hint">Manuell fallback aktiveres ikke mens TEST-koblingen etableres.</span></div>`;
  }

  function renderOfflineTransition(board) {
    clearManualFallbackUi();
    document.body.classList.add("scolia-live-active");
    surface.classList.remove("hidden");

    const elapsed = offlineSince ? Math.max(0, Date.now() - offlineSince) : 0;
    const remaining = Math.max(0, Math.ceil((OFFLINE_FALLBACK_GRACE_MS - elapsed) / 1000));
    const state = isBoardOffline(board) ? "Skiva er offline" : "Scolia-forbindelsen er brutt";
    const detail = autoFallbackBusy
      ? "Aktiverer manuell scoring …"
      : autoFallbackAttempted
        ? "Kontrollerer om manuell scoring ble aktivert. Du kan prøve på nytt etter kontroll av serverstatus."
        : `Prøver å få kontakt med Scolia. Bytter automatisk til manuell scoring${remaining > 0 ? ` om ${remaining} sek` : ""}.`;

    const fingerprint = JSON.stringify({ transition: true, state, detail, fallbackError });
    if (fingerprint === lastFingerprint) return;
    lastFingerprint = fingerprint;

    surface.innerHTML = `
      <div class="scolia-live-header">
        <div class="scolia-live-state"><span class="scolia-live-dot" style="background:#c98016;box-shadow:0 0 0 4px rgba(201,128,22,.14)"></span><strong>Scolia</strong><span>Offline</span></div>
        <span class="scolia-live-auto">Fallback</span>
      </div>
      <div class="scolia-live-content" style="display:grid;place-items:center;text-align:center">
        <div style="display:grid;gap:10px;max-width:520px">
          <strong style="font-size:clamp(28px,5vw,44px)">${escapeHtml(state)}</strong>
          <span class="muted" style="font-size:clamp(15px,2.5vw,19px)">${escapeHtml(detail)}</span>
          ${fallbackError ? `<span style="font-weight:800">${escapeHtml(fallbackError)}</span>` : ""}
          ${autoFallbackAttempted && !autoFallbackBusy
            ? `<button type="button" class="ghost-button" data-scolia-retry-fallback ${mutating ? "disabled" : ""}>Kontroller og prøv manuell scoring</button>`
            : ""}
        </div>
      </div>
      <div class="scolia-live-footer"><span class="scolia-live-hint">Ikke registrer kast manuelt før fallback er aktiv.</span></div>`;
    surface.querySelector("[data-scolia-retry-fallback]")?.addEventListener("click", () => {
      void retryFallbackAfterStatusRead();
    });
  }

  function renderManualFallback(board) {
    hideLiveSurface();
    if (manualCard) manualCard.style.setProperty("display", "block", "important");
    originalCard.style.setProperty("display", "none", "important");
    fallbackNotice.classList.remove("hidden");

    const available = isBoardAvailable(board);
    const title = available ? "Manuell scoring aktiv" : "Scolia offline · manuell fallback";
    const text = available
      ? "Fortsett manuelt til scoren er kontrollert. Scolia overtar ikke igjen før du bekrefter avstemmingen."
      : "Kampen kan fortsette manuelt. Vi sjekker automatisk om Scolia kommer tilbake.";
    const buttonText = available ? "Score er avstemt · bruk Scolia igjen" : "Venter på Scolia";
    const fingerprint = JSON.stringify({ fallback: true, title, text, available, fallbackError, statusError, mutating });
    if (fingerprint === lastFingerprint) return;
    lastFingerprint = fingerprint;

    fallbackNotice.style.cssText = "margin:0 0 12px;padding:11px 12px;border:1px solid var(--line);border-radius:14px;background:var(--panel-2);display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:center";
    fallbackNotice.innerHTML = `
      <div style="display:grid;gap:3px;min-width:0">
        <span class="eyebrow" style="margin:0">Scolia fallback</span>
        <strong style="font-size:16px">${escapeHtml(title)}</strong>
        <span class="muted" style="font-size:12px">${escapeHtml(text)}</span>
        ${fallbackError ? `<span style="font-size:12px;font-weight:800">${escapeHtml(fallbackError)}</span>` : ""}
        ${statusError ? `<span style="font-size:12px;font-weight:800">${escapeHtml(statusError)}</span>` : ""}
      </div>
      <button type="button" class="confirm-button" data-scolia-resume ${available && !mutating ? "" : "disabled"}>${escapeHtml(buttonText)}</button>`;

    const resume = fallbackNotice.querySelector("[data-scolia-resume]");
    if (resume) resume.addEventListener("click", () => resumeScolia().catch((error) => {
      fallbackError = error.message;
      lastFingerprint = "";
      render(current);
    }));
  }

  async function maybeAutoFallback(board) {
    if (!shouldAutoFallback(board)) {
      offlineSince = 0;
      autoFallbackAttempted = false;
      return board;
    }

    const now = Date.now();
    if (!offlineSince) {
      offlineSince = now;
      return board;
    }
    if ((now - offlineSince) < OFFLINE_FALLBACK_GRACE_MS || autoFallbackAttempted || autoFallbackBusy) return board;

    // Fallback is a canonical mutation. An HTTP error may mean the write DID
    // commit; one automatic attempt per offline episode, never blind retry.
    autoFallbackAttempted = true;
    autoFallbackBusy = true;
    lastFingerprint = "";
    try {
      const data = await runtimeAction("fallback");
      const nextBoard = data?.board || board;
      if (fallbackActive(nextBoard)) {
        offlineSince = 0;
        fallbackError = "";
      } else {
        fallbackError = "Venter på bekreftelse fra serveren.";
      }
      return nextBoard;
    } catch (error) {
      fallbackError = `Automatisk fallback feilet: ${error.message}`;
      // Do not re-dispatch when the outcome of the POST is unknown.
      return board;
    } finally {
      autoFallbackBusy = false;
      lastFingerprint = "";
    }
  }

  async function retryFallbackAfterStatusRead() {
    if (mutating || autoFallbackBusy || !shouldPollScolia()) return;
    mutating = true;
    try {
      // Explicit operator action is preceded by a canonical GET: if the
      // original fallback committed, only apply that state, no second POST.
      const fresh = await request("status");
      current = fresh;
      if (fallbackActive(fresh.board) || !shouldAutoFallback(fresh.board)) {
        fallbackError = "";
        render(fresh);
        return;
      }
      const result = await runtimeAction("fallback");
      if (result?.board) current = { ...fresh, board: result.board };
      fallbackError = "";
      render(current);
    } catch (error) {
      fallbackError = `Kunne ikke bekrefte manuell scoring: ${error.message}`;
      if (current) render(current);
    } finally {
      mutating = false;
      lastFingerprint = "";
      if (current) render(current);
    }
  }

  function queueWarning(board) {
    const dead = Number(board?.queue?.dead_letter || 0);
    const failed = Number(board?.queue?.failed || 0);
    if (dead > 0) return `${dead} Scolia-event må følges opp av admin.`;
    if (failed > 0) return `${failed} Scolia-event venter på automatisk retry.`;
    return "";
  }

  /** Read-only checkout suggestions for the active Scolia turn (standard double-out). */

  const numbers = Array.from({ length: 20 }, (_, i) => 20 - i);
  const doubles = [20, 16, 18, 12, 10, 8, 14, 6, 4, 2, 1, 19, 17, 15, 13, 11, 9, 7, 5, 3];
  const finishes           = [
    ...doubles.map(n => ({ label: `D${n}`, points: n * 2 })),
    { label: "BULL", points: 50 },
  ];
  // Prefer a single to the same-scoring treble or double for setup darts.
  // Doubles and bull are legal setup darts, but not the preferred route.
  const setups           = [
    ...numbers.map(n => ({ label: String(n), points: n })),
    { label: "25", points: 25 },
    ...numbers.map(n => ({ label: `T${n}`, points: n * 3 })),
    ...numbers.map(n => ({ label: `D${n}`, points: n * 2 })),
    { label: "BULL", points: 50 },
  ];
  const bestSetup = new Map                ();
  for (const target of setups) if (!bestSetup.has(target.points)) bestSetup.set(target.points, target);
  function setupDifficulty(target        )         {
    return target.label.startsWith("D") || target.label === "BULL" ? 2 : target.label.startsWith("T") ? 1 : 0;
  }


  function compare(a           , b           ) {
    for (let i = 0; i < a.rank.length; i++) {
      const diff = a.rank[i]  - b.rank[i] ;
      if (diff) return diff;
    }
    return 0;
  }
  function suggestionFor(score        , maxDarts        )                  {
    // Shortest valid route first. Within the same dart count, favor a normal
    // double, fewer difficult setup targets and familiar finishing doubles.
    const candidates              = [];
    const add = (prefix          , finish        , finishIndex        ) => {
      candidates.push({ targets: [...prefix, finish], rank: [
        prefix.length, finish.label === "BULL" ? 1 : 0,
        prefix.reduce((sum, target) => sum + setupDifficulty(target), 0),
        finishIndex, -(prefix[0]?.points ?? 0),
      ] });
    };
    finishes.forEach((finish, index) => {
      const setupScore = score - finish.points;
      if (setupScore === 0) add([], finish, index);
      if (maxDarts >= 2) {
        const first = bestSetup.get(setupScore);
        if (first) add([first], finish, index);
      }
      if (maxDarts >= 3) {
        for (const first of bestSetup.values()) {
          const second = bestSetup.get(setupScore - first.points);
          if (second) add([first, second], finish, index);
        }
      }
    });
    candidates.sort(compare);
    return candidates[0]?.targets.map(target => target.label) ?? null;
  }
  // Lazy cache: a manual-only kiosk does no checkout search at startup.
  const routes = new Map                         ();

  function scoliaCheckoutSuggestion(startRemaining        , thrownScores                    = [])                                                {
    if (!Number.isInteger(startRemaining) || startRemaining < 2 || thrownScores.length >= 3) return null;
    if (thrownScores.some(score => !Number.isInteger(score) || score < 0 || score > 60)) return null;
    const remaining = startRemaining - thrownScores.reduce((sum, score) => sum + score, 0);
    if (remaining < 2 || remaining > 170) return null;
    const dartsLeft = 3 - thrownScores.length;
    const key = `${remaining}:${dartsLeft}`;
    if (!routes.has(key)) routes.set(key, suggestionFor(remaining, dartsLeft));
    const route = routes.get(key);
    return route ? { remaining, route } : null;
  }



  function previewDarts(board, match, live) {
    if (!match || !board || fallbackActive(board) || !isLiveAutomatic(board)) return [];
    if (live !== null) {
      const turn = state.scoliaInput.turn;
      return turn && String(turn.matchId) === String(match.id) && String(turn.playerId) === String(match.current_player_id) ? live : [];
    }
    const b = board.buffer;
    if (!Array.isArray(b?.darts) || b.match_id == null || b.player_id == null ||
        String(b.match_id) !== String(match.id) || String(b.player_id) !== String(match.current_player_id)) return [];
    return b.darts.slice(0, 3).map(d => ({
      multiplier: String(d.multiplier || d.m || "S").toUpperCase(),
      value: String(d.value ?? d.v).toUpperCase() === "BULL" ? "BULL" : Number(d.value ?? d.v ?? 0)
    }));
  }
  window.bdScoliaPreviewDarts = () => previewDarts(current?.board, currentMatch(), scoliaLiveDarts());

  function render(data) {
    current = data;
    const board = data?.board || null;
    const statusNode=document.getElementById("bdBoardStatus");
    if(statusNode) statusNode.textContent=boardSummary(board);
    if(board?.board_phase!=="Takeout") takeoutSince=0;
    else if(!takeoutSince) takeoutSince=Date.now();

    if (testLeasePending()) {
      renderTestLeaseTransition();
      return;
    }

    if (fallbackActive(board)) {
      renderManualFallback(board);
      return;
    }

    if (shouldAutoFallback(board)) {
      renderOfflineTransition(board);
      return;
    }

    clearManualFallbackUi();
    if (!isLiveAutomatic(board)) {
      hideLiveSurface();
      return;
    }

    document.body.classList.add("scolia-live-active");
    surface.classList.remove("hidden");

    const live = typeof scoliaLiveDarts === "function" ? scoliaLiveDarts() : null;
    const bufferDarts = previewDarts(board, currentMatch(), live);
    const lastVisit = data?.last_visit || null;
    const showingBuffer = bufferDarts.length > 0;
    const darts = bufferDarts;
    const total = showingBuffer ? darts.reduce((sum, dart) => sum + dartScore(dart), 0) : null;
    const preview = showingBuffer ? scoliaPreviewVisit(darts) : null;
    const bust = Boolean(preview?.is_bust);
    const match = currentMatch();
    if (match) for (const [player, node] of [[match.player_a, el.playerARemaining], [match.player_b, el.playerBRemaining]]) {
      const remaining = preview && String(preview.player_id) === String(player.id) ? preview.remaining_after : player.remaining;
      if (node.textContent !== String(remaining)) node.textContent = String(remaining);
    }
    const active = [match?.player_a, match?.player_b].find(p => p && String(p.id) === String(match.current_player_id));
    const checkout = !bust && active ? scoliaCheckoutSuggestion(Number(active.remaining), darts.map(dartScore)) : null;
    const gameShot = preview?.remaining_after === 0 && !bust;
    const title = gameShot ? "GAME SHOT" : checkout ? "Utgang · " + checkout.route.join(" → ") : bust ? "BUST" : showingBuffer ? "Kaster nå" : "Klar for kast";
    surface.classList.toggle("is-bust", bust);
    for (const card of document.querySelectorAll(".player-card")) card.classList.toggle("scolia-bust", bust && card.classList.contains("active"));
    const playerName = activePlayerName();
    const statusParts = [board?.board_status, board?.board_phase].filter(Boolean);
    const phaseText = statusParts.length ? statusParts.join(" · ") : "Klar";
    const warning = statusError || queueWarning(board) || (takeoutSince && Date.now()-takeoutSince>30000 ? "Tom skive? Velg ⚙ → Nullstill Scolia." : "");
    const canUndo = !showingBuffer && Boolean(lastVisit) && !state.scoliaInput.pending.length;
    const undoText = showingBuffer ? "↶ Angre siste pil" : "↶ Angre siste Scolia-kast";

    const metaText = bust ? "Ta ut pilene · trykk på en pil for å korrigere" : showingBuffer
      ? `${darts.length}/3 piler registrert${playerName ? ` · ${playerName}` : ""}`
      : "Kast når du er klar";

    const fingerprint = JSON.stringify({
      phaseText,
      winner: gameShot ? active?.display_name : null,
      darts: darts.map(dartLabel),
      total,
      title,
      metaText,
      canUndo,
      warning,
      mutating,
    });
    if (fingerprint === lastFingerprint) return;
    lastFingerprint = fingerprint;

    const slots = [0, 1, 2].map((index) => {
      const dart = darts[index] || null;
      return dart ? `<button type="button" class="scolia-dart-slot has-dart" data-scolia-correct-index="${index}" ${mutating ? "disabled" : ""} aria-label="Korriger pil ${index + 1}"><span>Pil ${index + 1} · ✎</span><strong>${escapeHtml(dartLabel(dart))}</strong></button>` : `<div class="scolia-dart-slot"><span>Pil ${index + 1}</span><strong>—</strong></div>`;
    }).join("");

    surface.innerHTML = `
      <div class="scolia-live-header">
        <div class="scolia-live-state"><span class="scolia-live-dot"></span><strong>Scolia live</strong><span>${escapeHtml(phaseText)}</span></div>
        <span class="scolia-live-auto">Automatisk scoring</span>
      </div>
      ${gameShot ? `<div class="bd-shot"><div class="bd-shot-banner"><span>${escapeHtml(active?.display_name || playerName)}</span><strong>GAME SHOT</strong><b>${total} ut · Ta ut pilene</b></div><div class="bd-shot-darts">${slots}</div></div>` : checkout ? `<div class="bd-shot">
        <div class="bd-route">
          <div>Utgang ${checkout.remaining} · ${3-darts.length} ${darts.length===2?'pil':'piler'} igjen</div>
          <strong data-count="${checkout.route.length}">${checkout.route.map(label=>`<span>${escapeHtml(label)}</span>`).join('<i aria-hidden="true">→</i>')}</strong>
          <div>Sum ${total ?? 0}</div>
        </div>
        <div class="bd-shot-darts">${slots}</div>
      </div>` : `<div class="scolia-live-content">
        <div class="scolia-live-title"><span>${escapeHtml(title)}</span><small>${escapeHtml(metaText)}</small></div>
        <div class="scolia-darts-grid">${slots}</div>
        <div class="scolia-total${bust ? " is-bust" : ""}">
          <span>${bust ? "Bust" : "Sum"}</span>
          <strong>${total === null ? "—" : escapeHtml(total)}</strong>
        </div>
      </div>`}
      <div class="scolia-live-footer">
        <span class="scolia-live-hint">${warning ? `⚠ ${escapeHtml(warning)}` : (bust ? "BUST · Ta ut pilene" : showingBuffer ? "Trykk på registrert pil for å korrigere" : "Klar for neste kast")}</span>
        ${canUndo ? `<button type="button" class="ghost-button scolia-undo-button" data-scolia-live-undo ${mutating ? "disabled" : ""}>${undoText}</button>` : ""}
      </div>`;

    surface.querySelectorAll("[data-scolia-correct-index]").forEach(button => button.addEventListener("click", () => openDartEditor(Number(button.dataset.scoliaCorrectIndex), darts)));
    const undo = surface.querySelector("[data-scolia-live-undo]");
    if (undo) undo.addEventListener("click", () => undoLast().catch((error) => showError(error.message)));
  }

  function openDartEditor(index, darts) {
    if (mutating || state.mutating || !darts[index]) return;
    const turn = state.scoliaInput.turn;
    const match = currentMatch();
    if (!match) return;
    const expected = { expected_match_id: String(match.id), expected_player_id: String(match.current_player_id) };
    if (turn?.sequences?.[index] != null) expected.expected_bridge_sequence = turn.sequences[index];
    // A stale status-only buffer is not enough to identify a physical dart.
    if (expected.expected_bridge_sequence == null) { showToast("Vent på live-kastet, eller korriger kastsummen etter at pilene er tatt ut."); return; }
    const dialog = document.createElement("dialog");
    dialog.className = "scolia-dart-editor";
    const choices = ["None", "25", "Bull", ...["S", "D", "T"].flatMap(m => Array.from({length:20}, (_,i) => m+(i+1)))];
    const dart = darts[index];
    const selected = String(dart.value).toUpperCase() === "BULL" ? (dart.multiplier === "D" ? "Bull" : "25") : Number(dart.value) === 0 ? "None" : dart.multiplier + dart.value;
    dialog.innerHTML = `<h2>Korriger pil ${index+1}</h2><p>Ikke ta ut pilene før korrigeringen er lagret.</p><label>Riktig felt <select>${choices.map(value => `<option value="${value}" ${value===selected ? "selected" : ""}>${value==="None" ? "Bom (0)" : value==="Bull" ? "Bull (50)" : value}</option>`).join("")}</select></label><p class="scolia-edit-status" aria-live="polite"></p><div class="scolia-edit-actions"><button type="button" class="ghost-button">Avbryt</button><button type="button" class="confirm-button">Lagre</button></div>`;
    document.body.append(dialog);
    const [cancel, save] = dialog.querySelectorAll("button");
    const select = dialog.querySelector("select"), status = dialog.querySelector(".scolia-edit-status");
    dialog.addEventListener("close", () => dialog.remove());
    dialog.addEventListener("cancel", event => { if (save.disabled) event.preventDefault(); });
    cancel.onclick = () => dialog.close();
    save.onclick = async () => {
      if (state.scoliaInput.turn !== turn || String(currentMatch()?.id) !== expected.expected_match_id) { status.textContent = "Kastserien er avsluttet. Korriger siste kast i historikken."; return; }
      save.disabled = cancel.disabled = select.disabled = true;
      status.textContent = "Lagrer korrigering …";
      mutating = true;
      try {
        let result;
        for (let attempt = 0; attempt < 6; attempt++) {
          if (state.scoliaInput.turn !== turn) throw Error("Kastserien er avsluttet. Kontroller siste kast.");
          try { result = await runtimeAction("correct-throw", { throw_index:index, sector:select.value, ...expected }); break; }
          catch (error) { if (attempt === 5 || !["scolia_no_buffered_throw","scolia_buffer_not_ready"].includes(error.code)) throw error; status.textContent = "Venter på registrering av pilen …"; await new Promise(resolve => setTimeout(resolve, 1000)); }
        }
        if (state.scoliaInput.turn !== turn) throw Error("Pilen ble korrigert, men kastserien er avsluttet. Kontroller siste kast.");
        turn.darts[index] = result.dart;
        lastFingerprint = "";
        dialog.close();
        window.dispatchEvent(new CustomEvent("bd:scolia-input"));
        // Call the main kiosk renderer (the surface renderer is local).
        window.bdRenderScoliaPreview?.();
        showToast("Pilen er korrigert.");
      } catch(error) { status.textContent = error.message; }
      finally { mutating = false; save.disabled = cancel.disabled = select.disabled = false; lastFingerprint = ""; if(current) render(current); }
    };
    dialog.showModal();
  }

  let modeChangeEpoch = 0;
  async function reconcileManualBoundary(data) {
    if (!fallbackActive(data?.board)) return;
    // Never carry an unconfirmed live buffer into manual scoring.
    const projection = state.scoliaInput;
    if (!projection.turn && !projection.pending.length) return;
    const snapshot = await api(`/kiosks/${encodeURIComponent(state.kioskCode)}/state`);
    state.visitEpoch++;
    state.snapshot = snapshot;
    state.visitFinalPending = false;
    resetScoliaInput();
    resetInput();
  }

  async function forceManual() {
    if (mutating || state.mutating || hasPendingVisits() || testLeasePending()) return;
    if (!window.confirm("Bytte til manuell scoring? Bekreftede kast beholdes. En uferdig kastserie må kontrolleres og registreres manuelt. Ta ut pilene.")) return;
    mutating = true; state.mutating = true; modeChangeEpoch++;
    try {
      const data = await runtimeAction("fallback");
      if (!fallbackActive(data?.board)) throw Error("Manuell scoring er ikke bekreftet.");
      const next = { ...current, board: data.board };
      await reconcileManualBoundary(next);
      current = next;
      render(current);
      window.bdRenderScoliaPreview?.();
      closeSettings();
      showToast("Manuell scoring er aktiv.");
    } catch(error) { showToast(error.message); }
    finally { mutating = false; state.mutating = false; lastFingerprint = ""; if (current) render(current); renderSettings(); }
  }

  function showError(message) {
    mutating = false;
    const existing = surface.querySelector(".scolia-live-error");
    if (existing) existing.remove();
    const error = document.createElement("div");
    error.className = "scolia-live-error";
    error.textContent = message;
    surface.appendChild(error);
    setTimeout(() => error.remove(), 3500);
    lastFingerprint = "";
  }

  const pendingCount = b => ["queued","failed","dead_letter","processing"].reduce((n,k)=>n+Number(b?.queue?.[k]||0),0);
  let takeoutSince = 0;
  function boardSummary(b) {
    if (!b) return "Henter skivestatus …";
    const age = b.bridge_heartbeat_age_seconds;
    return [isBoardAvailable(b) && b.bridge_heartbeat_fresh!==false ? "Online":"Offline", b.board_phase || "–",
      "Kø " + pendingCount(b), "Buffer " + (b.buffer?.darts?.length || 0),
      age == null ? "" : "Livstegn " + Math.round(age) + " s"].filter(Boolean).join(" · ");
  }
  async function recoverScolia() {
    if (mutating || autoFallbackBusy || visitInputBlocked() || testLeasePending() || hasPendingVisits() || state.scoliaInput.pending.length)
      return showToast("Vent til kastene er bekreftet.");
    const match = currentMatch(), code = kioskCode();
    if (!match || !code || code!==state.kioskCode) return showToast("Ingen aktiv kamp.");
    const context=()=>JSON.stringify([kioskCode(),currentMatch()?.id,currentMatch()?.current_leg?.leg_number,currentMatch()?.current_player_id,currentMatch()?.player_a.remaining,currentMatch()?.player_b.remaining,state.scoliaInput.sequence]);
    const initial=context();
    mutating=true; state.mutating=true; modeChangeEpoch++;
    renderSettings();
    try {
      const data=await request("status"), b=data.board;
      if (!b || b.mode!=="live" || !isBoardAvailable(b) || b.bridge_heartbeat_fresh===false || String(data.match_id)!==String(match.id))
        throw Error("Ingen fersk forbindelse til aktiv kamp. Kontroller skiva.");
      const action=body=>runtimeAction("resume",{recover:true,match_id:match.id,...body});
      const ticket=b.recovery_supported ? await action({}) : null;
      if (!ticket && pendingCount(b)) throw Error("Serveren støtter ikke kørydding ennå. Vent på behandling.");
      if (ticket && !ticket.version) throw Error("Kunne ikke kontrollere køen.");
      const count=ticket?.count ?? 0;
      if (!window.confirm("Nullstill Scolia på denne skiva?\n\nKontroller at skiva er tom og den lagrede scoren er riktig ("+match.player_a.remaining+" – "+match.player_b.remaining+").\n"+(b.buffer?.darts?.length||0)+" piler i buffer og "+count+" ventende hendelser forkastes. Lokale ubekreftede piler fjernes. Kamp og lagret score beholdes.")) return;
      if (initial!==context() || hasPendingVisits() || state.scoliaInput.pending.length) throw Error("Kampen er endret. Kontroller scoren igjen.");
      if (!ticket) {
        const check=await request("status");
        if (initial!==context() || String(check.match_id)!==String(match.id) || !isBoardAvailable(check.board) ||
            check.board.bridge_heartbeat_fresh===false || pendingCount(check.board) ||
            JSON.stringify(check.board.buffer)!==JSON.stringify(b.buffer) || hasPendingVisits() || state.scoliaInput.pending.length)
          throw Error("Skivestatus er endret. Kontroller kastene igjen.");
      }
      const response=ticket ? await action({reconciled:true,version:ticket.version}) : await runtimeAction("resume",{reconciled:true});
      if (!response?.command) throw Error("Nullstilling er ikke bekreftet.");
      const seq=state.scoliaInput.sequence;
      resetScoliaInput(); state.scoliaInput.sequence=seq; state.visitEpoch++;
      lastFingerprint=""; current=null; takeoutSince=0;
      window.bdRenderScoliaPreview?.();
      showToast("Venter på Scolia. Ikke kast ennå.");
      let ready=false;
      for(let i=0;i<8;i++){
        await new Promise(resolve=>window.setTimeout(resolve,1500));
        if(code!==kioskCode() || String(currentMatch()?.id)!==String(match.id)) return;
        if(ticket && !ready){
          const ack=await action({reconciled:true,command:response.command});
          if(ack.status==="refused") throw Error("Skiva avviste nullstillingen.");
          if(ack.status!=="ready") continue;
          ready=true;
        }
        const fresh=await request("status"), board=fresh.board;
        render(fresh);
        if(String(fresh.match_id)===String(match.id) && isBoardAvailable(board) && !fallbackActive(board) && board.board_phase==="Throw" && !pendingCount(board) && !board.buffer?.darts?.length && board.bridge_heartbeat_fresh!==false && (ticket || i>=2)){
          closeSettings(); showToast(ticket ? "Scolia er klar for kast." : "Skiva viser Throw. Kontroller neste pil."); return;
        }
      }
      throw Error("Kastemodus er ikke bekreftet. Kontroller skiva før neste kast.");
    } catch(error){ showToast(error.message); }
    finally { mutating=false; state.mutating=false; lastFingerprint=""; renderSettings(); poll({force:true}).catch(()=>{}); }
  }
  window.bdBoardRecovery = () => ({summary:boardSummary(current?.board),reset:recoverScolia});
  async function resumeScolia() {
    if (mutating || state.mutating || hasPendingVisits() || !current?.board || !fallbackActive(current.board)) return;
    if (!isBoardAvailable(current.board)) {
      fallbackError = "Scolia er fortsatt offline.";
      lastFingerprint = "";
      render(current);
      return;
    }
    if (!window.confirm("Har du kontrollert at scoren på skjermen er riktig? Scolia vil overta automatisk scoring igjen.")) return;

    mutating = true; state.mutating = true; modeChangeEpoch++;
    fallbackError = "";
    lastFingerprint = "";
    render(current);
    try {
      if (Number(current.board?.queue?.queued || 0) + Number(current.board?.queue?.processing || 0) > 0) throw Error("Vent til Scolia-køen er tømt.");
      await runtimeAction("resume", { reconciled: true });
      const fresh = await request("status");
      if (fallbackActive(fresh.board)) throw Error("Scolia er ikke bekreftet aktiv.");
      state.snapshot = await api(`/kiosks/${encodeURIComponent(state.kioskCode)}/state`);
      resetScoliaInput(); resetInput();
      current = fresh;
      render(current);
      window.bdRenderScoliaPreview?.();
      closeSettings();
    } finally {
      mutating = false; state.mutating = false;
      lastFingerprint = "";
      if (current) render(current);
    }
  }

  async function undoLast() {
    if (mutating || !current) return;
    const bufferDarts = typeof scoliaLiveDarts === "function" && scoliaLiveDarts() !== null ? scoliaLiveDarts() : (Array.isArray(current.board?.buffer?.darts) ? current.board.buffer.darts : []);
    if (bufferDarts.length === 0) {
      const confirmed = window.confirm("Ta pilene ut av skiva først. Angre siste Scolia-kast?");
      if (!confirmed) return;
    }

    mutating = true;
    lastFingerprint = "";
    render(current);
    try {
      await request("undo", { method: "POST", body: {} });
      await poll({ force: true });
    } finally {
      mutating = false;
      lastFingerprint = "";
      if (current) render(current);
    }
  }

  async function poll({ force = false } = {}) {
    if (polling || (!force && mutating)) return;
    polling = true;
    const epoch = modeChangeEpoch;
    try {
      const data = await request("status");
      if (epoch !== modeChangeEpoch) return;
      consecutiveErrors = 0;
      statusError = "";
      data.board = await maybeAutoFallback(data.board);
      if (epoch !== modeChangeEpoch) return;
      if (fallbackActive(data.board)) await reconcileManualBoundary(data);
      render(data);
      if (fallbackActive(data.board)) window.bdRenderScoliaPreview?.();
    } catch (error) {
      consecutiveErrors += 1;
      // Never hide the last known Scolia/fallback view on temporary GET
      // failures. It may be the only visible indication scoring is unconfirmed.
      if (consecutiveErrors >= 2) {
        statusError = "Scolia-status er midlertidig utilgjengelig. Siste score er ikke bekreftet oppdatert.";
        if (current) {
          lastFingerprint = "";
          render(current);
        }
      }
      if (force) throw error;
    } finally {
      polling = false;
    }
  }

  // Read-only bridge input: render synchronously, independently of the slow
  // status poll. Explicit lease/fallback gates still take precedence.
  window.bdScoliaModeControl = () => ({ fallback: fallbackActive(current?.board), available: isBoardAvailable(current?.board), busy: mutating || autoFallbackBusy, change: () => (fallbackActive(current?.board) ? resumeScolia() : forceManual()).catch(error => showToast(error.message)) });
  window.bdScoliaLiveInputAllowed = () => shouldPollScolia() && !testLeasePending() && !fallbackActive(current?.board);
  window.addEventListener("bd:scolia-input", () => {
    if (!current?.board && typeof currentKiosk === "function" && currentKiosk()?.scoring_mode === "scolia") {
      current = { board: { mode: "live", effective_scoring_mode: "scolia", connection_state: "connected" } };
    }
    if (current) render(current);
  });

  window.addEventListener("bd:scolia-test-lease-ready", () => {
    offlineSince = 0;
    autoFallbackAttempted = false;
    fallbackError = "";
    lastFingerprint = "";
    poll({ force: true }).catch(() => undefined);
  });

  window.addEventListener("pagehide", () => {
    document.body.classList.remove("scolia-live-active");
    clearManualFallbackUi();
  });
  // Polling is sequential, gated by actual Scolia mode, and uses capped
  // exponential backoff. Four manual kiosks create zero Scolia DB polls.
  async function backgroundPoll() {
    try {
      if (shouldPollScolia()) {
        await poll();
      } else {
        consecutiveErrors = 0;
        statusError = "";
        if (current) {
          current = null;
          offlineSince = 0;
          autoFallbackAttempted = false;
          clearManualFallbackUi();
          hideLiveSurface();
        }
      }
    } finally {
      const backoff = Math.min(
        SCOLIA_STATUS_MAX_BACKOFF_MS,
        SCOLIA_STATUS_POLL_MS * (2 ** Math.min(3, consecutiveErrors)),
      );
      window.setTimeout(backgroundPoll, backoff);
    }
  }
  window.setTimeout(backgroundPoll, 100);
})();