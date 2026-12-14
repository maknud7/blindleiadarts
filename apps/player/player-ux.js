const PLAYER_UX_API = "../api/v1";

function pxToken() { return localStorage.getItem("bd:token") || ""; }
function pxClubId() { return Number(document.getElementById("clubSelect")?.value || localStorage.getItem("bd:playerClubId") || 0); }
function pxEsc(value) { return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;"); }
function pxSafeUrl(value) {
  if (!value) return "";
  try {
    const url = new URL(String(value), window.location.href);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch { return ""; }
}
function pxMoney(value) {
  const amount = Number(value || 0);
  return new Intl.NumberFormat("nb-NO", { maximumFractionDigits: Number.isInteger(amount) ? 0 : 2 }).format(amount) + " kr";
}

async function pxApi(path, auth = false) {
  const headers = {};
  if (auth && pxToken()) headers.Authorization = `Bearer ${pxToken()}`;
  const response = await fetch(`${PLAYER_UX_API}${path}`, { headers, cache: "no-store" });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.ok) throw new Error(payload?.error?.message || `Forespørselen feilet (${response.status})`);
  return payload.data;
}

function normalizePlayerNavigation() {
  const nav = document.querySelector(".portal-nav.portal-menu");
  if (!nav) return;
  nav.querySelector('a[href="#summaries"]')?.remove();
  if (!nav.querySelector('a[href="#profile"]')) {
    const link = document.createElement("a");
    link.href = "#profile";
    link.dataset.portalNav = "1";
    link.textContent = "Min profil";
    const admin = document.getElementById("adminPortalLink");
    if (admin) nav.insertBefore(link, admin); else nav.appendChild(link);
  }

  const homeSections = [...document.querySelectorAll('section[data-portal-section="home"]')];
  const accountSection = homeSections.find((section) => section.querySelector("#loginForm"));
  if (accountSection) {
    accountSection.dataset.portalSection = "profile";
    accountSection.classList.add("player-profile-intro");
  }
  const member = document.getElementById("memberAccountSection");
  if (member) member.dataset.portalSection = "profile";
  const summaries = document.getElementById("summaries");
  if (summaries) summaries.dataset.portalSection = "tournaments";
}

function ensureNowCard() {
  if (document.getElementById("playerNowCard")) return;
  const nav = document.querySelector(".portal-nav.portal-menu");
  if (!nav) return;
  const card = document.createElement("section");
  card.id = "playerNowCard";
  card.dataset.portalSection = "home";
  card.className = "card player-now-card";
  card.innerHTML = `
    <div class="player-now-head">
      <div><p class="eyebrow" id="playerNowEyebrow">Hjem</p><h2 id="playerNowTitle">Oversikt</h2><p id="playerNowHint" class="muted player-now-hint">Det viktigste neste steget vises her.</p></div>
      <span id="playerNowStatus" class="player-now-status">Laster</span>
    </div>
    <div id="playerNowBody" class="player-now-main"><p class="muted">Henter det som er viktigst for deg nå …</p></div>`;
  nav.insertAdjacentElement("afterend", card);
}

function parseDate(value) {
  if (!value) return null;
  const date = new Date(String(value).replace(" ", "T"));
  return Number.isNaN(date.getTime()) ? null : date;
}

function fmtDate(value) {
  const date = parseDate(value);
  if (!date) return value ? String(value) : "";
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  if (sameDay) return `I dag ${new Intl.DateTimeFormat("nb-NO", { hour: "2-digit", minute: "2-digit" }).format(date)}`;
  return new Intl.DateTimeFormat("nb-NO", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(date);
}

function findTournament(tournaments, id) {
  return tournaments.find((item) => Number(item.id) === Number(id)) || null;
}

function isTournamentRelevant(tournament, registrationStatus = "") {
  if (!tournament) return false;
  const status = String(tournament.tournament_status || tournament.status || "").toLowerCase();
  if (["completed", "archived", "cancelled", "canceled"].includes(status)) return false;
  if (status === "in_progress") return true;

  const liveRegistration = ["checked_in", "paused", "eliminated"].includes(String(registrationStatus).toLowerCase());
  if (liveRegistration && ["ready", "in_progress"].includes(status)) return true;

  const now = Date.now();
  const start = parseDate(tournament.start_at)?.getTime() ?? null;
  const end = parseDate(tournament.end_at)?.getTime() ?? null;
  if (end !== null && end < now) return false;
  if (end !== null && end >= now && (start === null || start <= now)) return true;

  if (start === null) return !liveRegistration || ["ready", "in_progress"].includes(status);
  const graceMs = 18 * 60 * 60 * 1000;
  return start >= now - graceMs;
}

function bestRegistration(registrations, tournaments) {
  const priority = { paused: 0, checked_in: 1, registered: 2, waitlisted: 3, eliminated: 4, withdrawn: 9, no_show: 9 };
  return [...registrations]
    .filter((item) => {
      const regStatus = String(item.status || "");
      if (!(regStatus in priority) || priority[regStatus] >= 9) return false;
      const tournament = findTournament(tournaments, item.tournament_id) || item;
      return isTournamentRelevant(tournament, regStatus);
    })
    .sort((a, b) => {
      const pa = priority[String(a.status)] ?? 5;
      const pb = priority[String(b.status)] ?? 5;
      const ta = findTournament(tournaments, a.tournament_id) || a;
      const tb = findTournament(tournaments, b.tournament_id) || b;
      const active = t => ["ready","in_progress"].includes(String(t.tournament_status || t.status));
      if(active(ta)!==active(tb))return Number(active(tb))-Number(active(ta));
      const today = homeDay(new Date());
      const todayA = homeDay(ta.start_at) === today, todayB = homeDay(tb.start_at) === today;
      if(todayA!==todayB)return Number(todayB)-Number(todayA);
      if (pa !== pb) return pa - pb;
      return (parseDate(ta?.start_at)?.getTime() ?? Number.MAX_SAFE_INTEGER) - (parseDate(tb?.start_at)?.getTime() ?? Number.MAX_SAFE_INTEGER);
    })[0] || null;
}

function bestOpenTournament(tournaments) {
  return [...tournaments]
    .filter((item) => String(item.registration_state) === "open" && isTournamentRelevant(item))
    .sort((a, b) => (parseDate(a.start_at)?.getTime() ?? Number.MAX_SAFE_INTEGER) - (parseDate(b.start_at)?.getTime() ?? Number.MAX_SAFE_INTEGER))[0] || null;
}

function bestUpcomingTournament(tournaments) {
  const now = Date.now();
  return [...tournaments]
    .filter((item) => {
      const status = String(item.status || "").toLowerCase();
      const start = parseDate(item.start_at)?.getTime() ?? null;
      return !["completed", "archived", "cancelled", "canceled"].includes(status) && start !== null && start >= now;
    })
    .sort((a, b) => (parseDate(a.start_at)?.getTime() ?? Number.MAX_SAFE_INTEGER) - (parseDate(b.start_at)?.getTime() ?? Number.MAX_SAFE_INTEGER))[0] || null;
}

function playerMatch(matchCalls, playerId) {
  if (!playerId) return null;
  const priority = { in_progress: 0, assigned: 1, pending: 2 };
  return [...(matchCalls || [])]
    .filter((match) => ["in_progress", "assigned", "pending"].includes(String(match.status))
      && (Number(match.player_a_id) === Number(playerId) || Number(match.player_b_id) === Number(playerId)))
    .sort((a, b) => (priority[String(a.status)] ?? 9) - (priority[String(b.status)] ?? 9) || Number(a.id) - Number(b.id))[0] || null;
}

function opponentName(match, playerId) {
  if (!match) return "Motstander";
  return Number(match.player_a_id) === Number(playerId) ? match.player_b_name : match.player_a_name;
}

function boardName(match) {
  if (!match) return "";
  const board = Number(match.board_number || 0);
  if (board > 0) return `Skive ${board}`;
  if (match.kiosk_name) return String(match.kiosk_name);
  if (match.kiosk_code) return `Kiosk ${match.kiosk_code}`;
  return "Skive ikke satt";
}

function matchContext(match) {
  return [...new Set([match?.round_label, match?.bracket_label].filter(Boolean).map(String))].join(" · ");
}

function go(hash) { window.location.hash = hash; }
function goTournament(id, scope = "club", filter = "upcoming") {
  const tournamentId=Number(id||0);
  window.__bdHomeTournamentRequest={id:Number.isSafeInteger(tournamentId)&&tournamentId>0?tournamentId:0,clubId:pxClubId(),scope,filter};
  go("#tournaments");
  window.dispatchEvent(new CustomEvent("bd:home-tournament-request"));
}
function goStats(view = "season") {
  localStorage.setItem("bd:statisticsView", view);
  go("#statistics");
  window.setTimeout(() => document.querySelector(`[data-statistics-view="${view}"]`)?.click(), 80);
}

function triggerExisting(action, tournamentId) {
  const selector = action === "checkin" ? `[data-checkin="${Number(tournamentId)}"]` : `[data-register="${Number(tournamentId)}"]`;
  const button = document.querySelector(selector);
  go("#tournaments");
  if (button) window.setTimeout(() => button.click(), 80);
}

function setSituation(key, statusText, hint = "") {
  document.body.dataset.playerSituation = key;
  const card = document.getElementById("playerNowCard");
  const status = document.getElementById("playerNowStatus");
  const hintNode = document.getElementById("playerNowHint");
  if (card) card.dataset.situation = key;
  const heading = document.getElementById("playerNowTitle");
  const eyebrow = document.getElementById("playerNowEyebrow");
  const labels={logged_out:["Spillerportal","Velkommen"],upcoming:["Klubbkalender","Neste turnering"],idle:["Klubbkalender","Velkommen"],registered:["Mine turneringer","Din neste turnering"],checkin_open:["Akkurat nå","Din dartkveld"],waiting:["Akkurat nå","Klar til kamp"],paused:["Akkurat nå","Spillerpause"],waitlist:["Mine turneringer","Din neste turnering"],open_registration:["Klubbkalender","Påmelding åpen"],live_match:["Akkurat nå","Kamp pågår"],assigned_match:["Akkurat nå","Din neste kamp"],pending_match:["Akkurat nå","Din neste kamp"],eliminated:["Turneringen pågår","Dine kamper er ferdige"],completed:["Resultater","Siste turnering"],payment_due:["Medlemskap","Kontingent"],payment_blocked:["Medlemskap","Påmelding låst"]};
  const [section,title]=labels[key]||["Hjem","Oversikt"];
  if(heading)heading.textContent=title;
  if(eyebrow)eyebrow.textContent=section;
  if(status)status.hidden=statusText===title||key==="upcoming"||key==="idle";
  if (status) status.textContent = statusText;
  if (hintNode) hintNode.textContent = hint || "Det viktigste neste steget vises her.";

  const breakSection = document.getElementById("playerBreakSection");
  const statsSection = document.getElementById("statsGrid")?.closest('[data-portal-section="home"]');
  if (breakSection) breakSection.classList.toggle("situational-hidden", !["waiting", "paused"].includes(key));
  if (statsSection) statsSection.classList.toggle("situational-hidden", key === "logged_out");
}

function primaryFacts(items) {
  const usable = items.filter((item) => item?.value);
  if (!usable.length) return "";
  return `<div class="player-now-facts">${usable.map((item) => `<div><small>${pxEsc(item.label)}</small><strong>${pxEsc(item.value)}</strong></div>`).join("")}</div>`;
}

function journey(active) {
  const stages = [
    ["registered", "Påmeldt"],
    ["checked_in", "Innsjekket"],
    ["match", "Kamp"],
  ];
  const order = { registered: 0, checked_in: 1, match: 2 };
  const current = order[active] ?? -1;
  return `<div class="player-now-journey" aria-label="Turneringsstatus">${stages.map(([key, label], index) => `<span class="${index < current ? "done" : index === current ? "current" : ""}">${index < current ? "✓" : index + 1} ${label}</span>`).join("")}</div>`;
}

function paymentActions(eligibility) {
  const options = eligibility?.payment_options || {};
  const status = String(eligibility?.status || "");
  const stripeUrl = pxSafeUrl(status === "payment_problem" ? options.stripe_portal_url : options.stripe_start_url);
  const vippsUrl = pxSafeUrl(options.vipps_one_time_url);
  const actions = [];
  if (stripeUrl) actions.push(`<a class="player-now-primary" href="${pxEsc(stripeUrl)}" target="_blank" rel="noopener">${status === "payment_problem" ? "Administrer Stripe" : "Fast betaling med Stripe"}</a>`);
  if (vippsUrl) actions.push(`<a class="ghost" href="${pxEsc(vippsUrl)}" target="_blank" rel="noopener">Betal med Vipps</a>`);
  actions.push(`<button class="ghost" type="button" data-px-payments>Se betalinger</button>`);
  return `<div class="player-now-actions">${actions.join("")}</div>`;
}

function renderNow({ me, dashboard, tournaments, matchCalls, eligibility, checkinStatus }) {
  ensureNowCard();
  const body = document.getElementById("playerNowBody");
  if (!body) return;
  delete body.dataset.homeTournamentId;

  if (!me) {
    setSituation("logged_out", "Ikke innlogget", "Logg inn for en personlig forside.");
    body.innerHTML = `<div class="player-now-copy"><span class="player-now-kicker">Personlig spillerportal</span><strong>Logg inn, så viser Hjem bare det som gjelder deg</strong><p class="muted">Påmelding, innsjekk, neste skive, motstander, pause og egne tall dukker opp her når de er relevante.</p></div><div class="player-now-actions"><button type="button" data-px-profile>Logg inn</button><button class="ghost" type="button" data-px-tournaments>Se turneringer</button></div>`;
    body.querySelector("[data-px-profile]")?.addEventListener("click", () => go("#profile"));
    body.querySelector("[data-px-tournaments]")?.addEventListener("click", () => goTournament(0));
    return;
  }

  const playerId = Number(me.player?.id || 0);
  const currentMatch = playerMatch(matchCalls, playerId);
  if (currentMatch) {
    body.dataset.homeTournamentId = String(currentMatch.tournament_id || "");
    const opponent = opponentName(currentMatch, playerId);
    const board = boardName(currentMatch);
    const context = matchContext(currentMatch);
    const matchStatus = String(currentMatch.status || "");
    const isLive = matchStatus === "in_progress";
    const isAssigned = matchStatus === "assigned";
    const isPending = matchStatus === "pending";
    const key = isLive ? "live_match" : isAssigned ? "assigned_match" : "pending_match";
    const label = isLive ? "Spiller nå" : isAssigned ? board : "Neste kamp";
    const hint = isLive
      ? "Kampen er i gang."
      : isAssigned
        ? "Gå til skiven når du er klar."
        : "Kampen ligger i kø og blir stående her til en skive er ledig.";
    setSituation(key, label, hint);
    body.innerHTML = `
      <div class="player-now-copy">
        <span class="player-now-kicker">${isLive ? "Kamp pågår" : isAssigned ? "Du er kalt opp" : "Neste kamp er klar"}</span>
        <strong>${isLive ? `${pxEsc(board)} · mot ${pxEsc(opponent)}` : `Mot ${pxEsc(opponent)}`}</strong>
        <p class="muted">${isLive ? "Fokuser på kampen — resultat og statistikk lagres fortløpende." : isAssigned ? `Kampen er tildelt ${pxEsc(board)}.` : "Du er neste i denne kampen. Skiven vises automatisk så snart kampen blir tildelt."}</p>
        ${primaryFacts([
          { label: "Turnering", value: currentMatch.tournament_name || "" },
          { label: "Skive", value: isPending ? "Venter" : board },
          { label: "Runde", value: context },
        ])}
        ${journey("match")}
      </div>
      <div class="player-now-actions"><a class="player-now-primary" href="../live/" target="_blank" rel="noopener">Åpne Live</a><button class="ghost" type="button" data-px-tournament>Turneringen</button></div>`;
    body.querySelector("[data-px-tournament]")?.addEventListener("click", () => goTournament(currentMatch.tournament_id,"mine"));
    return;
  }

  const registrations = dashboard?.registrations || [];
  const registration = bestRegistration(registrations, tournaments);
  if (registration) {
    body.dataset.homeTournamentId = String(registration.tournament_id || "");
    const tournament = findTournament(tournaments, registration.tournament_id) || registration;
    const regStatus = String(registration.status || "");
    const date = fmtDate(tournament.start_at);

    if (regStatus === "paused") {
      setSituation("paused", "Pause", "Du blir ikke sendt til ny kamp mens pausen er aktiv.");
      body.innerHTML = `<div class="player-now-copy"><span class="player-now-kicker">Spillerpause aktiv</span><strong>Ta pausen — systemet holder deg unna nytt opprop</strong><p class="muted">${pxEsc(tournament.name || registration.tournament_name)}. Når pausen er ferdig går du tilbake i vanlig kampflyt.</p>${journey("checked_in")}</div><div class="player-now-actions"><button type="button" data-px-break>Se pausen</button><a class="ghost" href="../live/" target="_blank" rel="noopener">Live</a></div>`;
      body.querySelector("[data-px-break]")?.addEventListener("click", () => document.getElementById("playerBreakSection")?.scrollIntoView({ behavior: "smooth", block: "center" }));
      return;
    }

    if (regStatus === "checked_in") {
      setSituation("waiting", "Venter på kamp", "Du er klar. Hjem oppdateres når neste kamp eller skive er kjent.");
      body.innerHTML = `<div class="player-now-copy"><span class="player-now-kicker">Innsjekket og klar</span><strong>${pxEsc(tournament.name || registration.tournament_name)}</strong><p class="muted">Du trenger ikke gjøre noe nå. Når du blir kalt opp, vises skive og motstander her automatisk.</p>${primaryFacts([{ label: "Turnering", value: tournament.name || registration.tournament_name }, { label: "Start", value: date }])}${journey("checked_in")}</div><div class="player-now-actions"><a class="player-now-primary" href="../live/" target="_blank" rel="noopener">Følg Live</a><button class="ghost" type="button" data-px-tournament>Turneringen</button></div>`;
      body.querySelector("[data-px-tournament]")?.addEventListener("click", () => goTournament(registration.tournament_id,"mine"));
      return;
    }

    if (regStatus === "registered") {
      const status=checkinStatus?.id===Number(registration.tournament_id)?checkinStatus.data:null;
      const windowState=String(status?.window_state||"");
      const canCheckin=windowState==="open"&&status?.method!=="admin_only"&&status?.code_allowed!==false;
      const opens=status?.opens_at||tournament.checkin_opens_at||tournament.check_in_opens_at;
      const checkinText=canCheckin?"Innsjekken er åpen. Sjekk inn når du er i lokalet.":windowState==="open"?"Innsjekken er åpen. Kontakt turneringsleder for innsjekk.":windowState==="closed"?"Innsjekken er stengt.":opens?"Innsjekk åpner "+fmtDate(opens)+".":"Du er påmeldt. Innsjekk vises her når den åpner.";
      setSituation(windowState==="open"?"checkin_open":"registered","Påmeldt",checkinText);
      body.innerHTML = `<div class="player-now-copy"><strong>${pxEsc(tournament.name || registration.tournament_name)}</strong><p class="muted">${pxEsc(checkinText)}</p>${primaryFacts([{ label:"Når", value:date }])}${canCheckin?journey("registered"):""}</div><div class="player-now-actions">${canCheckin?`<button type="button" data-px-checkin data-checkin-window-tournament="${Number(registration.tournament_id)}">Sjekk inn</button>`:""}<button class="${canCheckin?"ghost":""}" type="button" data-px-tournament>${canCheckin?"Turneringsdetaljer":"Se påmelding"}</button></div>`;
      body.querySelector("[data-px-checkin]")?.addEventListener("click", async () => {
        const tournamentId = Number(registration.tournament_id);
        try {
          // Home check-in must use exactly the same validation/code dialog as
          // tournament registration, without switching tabs and auto-clicking
          // a potentially hidden/disabled legacy button.
          const checkin = window.BlindleiaCheckinWindow?.open;
          if (typeof checkin !== "function") {
            throw new Error("Innsjekkmodulen er ikke klar. Prøv igjen.");
          }
          await checkin(tournamentId);
        } catch (error) {
          const hint = document.getElementById("playerNowHint");
          if (hint) hint.textContent = error?.message || "Innsjekken kunne ikke åpnes. Prøv igjen.";
        }
      });
      body.querySelector("[data-px-tournament]")?.addEventListener("click", () => goTournament(registration.tournament_id,"mine"));
      return;
    }

    if (regStatus === "waitlisted") {
      setSituation("waitlist", "Venteliste", "Du beholder plassen i køen automatisk.");
      body.innerHTML = `<div class="player-now-copy"><span class="player-now-kicker">Du står i kø</span><strong>${pxEsc(tournament.name || registration.tournament_name)}</strong><p class="muted">Du flyttes inn automatisk dersom det blir ledig plass. Ingen handling er nødvendig nå.</p>${primaryFacts([{ label: "Når", value: date }, { label: "Status", value: "Venteliste" }])}</div><div class="player-now-actions"><button class="ghost" type="button" data-px-tournament>Se turneringen</button></div>`;
      body.querySelector("[data-px-tournament]")?.addEventListener("click", () => goTournament(registration.tournament_id,"mine"));
      return;
    }

    if (regStatus === "eliminated") {
      setSituation("eliminated", "Ferdig for kvelden", "Kampene dine er lagret og klare for gjennomgang.");
      body.innerHTML = `<div class="player-now-copy"><span class="player-now-kicker">Turneringen fortsetter uten deg</span><strong>Dine kamper er ferdige</strong><p class="muted">Se kampsnitt, leg-snitt, kast og ELO-endringer i historikken.</p>${primaryFacts([{ label: "Turnering", value: tournament.name || registration.tournament_name }, { label: "Status", value: "Ute" }])}</div><div class="player-now-actions"><button type="button" data-px-results>Se turneringsresultater</button><a class="ghost" href="../live/" target="_blank" rel="noopener">Følg resten Live</a></div>`;
      body.querySelector("[data-px-results]")?.addEventListener("click", () => goTournament(registration.tournament_id,"mine"));
      return;
    }
  }

  const paymentStatus = String(eligibility?.status || "");
  if (eligibility?.action_required && ["blocked", "overdue", "due", "payment_problem"].includes(paymentStatus)) {
    delete body.dataset.homeTournamentId;
    const blocked = eligibility.can_register === false;
    const amount = paymentStatus === "overdue" ? eligibility.previous_remaining : eligibility.current_remaining;
    setSituation(
      blocked ? "payment_blocked" : "payment_due",
      blocked ? "Påmelding låst" : paymentStatus === "payment_problem" ? "Betaling" : "Kontingent",
      blocked ? "Ordne kontingenten for å åpne ny påmelding." : "Dette bør ordnes, men du kan fortsatt melde deg på."
    );
    body.innerHTML = `
      <div class="player-now-copy">
        <span class="player-now-kicker">${blocked ? "Krever handling før ny påmelding" : "Betaling krever oppmerksomhet"}</span>
        <strong>${pxEsc(eligibility.headline || "Kontingent")}</strong>
        <p class="muted">${pxEsc(eligibility.message || "Sjekk betalingsstatusen din.")}</p>
        ${primaryFacts([
          { label: paymentStatus === "overdue" ? "Mangler forrige måned" : "Mangler nå", value: Number(amount || 0) > 0 ? pxMoney(amount) : "Se betaling" },
          { label: "Sist avsluttet", value: eligibility.previous_period_label || "" },
          { label: "Påmeldingsgrense", value: Number(eligibility.block_after_missed_months || 0) > 0 ? `${Number(eligibility.block_after_missed_months)} mnd` : "Ingen blokkering" },
        ])}
      </div>
      ${paymentActions(eligibility)}`;
    body.querySelector("[data-px-payments]")?.addEventListener("click", () => go("#profile"));
    return;
  }

  const open = bestOpenTournament(tournaments);
  if (open) {
    body.dataset.homeTournamentId = String(open.id);
    setSituation("open_registration", "Påmelding åpen", "Du kan sikre deg plass direkte herfra.");
    body.innerHTML = `<div class="player-now-copy"><span class="player-now-kicker">Neste mulighet</span><strong>${pxEsc(open.name)}</strong><p class="muted">Påmeldingen er åpen. Meld deg på nå, så følger Hjem deg videre til innsjekk og kamp.</p>${primaryFacts([{ label: "Når", value: fmtDate(open.start_at) }, { label: "Påmeldte", value: `${Number(open.registration_count || 0)}` }])}</div><div class="player-now-actions"><button type="button" data-px-register>Meld meg på</button><button class="ghost" type="button" data-px-tournament>Se detaljer</button></div>`;
    body.querySelector("[data-px-register]")?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      if (button.disabled) return;
      button.disabled = true;
      button.textContent = "Melder på …";
      const hint = document.getElementById("playerNowHint");
      try {
        const register = window.BlindleiaPlayerRuntime?.register;
        if (typeof register !== "function") throw new Error("Påmelding er ikke klar ennå. Prøv igjen.");
        const result = await register(Number(open.id));
        if (hint) hint.textContent = result?.message || "Kunne ikke bekrefte påmeldingen.";
      } catch (error) {
        if (hint) hint.textContent = error?.message || "Påmeldingen kunne ikke gjennomføres.";
      } finally {
        if (button.isConnected) {
          button.disabled = false;
          button.textContent = "Meld meg på";
        }
      }
    });
    body.querySelector("[data-px-tournament]")?.addEventListener("click", () => goTournament(open.id));
    return;
  }

  const last=registrations.map(reg=>({reg,t:findTournament(tournaments,reg.tournament_id)||reg})).filter(({reg,t})=>{
    const status=String(t.tournament_status||t.status||"");
    const date=parseDate(t.end_at||t.start_at)?.getTime();
    return ["completed","archived"].includes(status)&&["checked_in","eliminated","completed"].includes(String(reg.status))&&date!=null&&Date.now()>=date&&Date.now()-date<48*60*60*1000;
  }).sort((a,b)=>(parseDate(b.t.end_at||b.t.start_at)?.getTime()||0)-(parseDate(a.t.end_at||a.t.start_at)?.getTime()||0))[0];
  if(last){
    body.dataset.homeTournamentId = String(last.reg.tournament_id);
    setSituation("completed","Ferdig","Se resultatene fra turneringen.");
    body.innerHTML=`<div class="player-now-copy"><strong>${pxEsc(last.t.name||last.reg.tournament_name)}</strong><p class="muted">Turneringen er ferdig.</p>${primaryFacts([{label:"Når",value:fmtDate(last.t.start_at)}])}</div><div class="player-now-actions"><button type="button" data-px-results>Se turneringsresultater</button></div>`;
    body.querySelector("[data-px-results]")?.addEventListener("click",()=>goTournament(last.reg.tournament_id,"mine"));
    return;
  }
  const upcoming = bestUpcomingTournament(tournaments);
  body.dataset.homeTournamentId = String(upcoming?.id || "");
  const state=String(upcoming?.registration_state||"");
  setSituation(upcoming?"upcoming":"idle",upcoming?"Neste turnering":"Ajour","Ingen handling kreves nå.");
  body.innerHTML = upcoming
    ? `<div class="player-now-copy"><strong>${pxEsc(upcoming.name)}</strong><p class="muted">${pxEsc(fmtDate(upcoming.start_at)||"Dato ikke satt")}</p><p class="player-now-registration-state">${pxEsc(state==="not_open"?(upcoming.registration_opens_at?"Påmelding åpner "+fmtDate(upcoming.registration_opens_at):"Påmeldingen har ikke åpnet"):state==="closed"?"Påmelding stengt":"Påmeldingsstatus ikke bekreftet")}</p></div><div class="player-now-actions"><button type="button" data-px-tournament>Se turneringen</button></div>`
    : `<div class="player-now-copy"><p class="muted">Ingen kommende turneringer i kalenderen akkurat nå.</p></div><div class="player-now-actions"><button type="button" data-px-tournament>Se turneringskalender</button></div>`;
  body.querySelector("[data-px-tournament]")?.addEventListener("click",()=>goTournament(upcoming?.id));

}


const homeDateFormatter = new Intl.DateTimeFormat("en-CA", {timeZone:"Europe/Oslo",year:"numeric",month:"2-digit",day:"2-digit"});
function homeDay(value) {
  if (!value) return "";
  if(typeof value==="string" && /^\d{4}-\d{2}-\d{2}(?:$|[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$)/.test(value)) return value.slice(0,10);
  const d=value instanceof Date?value:parseDate(value);
  if(!d||!Number.isFinite(d.getTime()))return "";
  const p=Object.fromEntries(homeDateFormatter.formatToParts(d).map(({type,value})=>[type,value]));
  return p.year+"-"+p.month+"-"+p.day;
}
function homeStatus(t){return String(t?.tournament_status||t?.status||"").toLowerCase();}
function homeBucket(t,today){
  const status=homeStatus(t),start=homeDay(t.start_at),end=homeDay(t.finished_at||t.completed_at||t.end_at||t.start_at);
  if(status==="in_progress")return "today";
  if(["completed","archived"].includes(status))return end===today||start===today?"today":"past";
  if(["cancelled","canceled"].includes(status))return start===today?"today":"past";
  if(start===today||(status==="ready"&&start&&start<today))return "today";
  return start&&start<today?"past":"upcoming";
}
function homeGroups(items,today){
  const groups={today:[],upcoming:[],past:[]};
  for(const t of items)groups[homeBucket(t,today)].push(t);
  const time=t=>parseDate(t.start_at)?.getTime()??Number.MAX_SAFE_INTEGER;
  const end=t=>parseDate(t.finished_at||t.completed_at||t.end_at||t.start_at)?.getTime()??0;
  const priority=t=>({in_progress:0,ready:1,completed:3,archived:3,cancelled:4,canceled:4}[homeStatus(t)]??2);
  groups.today.sort((a,b)=>priority(a)-priority(b)||time(a)-time(b)||Number(a.id)-Number(b.id));
  groups.upcoming.sort((a,b)=>time(a)-time(b)||Number(a.id)-Number(b.id));
  groups.past.sort((a,b)=>end(b)-end(a)||Number(b.id)-Number(a.id));
  return groups;
}
function mergeHomeTournaments(all,registration){
  const map=new Map();
  for(const t of [...all,...registration]){
    const id=Number(t.id);
    if(Number.isSafeInteger(id)&&id>0)map.set(id,{...(map.get(id)||{}),...t});
  }
  return [...map.values()];
}


const homeCalendarCache=new Map();
async function loadHomeCalendar(clubId,registrations){
  if(!clubId)return {items:registrations,historyAvailable:false};
  let cached=homeCalendarCache.get(clubId),historyAvailable=true;
  if(!cached||Date.now()-cached.at>45000){
    try{
      const data=await pxApi("/clubs/"+clubId+"/tournaments");
      if(!Array.isArray(data?.items))throw Error("Ugyldig turneringsoversikt");
      cached={items:data.items,at:Date.now()};homeCalendarCache.set(clubId,cached);
    }catch{historyAvailable=false;}
  }
  return {items:mergeHomeTournaments(cached?.items||[],registrations),historyAvailable};
}
function homeCalendarRoot(){
  let root=document.getElementById("playerHomeCalendar");
  if(root)return root;
  const nav=document.querySelector(".portal-nav.portal-menu");
  if(!nav)return null;
  root=document.createElement("section");root.id="playerHomeCalendar";root.dataset.portalSection="home";root.className="home-calendar";
  root.innerHTML=["today","upcoming","past"].map((key,i)=>
    '<div class="card home-calendar-group"><div class="home-calendar-heading"><h2>'+["I dag","Kommende","Tidligere"][i]+'</h2>'+
    (key==="today"?"":'<button type="button" class="ghost home-calendar-all" data-home-all="'+key+'">Se alle</button>')+
    '</div><div data-home-slot="'+key+'"></div><div class="home-calendar-list" data-home-list="'+key+'"></div></div>').join("");
  root.addEventListener("click",async event=>{
    const all=event.target.closest("[data-home-all]");
    if(all){goTournament(0,"club",all.dataset.homeAll==="past"?"past":"upcoming");return;}
    const button=event.target.closest("[data-home-event],[data-home-register-id]");
    if(!button||button.disabled)return;
    const id=Number(button.dataset.homeEvent||button.dataset.homeRegisterId);
    if(!Number.isSafeInteger(id)||id<=0)return;
    if(button.dataset.homeRegisterId){
      button.disabled=true;
      const action=button;
      if(action)action.textContent="Melder på …";
      try{
        const register=window.BlindleiaPlayerRuntime?.register;
        if(typeof register!=="function")throw Error("Påmelding er ikke klar ennå.");
        const result=await register(id);
        if(action)action.textContent=result?.message||"Sjekk påmelding";
        window.setTimeout(loadPlayerNow,50);
      }catch(error){if(action)action.textContent=error?.message||"Prøv igjen";}
      finally{if(button.isConnected)button.disabled=false;}
      return;
    }
    goTournament(id,button.dataset.homeScope||"club");
  });
  const now=document.getElementById("playerNowCard");
  if(now)now.insertAdjacentElement("afterend",root);else nav.insertAdjacentElement("afterend",root);
  const style=document.createElement("style");
  style.textContent=".home-calendar{display:grid;gap:12px;min-width:0}.home-calendar-group{display:grid;gap:10px;min-width:0}.home-calendar-heading{display:flex;justify-content:space-between;align-items:center;gap:8px;min-width:0}.home-calendar-heading h2{margin:0;font-size:clamp(19px,3vw,24px)}.home-calendar-all{min-height:44px;white-space:nowrap;padding:7px 12px!important}.home-calendar-list,.home-calendar [data-home-slot]{display:grid;gap:8px;min-width:0}.home-calendar [data-home-slot]:empty,.home-calendar-list:empty{display:none}.home-calendar-event{display:grid!important;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:12px;width:100%;min-width:0;min-height:64px;padding:12px!important;text-align:left!important;background:#fff!important;color:#173b62!important;border:1px solid #dce5ef!important;border-radius:12px!important;box-shadow:none!important}.home-calendar-event-copy{display:grid;gap:4px;min-width:0}.home-calendar-event strong,.home-calendar-event small{overflow-wrap:anywhere;white-space:normal}.home-calendar-event strong{font-size:15px;line-height:1.3}.home-calendar-event small{font-size:12px;font-weight:500;color:#526b85}.home-calendar-action{font-size:12px;color:#185da4;font-weight:800;text-align:right;max-width:120px;overflow-wrap:anywhere}.home-calendar-register-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px;min-width:0}.home-calendar-register{min-height:44px;max-width:145px;white-space:normal;overflow-wrap:anywhere}.home-calendar-event[data-live='1']{border-color:#c73442!important}.home-calendar-empty{margin:0;padding:4px 0;line-height:1.5}.home-calendar .player-now-card{min-width:0;margin:0}.home-calendar .player-now-card .player-now-copy>strong{overflow-wrap:anywhere}@media(max-width:480px){.home-calendar-register-row{grid-template-columns:minmax(0,1fr)}.home-calendar-register{width:100%;max-width:none}.home-calendar{gap:10px}.home-calendar-event{gap:8px;padding:10px!important}.home-calendar-action{max-width:90px;font-size:11px}.home-calendar-event strong{font-size:14px}}";
  document.head.appendChild(style);return root;
}
function homeEventRow(t,registration,bucket,canRegister){
  const status=homeStatus(t),reg=String(registration?.status||"").toLowerCase();
  const activeMember=["registered","waitlisted","checked_in","paused","eliminated","completed"].includes(reg);
  const attended=["checked_in","paused","eliminated","completed"].includes(reg);
  let label="Kommende",action="Se turnering",scope="club",direct=false;
  if(["completed","archived"].includes(status)){label=attended?"Ferdig · Deltok":"Ferdig";action=attended?"Mine resultater":"Resultater";scope=attended?"mine":"club";}
  else if(["cancelled","canceled"].includes(status)){label="Avlyst";}
  else if(status==="in_progress"){label="Pågår";action=attended?"Min dartkveld":"Følg turnering";scope=attended?"mine":"club";}
  else if(bucket==="past"){label="Ikke ferdigstilt";}
  else if(activeMember){label=({registered:"Påmeldt",waitlisted:"Venteliste",checked_in:"Innsjekket",paused:"Pause",eliminated:"Utslått",completed:"Deltok"})[reg];action=reg==="registered"?"Se påmelding":"Se turnering";scope="mine";}
  else if(status==="ready"){label="Klar til start";}
  else if(t.registration_state==="open"){label="Påmelding åpen";action="Se turnering";direct=canRegister;}
  else if(t.registration_state==="not_open"){label="Påmelding åpner senere";}
  else if(t.registration_state==="closed"){label="Påmelding stengt";}
  const row='<button type="button" class="home-calendar-event" data-home-event="'+Number(t.id)+'" data-home-scope="'+scope+'" data-live="'+(status==="in_progress"?"1":"0")+'"><span class="home-calendar-event-copy"><strong>'+pxEsc(t.name||"Turnering")+'</strong><small>'+pxEsc((fmtDate(t.start_at)||"Dato ikke satt")+" · "+label)+'</small></span><span class="home-calendar-action">'+pxEsc(action)+' ›</span></button>';
  return direct?'<div class="home-calendar-register-row">'+row+'<button type="button" class="home-calendar-register" data-home-register-id="'+Number(t.id)+'" aria-label="'+pxEsc("Meld meg på "+(t.name||"turneringen"))+'">Meld meg på</button></div>':row;
}
function renderHomeCalendar({tournaments,dashboard,historyAvailable,eligibility=null,me=null}){
  const root=homeCalendarRoot();if(!root)return;
  const groups=homeGroups(tournaments,homeDay(new Date())),clubId=pxClubId();
  const regs=new Map((dashboard?.registrations||[]).filter(r=>!r.club_id||Number(r.club_id)===clubId).map(r=>[Number(r.tournament_id),r]));
  const now=document.getElementById("playerNowCard"),nowBody=document.getElementById("playerNowBody");
  const nowId=Number(nowBody?.dataset.homeTournamentId||0),situation=now?.dataset.situation||"";
  const slot=root.querySelector('[data-home-slot="today"]');
  const embedded=["live_match","assigned_match","pending_match","waiting","paused","eliminated","checkin_open"].includes(situation)||
    (["registered","waitlist","open_registration"].includes(situation)&&groups.today.some(t=>Number(t.id)===nowId));
  const standalone=["logged_out","payment_due","payment_blocked"].includes(situation);
  if(now){
    now.classList.toggle("situational-hidden",!embedded&&!standalone);
    if(embedded){
      delete now.dataset.portalSection;now.classList.remove("hidden","portal-view-hidden");now.removeAttribute("aria-hidden");
      if(now.parentElement!==slot)slot.appendChild(now);
      const eyebrow=document.getElementById("playerNowEyebrow");if(eyebrow)eyebrow.textContent="Ditt neste steg";
    }else{
      now.dataset.portalSection="home";
      if(now.nextElementSibling!==root)root.insertAdjacentElement("beforebegin",now);
    }
  }
  for(const key of ["today","upcoming","past"]){
    const list=root.querySelector('[data-home-list="'+key+'"]');
    const items=groups[key].filter(t=>!embedded||Number(t.id)!==nowId);
    const visible=key==="today"?items:items.slice(0,3);
    const empty={today:"Ingen turneringer i dag.",upcoming:"Ingen kommende turneringer.",past:"Ingen tidligere turneringer."}[key];
    const note=key==="past"&&!historyAvailable?'<p class="muted home-calendar-empty">Historikken kunne ikke oppdateres. Prøv igjen senere.</p>':"";
    const canRegister=Boolean(me?.player?.id&&dashboard&&eligibility&&eligibility.can_register===true);
    const markup=visible.map(t=>homeEventRow(t,regs.get(Number(t.id)),key,canRegister)).join("")+
      (!visible.length&&!(key==="today"&&embedded)&&!note?'<p class="muted home-calendar-empty">'+empty+'</p>':"")+note;
    if(list.dataset.homeMarkup!==markup){list.innerHTML=markup;list.dataset.homeMarkup=markup;}
  }
}

let pxLoading = false;
function homeActive() {
  return (document.body.dataset.portalActive || "home") === "home";
}

async function loadPlayerNow() {
  if (pxLoading) return;
  pxLoading = true;
  try {
    normalizePlayerNavigation();
    ensureNowCard();

    const runtime = window.BlindleiaPlayerRuntime;
    if (runtime?.ready) await runtime.ready.catch(() => undefined);
    const snapshot = runtime?.snapshot?.() || {};
    if(pxToken()&&(!snapshot.me||!snapshot.dashboard)){
      if(snapshot.identityState==="error")throw new Error("Kunne ikke hente spillerdata. Prøv å oppdatere.");
      setSituation("loading","Laster","Henter dine spillerdata …");
      return;
    }
    const requestedToken=pxToken();
    const clubId = pxClubId() || Number(snapshot.selectedClubId || 0);
    const sameClub = Number(snapshot.selectedClubId || 0) === Number(clubId || 0);
    const tournaments = sameClub && Array.isArray(snapshot.tournaments)
      ? snapshot.tournaments
      : clubId
        ? (await pxApi(`/clubs/${clubId}/registration-tournaments`)).items || []
        : [];

    const calendar = await loadHomeCalendar(clubId,tournaments);
    if (pxClubId() && pxClubId() !== clubId) { window.setTimeout(loadPlayerNow,0); return; }
    if (!homeActive()) return;
    if (!pxToken()) {
      renderNow({ me: null, dashboard: null, tournaments: calendar.items, matchCalls: [], eligibility: null });
      renderHomeCalendar({tournaments:calendar.items,dashboard:null,historyAvailable:calendar.historyAvailable});
      return;
    }

    const [matchCallData, eligibilityData] = await Promise.all([
      clubId ? pxApi(`/clubs/${clubId}/match-calls`) : Promise.resolve({ items: [] }),
      pxApi("/me/eligibility", true),
    ]);

    const dashboard = snapshot.dashboard ? {...snapshot.dashboard, registrations:(snapshot.dashboard.registrations||[]).filter(r=>!r.club_id||Number(r.club_id)===clubId)} : null;
    const registration=bestRegistration(dashboard?.registrations||[],calendar.items);
    const checkinId=Number(registration?.tournament_id||0);
    const checkinData=registration?.status==="registered"&&checkinId&&window.BlindleiaCheckinWindow?.getStatus?await window.BlindleiaCheckinWindow.getStatus(checkinId).catch(()=>null):null;
    if(pxClubId()&&pxClubId()!==clubId){window.setTimeout(loadPlayerNow,0);return;}
    if(!homeActive()||requestedToken!==pxToken())return;
    renderNow({
      checkinStatus:{id:checkinId,data:checkinData},
      me: snapshot.me || null,
      dashboard,
      tournaments: calendar.items,
      matchCalls: matchCallData.items || [],
      eligibility: eligibilityData.eligibility || null,
    });
    renderHomeCalendar({tournaments:calendar.items,dashboard,historyAvailable:calendar.historyAvailable,eligibility:eligibilityData.eligibility,me:snapshot.me});
  } catch (error) {
    const body = document.getElementById("playerNowBody");
    const status = document.getElementById("playerNowStatus");
    if (status) { status.hidden=false; status.textContent = "Kunne ikke oppdatere"; }
    document.getElementById("playerNowCard")?.classList.remove("situational-hidden");
    if (body && !body.querySelector(".player-now-copy")) body.innerHTML = `<p class="muted">${pxEsc(error.message)}</p>`;
  } finally {
    pxLoading = false;
  }
}

function bootPlayerUx() {
  normalizePlayerNavigation();
  ensureNowCard();
  document.getElementById("clubSelect")?.addEventListener("change", () => window.setTimeout(loadPlayerNow, 80));
  document.getElementById("refreshButton")?.addEventListener("click", () => window.setTimeout(loadPlayerNow, 80));
  window.addEventListener("bd:player-state-changed", () => {
    homeCalendarCache.delete(pxClubId());
    if (homeActive()) window.setTimeout(loadPlayerNow, 20);
  });
  window.addEventListener("bd:player-data", () => {
    if (homeActive()) window.setTimeout(loadPlayerNow, 20);
  });
  window.addEventListener("bd:portal-view", (event) => {
    if (event.detail?.target === "home") window.setTimeout(loadPlayerNow, 20);
  });
  window.addEventListener("storage", (event) => {
    if (!["bd:token", "bd:playerClubId"].includes(event.key) || !homeActive()) return;
    loadPlayerNow();
  });
  window.addEventListener("focus", () => {
    if (homeActive()) loadPlayerNow();
  });
  window.setTimeout(loadPlayerNow, 30);
  window.setInterval(() => {
    if (!document.hidden && homeActive()) loadPlayerNow();
  }, 15000);
}

bootPlayerUx();