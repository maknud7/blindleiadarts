import { resolveLegStarterId, firstNineAverage } from "../../packages/ui-assets/match-detail-card.js?v=20261213-match-card-first9-01";
const API_ROOT = "../api/v1";

const state = {
  clubId: Number(localStorage.getItem("bd:playerClubId") || 0),
  tournaments: [],
  players: [],
  elo: [],
  summaries: [],
  seasons: [],
  tournamentMatches: [],
};

const el = {
  clubSelect: document.getElementById("clubSelect"),
  refreshButton: document.getElementById("refreshButton"),
  eloTable: document.getElementById("eloTable"),
  seasonStandings: document.getElementById("seasonStandings"),
  tableTournamentSelect: document.getElementById("tableTournamentSelect"),
  groupTables: document.getElementById("groupTables"),
  tournamentMatches: document.getElementById("tournamentMatches"),
  playerDirectory: document.getElementById("playerDirectory"),
  playerProfile: document.getElementById("playerProfile"),
  summaryList: document.getElementById("summaryList"),
  myMatchList: document.getElementById("myMatchList"),
  matchDetailDialog: document.getElementById("matchDetailDialog"),
  matchDetailContent: document.getElementById("matchDetailContent"),
};

function portalToken() { return localStorage.getItem("bd:token") || ""; }

async function api(path, { auth = false } = {}) {
  const headers = {};
  if (auth && portalToken()) headers.Authorization = `Bearer ${portalToken()}`;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(`${API_ROOT}${path}`, { headers, cache: "no-store", signal: controller.signal });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.ok) {
      throw new Error(payload?.error?.message || `Forespørselen feilet (${response.status})`);
    }
    return payload.data;
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("Hentingen tok for lang tid. Trykk Oppdater for å prøve igjen.");
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(String(value).replace(" ", "T"));
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("nb-NO", { day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}

function formatDateTime(value) {
  if (!value) return "—";
  const date = new Date(String(value).replace(" ", "T"));
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("nb-NO", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(date);
}

function summaryText(value) {
  return esc(value).replace(/\r?\n/g, "<br>");
}

function hasRecordedStats(player) {
  return Number(player.matches_played || 0) > 0
    || Number(player.baseline_played || 0) > 0
    || Number(player.score_180 || 0) > 0
    || Number(player.highest_checkout || 0) > 0
    || Number(player.three_dart_average || player.recorded_average || 0) > 0;
}

async function resolveClubId() {
  const runtimeId = Number(window.BlindleiaPlayerRuntime?.snapshot?.()?.selectedClubId || 0);
  const fromStorage = Number(localStorage.getItem("bd:playerClubId") || 0);
  const fromSelect = Number(el.clubSelect?.value || 0);
  if (runtimeId || fromStorage || fromSelect) {
    state.clubId = runtimeId || fromStorage || fromSelect;
    return state.clubId;
  }
  const clubs = await api("/clubs");
  state.clubId = Number(clubs.items?.[0]?.id || 0);
  return state.clubId;
}

let directoryLoadedClubId = 0;
let playerProfileRequest = 0;

async function loadPlayerDirectoryData(force = false) {
  const clubId = await resolveClubId();
  if (!clubId || (!force && directoryLoadedClubId === clubId)) return;
  const [players, elo] = await Promise.all([
    api(`/clubs/${clubId}/player-directory`),
    api(`/clubs/${clubId}/club-elo`),
  ]);
  const canonicalElo = Array.isArray(elo.items) ? elo.items : [];
  const eloById = new Map(canonicalElo.map((row) => [Number(row.id), row]));
  const eloByName = new Map(canonicalElo.map((row) => [String(row.display_name || "").trim().toLocaleLowerCase("nb-NO"), row]));
  state.players = (players.items || []).map((player) => {
    const rating = eloById.get(Number(player.id))
      || eloByName.get(String(player.display_name || "").trim().toLocaleLowerCase("nb-NO"));
    return { ...player, elo_rating: rating ? Number(rating.elo_rating) : 1000,
      elo_matches_played: rating ? Number(rating.elo_matches_played) : 0 };
  }).filter(hasRecordedStats);
  const statsById = new Map(state.players.map((row) => [Number(row.id), row]));
  state.elo = canonicalElo.map((row) => ({ ...(statsById.get(Number(row.id)) || {}), ...row }));
  directoryLoadedClubId = clubId;
  renderElo();
  renderPlayers();
}

async function loadPortalContent() {
  const runtime = window.BlindleiaPlayerRuntime;
  if (runtime?.ready) await runtime.ready.catch(() => undefined);
  const clubId = await resolveClubId();
  if (!clubId) return;

  const snapshot = runtime?.snapshot?.() || {};
  const sameClub = Number(snapshot.selectedClubId || 0) === Number(clubId);
  state.tournaments = sameClub && Array.isArray(snapshot.tournaments)
    ? snapshot.tournaments
    : (await api(`/clubs/${clubId}/registration-tournaments`)).items || [];

  renderTournamentPicker();
  bindTournamentTabs();

  const view = localStorage.getItem("bd:statisticsView") || "players";
  if (view === "players") await loadPlayerDirectoryData();
  if (view === "tournament") await loadTournamentTable();
  if (view === "mine") await loadMyMatches();
}

function renderElo() {
  if (!state.elo.length) {
    el.eloTable.innerHTML = `<div class="mini-card"><p class="muted">Ingen registrert statistikk ennå.</p></div>`;
    return;
  }
  el.eloTable.innerHTML = `
    <div class="table-scroll">
      <table class="portal-table elo-table">
        <thead><tr><th>#</th><th>Spiller</th><th>ELO</th><th>Kamper</th><th>Seire</th><th>3DA</th></tr></thead>
        <tbody>${state.elo.map((row, index) => `
          <tr data-player-profile="${Number(row.id)}">
            <td>${index + 1}</td>
            <td><strong>${esc(row.display_name)}</strong>${row.nickname ? `<small>${esc(row.nickname)}</small>` : ""}</td>
            <td>${Number(row.elo_rating || 1000).toFixed(1)}</td>
            <td>${Number(row.baseline_played ?? row.matches_played ?? 0)}</td>
            <td>${Number(row.matches_won || 0)}</td>
            <td>${Number(row.three_dart_average || row.recorded_average || 0) > 0 ? Number(row.three_dart_average || row.recorded_average).toFixed(2) : "—"}</td>
          </tr>`).join("")}</tbody>
      </table>
    </div>`;
  bindProfileLinks(el.eloTable);
}

function renderPlayers() {
  if (!state.players.length) {
    el.playerDirectory.innerHTML = `<div class="mini-card"><p class="muted">Ingen spillere med registrerte kamper eller statistikk ennå.</p></div>`;
    return;
  }
  const sorted = [...state.players].sort((a, b) => String(a.display_name).localeCompare(String(b.display_name), "nb"));
  el.playerDirectory.innerHTML = sorted.map((player) => `
    <button type="button" class="player-card" data-player-profile="${Number(player.id)}">
      <span class="player-card-name">${esc(player.display_name)}</span>
      <span class="player-card-meta">ELO ${Number(player.elo_rating || 1000).toFixed(1)} · ${Number(player.matches_played || player.baseline_played || 0)} kamper${Number(player.three_dart_average || 0) > 0 ? ` · 3DA ${Number(player.three_dart_average).toFixed(2)}` : ""}</span>
    </button>`).join("");
  bindProfileLinks(el.playerDirectory);
}

function bindProfileLinks(root) {
  root.querySelectorAll("[data-player-profile]").forEach((item) => item.addEventListener("click", () => {
    loadPlayerProfile(Number(item.dataset.playerProfile)).catch((error) => renderProfileError(error.message));
  }));
}

function showPlayerDirectory() {
  playerProfileRequest += 1;
  el.playerProfile.classList.add("hidden");
  document.querySelector('#statistics [data-statistics-panel="players"]')?.classList.remove("is-profile-view");
  document.getElementById("playerSearch")?.focus({ preventScroll: true });
  document.querySelector(".player-directory-head")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

window.BlindleiaPlayerStats = Object.freeze({
  async openPlayer(playerId) {
    await loadPlayerDirectoryData();
    return loadPlayerProfile(Number(playerId));
  },
  showDirectory: showPlayerDirectory,
});

function resultLabel(result) {
  return result === "win" ? "Seier" : result === "draw" ? "Uavgjort" : "Tap";
}

function historyGroups(matches) {
  const groups = new Map();
  for (const match of matches) {
    const key = match.tournament_id != null ? String(match.tournament_id) : `${match.tournament_name || ""}|${match.start_at || ""}`;
    if (!groups.has(key)) groups.set(key, { name: match.tournament_name || "Turnering", date: match.start_at || match.finished_at, matches: [] });
    groups.get(key).matches.push(match);
  }
  return [...groups.values()];
}

function historyNumber(value, digits = 0) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? new Intl.NumberFormat("nb-NO", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n) : null;
}

function historyScore(match) {
  // Only display a score explicitly supplied from the viewed player perspective.
  const won = match.legs_won ?? match.player_legs;
  const lost = match.legs_lost ?? match.opponent_legs;
  if (won == null || lost == null || won === "" || lost === "") return null;
  const a = Number(won), b = Number(lost);
  return Number.isSafeInteger(a) && Number.isSafeInteger(b) && a >= 0 && b >= 0 && a + b > 0 ? `${a}–${b}` : null;
}

function historyOutcomeSummary(matches) {
  const wins = matches.filter(match => match.result === "win").length;
  const losses = matches.filter(match => match.result === "loss").length;
  const draws = matches.filter(match => match.result === "draw").length;
  const unknown = matches.length - wins - losses - draws;
  return [wins ? `${wins} ${wins === 1 ? "seier" : "seire"}` : "", losses ? `${losses} tap` : "", draws ? `${draws} uavgjort` : "", unknown ? `${unknown} ukjent` : ""].filter(Boolean).join(" · ");
}

function renderHistoryRows(matches, { maxGroups = Infinity } = {}) {
  return historyGroups(matches).slice(0, maxGroups).map((group, index) => `<details class="match-history-group"${index === 0 ? " open" : ""}>
    <summary class="match-history-heading"><span><strong>${esc(group.name)}</strong><small>${esc(formatDate(group.date))} · ${group.matches.length} ${group.matches.length === 1 ? "kamp" : "kamper"}</small><small class="history-group-form">${esc(historyOutcomeSummary(group.matches))}</small></span><span class="history-group-chevron" aria-hidden="true">⌄</span></summary>
    <div class="match-history-rows">${group.matches.map(match => {
      const outcome = ["win", "loss", "draw"].includes(match.result) ? match.result : "unknown";
      const label = outcome === "unknown" ? "Resultat ukjent" : resultLabel(outcome);
      const round = String(match.round_label || match.bracket_label || "").replace(/\bRound\b/gi, "Runde");
      const score = historyScore(match);
      const average = historyNumber(match.average, 2);
      return `<button type="button" class="match-history-entry" data-match-detail="${esc(match.id)}" aria-label="${esc(`${label} mot ${match.opponent_name || "Motstander"}${score ? `, ${score}` : ""}`)}">
        <span class="history-outcome-dot ${outcome}" aria-hidden="true"></span>
        <span class="history-entry-copy"><strong>${esc(match.opponent_name || "Motstander")}</strong><small><span class="history-outcome ${outcome}">${esc(label)}</span>${score ? ` · ${esc(score)}` : ""}${round ? ` · ${esc(round)}` : ""}</small></span>
        <span class="history-entry-average"><strong>${esc(average ?? "—")}</strong><small>3DA</small></span>
        <span class="history-entry-arrow" aria-hidden="true">›</span><span class="history-entry-elo"></span>
      </button>`;
    }).join("")}</div></details>`).join("");
}

function renderMyHistory(matches, filter = "all", maxGroups = 3) {
  const filtered = filter === "all" ? matches : matches.filter(match => match.result === filter);
  const groups = historyGroups(filtered);
  el.myMatchList.innerHTML = `<div class="history-filter-bar"><label class="sr-only" for="myHistoryFilter">Filtrer kamper</label><select id="myHistoryFilter">${[["all","Alle kamper"],["win","Seire"],["loss","Tap"],["draw","Uavgjort"]].map(([value,label]) => `<option value="${value}"${value === filter ? " selected" : ""}>${label}</option>`).join("")}</select><small aria-live="polite">${filtered.length}${filter === "all" ? "" : ` av ${matches.length}`} ${matches.length === 1 ? "kamp" : "kamper"}</small></div>${filtered.length ? renderHistoryRows(filtered, { maxGroups }) : `<p class="muted history-empty">Ingen kamper med dette filteret.</p>`}${groups.length > maxGroups ? `<button type="button" class="ghost my-matches-all">Vis flere turneringer (${groups.length - maxGroups})</button>` : ""}`;
  bindMatchDetailLinks(el.myMatchList);
  el.myMatchList.querySelector("#myHistoryFilter")?.addEventListener("change", event => renderMyHistory(matches, event.target.value));
  el.myMatchList.querySelector(".my-matches-all")?.addEventListener("click", () => {
    const openGroups = [...el.myMatchList.querySelectorAll(".match-history-group")].map(group => group.open);
    renderMyHistory(matches, filter, maxGroups + 5);
    el.myMatchList.querySelectorAll(".match-history-group").forEach((group, i) => { if (i < openGroups.length) group.open = openGroups[i]; });
  });
}

async function loadPlayerProfile(playerId) {
  if (!Number.isSafeInteger(playerId) || playerId <= 0) return;
  const requestNumber = ++playerProfileRequest;
  el.playerProfile.dataset.playerId = String(playerId);
  el.playerProfile.classList.remove("hidden");
  document.querySelector('#statistics [data-statistics-panel="players"]')?.classList.add("is-profile-view");
  el.playerProfile.innerHTML = `<div class="statistics-loading"><span></span>Henter spillerprofil …</div>`;
  const data = await api(`/players/${playerId}/profile`);
  if (requestNumber !== playerProfileRequest) return;
  const player = data.player || {};
  const stats = data.stats || {};
  const clubEloRow = state.elo.find((row) => Number(row.id) === playerId)
    || state.elo.find((row) =>
      String(row.display_name || "").trim().toLocaleLowerCase("nb-NO") ===
      String(player.display_name || "").trim().toLocaleLowerCase("nb-NO"));
  // The player profile and ELO graph must use the same independent club ELO.
  // Legacy season ELO from /profile is retained only as historical metadata.
  const elo = { rating: clubEloRow ? Number(clubEloRow.elo_rating) : 1000 };
  const recent = data.recent_matches || [];
  const history = []; // Legacy season ELO must not be shown as club ELO during chart load.
  const form = recent.slice(0, 5).map((match) => {
    const result = String(match.result || "").toLowerCase();
    const tone = result === "win" ? "win" : result === "draw" ? "draw" : "loss";
    const label = result === "win" ? "V" : result === "draw" ? "U" : "T";
    return `<span class="profile-form-pill ${tone}" title="${esc(match.opponent_name || "Kamp")}">${label}</span>`;
  }).join("");

  el.playerProfile.innerHTML = `
    <div class="profile-head profile-darts-head">
      <div class="profile-darts-identity">
        <p class="eyebrow">Spillerprofil</p>
        <h2>${esc(player.display_name)}</h2>
        ${player.nickname ? `<p class="profile-darts-nickname">«${esc(player.nickname)}»</p>` : ""}
        ${form ? `<div class="profile-form"><small>Siste form</small><span>${form}</span></div>` : ""}
      </div>
      <button type="button" class="profile-close ghost" data-player-back>← Alle spillere</button>
    </div>
    <div class="statistics-profile-jump" role="group" aria-label="Gå til spillerstatistikk">
      <button type="button" data-stats-jump="playerEloSection">ELO-graf</button>
      <button type="button" data-stats-jump="playerMatchesSection">Kamper</button>
      <button type="button" data-stats-jump="playerExtraStats">Flere tall</button>
    </div>
    <div class="stats-grid profile-stats profile-primary-stats">
      <div class="stat-card"><small>ELO</small><strong>${Number(elo.rating || 1000).toFixed(1)}</strong></div>
      <div class="stat-card stat-card-accent"><small>3DA</small><strong>${Number(stats.three_dart_average || 0) > 0 ? Number(stats.three_dart_average).toFixed(2) : "—"}</strong></div>
      <div class="stat-card"><small>Høy checkout</small><strong>${Number(stats.highest_checkout || 0) || "—"}</strong></div>
      <div class="stat-card"><small>180</small><strong>${Number(stats.visits_180 || 0)}</strong></div>
    </div>
    <div class="profile-section" id="playerEloSection">
      <h3>ELO-historikk</h3>
      ${history.length ? history.slice(0, 8).map((entry) => `<div class="history-row"><div><strong>${Number(entry.rating).toFixed(1)}</strong><small>${esc(entry.tournament_name || entry.scope_type)}</small></div><span>${esc(formatDate(entry.calculated_at))}</span></div>`).join("") : `<p class="muted">Henter klubbens ELO-historikk …</p>`}
    </div>
    <details id="playerExtraStats" class="profile-more-stats">
      <summary>Flere tall</summary>
      <div class="stats-grid profile-secondary-stats">
        <div class="stat-card"><small>Kamper</small><strong>${Number(stats.matches_played || 0)}</strong></div>
        <div class="stat-card"><small>Seire</small><strong>${Number(stats.matches_won || 0)}</strong></div>
        <div class="stat-card"><small>Seiersprosent</small><strong>${Number(stats.win_percentage || 0).toFixed(1)}%</strong></div>
        <div class="stat-card"><small>Checkout %</small><strong>${stats.checkout_percentage === null || stats.checkout_percentage === undefined ? "—" : `${Number(stats.checkout_percentage).toFixed(1)}%`}</strong></div>
        <div class="stat-card"><small>140+</small><strong>${Number(stats.visits_140_plus || 0)}</strong></div>
        <div class="stat-card"><small>100+</small><strong>${Number(stats.visits_100_plus || 0)}</strong></div>
      </div>
    </details>
    <div class="profile-section" id="playerMatchesSection">
      <div class="section-head"><h3>Siste kamper</h3>${recent.length ? `<button type="button" class="ghost profile-all-matches" data-player="${Number(player.id)}">Se alle</button>` : ""}</div>
      <div class="profile-match-history">${recent.length ? renderHistoryRows(recent) : `<p class="muted">Ingen fullførte kamper registrert.</p>`}</div>
    </div>
`;

  el.playerProfile.querySelector(".profile-close")?.addEventListener("click", showPlayerDirectory);
  el.playerProfile.querySelectorAll("[data-stats-jump]").forEach((button) => button.addEventListener("click", () => {
    const target = el.playerProfile.querySelector(`#${button.dataset.statsJump}`);
    if (target?.tagName === "DETAILS") target.open = true;
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  }));
  bindMatchDetailLinks(el.playerProfile);
  el.playerProfile.querySelector(".profile-all-matches")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const data = await api(`/players/${Number(button.dataset.player)}/matches`);
      const container = el.playerProfile.querySelector(".profile-match-history");
      if (container) container.innerHTML = data.items?.length ? renderHistoryRows(data.items) : `<p class="muted">Ingen fullførte kamper registrert.</p>`;
      bindMatchDetailLinks(el.playerProfile);
      button.remove();
    } catch (error) {
      button.disabled = false;
      button.textContent = error.message;
    }
  });
  el.playerProfile.scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderProfileError(message) {
  el.playerProfile.classList.remove("hidden");
  el.playerProfile.innerHTML = `<div class="statistics-profile-error"><p class="muted">${esc(message)}</p><button type="button" class="ghost" data-player-back>← Tilbake til spillerlisten</button></div>`;
  el.playerProfile.querySelector("[data-player-back]")?.addEventListener("click", showPlayerDirectory);
}

function renderSummaries() {
  if (!state.summaries.length) {
    el.summaryList.innerHTML = `<div class="mini-card"><p class="muted">Ingen publiserte oppsummeringer ennå.</p></div>`;
    return;
  }
  el.summaryList.innerHTML = state.summaries.map((summary, index) => `
    <article class="summary-card ${index > 2 ? "summary-collapsed" : ""}">
      <div class="section-head">
        <div><p class="eyebrow">${esc(formatDate(summary.start_at))}</p><h3>${esc(summary.title)}</h3></div>
        <span class="pill">${esc(summary.tournament_name)}</span>
      </div>
      <div class="summary-body">${summaryText(summary.body_text)}</div>
    </article>`).join("");
}

function renderTournamentPicker() {
  const eligible = state.tournaments.filter((tournament) => Number(tournament.registration_count || 0) > 0 || tournament.group_drawn_at || tournament.status === "completed");
  el.tableTournamentSelect.innerHTML = eligible.length
    ? eligible.map((tournament) => `<option value="${Number(tournament.id)}">${esc(tournament.name)} · ${esc(formatDate(tournament.start_at))}</option>`).join("")
    : `<option value="">Ingen turneringer med deltakere</option>`;
}

async function loadTournamentTable() {
  const tournamentId = Number(el.tableTournamentSelect.value || 0);
  if (!tournamentId) {
    el.groupTables.innerHTML = `<div class="mini-card"><p class="muted">Ingen gruppetabell å vise ennå.</p></div>`;
    if (el.tournamentMatches) el.tournamentMatches.innerHTML = `<div class="mini-card"><p class="muted">Ingen kamper å vise ennå.</p></div>`;
    return;
  }
  el.groupTables.innerHTML = `<p class="muted">Henter tabell …</p>`;
  if (el.tournamentMatches) el.tournamentMatches.innerHTML = `<p class="muted">Henter kamper …</p>`;
  try {
    const [tableData, matchData] = await Promise.all([
      api(`/tournaments/${tournamentId}/tables`),
      api(`/tournaments/${tournamentId}/results`),
    ]);
    const groups = tableData.groups || [];
    el.groupTables.innerHTML = `<p class="tie-break-note">Ved likt: leg differanse → 3DA → innbyrdes.</p>${groups.map((group) => `
      <article class="table-card">
        <h3>${esc(group.name)}</h3>
        <div class="table-scroll"><table class="portal-table compact-table">
          <thead><tr><th>#</th><th>Spiller</th><th>K</th><th>V</th><th>U</th><th>T</th><th>Leg</th><th>3DA</th><th>P</th></tr></thead>
          <tbody>${(group.rows || []).map((row) => `<tr data-player-profile="${Number(row.player_id)}"><td>${Number(row.position)}</td><td><strong>${esc(row.display_name)}</strong></td><td>${Number(row.played)}</td><td>${Number(row.wins)}</td><td>${Number(row.draws)}</td><td>${Number(row.losses)}</td><td>${Number(row.leg_diff) >= 0 ? "+" : ""}${Number(row.leg_diff)}</td><td>${Number(row.three_dart_average || 0) > 0 ? Number(row.three_dart_average).toFixed(2) : "—"}</td><td><strong>${Number(row.points)}</strong></td></tr>`).join("")}</tbody>
        </table></div>
      </article>`).join("")}`;
    bindProfileLinks(el.groupTables);
    state.tournamentMatches = matchData.items || [];
    renderTournamentMatches();
  } catch (error) {
    el.groupTables.innerHTML = `<div class="mini-card"><p class="muted">${esc(error.message)}</p></div>`;
    if (el.tournamentMatches) el.tournamentMatches.innerHTML = `<div class="mini-card"><p class="muted">${esc(error.message)}</p></div>`;
  }
}

function renderTournamentMatches() {
  if (!el.tournamentMatches) return;
  if (!state.tournamentMatches.length) {
    el.tournamentMatches.innerHTML = `<div class="mini-card"><p class="muted">Ingen fullførte kamper i denne turneringen ennå.</p></div>`;
    return;
  }
  el.tournamentMatches.innerHTML = state.tournamentMatches.map((match) => `
    <button type="button" class="match-result-card" data-match-detail="${Number(match.id)}">
      <span class="match-result-context">${esc(match.group_name || match.bracket_label || "Turnering")}${match.round_label ? ` · ${esc(String(match.round_label).replace(/\bRound\b/gi, "Runde"))}` : ""}</span>
      <span class="match-result-main"><strong>${esc(match.player_a_name)}</strong><b>${match.player_a_legs == null || match.player_b_legs == null ? "—" : `${Number(match.player_a_legs)}–${Number(match.player_b_legs)}`}</b><strong>${esc(match.player_b_name)}</strong></span>
      <span class="match-result-stats"><span>3DA ${historyNumber(match.player_a_average, 2) ?? "—"}</span><span>3DA ${historyNumber(match.player_b_average, 2) ?? "—"}</span></span>
    </button>`).join("");
  bindMatchDetailLinks(el.tournamentMatches);
}

async function loadSeasonStandings() {
  if (!el.seasonStandings) return;
  const season = state.seasons.find((item) => item.is_active) || state.seasons[0] || null;
  if (!season) {
    el.seasonStandings.innerHTML = `<div class="mini-card"><p class="muted">Ingen sesong er opprettet ennå.</p></div>`;
    return;
  }
  try {
    const data = await api(`/seasons/${Number(season.id)}/standings`);
    const elo = data.season?.ranking_method === "elo";
    el.seasonStandings.innerHTML = `
      <div class="season-table-heading"><div><strong>${esc(data.season?.name || season.name)}</strong><p class="tie-break-note">Ved likt: leg differanse → 3DA → innbyrdes.</p></div><span class="pill">${data.season?.status === "active" ? "Aktiv" : "Sesong"}</span></div>
      <div class="table-scroll"><table class="portal-table season-table"><thead><tr><th>#</th><th>Spiller</th><th>K</th><th>V</th><th>Leg</th><th>3DA</th><th>${elo ? "ELO" : "P"}</th></tr></thead>
      <tbody>${(data.items || []).map((row) => `<tr data-player-profile="${Number(row.id)}"><td>${Number(row.position)}</td><td><strong>${esc(row.display_name)}</strong></td><td>${Number(row.matches_played)}</td><td>${Number(row.wins)}</td><td>${Number(row.leg_diff) >= 0 ? "+" : ""}${Number(row.leg_diff)}</td><td>${Number(row.three_dart_average || 0) > 0 ? Number(row.three_dart_average).toFixed(2) : "—"}</td><td><strong>${elo ? Number(row.elo_rating).toFixed(1) : Number(row.points).toLocaleString("nb-NO", { maximumFractionDigits: 2 })}</strong></td></tr>`).join("")}</tbody></table></div>`;
    bindProfileLinks(el.seasonStandings);
  } catch (error) {
    el.seasonStandings.innerHTML = `<div class="mini-card"><p class="muted">${esc(error.message)}</p></div>`;
  }
}

async function loadMyMatches() {
  if (!el.myMatchList) return;
  if (!portalToken()) {
    el.myMatchList.innerHTML = `<div class="mini-card"><p class="muted">Logg inn for å se dine egne tidligere kamper.</p></div>`;
    return;
  }
  try {
    const runtime = window.BlindleiaPlayerRuntime;
    if (runtime?.ready) await runtime.ready.catch(() => undefined);
    const playerId = Number(runtime?.snapshot?.()?.me?.player?.id || 0);
    if (!playerId) {
      el.myMatchList.innerHTML = `<div class="mini-card"><p class="muted">Kontoen din er ikke koblet til en spillerprofil ennå.</p></div>`;
      return;
    }
    const data = await api(`/players/${playerId}/matches`);
    const matches = data.items || [];
    if (!matches.length) {
      el.myMatchList.innerHTML = `<div class="mini-card"><p class="muted">Ingen fullførte kamper registrert ennå.</p></div>`;
      return;
    }
    renderMyHistory(matches);
  } catch (error) {
    el.myMatchList.innerHTML = `<div class="mini-card"><p class="muted">${esc(error.message)}</p></div>`;
  }
}

function bindMatchDetailLinks(root) {
  root?.querySelectorAll("[data-match-detail]").forEach((item) => item.addEventListener("click", () => {
    openMatchDetail(Number(item.dataset.matchDetail)).catch(() => {});
  }));
}

function statValue(value, digits = 0) {
  if (value === null || value === undefined || value === "") return "—";
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(digits) : "—";
}

function renderPlayerMatchStat(label, a, b, digits = 0, suffix = "") {
  return `<div class="match-stat-row"><strong>${statValue(a, digits)}${a === null || a === undefined ? "" : suffix}</strong><span>${esc(label)}</span><strong>${statValue(b, digits)}${b === null || b === undefined ? "" : suffix}</strong></div>`;
}

async function openMatchDetail(matchId) {
  if (!el.matchDetailDialog || !el.matchDetailContent) return;
  el.matchDetailContent.innerHTML = `<p class="muted">Henter kamp …</p>`;
  if (typeof el.matchDetailDialog.showModal === "function") el.matchDetailDialog.showModal();
  else el.matchDetailDialog.setAttribute("open", "");

  try {
    const data = await api(`/matches/${matchId}/detail`);
    const match = data.match || {};
    const a = data.player_a_stats || {};
    const b = data.player_b_stats || {};
    const visits = data.visits || [];
    const visitsByLeg = new Map();
    visits.forEach((visit) => {
      const key = Number(visit.leg_number || 0);
      if (!visitsByLeg.has(key)) visitsByLeg.set(key, []);
      visitsByLeg.get(key).push(visit);
    });
    const aLegs = Number(a.legs_won || 0);
    const bLegs = Number(b.legs_won || 0);

    el.matchDetailContent.innerHTML = `
      <div class="match-detail-head">
        <div><p class="eyebrow">${esc(match.tournament_name)}</p><h2>${esc(match.player_a_name)} ${aLegs}–${bLegs} ${esc(match.player_b_name)}</h2><p class="muted">${esc(match.round_label || match.bracket_label || "Kamp")}${match.board_number ? ` · Skive ${Number(match.board_number)}` : ""} · ${esc(formatDateTime(match.finished_at || match.starts_at))}</p></div>
        <button type="button" class="ghost match-detail-close">Lukk</button>
      </div>
      <div class="match-stat-board">
        <div class="match-stat-names"><strong>${esc(match.player_a_name)}</strong><span></span><strong>${esc(match.player_b_name)}</strong></div>
        ${renderPlayerMatchStat("3DA", a.average, b.average, 2)}
        ${renderPlayerMatchStat("First 9", firstNineAverage(visits, match.player_a_id, a.first_nine_average), firstNineAverage(visits, match.player_b_id, b.first_nine_average), 2)}
        ${renderPlayerMatchStat("Checkout", a.checkout_percentage, b.checkout_percentage, 1, "%")}
        ${renderPlayerMatchStat("Høy checkout", a.highest_checkout, b.highest_checkout)}
        ${renderPlayerMatchStat("100+", a.score_100_plus, b.score_100_plus)}
        ${renderPlayerMatchStat("140+", a.score_140_plus, b.score_140_plus)}
        ${renderPlayerMatchStat("180", a.score_180, b.score_180)}
      </div>
      <div class="match-legs">
        <h3>Legs</h3>
        ${(data.legs || []).length ? data.legs.map((leg) => {
          const winner = Number(leg.winner_player_id) === Number(match.player_a_id) ? match.player_a_name : Number(leg.winner_player_id) === Number(match.player_b_id) ? match.player_b_name : "—";
          const starterId=resolveLegStarterId(leg,match,visitsByLeg.get(Number(leg.leg_number))||[]);
          const starterName=starterId>0&&starterId===Number(match.player_a_id)?match.player_a_name:starterId>0&&starterId===Number(match.player_b_id)?match.player_b_name:"";
          const starterText=starterName?"Starter: "+starterName:"";
          const legVisits = [...(visitsByLeg.get(Number(leg.leg_number)) || [])].sort((left, right) => {
            const byVisit = Number(left.visit_number || 0) - Number(right.visit_number || 0);
            if (byVisit !== 0) return byVisit;
            const starter = starterId;
            const leftOrder = Number(left.player_id) === starter ? 0 : 1;
            const rightOrder = Number(right.player_id) === starter ? 0 : 1;
            return leftOrder - rightOrder || Number(left.id || 0) - Number(right.id || 0);
          });
          return `<article class="leg-card">
            <button type="button" class="leg-card-toggle" data-leg="${Number(leg.leg_number)}"><span><strong>Leg ${Number(leg.leg_number)}</strong><small>${esc(winner)} vant</small>${starterText?`<small style="display:block;color:#174f91;font-weight:700">${esc(starterText)}</small>`:""}</span><span>${Number(leg.player_a_average || 0) > 0 ? Number(leg.player_a_average).toFixed(2) : "—"} · ${Number(leg.player_b_average || 0) > 0 ? Number(leg.player_b_average).toFixed(2) : "—"}</span></button>
            <div class="leg-visits hidden" data-leg-visits="${Number(leg.leg_number)}">${starterText?`<p style="color:#174f91;font-weight:700;font-size:.8rem;margin:5px 0">${esc(starterText)}</p>`:""}${legVisits.length ? legVisits.map((visit) => `<div class="visit-row ${Number(visit.player_id) === Number(match.player_a_id) ? "visit-player-a" : "visit-player-b"}" data-visit-number="${Number(visit.visit_number || 0)}"><span class="visit-player-name">${Number(visit.player_id) === Number(match.player_a_id) ? esc(match.player_a_name) : esc(match.player_b_name)}</span><strong class="visit-score">${Number(visit.score)}</strong><span class="visit-remaining">${visit.is_bust ? "Bust" : `${Number(visit.remaining_after)} igjen`}</span></div>`).join("") : `<p class="muted">Ingen kastdetaljer lagret for dette leget.</p>`}</div>
          </article>`;
        }).join("") : `<p class="muted">Ingen leg-detaljer lagret for denne kampen.</p>`}
      </div>`;

    el.matchDetailContent.querySelector(".match-detail-close")?.addEventListener("click", () => el.matchDetailDialog.close?.());
    el.matchDetailContent.querySelectorAll(".leg-card-toggle").forEach((button) => button.addEventListener("click", () => {
      el.matchDetailContent.querySelector(`[data-leg-visits="${button.dataset.leg}"]`)?.classList.toggle("hidden");
    }));
  } catch (error) {
    el.matchDetailContent.innerHTML = `<div class="match-detail-head"><div><h2>Kunne ikke hente kampen</h2><p class="muted">${esc(error.message)}</p></div><button type="button" class="ghost match-detail-close">Lukk</button></div>`;
    el.matchDetailContent.querySelector(".match-detail-close")?.addEventListener("click", () => el.matchDetailDialog.close?.());
  }
}

function bindTournamentTabs() {
  document.querySelectorAll("[data-tournament-view]").forEach((button) => {
    if (button.dataset.bound === "1") return;
    button.dataset.bound = "1";
    button.addEventListener("click", () => {
      const target = button.dataset.tournamentView;
      document.querySelectorAll("[data-tournament-view]").forEach((item) => item.classList.toggle("active", item === button));
      document.querySelectorAll("[data-tournament-panel]").forEach((panel) => panel.classList.toggle("hidden", panel.dataset.tournamentPanel !== target));
    });
  });
}

function renderPortalLoadError(error) {
  const message = esc(error?.message || "Kunne ikke hente portaldata.");
  if (el.playerDirectory) el.playerDirectory.innerHTML = `<div class="mini-card"><p class="muted">${message}</p></div>`;
  if (el.eloTable && !el.eloTable.textContent.trim()) el.eloTable.innerHTML = `<div class="mini-card"><p class="muted">${message}</p></div>`;
  if (el.seasonStandings?.textContent.includes("Henter")) el.seasonStandings.innerHTML = `<div class="mini-card"><p class="muted">${message}</p></div>`;
  if (el.summaryList && !el.summaryList.textContent.trim()) el.summaryList.innerHTML = `<div class="mini-card"><p class="muted">${message}</p></div>`;
}

el.tableTournamentSelect?.addEventListener("change", loadTournamentTable);
document.querySelector('[data-statistics-view="players"]')?.addEventListener("click", () => {
  loadPlayerDirectoryData().catch(renderPortalLoadError);
});
document.querySelector('[data-statistics-view="tournament"]')?.addEventListener("click", () => {
  loadTournamentTable().catch(renderPortalLoadError);
});
document.querySelector('[data-statistics-view="mine"]')?.addEventListener("click", () => {
  loadMyMatches().catch(renderPortalLoadError);
});
el.clubSelect?.addEventListener("change", () => {
  state.clubId = Number(el.clubSelect.value || 0);
  directoryLoadedClubId = 0;
  showPlayerDirectory();
  setTimeout(() => loadPortalContent().catch(renderPortalLoadError), 0);
});
el.refreshButton?.addEventListener("click", () => setTimeout(() => {
  directoryLoadedClubId = 0;
  loadPortalContent().catch(renderPortalLoadError);
  const view = localStorage.getItem("bd:statisticsView") || "players";
  if (view === "players") loadPlayerDirectoryData(true).catch(renderPortalLoadError);
  if (view === "tournament") loadTournamentTable().catch(renderPortalLoadError);
  if (view === "mine") loadMyMatches().catch(() => {});
}, 0));
el.matchDetailDialog?.addEventListener("click", (event) => {
  if (event.target === el.matchDetailDialog) el.matchDetailDialog.close?.();
});

loadPortalContent().catch(renderPortalLoadError);
