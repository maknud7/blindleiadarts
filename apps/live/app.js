const API_ROOT = "../api/v1";
const params = new URLSearchParams(window.location.search);
const clubSlug = params.get("club") || "blindleia-dartklubb";

const el = Object.fromEntries([
  "standbyState", "standbyClock", "standbyDate", "standbyNext", "standbyNextName", "standbyNextWhen",
  "activeExperience", "checkinStage", "liveDashboard",
  "clubName", "tournamentName", "tournamentMeta", "connectionLabel", "progressCards", "boards",
  "queue", "results", "tables", "playoffSection", "playoffChampion", "playoff", "elo", "highlights", "updatedAt",
  "checkinCode", "checkinWindow", "checkinCount", "checkinProgressBar", "checkinProgressTrack",
  "checkinRosterCount", "checkinParticipants", "checkinRosterPage", "checkinLead", "checkinCodeLabel", "checkinCodeCard", "checkinUpdatedAt",
].map((id) => [id, document.getElementById(id)]));

const state = {
  payload: null, checkin: null, phase: "loading",
  clubId: Number(window.__BD_LIVE_CLUB__?.id || 0),
  socket: null, poll: null, realtime: null, connecting: false, reconnectTimer: null,
  realtimeRetryAt: 0, loading: false, refreshPending: false, checkinFetchedAt: 0,
  socketSubscribed: false, socketStartedAt: 0, lastSocketMessageAt: 0, lastPingAt: 0, lastFullRefreshAt: 0, scoreLoading: false,
  scorePatchesDuringRead: [], scoreHighWater: new Map(),
};

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#039;");
}
/**
 * Keep the full canonical name in title/aria-label; shorten only the TV label.
 * "Magnus Nicolai Flørenæs Knudsen" → "Magnus Knudsen".
 */
function shortLiveName(value, maxLength = 23) {
  const original = String(value || "").trim().replace(/\s+/g, " ");
  if (!original) return "Spiller";
  if (Array.from(original).length <= maxLength) return original;
  const words = original.split(" ");
  const start = words[0] || "";
  const last = words[words.length - 1] || "";
  const combined = words.length > 1 ? `${start} ${last}` : original;
  if (Array.from(combined).length <= maxLength) return combined;
  const initial = Array.from(start)[0] || "";
  const shortened = words.length > 1 ? `${initial}. ${last}` : original;
  if (Array.from(shortened).length <= maxLength) return shortened;
  return `${Array.from(shortened).slice(0, maxLength - 1).join("")}…`;
}

function asDate(value) {
  if (!value) return null;
  const date = new Date(String(value).replace(" ", "T"));
  return Number.isNaN(date.getTime()) ? null : date;
}
function formatDateTime(value) {
  const date = asDate(value);
  if (!date) return value ? String(value) : "";
  return new Intl.DateTimeFormat("nb-NO", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(date);
}
function formatTime(value) {
  const date = asDate(value);
  if (!date) return "";
  return new Intl.DateTimeFormat("nb-NO", { hour: "2-digit", minute: "2-digit" }).format(date);
}
function formatStandbyTournamentTime(value) {
  const date = asDate(value);
  if (!date) return "";
  return new Intl.DateTimeFormat("nb-NO", {
    weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit",
  }).format(date);
}
async function api(path) {
  // A hung request must release the shared refresh lock, including body reads.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${API_ROOT}${path}`, { cache: "no-store", signal: controller.signal });
    const payload = await response.json().catch(() => null);
    if (controller.signal.aborted) throw new Error("Forespørselen tok for lang tid");
    if (!response.ok || !payload?.ok) throw new Error(payload?.error?.message || `Forespørselen feilet (${response.status})`);
    return payload.data;
  } finally {
    clearTimeout(timeout);
  }
}

function updateStandbyClock() {
  const now = new Date();
  if (el.standbyClock) {
    el.standbyClock.textContent = new Intl.DateTimeFormat("nb-NO", {
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).format(now);
  }
  if (el.standbyDate) {
    const text = new Intl.DateTimeFormat("nb-NO", {
      weekday: "long", day: "numeric", month: "long", year: "numeric",
    }).format(now);
    el.standbyDate.textContent = text.charAt(0).toUpperCase() + text.slice(1);
  }
}
function renderStandby(live) {
  updateStandbyClock();
  const tournament = live?.tournament || null;
  const start = asDate(tournament?.start_at);
  const isPlanned = String(tournament?.status || "") === "draft" && start && start.getTime() > Date.now();

  if (!el.standbyNext) return;
  el.standbyNext.classList.toggle("hidden", !isPlanned);
  if (!isPlanned) return;

  el.standbyNextName.textContent = tournament?.name || "Turnering";
  el.standbyNextWhen.textContent = formatStandbyTournamentTime(tournament?.start_at);
}

function setPhase(phase) {
  if (state.phase === phase) return;
  state.phase = phase;
  document.body.classList.remove("phase-loading", "phase-standby", "phase-checkin", "phase-live");
  document.body.classList.add(`phase-${phase}`);
  el.standbyState?.classList.toggle("hidden", phase !== "standby");
  el.activeExperience?.classList.toggle("hidden", phase === "standby" || phase === "loading");
  el.checkinStage?.classList.toggle("hidden", phase !== "checkin");
  el.liveDashboard?.classList.toggle("hidden", phase !== "live");
  if (phase === "standby") document.title = "Blindleia Dartklubb";
  if (phase === "checkin") {
    state.checkinPageNextAt = Date.now() + CHECKIN_PAGE_MS;
    syncCheckinRosterPages();
  }
  if (phase === "live") {
    wallSceneState.manualSelection = false;
    showWallScene(canShowFullWall() ? "all" : "arena");
    syncWallAutoLayout();
  }
}

// The wall is an event display, not a dashboard to be read from 40 cm.
// Each scene uses the SAME canonical DOM and data sources. No duplicate
// renderers or fetches; board/group/ELO inner pagination keeps its own timing.
const WALL_SCENES = ["arena", "tables", "stats"];
const WALL_SCENE_MS = 18000;
const WALL_FULL_MIN_WIDTH = 1880;
const WALL_FULL_MIN_HEIGHT = 1030;
const wallSceneState = {
  current: "arena", paused: false, nextAt: Date.now() + WALL_SCENE_MS,
  manualSelection: false,
};

// TV overview is enabled only when there is enough *pixel space AND data fits*.
// The unusual tournament (more than four boards, two groups, or a playoff
// bracket) stays in scene rotation rather than quietly cropping information.
function canShowFullWall(payload = state.payload) {
  if (window.innerWidth < WALL_FULL_MIN_WIDTH || window.innerHeight < WALL_FULL_MIN_HEIGHT) return false;
  const boards = Array.isArray(payload?.boards) ? payload.boards : [];
  const activeBoards = boards.filter((board) => board.live_match);
  const visibleBoardCount = activeBoards.length || boards.length;
  const groups = Array.isArray(payload?.tables?.groups) ? payload.tables.groups : [];
  const maxGroupRows = Math.max(0, ...groups.map((group) => Array.isArray(group.rows) ? group.rows.length : 0));
  const hasPlayoff = Boolean(payload?.playoff?.playoff);
  return visibleBoardCount <= 4 && groups.length <= 2 && maxGroupRows <= 9 && !hasPlayoff;
}

function syncWallAutoLayout() {
  if (state.phase !== "live") return;
  if (el.liveDashboard?.dataset.tournamentStage && el.liveDashboard.dataset.tournamentStage !== "normal") return;
  const full = canShowFullWall();
  if (el.liveDashboard) el.liveDashboard.dataset.wallFullAvailable = full ? "true" : "false";
  if (!full && wallSceneState.current === "all") {
    showWallScene("arena");
  } else if (full && !wallSceneState.manualSelection && wallSceneState.current !== "all") {
    showWallScene("all");
  }
  updateWallSceneStatus();
}

window.addEventListener("resize", syncWallAutoLayout);

function showWallScene(name, { resetClock = true } = {}) {
  if (name !== "all" && !WALL_SCENES.includes(name)) return;
  wallSceneState.current = name;
  if (resetClock) wallSceneState.nextAt = Date.now() + WALL_SCENE_MS;
  if (el.liveDashboard) el.liveDashboard.dataset.wallScene = name;
  for (const button of document.querySelectorAll("#wallScenes [data-wall-target]")) {
    const selected = button.getAttribute("data-wall-target") === name;
    button.setAttribute("aria-pressed", selected ? "true" : "false");
  }
  updateWallSceneStatus();
}

function updateWallSceneStatus() {
  const label = document.getElementById("wallSceneStatus");
  const pause = document.getElementById("wallScenePause");
  if (label) {
    const seconds = Math.max(0, Math.ceil((wallSceneState.nextAt - Date.now()) / 1000));
    label.textContent = wallSceneState.current === "all"
      ? "Turneringsoversikt"
      : wallSceneState.paused ? "Automatisk rotasjon er pauset" : `Bytter visning om ${seconds} sek`;
  }
  if (pause) {
    pause.hidden = wallSceneState.current === "all";
    pause.textContent = wallSceneState.paused ? "Fortsett" : "Pause";
    pause.setAttribute("aria-pressed", wallSceneState.paused ? "true" : "false");
    pause.setAttribute("aria-label", wallSceneState.paused ? "Start automatisk rotasjon" : "Stopp automatisk rotasjon");
  }
}

document.getElementById("wallScenes")?.addEventListener("click", (event) => {
  const target = event.target?.closest?.("[data-wall-target]");
  if (target) {
    const requested = target.getAttribute("data-wall-target");
    if (requested === "all" && !canShowFullWall()) return;
    wallSceneState.manualSelection = true;
    showWallScene(requested);
    return;
  }
  if (event.target?.closest?.("#wallScenePause")) {
    wallSceneState.paused = !wallSceneState.paused;
    wallSceneState.nextAt = Date.now() + WALL_SCENE_MS;
    updateWallSceneStatus();
  }
});

window.setInterval(() => {
  if (state.phase !== "live" || el.liveDashboard?.classList.contains("hidden")) return;
  if (el.liveDashboard?.dataset.tournamentStage && el.liveDashboard.dataset.tournamentStage !== "normal") return;
  if (wallSceneState.current === "all") return;
  if (!wallSceneState.paused && Date.now() >= wallSceneState.nextAt) {
    const index = WALL_SCENES.indexOf(wallSceneState.current);
    showWallScene(WALL_SCENES[(index + 1) % WALL_SCENES.length]);
  } else {
    updateWallSceneStatus();
  }
}, 1000);

function sameLocalDay(value, reference = new Date()) {
  const date = asDate(value);
  if (!date) return false;
  return date.getFullYear() === reference.getFullYear()
    && date.getMonth() === reference.getMonth()
    && date.getDate() === reference.getDate();
}
function livePayloadIsRelevant(payload) {
  const status = String(payload?.tournament?.status || "");
  if (status === "in_progress" || status === "ready") return true;
  if (status !== "completed") return false;
  const finished = payload?.tournament?.end_at || payload?.tournament?.start_at;
  const date = asDate(finished);
  if (!date) return false;
  return sameLocalDay(date) || (Date.now() - date.getTime() >= 0 && Date.now() - date.getTime() <= 8 * 60 * 60 * 1000);
}

const CHECKIN_STATUS = {
  registered: { style: "pending", label: "Mangler innsjekk" },
  checked_in: { style: "checked", label: "Sjekket inn" },
  waitlisted: { style: "waitlisted", label: "Venteliste" },
};
const CHECKIN_WALL_QUERY = "(min-width: 1180px) and (min-height: 650px)";
const CHECKIN_PAGE_MS = 12000;

function checkinListPlayers(participants) {
  return participants
    .filter(player => Object.prototype.hasOwnProperty.call(CHECKIN_STATUS, player?.status))
    .slice()
    .sort((a,b) => String(a.display_name || "").localeCompare(String(b.display_name || ""), "nb-NO"));
}

function renderCheckinRoster(checkin, participants) {
  const key = String(checkin.tournament_id || checkin.tournament_name || "");
  if (state.checkinRosterKey !== key) {
    state.checkinRosterKey = key;
    state.checkinRosterPage = 0;
    state.checkinPageNextAt = Date.now() + CHECKIN_PAGE_MS;
  }
  const list = el.checkinParticipants;
  const players = checkinListPlayers(participants);
  const markup = players.length ? players.map(player => {
    const name = String(player.display_name || "Spiller");
    const status = CHECKIN_STATUS[player.status];
    return `<li class="checkin-player" data-status="${status.style}" title="${esc(name)}"><strong aria-label="${esc(name)}">${esc(name)}</strong><span class="checkin-player-status">${status.label}</span></li>`;
  }).join("") : '<li class="checkin-empty">Ingen påmeldte ennå.</li>';
  // Ordinary polling must not disturb the visible page or recreate its rows.
  if (list.dataset.rosterMarkup !== markup) {
    list.innerHTML = markup;
    list.dataset.rosterMarkup = markup;
  }
  if (state.phase === "checkin") syncCheckinRosterPages();
}

function checkinPageInfo(count, capacity, page, advance = false) {
  const size = Math.max(1, Math.floor(capacity));
  const total = Math.max(1, Math.ceil(count / size));
  const current = Math.min(Math.max(0, page || 0), total - 1);
  const selected = advance ? (current + 1) % total : current;
  return { page: selected, total, start: selected * size, end: Math.min(count, (selected + 1) * size) };
}

function checkinListLayout(count, width, height, rowHeight, gap, minColumnWidth, page, advance = false) {
  const maxRows = Math.max(1, Math.floor((height + gap + .5) / (rowHeight + gap)));
  const maxColumns = Math.max(1, Math.min(4, Math.floor((width + gap) / (minColumnWidth + gap))));
  const info = checkinPageInfo(count, maxRows * maxColumns, page, advance);
  const visible = info.end - info.start;
  // Balance columns while keeping every row comfortably readable. For a
  // small roster keep a single list, rather than reserving empty columns.
  const columns = Math.min(maxColumns, Math.max(visible > 7 ? 2 : 1, Math.ceil(visible / maxRows)));
  const rows = Math.max(1, Math.ceil(visible / columns));
  return { ...info, columns, rows };
}

function fitCheckinPlayerNames(players, tv) {
  // Keep first *and* last names readable even at the densest TV layout.
  // Measure as a group, then tighten only the names which actually overflow.
  const visible = players.filter(row => !row.hidden).map(row => {
    const label = row.querySelector?.("strong");
    return label ? { label, name: row.getAttribute("title") || label.textContent } : null;
  }).filter(Boolean);
  for (const {label,name} of visible) {
    if (label.textContent !== name) label.textContent = name;
    label.classList.remove("checkin-name-compact");
  }
  if (!tv) return;
  const overflows = label => label.scrollHeight > label.clientHeight + 1 || label.scrollWidth > label.clientWidth + 1;
  const compact = visible.filter(({label}) => overflows(label));
  for (const {label} of compact) label.classList.add("checkin-name-compact");
  for (const {label,name} of compact.filter(({label}) => overflows(label))) {
    label.textContent = shortLiveName(name, 22);
  }
}

function syncCheckinRosterPages(advance = false) {
  if (state.phase !== "checkin" || !el.checkinParticipants) return;
  const list = el.checkinParticipants;
  const label = el.checkinRosterPage;
  const players = [...list.querySelectorAll(".checkin-player")];
  const tv = window.matchMedia(CHECKIN_WALL_QUERY).matches;
  let info = checkinPageInfo(players.length, Math.max(1, players.length), 0);
  if (tv && list.clientHeight > 0 && list.clientWidth > 0) {
    const style = window.getComputedStyle(list);
    const rowHeight = parseFloat(style.gridAutoRows);
    const gap = parseFloat(style.rowGap) || 0;
    // Status labels remain visible alongside names; column minimum reflects
    // the same scaled typography used for actual rows.
    const minColumnWidth = Math.max(330, (parseFloat(style.fontSize) || 16) * 17);
    if (Number.isFinite(rowHeight) && rowHeight > 0) {
      info = checkinListLayout(players.length, list.clientWidth, list.clientHeight, rowHeight, gap, minColumnWidth, state.checkinRosterPage, advance);
      list.style.setProperty("--ci-columns", String(info.columns));
      list.style.setProperty("--ci-visible-rows", String(info.rows));
      const availableRowHeight = (list.clientHeight - gap * (info.rows - 1)) / info.rows;
      list.style.setProperty("--ci-display-row-height", `${Math.max(rowHeight,Math.min(rowHeight * 1.35, availableRowHeight))}px`);
    }
  } else {
    list.style.removeProperty("--ci-columns");
    list.style.removeProperty("--ci-visible-rows");
    list.style.removeProperty("--ci-display-row-height");
  }
  state.checkinRosterPage = info.page;
  players.forEach((row,index) => { row.hidden = index < info.start || index >= info.end; });
  const layoutKey = [tv,list.clientWidth,list.clientHeight,info.columns,info.rows,info.start,info.end].join(":");
  if (state.checkinNameLayoutKey !== layoutKey || state.checkinNameLayoutMarkup !== list.dataset.rosterMarkup) {
    state.checkinNameLayoutKey = layoutKey;
    state.checkinNameLayoutMarkup = list.dataset.rosterMarkup;
    fitCheckinPlayerNames(players, tv);
  }
  if (label) label.textContent = info.total > 1 ? `Side ${info.page + 1} av ${info.total} · bytter automatisk` : "";
}

window.addEventListener("resize", () => syncCheckinRosterPages());
window.setInterval(() => {
  if (state.phase !== "checkin" || Date.now() < (state.checkinPageNextAt || 0)) return;
  syncCheckinRosterPages(true);
  state.checkinPageNextAt = Date.now() + CHECKIN_PAGE_MS;
}, 1000);

function renderCheckin(data) {
  const checkin = data?.active ? data.checkin : null;
  if (!checkin) return false;
  const usesCode = checkin.method !== "admin_only" && Boolean(checkin.code);
  state.checkin = checkin;
  state.checkinFetchedAt = Date.now();
  state.payload = null;

  const total = Math.max(0, Number(checkin.participant_count || 0));
  const checkedIn = Math.max(0, Number(checkin.checked_in_count || 0));
  const participants = Array.isArray(checkin.participants) ? checkin.participants : [];
  const progress = total > 0 ? Math.min(100, Math.round((checkedIn / total) * 100)) : 0;

  el.tournamentName.textContent = checkin.tournament_name || "Turnering";
  const start = formatDateTime(checkin.start_at);
  el.tournamentMeta.textContent = start ? `Innsjekk · ${start}` : "Innsjekk";
  el.connectionLabel.textContent = "Innsjekk åpen";
  el.checkinLead.textContent = usesCode
    ? checkin.method === "admin_or_code"
      ? "Åpne Min side og bruk koden, eller sjekk inn hos turneringsleder."
      : "Åpne Min side og bruk koden for å sjekke inn."
    : checkin.code_missing
      ? "Innsjekkingskoden er ikke tilgjengelig. Ta kontakt med turneringsleder."
      : "Sjekk inn hos turneringsleder.";
  el.checkinCodeCard?.classList.toggle("admin-only", !usesCode);
  el.checkinCodeLabel.textContent = usesCode ? "Innsjekkingskode" : "Slik sjekker du inn";
  el.checkinCode.textContent = usesCode ? checkin.code : "Hos turneringsleder";
  if (el.checkinUpdatedAt) {
    el.checkinUpdatedAt.dataset.stale = "0";
    el.checkinUpdatedAt.textContent = `Oppdatert kl. ${new Intl.DateTimeFormat("nb-NO", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(state.checkinFetchedAt))}`;
  }
  const startTime = formatTime(checkin.start_at);
  el.checkinWindow.textContent = startTime ? `kl. ${startTime}` : "Ikke angitt";
  el.checkinCount.textContent = `${checkedIn} / ${total}`;
  el.checkinProgressBar.style.width = `${progress}%`;
  el.checkinProgressTrack?.setAttribute("aria-valuenow", String(progress));
  const waitlisted = Math.max(0, Number(checkin.waitlisted_count ?? participants.filter(player => player.status === "waitlisted").length));
  el.checkinRosterCount.textContent = `${total} påmeldte${waitlisted ? ` · ${waitlisted} på venteliste` : ""}`;
  renderCheckinRoster(checkin, participants);
  document.title = `${checkin.tournament_name || "Blindleia Darts"} · Innsjekk`;
  return true;
}

function markCheckinRefreshProblem() {
  if (state.phase !== "checkin") return;
  const last = state.checkinFetchedAt
    ? new Intl.DateTimeFormat("nb-NO", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(state.checkinFetchedAt))
    : "ukjent";
  if (el.checkinUpdatedAt) {
    el.checkinUpdatedAt.dataset.stale = "1";
    el.checkinUpdatedAt.textContent = `Oppdatering forsinket – siste bekreftede oppmøte kl. ${last}`;
  }
  if (el.connectionLabel) el.connectionLabel.textContent = "Oppdatering forsinket";
}

function renderProgress(progress = {}) {
  const cards = [
    ["Ferdige", `${Number(progress.completed || 0)}/${Number(progress.total || 0)}`],
    ["Pågår", Number(progress.in_progress || 0)],
    ["Kalt opp", Number(progress.assigned || 0)],
    ["I kø", Number(progress.pending || 0)],
    ["Fremdrift", `${Number(progress.percent || 0).toFixed(0)}%`],
  ];
  el.progressCards.innerHTML = cards.map(([label, value]) => `<div class="stat-card"><small>${esc(label)}</small><strong>${esc(value)}</strong></div>`).join("");
}

let lastBoardsMarkup = null;
function paintBoardsIfChanged(markup) {
  // A 3s read must not recreate the wall's cards/scroll/rotation when scores
  // are unchanged. Board layout is controlled by its independent 6s timer.
  if (markup === lastBoardsMarkup && el.boards.firstElementChild) return;
  lastBoardsMarkup = markup;
  el.boards.innerHTML = markup;
}
function renderBoards(boards = []) {
  if (!boards.length) {
    paintBoardsIfChanged(`<div class="empty">Ingen skiver er koblet til turneringen ennå.</div>`);
    return;
  }
  const markup = boards.map((board) => {
    const match = board.live_match;
    if (!match) return `<article class="board-card idle"><div class="board-top"><span class="board-number">Skive ${Number(board.board_number)}</span><span class="badge">Ledig</span></div><p class="muted">Venter på neste kamp.</p></article>`;
    const playing = match.status === "in_progress";
    const aActive = Number(match.current_player_id) === Number(match.player_a.id);
    const bActive = Number(match.current_player_id) === Number(match.player_b.id);
    const showLegScore = Number(match.best_of_legs || 1) > 1;
    return `<article class="board-card">
      <div class="board-top"><span class="board-number">Skive ${Number(board.board_number)}</span><span class="badge ${playing ? "live" : ""}">${playing ? "LIVE" : "Klar"}</span></div>
      <div class="players">
        <div class="player-line ${aActive ? "active" : ""}"><strong title="${esc(match.player_a.display_name)}" aria-label="${esc(match.player_a.display_name)}">${esc(shortLiveName(match.player_a.display_name))}</strong><span class="remaining">${Number(match.player_a.remaining)}</span><span class="legs">${showLegScore ? Number(match.player_a.legs_won) : ""}</span></div>
        <div class="player-line ${bActive ? "active" : ""}"><strong title="${esc(match.player_b.display_name)}" aria-label="${esc(match.player_b.display_name)}">${esc(shortLiveName(match.player_b.display_name))}</strong><span class="remaining">${Number(match.player_b.remaining)}</span><span class="legs">${showLegScore ? Number(match.player_b.legs_won) : ""}</span></div>
      </div>
      <div class="round">${esc(match.round_label || match.bracket_label || "Kamp")}${match.leg_number ? ` · Leg ${Number(match.leg_number)}` : ""} · Best av ${Number(match.best_of_legs)}</div>
    </article>`;
  }).join("");
  paintBoardsIfChanged(markup);
}

function renderQueue(items = []) {
  el.queue.dataset.count = String(items.length);
  el.queue.innerHTML = items.length ? items.map((match) => `<div class="list-row"><div><strong title="${esc(match.player_a_name)} – ${esc(match.player_b_name)}" aria-label="${esc(match.player_a_name)} mot ${esc(match.player_b_name)}">${esc(shortLiveName(match.player_a_name))} – ${esc(shortLiveName(match.player_b_name))}</strong><small>${esc(match.round_label || match.bracket_label || "Kamp")}</small></div><span class="badge">venter</span></div>`).join("") : `<div class="empty">Ingen kamper venter.</div>`;
}
function renderResults(items = []) {
  el.results.dataset.count = String(items.length);
  el.results.innerHTML = items.length ? items.map((match) => `<div class="list-row"><div><strong title="${esc(match.winner_name || "Ferdig")}">${esc(shortLiveName(match.winner_name || "Ferdig"))}</strong><small title="${esc(match.player_a_name)} – ${esc(match.player_b_name)}">${esc(shortLiveName(match.player_a_name))} – ${esc(shortLiveName(match.player_b_name))} · ${esc(match.round_label || match.bracket_label || "Kamp")}</small></div><span class="result-score">${Number(match.legs_a || 0)}–${Number(match.legs_b || 0)}</span></div>`).join("") : `<div class="empty">Ingen ferdige kamper ennå.</div>`;
}
function renderTables(data = {}) {
  const groups = data.groups || [];
  el.tables.innerHTML = groups.length ? groups.map((group) => `<article class="table-card"><h3>${esc(group.name)}</h3><div class="table-scroll"><table class="portal-table"><thead><tr><th>#</th><th>Spiller</th><th>K</th><th>V</th><th>U</th><th>T</th><th>Leg</th><th>P</th></tr></thead><tbody>${(group.rows || []).map((row) => `<tr><td>${Number(row.position)}</td><td><strong title="${esc(row.display_name)}" aria-label="${esc(row.display_name)}">${esc(shortLiveName(row.display_name))}</strong></td><td>${Number(row.played)}</td><td>${Number(row.wins)}</td><td>${Number(row.draws)}</td><td>${Number(row.losses)}</td><td>${Number(row.leg_diff) >= 0 ? "+" : ""}${Number(row.leg_diff)}</td><td><strong>${Number(row.points)}</strong></td></tr>`).join("")}</tbody></table></div></article>`).join("") : `<div class="empty">Tabellen kommer når kampene er i gang.</div>`;
}
function playoffStatus(node) {
  const status = String(node.status || "");
  if (status === "in_progress") return "LIVE";
  if (status === "assigned") return node.board_number ? `Skive ${Number(node.board_number)}` : "Kalt opp";
  if (status === "pending" || status === "ready") return "Venter";
  if (status === "completed") return "Ferdig";
  if (status === "bye") return "Bye";
  return "Venter";
}
function renderPlayoff(data) {
  if (!data?.playoff) {
    el.playoffSection?.classList.add("hidden");
    return;
  }
  el.playoffSection?.classList.remove("hidden");
  el.playoffChampion.textContent = data.playoff.champion_name ? `🏆 ${data.playoff.champion_name}` : `${Number(data.entries?.length || 0)} kvalifiserte`;
  el.playoff.innerHTML = (data.rounds || []).map((round) => `<section class="live-bracket-round"><h3>${esc(round.label)}</h3><div class="live-bracket-matches">${(round.nodes || []).map((node) => `<article class="live-bracket-match">
    <div class="live-bracket-player ${Number(node.winner_player_id) === Number(node.player_a_id) ? "winner" : ""}">${node.player_a_name ? esc(shortLiveName(node.player_a_name)) : "Venter …"}</div>
    <div class="live-bracket-player ${Number(node.winner_player_id) === Number(node.player_b_id) ? "winner" : ""}">${node.player_b_name ? esc(shortLiveName(node.player_b_name)) : "Venter …"}</div>
    <small>${esc(playoffStatus(node))}</small>
  </article>`).join("")}</div></section>`).join("");
}
function renderElo(rows = []) {
  el.elo.innerHTML = rows.length ? rows.map((row) => `<div class="list-row"><span class="rank">#${Number(row.position)}</span><div><strong title="${esc(row.display_name)}" aria-label="${esc(row.display_name)}">${esc(shortLiveName(row.display_name))}</strong><small>${Number(row.elo_matches_played || 0)} ELO-kamper</small></div><span class="rating">${Number(row.elo_rating || 1000).toFixed(1)}</span></div>`).join("") : `<div class="empty">Ingen ELO-data.</div>`;
}
function renderHighlights(highlights = {}) {
  const items = [
    ["Høy checkout", Number(highlights.highest_checkout || 0)],
    ["180", Number(highlights.score_180 || 0)],
    ["Beste snitt", Number(highlights.best_average || 0).toFixed(2)],
  ];
  el.highlights.innerHTML = items.map(([label, value]) => `<div class="highlight"><small>${esc(label)}</small><strong>${esc(value)}</strong></div>`).join("");
}
function render(payload) {
  state.payload = payload;
  state.checkin = null;
  state.lastCheckinRosterMarkup = null;
  el.clubName.textContent = payload.club?.name || "Blindleia Dartklubb";
  el.tournamentName.textContent = payload.tournament?.name || "Live";
  const status = String(payload.tournament?.status || "");
  const statusText = status === "in_progress" ? "Pågår" : status === "completed" ? "Ferdig" : status === "ready" ? "Klar til start" : "";
  el.tournamentMeta.textContent = `${statusText}${payload.tournament?.start_at ? ` · ${formatDateTime(payload.tournament.start_at)}` : ""}`;
  el.connectionLabel.textContent = status === "completed" ? "Ferdig" : status === "ready" ? "Klar til start" : "Live";
  el.updatedAt.textContent = `Oppdatert ${new Intl.DateTimeFormat("nb-NO", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date())}`;
  renderProgress(payload.progress);
  renderBoards(payload.boards);
  renderQueue(payload.next_matches);
  renderResults(payload.recent_results);
  renderTables(payload.tables);
  renderPlayoff(payload.playoff);
  renderElo(payload.elo);
  renderHighlights(payload.highlights);
  syncWallAutoLayout();
  document.title = `${payload.tournament?.name || "Blindleia Darts"} · Live`;
}

// Decimal strings preserve exact database IDs on every browser.
function scoreId(value) {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null;
  const id = String(value ?? "");
  return /^[1-9][0-9]*$/.test(id) ? id : null;
}
function applyLiveScorePatch(payload, patch) {
  if (!payload || !patch || typeof patch !== "object") return "unknown";
  const matchId = scoreId(patch.match_id), legId = scoreId(patch.leg_id);
  const visitId = scoreId(patch.visit_id);
  const previous = patch.previous_visit_id === null ? null : scoreId(patch.previous_visit_id);
  const a = scoreId(patch.player_a_id), b = scoreId(patch.player_b_id), current = scoreId(patch.current_player_id);
  if (!matchId || !legId || !visitId || !a || !b || a === b || ![a,b].includes(current) ||
      (patch.previous_visit_id !== null && !previous) ||
      (previous && BigInt(previous) >= BigInt(visitId)) ||
      ![patch.remaining_a,patch.remaining_b].every(value => Number.isInteger(value) && value >= 2 && value <= 501)) return "unknown";
  const board = (payload.boards || []).find(item => scoreId(item.live_match?.id) === matchId);
  const match = board?.live_match;
  if (!match || match.status !== "in_progress" || scoreId(match.leg_id) !== legId ||
      scoreId(match.player_a?.id) !== a || scoreId(match.player_b?.id) !== b ||
      !Object.prototype.hasOwnProperty.call(match,"last_visit_id")) return "unknown";
  const last = match.last_visit_id === null ? null : scoreId(match.last_visit_id);
  if (match.last_visit_id !== null && !last) return "unknown";
  if (last && BigInt(last) >= BigInt(visitId)) return "stale";
  if (last !== previous) return "unknown";
  match.player_a.remaining = patch.remaining_a;
  match.player_b.remaining = patch.remaining_b;
  match.current_player_id = current;
  match.last_visit_id = visitId;
  return "applied";
}

function paintLiveScores() {
  renderBoards(state.payload.boards);
  renderPlayoff(state.payload.playoff);
  el.updatedAt.textContent = `Oppdatert ${new Intl.DateTimeFormat("nb-NO", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date())}`;
}

function receiveLiveScorePatch(patch) {
  if (state.phase !== "live" || !state.payload) return false;
  const key = scoreId(patch?.match_id);
  const id = scoreId(patch?.visit_id);
  if (!key || !id) return false;
  const highWater = state.scoreHighWater.get(key);
  // A duplicated or late packet cannot resurrect a visit that was undone.
  if (highWater && BigInt(id) <= BigInt(highWater)) return true;
  const outcome = applyLiveScorePatch(state.payload, patch);
  if (outcome === "unknown") return false;
  if (outcome === "applied") {
    state.scoreHighWater.set(key,id);
    if (state.loading) state.scorePatchesDuringRead.push(patch);
    paintLiveScores();
  }
  return true;
}

async function load(fromRealtime = false) {
  if (state.loading) {
    // A score may be committed after the in-flight read took its snapshot.
    // Coalesce all such events into one immediate follow-up, never parallel reads.
    if (fromRealtime) state.refreshPending = true;
    return;
  }
  state.loading = true;
  state.scorePatchesDuringRead = [];
  try {
    const [liveResult, checkinResult] = await Promise.allSettled([
      api(`/public/clubs/${encodeURIComponent(clubSlug)}/live`),
      api(`/public/check-in-display?club_slug=${encodeURIComponent(clubSlug)}`),
    ]);
    const checkin = checkinResult.status === "fulfilled" ? checkinResult.value : null;
    const live = liveResult.status === "fulfilled" ? liveResult.value : null;
    state.clubId = Number(live?.club?.id || checkin?.club?.id || state.clubId || 0);

    // A transient failed poll must never turn an active Live/check-in display
    // into standby. The display timelines (board 6s, groups/ELO 20s) own their
    // own clocks and must not be restarted by 3s data refresh failures.
    if (state.phase === "checkin" && checkinResult.status === "rejected") { markCheckinRefreshProblem(); return; }
    if (state.phase === "checkin" && liveResult.status === "rejected" && !checkin?.active) { markCheckinRefreshProblem(); return; }
    if (state.phase === "live" && liveResult.status === "rejected" && !checkin?.active) {
      el.connectionLabel.textContent = "Oppdatering forsinket";
      return;
    }

    if (checkin?.active && renderCheckin(checkin)) {
      setPhase("checkin");
      return;
    }
    if (live && livePayloadIsRelevant(live)) {
      // A slower GET may contain the state before an already-painted event.
      for (const patch of state.scorePatchesDuringRead) {
        if (applyLiveScorePatch(live, patch) === "unknown") state.refreshPending = true;
      }
      state.lastFullRefreshAt = Date.now();
      const activeIds = new Set((live.boards || []).map(board => scoreId(board.live_match?.id)));
      for (const key of state.scoreHighWater.keys()) if (!activeIds.has(key)) state.scoreHighWater.delete(key);
      for (const board of live.boards || []) {
        const key = scoreId(board.live_match?.id), id = scoreId(board.live_match?.last_visit_id);
        if (key && id && (!state.scoreHighWater.has(key) || BigInt(id) > BigInt(state.scoreHighWater.get(key)))) state.scoreHighWater.set(key,id);
      }
      render(live);
      setPhase("live");
      return;
    }

    state.payload = null;
    state.checkin = null;
    renderStandby(live);
    setPhase("standby");
  } finally {
    state.loading = false;
    state.scorePatchesDuringRead = [];
    // Legacy slug routes may only discover the club ID after the first live read.
    startRealtime().catch(() => undefined);
    if (state.refreshPending) {
      state.refreshPending = false;
      load(true).catch(() => undefined);
    }
  }
}
async function realtimeConfig() {
  if (state.realtime) return state.realtime;
  if (Date.now() < state.realtimeRetryAt) return null;
  try {
    const config = await api("/realtime/config");
    if (config?.enabled && config.websocket_url) state.realtime = config;
    else state.realtimeRetryAt = Date.now() + 30000;
    return config;
  } catch {
    state.realtimeRetryAt = Date.now() + 30000;
    return null;
  }
}
function retireRealtime(socket, closeSocket = false) {
  if (state.socket !== socket) return;
  // Don't wait for an unresponsive socket to deliver its own close event.
  state.socket = null;
  state.socketSubscribed = false;
  state.socketStartedAt = 0;
  state.realtime = null;
  if (closeSocket) {
    try { socket.close(); } catch { /* already closed */ }
  }
  if (state.phase === "live") el.connectionLabel.textContent = "Oppdaterer";
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    startRealtime().catch(() => undefined);
  }, 2500);
  // Use the canonical snapshot immediately while reconnecting.
  load(true).catch(() => undefined);
}
function checkSocketHealth(now = Date.now()) {
  const socket = state.socket;
  if (!socket) return;
  if (!state.socketSubscribed) {
    // Both an unopened socket and an unanswered subscribe can get stuck.
    if (now - state.socketStartedAt >= 10000) retireRealtime(socket, true);
    return;
  }
  if (now - state.lastSocketMessageAt > 25000) retireRealtime(socket, true);
  else if (now - state.lastPingAt >= 9000) {
    state.lastPingAt = now;
    try { socket.send(JSON.stringify({type:"ping"})); }
    catch { retireRealtime(socket, true); }
  }
}
function resumeLive() {
  checkSocketHealth();
  load(true).catch(() => undefined);
  startRealtime().catch(() => undefined);
}
async function loadLiveScore() {
  if (state.scoreLoading || state.phase !== "live" || !state.payload) return;
  state.scoreLoading = true;
  try {
    const fast = await api("/public/clubs/" + encodeURIComponent(clubSlug) + "/live/score");
    if (state.phase !== "live" || !state.payload) return;
    if (scoreId(fast?.tournament?.id) !== scoreId(state.payload?.tournament?.id)) {
      load(true).catch(() => undefined);
      return;
    }
    const currentByMatch = new Map((state.payload.boards || [])
      .map(board => [scoreId(board.live_match?.id), board.live_match])
      .filter(([id]) => id));
    const protectedMatches = new Set();
    const boards = (fast.boards || []).map(board => {
      const incoming = board.live_match;
      const existing = currentByMatch.get(scoreId(incoming?.id));
      if (!incoming || !existing) return board;
      const oldId = scoreId(existing.last_visit_id);
      const newId = scoreId(incoming.last_visit_id);
      if (oldId && (!newId || BigInt(oldId) > BigInt(newId))) {
        protectedMatches.add(scoreId(existing.id));
        return { ...board, live_match: existing };
      }
      return board;
    });
    state.payload.boards = boards;
    for (const board of boards) {
      const matchId = scoreId(board.live_match?.id);
      const visitId = scoreId(board.live_match?.last_visit_id);
      if (matchId && visitId && !protectedMatches.has(matchId)) state.scoreHighWater.set(matchId, visitId);
    }
    renderBoards(boards);
    el.updatedAt.textContent = "Oppdatert " + new Intl.DateTimeFormat("nb-NO", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date());
    el.connectionLabel.textContent = "Live";
  } catch {
    if (state.phase === "live") el.connectionLabel.textContent = "Oppdatering forsinket";
  } finally {
    state.scoreLoading = false;
  }
}

function startPolling() {
  if (state.poll) return;
  state.poll = setInterval(() => {
    const now = Date.now();
    checkSocketHealth(now);
    if (state.phase === "live") {
      loadLiveScore().catch(() => undefined);
      if (now - state.lastFullRefreshAt >= 30000) load().catch(() => undefined);
      return;
    }
    load().catch(() => undefined);
  }, 2000);
}
async function startRealtime() {
  // Keep the 3-second fallback; standby and check-in must work even without WS.
  startPolling();
  const clubId = state.clubId;
  if (!clubId || state.socket || state.connecting || state.reconnectTimer) return;
  state.connecting = true;
  try {
    const config = await realtimeConfig();
    if (!config?.enabled || !config.websocket_url) return;
    const socket = new WebSocket(config.websocket_url);
    state.socket = socket;
    state.socketStartedAt = Date.now();
    socket.addEventListener("open", () => {
      if (state.socket !== socket) return;
      state.socketStartedAt = Date.now();
      state.lastSocketMessageAt = Date.now();
      state.lastPingAt = Date.now();
      try { socket.send(JSON.stringify({ type: "subscribe", channels: [`club:${clubId}`] })); }
      catch { retireRealtime(socket, true); }
    });
    socket.addEventListener("message", (event) => {
      try {
        if (state.socket !== socket) return;
        const message = JSON.parse(event.data);
        state.lastSocketMessageAt = Date.now();
        if (message?.type === "subscribed" && message.channels?.includes(`club:${clubId}`)) {
          if (!state.socketSubscribed) {
            state.socketSubscribed = true;
            // Reconcile after the subscription is confirmed: no read-to-subscribe gap.
            load(true).catch(() => undefined);
          }
          return;
        }
        if (message?.type !== "event" || message?.event !== "snapshot") return;
        if (message.payload?.score_patch && receiveLiveScorePatch(message.payload.score_patch)) return;
        // Structural changes and old clients still use the canonical read path.
        // Do not replay pre-invalidation patches across an undo/correction.
        if (!message.payload?.score_patch) state.scorePatchesDuringRead = [];
        // A complete legacy snapshot can be painted immediately, but never
        // race an older in-flight GET or bypass an active check-in screen.
        const live = message?.payload?.live || null;
        if (!state.loading && state.phase === "live" && live && livePayloadIsRelevant(live) && state.scoreHighWater.size === 0) {
          render(live);
          return;
        }
        // Backend v2 sends refresh signals, not complete live snapshots.
        load(true).catch(() => undefined);
      } catch { /* ignore malformed event */ }
    });
    socket.addEventListener("close", () => retireRealtime(socket));
    socket.addEventListener("error", () => retireRealtime(socket, true));
  } catch {
    state.realtimeRetryAt = Date.now() + 30000;
  } finally {
    state.connecting = false;
  }
}

updateStandbyClock();
window.addEventListener("online", () => {
  state.realtimeRetryAt = 0;
  resumeLive();
});
window.addEventListener("pageshow", (event) => { if (event.persisted) resumeLive(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) resumeLive(); });
setInterval(updateStandbyClock, 1000);
startPolling();
load().catch(() => { renderStandby(null); setPhase("standby"); });
startRealtime().catch(() => undefined);
