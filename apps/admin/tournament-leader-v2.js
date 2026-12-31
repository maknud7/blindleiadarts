import { copyTournamentUrl, validTournamentId } from "../../packages/ui-assets/tournament-link-v2.js?v=20261229-share-v2";
const API_ROOT = "../api/v1";
const host = document.getElementById("tournaments");
const MIN_PLAYERS = 4;
const LEADER_VERSION = "20261229-tournament-link-v2";

if (host) {
  host.classList.add("tc-leader-v2-active");

  const css = document.createElement("link");
  css.rel = "stylesheet";
  const cssUrl = new URL("./tournament-leader-v2.css", import.meta.url);
  cssUrl.searchParams.set("v", LEADER_VERSION);
  css.href = cssUrl.href;
  document.head.appendChild(css);

  let context = window.__bdTournamentContext || null;
  let snapshot = emptySnapshot();
  let requestId = 0;
  let refreshTimer = null;
  let pollTimer = null;
  let actionBusy = false;

  function emptySnapshot() {
    return { detail: null, plan: null, groups: [], boards: null, operations: null, playoff: null, tables: null, results: null };
  }

  function token() {
    return localStorage.getItem("bd:token") || "";
  }

  function currentTournamentId() {
    return Number(context?.id || document.getElementById("tcTournament")?.value || 0);
  }

  function esc(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function statusLabel(value) {
    return ({
      draft: "Planlagt",
      ready: "Klar til start",
      in_progress: "Pågår",
      completed: "Ferdig",
      archived: "Arkivert",
      cancelled: "Avlyst", canceled: "Avlyst",
    })[String(value || "")] || String(value || "—");
  }

  function formatDate(value) {
    if (!value) return "";
    const date = new Date(String(value).replace(" ", "T"));
    if (Number.isNaN(date.getTime())) return String(value);
    return new Intl.DateTimeFormat("nb-NO", {
      weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
    }).format(date);
  }

  async function api(path, { method = "GET", body } = {}) {
    const headers = token() ? { Authorization: `Bearer ${token()}` } : {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const controller = method === "GET" ? new AbortController() : null;
    const timer = controller ? window.setTimeout(() => controller.abort(), 10000) : null;
    try {
    const response = await fetch(`${API_ROOT}${path}`, {
      method,
      headers,
      cache: "no-store", signal: controller?.signal,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.ok) {
      const error = new Error(payload?.error?.message || `Forespørselen feilet (${response.status})`);
      error.code = payload?.error?.code || "request_failed";
      throw error;
    }
    return payload.data;
    } finally { if (timer) window.clearTimeout(timer); }
  }

  async function optional(path) {
    try { return await api(path); } catch (error) { console.warn("Turneringslesing feilet", path, error); return null; }
  }

  function ensureMount() {
    const workspace = host.querySelector(".tc-workspace");
    const main = host.querySelector(".tc-workflow-main") || workspace;
    if (!main) return null;

    let root = document.getElementById("tcLeaderV2");
    if (!root) {
      root = document.createElement("section");
      root.id = "tcLeaderV2";
      root.className = "tc-leader-v2";
      root.innerHTML = `
        <div class="tc-leader-status">
          <div class="tc-leader-context">
            <div class="tc-leader-picker-slot"></div>
            <div class="tc-leader-current">
              <span id="tcLeaderStatus" class="tc-leader-status-pill">—</span>
              <strong id="tcLeaderName">Velg turnering</strong>
              <small id="tcLeaderMeta"></small>
            </div>
            <div class="tc-leader-header-actions">
              <button id="tcLeaderShare" type="button" class="button secondary" disabled>Kopier lenke</button>
              <button id="tcLeaderRefresh" type="button" class="button quiet">Oppdater</button>
              <span id="tcLeaderShareStatus" role="status" aria-live="polite"></span>
            </div>
          </div>
          <nav id="tcLeaderSteps" class="tc-leader-steps" aria-label="Turneringsflyt"></nav>
        </div>
        <div id="tcLeaderNext" class="tc-leader-next"></div>`;

      const contextCard = main.querySelector(".tc-context-card");
      if (contextCard) contextCard.before(root);
      else main.prepend(root);

      root.querySelector("#tcLeaderRefresh")?.addEventListener("click", () => { document.getElementById("tcRefresh")?.click(); if(context?.view==="live")document.getElementById("opsRefresh")?.click(); if(isFinished())document.getElementById("poRefresh")?.click(); refresh({ announce: true }); });
      root.querySelector("#tcLeaderShare")?.addEventListener("click", async (event) => {
        const button = event.currentTarget;
        const id = shareableTournamentId();
        if (!id) return;
        const note = root.querySelector("#tcLeaderShareStatus");
        try {
          const result = await copyTournamentUrl(id);
          if (shareableTournamentId() === id) note.textContent = result === "copied" ? "Lenke kopiert." : "Kopier lenken som vises.";
        } catch { note.textContent = "Kunne ikke kopiere lenken. Prøv igjen."; }
        button.disabled = !shareableTournamentId();
      });
      root.querySelector("#tcLeaderSteps")?.addEventListener("click", (event) => {
        const button = event.target.closest("[data-leader-step]");
        if (!button || button.disabled) return;
        navigate(button.dataset.leaderStep || "checkin");
      });
      root.querySelector("#tcLeaderNext")?.addEventListener("click", (event) => {
        const button = event.target.closest("[data-leader-action]");
        if (!button || button.disabled) return;
        runAction(button.dataset.leaderAction || "");
      });
    }

    const picker = document.querySelector(".tc-context-card .tc-tournament-picker");
    const slot = root.querySelector(".tc-leader-picker-slot");
    if (picker && slot && picker.parentElement !== slot) slot.appendChild(picker);
    return root;
  }

  function shareableTournamentId() {
    const id = validTournamentId(snapshot.detail?.id);
    const selected = validTournamentId(document.getElementById("tcTournament")?.value);
    return id && id === selected && id === validTournamentId(currentTournamentId()) ? id : "";
  }

  function registrations() {
    return Array.isArray(snapshot.detail?.registrations) ? snapshot.detail.registrations : [];
  }

  function checkedCount() {
    return registrations().filter((item) => String(item.status) === "checked_in").length;
  }

  function pendingCount() {
    return registrations().filter((item) => ["registered", "paused"].includes(String(item.status))).length;
  }

  function selectedBoards() {
    const inputs=[...host.querySelectorAll("#tcBoardSelection input[data-board-id]")];
    if(status()==="ready"&&inputs.length) return inputs.filter(input=>input.checked);
    return (snapshot.boards?.boards || []).filter((board) => Boolean(board.selected));
  }

  function status() {
    return String(snapshot.detail?.status || context?.status || "");
  }

  function isAttendanceDone() {
    return ["ready", "in_progress", "completed", "archived"].includes(status());
  }

  function isStarted() {
    return ["in_progress", "completed", "archived"].includes(status());
  }

  function isFinished() {
    return ["completed", "archived"].includes(status());
  }

  function groupStageDone() {
    if (snapshot.playoff?.playoff) return true;
    const progress = snapshot.operations?.progress;
    const total = Number(progress?.total || 0);
    return isStarted() && total > 0 && Number(progress?.completed || 0) === total;
  }

  function playoffDone() {
    return isFinished() || String(snapshot.playoff?.playoff?.status || "") === "completed";
  }

  function planReady() {
    const plan = snapshot.plan || {};
    const groupCount = Number(plan.group_count || 0);
    const groupBestOf = Number(plan.group_best_of_legs || 0);
    const playoffBestOf = Number(plan.playoff_best_of_legs || 0);
    return isAttendanceDone()
      && groupCount > 0
      && groupBestOf > 0 && groupBestOf % 2 === 1
      && playoffBestOf > 0 && playoffBestOf % 2 === 1;
  }

  function stepModel() {
    const exists = Boolean(snapshot.detail?.id);
    const attendanceDone = isAttendanceDone();
    const started = isStarted();
    const finished = isFinished();
    const boardsDone = selectedBoards().length > 0;
    const groupDone = groupStageDone();
    const poDone = playoffDone();

    const steps = [
      { id: "create", label: "Opprett", done: exists, current: !exists, available: true },
      { id: "checkin", label: "Påmelding / innsjekk", done: attendanceDone, current: exists && !attendanceDone, available: exists },
      { id: "draw", label: "Trekning / puljer", done: planReady(), current: attendanceDone && !started && !planReady(), available: attendanceDone },
      { id: "boards", label: "Skiver", done: boardsDone, current: attendanceDone && !started && planReady() && !boardsDone, available: attendanceDone },
      { id: "start", label: "Start", done: started, current: attendanceDone && !started && boardsDone, available: attendanceDone },
      { id: "groups", label: "Gruppespill", done: groupDone, current: started && !groupDone, available: started },
      { id: "playoff", label: "Sluttspill", done: poDone, current: groupDone && !poDone, available: groupDone },
      { id: "finish", label: "Ferdigstill", done: finished, current: poDone && !finished, available: poDone || finished },
    ];

    let currentIndex = steps.findIndex((step) => step.current);
    if (currentIndex < 0) currentIndex = steps.findIndex((step) => !step.done && step.available);
    if (currentIndex < 0) currentIndex = Math.max(0, steps.length - 1);
    return steps.map((step, index) => ({ ...step, index, current: index === currentIndex && !step.done }));
  }

  function planSummary() {
    const plan = snapshot.plan || {};
    const groups = Number(plan.group_count || snapshot.groups.length || 0);
    if (!groups) return "Oppsett ikke klart";
    const mode = ({ elo_snake: "ELO-seedet", elo_pots: "ELO-potter", random: "Tilfeldig" })[String(plan.group_draw_mode || "")] || "Trekning";
    return `${groups} ${groups === 1 ? "gruppe" : "grupper"} · ${mode} · Bo${Number(plan.group_best_of_legs || 3)}`;
  }

  function nextModel() {
    const id = currentTournamentId();
    const checked = checkedCount();
    const pending = pendingCount();
    const boards = selectedBoards();
    const progress = snapshot.operations?.progress || {};
    const playoff = snapshot.playoff?.playoff || null;

    if (id && !snapshot.detail) return {eyebrow:"Turneringsstatus",title:"Venter på bekreftet status",text:"Turneringsdata er ikke tilgjengelige ennå. Oppdater ved behov.",action:"refresh",label:"Oppdater",tone:"secondary"};
    if (!id || !snapshot.detail) {
      return {
        eyebrow: "Neste handling",
        title: "Opprett neste turnering",
        text: "Sett navn og starttid. Påmelding og innsjekk kobles på automatisk.",
        action: "create",
        label: "+ Ny turnering",
        tone: "primary",
      };
    }

    if (["cancelled","canceled"].includes(status())) return {
      eyebrow:"Avlyst",title:"Turneringen er avlyst",text:"Ingen kampdrift eller publisering fra denne visningen.",action:"refresh",label:"Oppdater",tone:"secondary"
    };

    if (host.dataset.tcReadStale==="1"&&!isFinished()) return {eyebrow:"Status uavklart",title:"Turneringsdata kunne ikke oppdateres",text:"Oppdater før du fortsetter med neste steg.",action:"refresh",label:"Oppdater",tone:"warning"};
    if (status() === "draft") {
      const reg = snapshot.detail?.registration_state ?? context?.registrationState;
      const check = snapshot.detail?.checkin_state ?? snapshot.detail?.check_in_state ?? context?.checkinState;
      if (check === "not_open" || (reg === "not_open" && checked === 0)) return {
        eyebrow:reg === "open" ? "Påmelding" : "Planlegging",
        title:reg === "open" ? "Påmeldingen er åpen" : "Turneringen er planlagt",
        text:"Følg påmeldte og venteliste. Innsjekk håndteres når den åpner.",
        action:"checkin",label:"Se deltakere",tone:"primary"
      };
      if (checked < MIN_PLAYERS) {
        return {
          eyebrow: "Innsjekk",
          title: `${checked} av minst ${MIN_PLAYERS} spillere klare`,
          text: pending ? `${pending} påmeldte mangler innsjekk.` : "Flere spillere må sjekkes inn før oppmøtet kan låses.",
          action: "checkin",
          label: "Sjekk inn spillere",
          tone: "primary",
        };
      }
      return {
        eyebrow: "Oppmøtet ser klart ut",
        title: `${checked} spillere blir med`,
        text: pending ? `${pending} påmeldte er ikke sjekket inn og blir markert som ikke møtt.` : "Alle med bekreftet plass er sjekket inn.",
        action: "finish-checkin",
        label: "Avslutt innsjekk",
        tone: "primary",
      };
    }

    if (status() === "ready") {
      if (!planReady()) {
        return {
          eyebrow: "Trekning og puljer",
          title: "Bekreft turneringsoppsettet",
          text: planSummary(),
          action: "format",
          label: "Åpne oppsett",
          tone: "primary",
        };
      }
      if (!boards.length) {
        return {
          eyebrow: "Skiver",
          title: "Velg skivene turneringen skal bruke",
          text: `${planSummary()}. Minst én aktiv skive må velges før start.`,
          action: "boards",
          label: "Velg skiver",
          tone: "primary",
        };
      }
      return {
        eyebrow: "Klar til start",
        title: `${checked} spillere · ${boards.length} ${boards.length === 1 ? "skive" : "skiver"}`,
        text: `${planSummary()}. Trekning og gruppekamper opprettes når du starter.`,
        action: "start",
        label: "Start turnering",
        tone: "primary",
      };
    }

    if (status() === "in_progress") {
      if (!snapshot.operations || !snapshot.detail) return {
        eyebrow:"Pågår",title:"Kampstatus ikke bekreftet",text:"Oppdater oversikten før du gjør endringer i kampdriften.",action:"refresh",label:"Oppdater",tone:"warning"
      };
      if (!snapshot.groups.length) {
        return {
          eyebrow: "Oppstart",
          title: "Gruppene mangler etter start",
          text: "Fullfør trekningen og opprett gruppekamper fra det lagrede oppsettet.",
          action: "repair-start",
          label: "Fullfør trekning",
          tone: "warning",
        };
      }
      if (!groupStageDone()) {
        const completed = Number(progress.completed || 0);
        const total = Number(progress.total || 0);
        const active = Number(progress.in_progress || 0) + Number(progress.assigned || 0);
        return {
          eyebrow: "Gruppespill",
          title: total ? `${completed} av ${total} kamper ferdige` : "Gruppespillet pågår",
          text: active ? `${active} kamp${active === 1 ? "" : "er"} er ute på skive eller kalt opp.` : "Fordel neste tilgjengelige kamper til ledige skiver.",
          action: "groups",
          label: "Følg kampdriften",
          tone: "primary",
        };
      }
      if (!playoff) {
        return {
          eyebrow: "Gruppespill ferdig",
          title: "Sluttspillet er klart til å opprettes",
          text: `${Number(snapshot.plan?.qualifiers_per_group || 2)} går videre per gruppe · Bo${Number(snapshot.plan?.playoff_best_of_legs || 3)}.`,
          action: "generate-playoff",
          label: "Opprett sluttspill",
          tone: "primary",
        };
      }
      return {
        eyebrow: "Sluttspill",
        title: playoff.champion_name ? `Vinner: ${playoff.champion_name}` : "Sluttspillet pågår",
        text: playoff.champion_name ? "Turneringen ferdigstilles automatisk når finaleresultatet er canonical." : "Følg bracketen og neste kamper i sluttspillvisningen.",
        action: "playoff",
        label: "Åpne sluttspill",
        tone: "primary",
      };
    }

    if (isFinished()) {
      const champion = snapshot.playoff?.playoff?.champion_name || "";
      return {
        eyebrow: "Turneringen er ferdig",
        title: champion ? `🏆 ${champion}` : "Resultatene er klare",
        text: "Neste naturlige steg er å skrive eller publisere turneringsoppsummeringen.",
        action: "summary",
        label: "Skriv oppsummering",
        tone: "primary",
      };
    }

    return {
      eyebrow: "Turneringsleder",
      title: "Oppdater turneringsstatus",
      text: "Statusen kunne ikke plasseres entydig i arbeidsflyten.",
      action: "refresh",
      label: "Oppdater",
      tone: "secondary",
    };
  }

  function renderHistory() {
    const root=document.getElementById("tcHistoryOverview");
    const tables=document.getElementById("tcHistoryTables");
    const results=document.getElementById("tcHistoryMatches");
    if(!root||!tables||!results)return;
    const cancelled=["cancelled","canceled"].includes(status());
    const matches=Array.isArray(snapshot.results?.items)?snapshot.results.items:null;
    const groups=Array.isArray(snapshot.tables?.groups)?snapshot.tables.groups:null;
    const champion=snapshot.playoff?.playoff?.champion_name || snapshot.detail?.champion_name;
    const names=new Set();
    if(matches) for(const m of matches){
      if(m.player_a_id!=null)names.add(String(m.player_a_id));
      if(m.player_b_id!=null)names.add(String(m.player_b_id));
    }
    const allLegs=matches&&matches.every(m=>m.player_a_legs!=null&&m.player_b_legs!=null)?matches.reduce((n,m)=>n+Number(m.player_a_legs)+Number(m.player_b_legs),0):null;
    const number=(x)=>x==null?"—":esc(x);
    const stats=[["Spillere med kamp",matches?names.size:null],["Fullførte kamper",matches?.length??snapshot.operations?.progress?.completed??null],["Spilte legs",allLegs],["Grupper",groups?.length??null]];
    const flag=snapshot.detail?.elo_enabled;
    const elo=flag==null?"Ikke bekreftet":(flag===true||flag===1||flag==="1")?"Teller på ELO":"Urangert";
    const coverage=snapshot.detail?.elo_coverage;
    let statusText=elo==="Urangert"?"Urangert":elo+". Beregning ikke verifisert.";
    if(coverage && elo==="Teller på ELO"){
      const {eligible,applied,excluded}=coverage;
      statusText=eligible>0
        ? (applied===eligible?"Ferdig":"Ikke ferdig")+" · "+applied+" av "+eligible+" tellende kamper."
        : "Ingen tellende kamper.";
      if(excluded) statusText+=" "+excluded+(excluded===1?" kamp":" kamper")+" uten entydig medlemskobling.";
    }
    const markup=cancelled?'<div class="empty">Turneringen er avlyst. Se turneringsnavn og dato ovenfor.</div>':
      `<div class="tc-history-winner"><span>Turneringsvinner</span><strong>${champion?"🏆 "+esc(champion):"Ikke bekreftet"}</strong></div>
      <div class="tc-phase-metrics">${stats.map(([label,value])=>`<div><span>${esc(label)}</span><strong>${number(value)}</strong></div>`).join("")}</div>
      <div class="tc-history-note"><strong>Resultatstatus</strong><p>${snapshot.operations?.progress?.total!=null&&Number(snapshot.operations.progress.total)>0&&Number(snapshot.operations.progress.completed)===Number(snapshot.operations.progress.total)?"Alle registrerte kamper i kampdriften er ferdige.":"Fullstendighet må kontrolleres mot kampresultatene."}</p><p>ELO: ${esc(statusText)}</p><p>Sesongpoeng er ikke verifisert her.</p></div>`;
    const tableMarkup=groups?groups.length?groups.map(g=>`<section class="tc-history-group"><h4>${esc(g.name)}</h4><div class="tc-history-table-scroll" tabindex="0" aria-label="Gruppetabell"><table><thead><tr><th>#</th><th>Spiller</th><th>K</th><th>V</th><th>U</th><th>T</th><th>Leg</th><th>3DA</th><th>P</th></tr></thead><tbody>${(g.rows||[]).map(p=>`<tr><td>${number(p.position)}</td><td>${esc(p.display_name)}</td><td>${number(p.played)}</td><td>${number(p.wins)}</td><td>${number(p.draws)}</td><td>${number(p.losses)}</td><td>${number(p.leg_diff)}</td><td>${number(p.three_dart_average)}</td><td>${number(p.points)}</td></tr>`).join("")}</tbody></table></div></section>`).join(""):'<div class="empty">Ingen gruppetabeller registrert.</div>':'<div class="empty">Gruppetabeller er ikke tilgjengelige. Bruk Oppdater.</div>';
    const matchMarkup=matches?matches.length?matches.map(m=>`<article class="tc-history-match"><small>${esc(m.group_name||m.bracket_label||"Turnering")} · ${esc(m.round_label||"")}</small><div><strong>${esc(m.player_a_name)}</strong><b>${number(m.player_a_legs)} – ${number(m.player_b_legs)}</b><strong>${esc(m.player_b_name)}</strong></div><small>3DA ${number(m.player_a_average)} / ${number(m.player_b_average)}</small></article>`).join(""):'<div class="empty">Ingen fullførte kamper registrert.</div>':'<div class="empty">Kampresultater er ikke tilgjengelige. Bruk Oppdater.</div>';
    for(const [node,html] of [[root,markup],[tables,tableMarkup],[results,matchMarkup]])if(node.dataset.markup!==html){node.dataset.markup=html;node.innerHTML=html;}
  }

  function renderLiveOverview(){
    const node=document.getElementById("tcLiveOverview");
    if(!node)return;
    const p=snapshot.operations?.progress;
    const total=Number(p?.total||0), completed=Number(p?.completed||0);
    const boards=Array.isArray(snapshot.operations?.boards)?snapshot.operations.boards:null;
    const queue=Array.isArray(snapshot.operations?.queue?.items)?snapshot.operations.queue.items:null;
    const free=boards?.filter(b=>!b.active_match_id&&!b.reservation).length;
    const ready=queue?.filter(m=>m.status==="pending"&&m.players_available&&!m.reservation).length;
    const paused=registrations().filter(r=>r.status==="paused").length;
    const html=!p?'<p class="muted">Venter på bekreftet kampstatus. Bruk Oppdater ved behov.</p>':`
      <div class="tc-live-progress-label"><strong>${completed} av ${total} kamper ferdige</strong><span>${total?Math.round(100*completed/total):0}%</span></div>
      <progress max="${Math.max(total,1)}" value="${Math.max(0,Math.min(completed,total))}"></progress>
      <div class="tc-phase-metrics">${[["Pågår",p.in_progress],["Kalt opp",p.assigned],["I kø",p.pending],["På pause",paused]].map(([label,value])=>`<div><span>${label}</span><strong>${value==null?"—":esc(value)}</strong></div>`).join("")}</div>
      ${free>0&&ready>0?`<p class="tc-history-note">${free} ledige skiver · ${ready} kamper klare for tildeling</p>`:""}`;
    if(node.dataset.markup!==html){node.dataset.markup=html;node.innerHTML=html;}
  }

  function render() {
    const root = ensureMount();
    if (!root) return;
    const detail = snapshot.detail;
    const share = root.querySelector("#tcLeaderShare");
    const shareId = shareableTournamentId();
    if (share.dataset.tournamentId !== shareId) {
      share.dataset.tournamentId = shareId;
      root.querySelector("#tcLeaderShareStatus").textContent = "";
    }
    share.disabled = !shareId;
    const checked = checkedCount();
    const active = registrations().filter((item) => ["registered", "checked_in", "waitlisted", "paused"].includes(String(item.status))).length;
    const start = detail?.start_at ? formatDate(detail.start_at) : "";

    root.querySelector("#tcLeaderStatus").textContent = statusLabel(status());
    root.querySelector("#tcLeaderStatus").dataset.status = status() || "none";
    root.querySelector("#tcLeaderName").textContent = detail?.name || "Velg turnering";
    root.querySelector("#tcLeaderMeta").textContent = detail
      ? [start, isFinished() ? "Resultathistorikk" : status()==="in_progress" ? "Aktiv kampdrift" : `${checked}/${active || checked} klare`].filter(Boolean).join(" · ")
      : "Opprett eller velg en turnering";

    const steps = stepModel();
    const nav = root.querySelector("#tcLeaderSteps");
    const historical = isFinished() || ["cancelled","canceled"].includes(status());
    nav.hidden = historical;
    const displayed = steps.filter(step => ["checkin","draw","groups","playoff","finish"].includes(step.id));
    const navMarkup = historical ? "" : displayed.map((step) => {
      const state = step.done ? "done" : step.current ? "current" : step.available ? "available" : "locked";
      const activeStep = step.id === "draw" ? status()==="ready" : step.current;
      const label = ({checkin:"Påmelding / innsjekk",draw:"Klargjøring",groups:"Gruppespill",playoff:"Sluttspill",finish:"Ferdig"})[step.id];
      return `<button type="button" data-leader-step="${esc(step.id)}" data-state="${activeStep?"current":state}" ${step.available ? "" : "disabled"} ${activeStep ? 'aria-current="step"' : ""}>
        <span class="tc-leader-step-number">${step.done && !activeStep ? "✓" : displayed.indexOf(step)+1}</span>
        <span class="tc-leader-step-label">${esc(label)}</span>
      </button>`;
    }).join("");
    if(nav.innerHTML !== navMarkup) nav.innerHTML = navMarkup;

    const next = nextModel();
    const nextNode = root.querySelector("#tcLeaderNext");
    const nextMarkup = `
      <div class="tc-leader-next-copy">
        <span>${esc(next.eyebrow)}</span>
        <strong>${esc(next.title)}</strong>
        <p>${esc(next.text)}</p>
      </div>
      <button type="button" class="button ${next.tone === "warning" ? "secondary" : ""}" data-leader-action="${esc(next.action)}" ${actionBusy ? "disabled" : ""}>${esc(next.label)}</button>`;
    if(nextNode.dataset.markup !== nextMarkup){ nextNode.dataset.markup=nextMarkup; nextNode.innerHTML=nextMarkup; }
    renderHistory();
    renderLiveOverview();

    window.__bdTournamentLeaderState = {
      tournamentId: currentTournamentId(),
      status: status(),
      steps,
      next,
      checked,
      active,
      selectedBoardCount: selectedBoards().length,
      groupCount: snapshot.groups.length,
      progress: snapshot.operations?.progress || null,
      playoff: snapshot.playoff?.playoff || null,
    };
    configurePolling();
  }

  function setView(view) {
    const button = host.querySelector(`[data-tc-view="${view}"]`);
    if (button && !button.disabled) button.click();
  }

  function scrollTo(selector) {
    window.requestAnimationFrame(() => {
      const node = host.querySelector(selector) || document.querySelector(selector);
      node?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }

  function openLiveTool(tool) {
    setView("live");
    window.setTimeout(() => {
      const button = host.querySelector(`[data-live-tool="${tool}"]`);
      button?.click();
      scrollTo(tool === "playoff" ? ".playoff-control" : ".ops-admin-panel");
    }, 80);
  }

  function navigate(step) {
    if (step === "create") {
      if (!snapshot.detail?.id) document.getElementById("twOpen")?.click();
      return;
    }
    if (step === "checkin") {
      setView("checkin");
      scrollTo("#tcStageCheckin");
      return;
    }
    if (["draw", "boards", "start"].includes(step)) {
      setView("format");
      const selector = step === "draw" ? "#tcRecommendation" : step === "boards" ? "#tcBoardSelection" : "#tcStart";
      scrollTo(selector);
      return;
    }
    if (step === "groups") {
      openLiveTool("operations");
      return;
    }
    if (step === "playoff") {
      openLiveTool("playoff");
      return;
    }
    if (step === "finish") {
      if (isFinished()) {
        setView("after");
        scrollTo("#tcStageAfter");
      } else {
        openLiveTool("playoff");
      }
    }
  }

  function showMessage(message, tone = "success") {
    const node = document.getElementById("tcMessage");
    if (!node) return;
    node.textContent = message;
    node.className = `message ${tone}`;
  }

  async function withBusy(buttonAction) {
    if (actionBusy) return;
    actionBusy = true;
    const button = document.querySelector(`[data-leader-action="${buttonAction}"]`);
    const oldText = button?.textContent || "";
    if (button) {
      button.disabled = true;
      button.textContent = "Jobber …";
    }
    try {
      await performAction(buttonAction);
    } catch (error) {
      showMessage(error.message, "error");
    } finally {
      actionBusy = false;
      if (button?.isConnected) {
        button.disabled = false;
        button.textContent = oldText;
      }
    }
  }

  function runAction(action) {
    if (["repair-start", "reconcile", "generate-playoff"].includes(action)) {
      if(status()!=="in_progress"||host.dataset.tcReadStale==="1")return;
      withBusy(action);
      return;
    }
    if (action === "create") {
      document.getElementById("twOpen")?.click();
      return;
    }
    if (action === "checkin") {
      navigate("checkin");
      return;
    }
    if (action === "finish-checkin") {
      document.getElementById("tcToFormat")?.click();
      return;
    }
    if (action === "format") {
      navigate("draw");
      return;
    }
    if (action === "boards") {
      navigate("boards");
      return;
    }
    if (action === "start") {
      navigate("start");
      window.setTimeout(() => document.getElementById("tcStart")?.click(), 120);
      return;
    }
    if(action==="groups"){navigate("groups");return;}
    if (action === "playoff") {
      navigate("playoff");
      return;
    }
    if (action === "summary") {
      setView("after");
      window.setTimeout(() => { host.querySelector('[data-history-tool="summary"]')?.click(); scrollTo(".tc-summary-admin"); }, 120);
      return;
    }
    if (action === "refresh") document.getElementById("tcLeaderRefresh")?.click();
  }

  async function performAction(action) {
    const id = currentTournamentId();
    if (!id) return;

    if (action === "repair-start") {
      const plan = snapshot.plan || {};
      await api(`/tournaments/${id}/groups/draw`, {
        method: "POST",
        body: {
          group_count: Number(plan.group_count || 1),
          mode: plan.group_draw_mode || "elo_snake",
        },
      });
      const generated = await api(`/tournaments/${id}/groups/round-robin`, {
        method: "POST",
        body: { best_of_legs: Number(plan.group_best_of_legs || 3) },
      });
      await api(`/tournaments/${id}/operations/reconcile`, { method: "POST" }).catch(() => null);
      showMessage(`${Number(generated.created_match_count || 0)} gruppekamper er opprettet.`, "success");
      await refresh();
      openLiveTool("operations");
      return;
    }

    if (action === "reconcile") {
      const result = await api(`/tournaments/${id}/operations/reconcile`, { method: "POST" });
      const count = Number(result.assignment?.assigned_count || 0);
      showMessage(
        count ? `${count} kamp${count === 1 ? "" : "er"} ble sendt til ledige skiver.` : "Ingen nye kamper kunne fordeles akkurat nå.",
        "success"
      );
      await refresh();
      openLiveTool("operations");
      return;
    }

    if (action === "generate-playoff") {
      const plan = snapshot.plan || {};
      const result = await api(`/tournaments/${id}/playoffs/generate`, {
        method: "POST",
        body: {
          qualifiers_per_group: Number(plan.qualifiers_per_group || 2),
          best_of_legs: Number(plan.playoff_best_of_legs || 3),
        },
      });
      snapshot.playoff = result.bracket || null;
      await api(`/tournaments/${id}/operations/reconcile`, { method: "POST" }).catch(() => null);
      showMessage("Sluttspillet er opprettet og første kampene er lagt i kampkøen.", "success");
      await refresh();
      openLiveTool("playoff");
    }
  }

  async function refresh({ announce = false } = {}) {
    const id = currentTournamentId();
    const request = ++requestId;
    ensureMount();
    if (!id || !token()) {
      snapshot = emptySnapshot();
      render();
      return;
    }

    // While attendance is open, only the authoritative tournament detail is
    // needed every 8 seconds. Keep the existing plan/board snapshots intact.
    // This prevents expensive simultaneous reads and visible stage resets.
    if (snapshot.detail && String(snapshot.detail.status) === "draft"
        && Number(snapshot.detail.id) === id) {
      const latest = await optional(`/tournaments/${id}`);
      if (request !== requestId) return;
      if (!latest?.tournament) {
        host.dataset.tcReadStale="1";render();
        rootCheckinFreshness("Innsjekklisten kunne ikke oppdateres. Viser siste bekreftede status.");
        return;
      }
      if (String(latest.tournament.status) === "draft") {
        snapshot.detail = latest.tournament;
        host.dataset.tcReadStale="0";
        rootCheckinFreshness("");
        render();
        announceAttendanceSnapshot(id, latest.tournament);
        if (announce) showMessage("Oppmøtet er oppdatert.", "success");
        return;
      }
      // Status changed while the screen was open: load the full next phase.
    }

    const [detailData, planData, groupData, boardData] = await Promise.all([
      optional(`/tournaments/${id}`),
      optional(`/tournaments/${id}/wizard-plan`),
      optional(`/tournaments/${id}/groups`),
      optional(`/tournaments/${id}/operations/boards`),
    ]);
    if (request !== requestId) return;

    const same = Number(snapshot.detail?.id || 0) === id;
    const detail = detailData?.tournament || (same ? snapshot.detail : null);
    const currentStatus = String(detail?.status || context?.status || "");
    const needsLive = ["in_progress", "completed", "archived"].includes(currentStatus);
    const [operations, playoffData] = needsLive
      ? await Promise.all([
          optional(`/tournaments/${id}/operations`),
          optional(`/tournaments/${id}/playoffs`),
        ])
      : [null, null];
    if (request !== requestId) return;
    const finished = ["completed","archived"].includes(currentStatus);
    const [tables, results] = finished ? await Promise.all([
      optional(`/tournaments/${id}/tables`),
      optional(`/tournaments/${id}/results`),
    ]) : [null,null];
    if (request !== requestId) return;
    snapshot = {
      detail,
      plan: planData?.plan || (same ? snapshot.plan : null),
      groups: groupData?.groups || (same ? snapshot.groups : []),
      boards: boardData || (same ? snapshot.boards : null),
      operations: operations || (same ? snapshot.operations : null),
      playoff: playoffData ? playoffData.bracket : (same ? snapshot.playoff : null),
      tables: tables || (same && finished ? snapshot.tables : null),
      results: results || (same && finished ? snapshot.results : null),
    };
    host.dataset.tcReadStale = detailData?.tournament && (!needsLive || (operations && groupData && playoffData)) && (!finished || (tables && results)) ? "0" : "1";
    const oldStatus=String(context?.status||"");
    context = { ...(context || {}), id, status: detail?.status || context?.status || "" };
    render();
    if(detailData?.tournament&&oldStatus&&oldStatus!==String(detail.status)) window.dispatchEvent(new CustomEvent("bd:tournament-phase-confirmed",{detail:{id,status:detail.status}}));
    if (String(detail?.status) === "draft") {
      rootCheckinFreshness("");
      announceAttendanceSnapshot(id, detail);
    }
    if (announce) showMessage(host.dataset.tcReadStale === "1" ? "Noen turneringsdata kunne ikke oppdateres. Viser sist tilgjengelige informasjon." : "Turneringsstatusen er oppdatert.", host.dataset.tcReadStale === "1" ? "error" : "success");
  }

  function announceAttendanceSnapshot(id, tournament) {
    if (!tournament || !Array.isArray(tournament.registrations)) return;
    window.dispatchEvent(new CustomEvent("bd:tournament-attendance-updated", {
      detail: { tournamentId: String(id), tournament },
    }));
  }

  function rootCheckinFreshness(message) {
    const root = document.getElementById("tcLeaderV2");
    if (!root) return;
    let marker = root.querySelector("#tcAttendanceFreshness");
    if (!marker) {
      marker = document.createElement("small");
      marker.id = "tcAttendanceFreshness";
      marker.setAttribute("role", "status");
      root.querySelector(".tc-leader-current")?.appendChild(marker);
    }
    marker.textContent = message || `Oppmøte oppdatert kl. ${new Intl.DateTimeFormat("nb-NO", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date())}`;
    marker.dataset.stale = message ? "1" : "0";
  }

  function scheduleRefresh(delay = 100) {
    if (refreshTimer) window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => refresh().catch(() => undefined), delay);
  }

  function configurePolling() {
    if (pollTimer) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
    if (!document.hidden && (status() === "draft" || status() === "in_progress")) {
      pollTimer = window.setInterval(
        () => refresh().catch(() => undefined),
        status() === "draft" ? 8000 : 15000
      );
    }
  }

  window.addEventListener("bd:tournament-context", (event) => {
    const previousId = currentTournamentId();
    const previousStatus = String(context?.status || "");
    context = event.detail || context;
    const changed = Number(context?.id || 0) !== previousId;
    if (changed) { requestId++; snapshot = emptySnapshot(); host.dataset.tcReadStale="0"; render(); }
    if(changed || previousStatus !== String(context?.status || "") || !snapshot.detail) scheduleRefresh(changed ? 0 : 120);
  });
  window.addEventListener("bd:tournament-tools-ready", () => {
    ensureMount();
    scheduleRefresh(120);
  });
  window.addEventListener("bd:portal-view", (event) => {
    if (event.detail?.target === "tournaments") scheduleRefresh(0);
  });
  document.addEventListener("visibilitychange", () => {
    configurePolling();
    if (!document.hidden && ["draft", "in_progress"].includes(status())) scheduleRefresh(0);
  });
  host.addEventListener("change",event=>{if(event.target.closest("#tcBoardSelection input[data-board-id],#tcTournament"))render();});
  window.addEventListener("bd:tournament-board-selection-change",()=>render());
  window.addEventListener("bd:tournament-boards-updated",()=>render());
  host.addEventListener("click", (event) => {
    if (event.target.closest("#tcRefresh,#tcStart,#tcToFormat,#opsReconcile,#poGenerate,#poReconcile,.tc-checkin,.tc-remove")) {
      scheduleRefresh(500);
    }
  });

  ensureMount();
  refresh().catch(() => render());
}

