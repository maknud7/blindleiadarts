(() => {
  const COUNTDOWN_SECONDS = 10;
  let lastMatch = captureMatch();
  let countdownHandle = null;
  const shownMatchIds = new Set();
  let pendingId = 0;
  let shownAt = 0;
  let countdownDeadline = 0;
  let overlayGeneration = 0;
  let loadingStatistics = false;
  function updateMatchCompletionProgress() {
    const node = document.getElementById("completionSpinner");
    if (!node) return;
    const blocked = typeof state !== "undefined" && (state.visitQueueConflict || state.visitStorageFailed);
    node.classList.toggle("hidden", blocked || !(finalPending() || loadingStatistics));
  }
  window.updateMatchCompletionProgress = updateMatchCompletionProgress;
  function finalPending() { return typeof state !== "undefined" && state.visitFinalPending; }
  function localWinner(match) { return match.playerALegs > match.playerBLegs ? match.playerAName : match.playerBName; }


  function showWinnerPortrait(match, winnerPlayerId = null) {
    const root = document.getElementById("kioskMatchWinnerAvatar");
    if (!root || !match) return;
    const isA = winnerPlayerId
      ? Number(winnerPlayerId) === Number(match.playerAId)
      : Number(match.playerALegs) > Number(match.playerBLegs);
    const id = isA ? match.playerAId : match.playerBId;
    const name = isA ? match.playerAName : match.playerBName;
    const fingerprint = `${id}:${name}`;
    if (root.dataset.playerFingerprint === fingerprint) return;
    root.dataset.playerFingerprint = fingerprint;
    root.innerHTML = window.bdPlayerAvatars?.markup(id, name, "large") || "";
  }

  function captureMatch() {
    let match = null;
    try { match = typeof currentMatch === "function" ? currentMatch() : null; } catch { match = null; }
    if (!match) return null;
    return {
      id: Number(match.id || 0),
      status: String(match.status || ""),
      startingLocally: Boolean(state?.matchStartPending),
      tournamentName: String(match.tournament_name || ""),
      round: String(match.round_label || match.bracket_label || "Kamp"),
      playerAId: Number(match.player_a?.id || 0),
      playerAName: String(match.player_a?.display_name || "Spiller 1"),
      playerALegs: Number(match.player_a?.legs_won || 0),
      playerBId: Number(match.player_b?.id || 0),
      playerBName: String(match.player_b?.display_name || "Spiller 2"),
      playerBLegs: Number(match.player_b?.legs_won || 0),
    };
  }

  function ensureOverlay() {
    let overlay = document.getElementById("kioskMatchCompletionOverlay");
    if (overlay) return overlay;
    overlay = document.createElement("div");
    overlay.id = "kioskMatchCompletionOverlay";
    overlay.className = "kiosk-match-completion-overlay hidden";
    overlay.innerHTML = `
      <section class="kiosk-match-completion-card" role="dialog" aria-modal="true" aria-labelledby="kioskMatchCompletionTitle">
        <p class="kiosk-match-completion-kicker"><span id="kioskMatchCompletionKicker">Resultat registrert</span> <button id="completionQueueIndicator" class="queue-status-indicator hidden" type="button" aria-label="Lagringsstatus">!</button></p>
        <h2 id="kioskMatchCompletionTitle">KAMP FERDIG</h2>
        <div id="kioskMatchWinnerAvatar" class="kiosk-match-winner-avatar" aria-hidden="true"></div>
        <div id="kioskMatchWinner" class="kiosk-match-winner">Henter kampstatistikk …</div>
        <div id="kioskMatchFinalScore" class="kiosk-match-final-score"><strong>–</strong><span>–</span><strong>–</strong></div>
        <div id="kioskMatchCompletionMeta" class="kiosk-match-completion-meta"></div>
        <div id="kioskMatchStats" class="kiosk-match-stats"></div>
        <div id="completionSpinner" class="completion-spinner hidden" role="status" aria-label="Klargjør kampresultat"><span aria-hidden="true"></span></div>
        <div class="kiosk-match-next">
          <strong id="kioskMatchNextTitle">Neste kamp klargjøres</strong>
          <span id="kioskMatchCountdown" class="kiosk-match-countdown"></span>
        </div>
        <button id="kioskMatchCompletionSkip" class="kiosk-match-completion-skip" type="button">Vis neste kamp nå</button>
      </section>`;
    document.body.appendChild(overlay);
    overlay.querySelector("#completionQueueIndicator")?.addEventListener("click", event => {
      const message = event.currentTarget.title;
      if (message) overlay.querySelector("#kioskMatchCountdown").textContent = message;
    });
    overlay.querySelector("#kioskMatchCompletionSkip")?.addEventListener("click", () => { if (finalPending()) return; void finishTransition(); if (typeof window.advanceKioskMatchNow === "function") void window.advanceKioskMatchNow(); });
    return overlay;
  }

  function statValue(value, decimals = 0) {
    const number = Number(value);
    if (!Number.isFinite(number)) return "—";
    return decimals > 0 ? number.toFixed(decimals) : String(Math.round(number));
  }

  function statsCard(name, stats) {
    return `<section class="kiosk-match-stat-player">
      <strong>${escapeHtml(name)}</strong>
      <div class="kiosk-match-stat-grid">
        <div><span>3DA</span><strong>${statValue(stats?.average, 2)}</strong></div>
        <div><span>Checkout</span><strong>${statValue(stats?.highest_checkout)}</strong></div>
        <div><span>180</span><strong>${statValue(stats?.score_180)}</strong></div>
        <div><span>Piler</span><strong>${statValue(stats?.darts_thrown)}</strong></div>
      </div>
    </section>`;
  }

  function setNextCopy(nextMatch) {
    const title = document.getElementById("kioskMatchNextTitle");
    if (!title) return;
    if (nextMatch && nextMatch.id > 0) {
      title.textContent = `Neste: ${nextMatch.playerAName} vs ${nextMatch.playerBName}`;
    } else {
      title.textContent = "Skiva går tilbake til klar-status";
    }
  }

  function showOptimisticCompletion(previous) {
    if (!previous?.id || pendingId === previous.id || shownMatchIds.has(previous.id)) return;
    pendingId = previous.id;
    shownAt = Date.now();
    overlayGeneration++;
    loadingStatistics = false;
    document.getElementById("legWinOverlay")?.classList.add("hidden");
    const overlay = ensureOverlay();
    overlay.classList.remove("hidden");
    document.body.classList.add("kiosk-match-transition-active");
    overlay.querySelector("#kioskMatchCompletionKicker").textContent = "Kamp ferdig";
    showWinnerPortrait(previous);
    overlay.querySelector("#kioskMatchWinner").textContent = localWinner(previous) + " vinner";
    overlay.querySelector("#kioskMatchFinalScore").innerHTML = `<strong>${previous.playerALegs}</strong><span>–</span><strong>${previous.playerBLegs}</strong>`;
    overlay.querySelector("#kioskMatchCompletionMeta").textContent = previous.round;
    overlay.querySelector("#kioskMatchStats").innerHTML = "";
    overlay.querySelector("#kioskMatchNextTitle").textContent = "Neste kamp klargjøres";
    overlay.querySelector("#kioskMatchCountdown").textContent = "";
    overlay.querySelector("#kioskMatchCompletionSkip").disabled = true;
    updateMatchCompletionProgress();
    if (typeof renderVisitQueueStatus === "function") renderVisitQueueStatus();
  }
  window.showOptimisticMatchCompletion = showOptimisticCompletion;
  async function showCompletion(previous, nextMatch) {
    if (!previous?.id || shownMatchIds.has(previous.id)) return;
    shownMatchIds.add(previous.id);
    if (pendingId !== previous.id) shownAt = Date.now();
    pendingId = 0;
    const generation = ++overlayGeneration;
    loadingStatistics = true;
    window.clearInterval(countdownHandle);
    countdownHandle = null;

    document.getElementById("legWinOverlay")?.classList.add("hidden");
    const overlay = ensureOverlay();
    overlay.classList.remove("hidden");
    document.body.classList.add("kiosk-match-transition-active");

    const winner = overlay.querySelector("#kioskMatchWinner");
    const score = overlay.querySelector("#kioskMatchFinalScore");
    const meta = overlay.querySelector("#kioskMatchCompletionMeta");
    const stats = overlay.querySelector("#kioskMatchStats");
    overlay.querySelector("#kioskMatchCompletionKicker").textContent = "Resultat registrert";
    overlay.querySelector("#kioskMatchCompletionSkip").disabled = false;
    showWinnerPortrait(previous);
    if (winner) winner.textContent = localWinner(previous) + " vinner";
    if (score) score.innerHTML = `<strong>${previous.playerALegs}</strong><span>–</span><strong>${previous.playerBLegs}</strong>`;
    if (meta) meta.textContent = previous.round;
    if (stats) stats.innerHTML = "";
    setNextCopy(nextMatch);
    updateMatchCompletionProgress();
    // Statistics are supplemental; they must never delay the transition.
    startCountdown();

    try {
      const detail = await api(`/matches/${previous.id}/detail`, { timeoutMs: 8000 });
      if (generation !== overlayGeneration) return;
      const match = detail?.match || {};
      const aStats = detail?.player_a_stats || {};
      const bStats = detail?.player_b_stats || {};
      const aName = match.player_a_name || previous.playerAName;
      const bName = match.player_b_name || previous.playerBName;
      const aLegs = Number(aStats.legs_won ?? previous.playerALegs ?? 0);
      const bLegs = Number(bStats.legs_won ?? previous.playerBLegs ?? 0);
      const winnerName = Number(match.winner_player_id || 0) === Number(match.player_a_id || previous.playerAId)
        ? aName
        : Number(match.winner_player_id || 0) === Number(match.player_b_id || previous.playerBId)
          ? bName
          : "Kampen er registrert";

      if (match.winner_player_id) showWinnerPortrait(previous, match.winner_player_id);
      if (winner) winner.textContent = match.winner_player_id ? `${winnerName} vinner` : winnerName;
      if (score) score.innerHTML = `<strong>${aLegs}</strong><span>–</span><strong>${bLegs}</strong>`;
      if (meta) meta.textContent = [match.tournament_name || previous.tournamentName, match.round_label || match.bracket_label || previous.round].filter(Boolean).join(" · ");
      if (stats) stats.innerHTML = `${statsCard(aName, aStats)}${statsCard(bName, bStats)}`;
    } catch (error) {
      if (generation !== overlayGeneration) return;
      if (stats) stats.innerHTML = "";
      console.warn("Kunne ikke hente kampstatistikk etter fullført kamp", error);
    } finally {
      if (generation === overlayGeneration) { loadingStatistics = false; updateMatchCompletionProgress(); }
    }
  }

  function startCountdown() {
    countdownDeadline = shownAt + COUNTDOWN_SECONDS * 1000;
    let remaining = Math.max(0, Math.ceil((countdownDeadline - Date.now()) / 1000));
    const node = document.getElementById("kioskMatchCountdown");
    const paint = () => {
      if (node) node.textContent = `Neste kamp vises om ${remaining} sek${remaining === 1 ? "und" : "under"}.`;
    };
    paint();
    if (remaining <= 0) { void finishTransition(); return; }
    countdownHandle = window.setInterval(() => {
      remaining = Math.max(0, Math.ceil((countdownDeadline - Date.now()) / 1000));
      if (remaining <= 0) {
        finishTransition();
        return;
      }
      paint();
    }, 1000);
  }

  async function finishTransition() {
    if (finalPending()) return;
    window.clearInterval(countdownHandle);
    countdownHandle = null;
    overlayGeneration++;
    loadingStatistics = false;
    updateMatchCompletionProgress();
    document.getElementById("kioskMatchCompletionOverlay")?.classList.add("hidden");
    document.body.classList.remove("kiosk-match-transition-active");
    if (typeof loadState === "function") void loadState().catch(() => undefined);
  }

  if (typeof render === "function") {
    const previousRender = render;
    render = function renderWithMatchCompletion() {
      const before = lastMatch;
      const next = captureMatch();
      previousRender();

      const completedTransition = before?.id > 0
        && !before.startingLocally && before.status === "in_progress"
        && (next === null || next.id !== before.id || next.status === "completed");

      if (finalPending() && next) {
        showOptimisticCompletion(next);
        const overlay = ensureOverlay();
        const problem = state.visitQueueConflict || state.visitStorageFailed;
        overlay.querySelector("#kioskMatchCompletionKicker").textContent = "Kamp ferdig";
      } else if (completedTransition) {
        showCompletion(before, next).catch((error) => console.error("Klarte ikke vise kamp ferdig", error));
      } else if (pendingId && next?.id === pendingId && next.status === "in_progress") {
        // The server rejected the optimistic finish; reveal its canonical score.
        pendingId = 0;
        void finishTransition();
      }
      lastMatch = next;
    };
  }

  ensureOverlay();
  if (finalPending() && lastMatch) showOptimisticCompletion(lastMatch);
})();
