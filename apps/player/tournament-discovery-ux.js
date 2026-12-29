import { belongsInMyCalendar, participationBadge } from "./player-calendar-model.js";
import { linkedTournamentId, setTournamentLocation, shareTournament, validTournamentId } from "../../packages/ui-assets/tournament-link-v2.js?v=20261229-share-v2";

const TD_API_ROOT = "../api/v1";
const tournamentList = document.getElementById("tournamentList");
const registrationList = document.getElementById("registrationList");
const signupSection = registrationList?.closest("section") || null;
const baseTournamentSection = tournamentList?.closest("section") || null;
const summariesSection = document.getElementById("summaries");

let upcoming = [];
let allTournaments = [];
let registrations = [];
let eligibility = null;
let activeFilter = "upcoming";
let calendarScope = "mine";
let loading = false;
let reloadQueued = false;
let accountReadError = "";
let personalHistoryError = "";
let personalPlayerId = 0;
let confirmedPlayedIds = new Set();
let historyCacheKey = "";
let historyRequest = null;
let detailRevision = 0;
let currentDetail = null;
let accountToken = null;
let detailActionsMarkup = "";
let resultSelection = "all";
let resultData = null;
let resultError = "";
let detailCheckinTimer = null;
let detailCheckinRevision = 0;

function token(){ return localStorage.getItem("bd:token") || ""; }
function clubId(){ return Number(document.getElementById("clubSelect")?.value || localStorage.getItem("bd:playerClubId") || 0); }
function esc(value){ return String(value ?? "").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#039;"); }
function parseDate(value){ if(!value) return null; const d=new Date(String(value).replace(" ","T")); return Number.isNaN(d.getTime())?null:d; }
function fmtDate(value){ const d=parseDate(value); return d ? new Intl.DateTimeFormat("nb-NO",{weekday:"short",day:"numeric",month:"short"}).format(d) : "Dato ikke satt"; }
function fmtTime(value){ const d=parseDate(value); return d ? new Intl.DateTimeFormat("nb-NO",{hour:"2-digit",minute:"2-digit"}).format(d) : ""; }
function fmtLong(value){ const d=parseDate(value); return d ? new Intl.DateTimeFormat("nb-NO",{weekday:"long",day:"numeric",month:"long",hour:"2-digit",minute:"2-digit"}).format(d) : "Ikke satt"; }
function statusLabel(status){ return {registered:"Påmeldt",waitlisted:"På venteliste",checked_in:"Sjekket inn",withdrawn:"Meldt av",no_show:"Ikke møtt",eliminated:"Utslått",paused:"Pause",completed:"Deltok"}[String(status||"")] || "Ikke påmeldt"; }
function publicStatus(t){
  const s=String(t?.status||"").toLowerCase();
  if(s==="in_progress") return "Pågår";
  if(s==="ready") return "Klar";
  if(["completed","archived"].includes(s)) return "Ferdig";
  const r=String(t?.registration_state||"");
  if(r==="open") return "Påmelding åpen";
  if(r==="not_open") return "Påmelding åpner senere";
  if(r==="closed") return "Påmelding stengt";
  return "Kommende";
}
function regFor(t){ if(!token()||accountToken!==token())return null; return registrations.find(r=>Number(r.tournament_id)===Number(t.id)) || null; }
function isFinished(t){ return ["completed","archived","cancelled","canceled"].includes(String(t?.status||"").toLowerCase()) || (!!t?.end_at && parseDate(t.end_at)?.getTime() < Date.now()); }
function isUpcoming(t){ return !isFinished(t); }
function showsGroups(t){ return ["ready","in_progress","completed","archived"].includes(String(t?.status||"").toLowerCase()); }
function isMine(t){
  const tournamentId=String(t?.id||"");
  const played=confirmedPlayedIds.has(tournamentId);
  if(["cancelled","canceled"].includes(String(t?.status||"").toLowerCase())&&!played) return false;
  return belongsInMyCalendar({
    finished:isFinished(t),
    registrationStatus:regFor(t)?.status,
    hasCompletedMatch:played,
  });
}

async function api(path,{method="GET",auth=false}={}){
  const headers={};
  if(auth && token()) headers.Authorization=`Bearer ${token()}`;
  const controller = method === "GET" ? new AbortController() : null;
  const timer = controller ? window.setTimeout(()=>controller.abort(), 12000) : null;
  try {
    const response=await fetch(`${TD_API_ROOT}${path}`,{method,headers,cache:"no-store",signal:controller?.signal});
    const payload=await response.json().catch(()=>null);
    if(!response.ok || !payload?.ok) {
      const error = new Error(payload?.error?.message || `Forespørselen feilet (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return payload.data;
  } finally { if(timer) window.clearTimeout(timer); }
}

const style=document.createElement("style");
style.textContent=`
  .tdx-root{display:grid;gap:18px}
  .tdx-head{display:flex;align-items:end;justify-content:space-between;gap:12px}
  .tdx-head h2{margin:2px 0 0;font-size:30px;line-height:1.05;color:#0b2b50}
  .tdx-scope-tabs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;padding:5px;border-radius:14px;background:#e9eff5}
  .tdx-scope-tabs button{min-width:0;min-height:46px;border:0;border-radius:11px;background:transparent;color:#526b84;font-weight:850;font-size:14px;padding:8px 6px;box-shadow:none}
  .tdx-scope-tabs button.active{background:#fff;color:#0b2b50;box-shadow:0 1px 5px rgba(10,35,64,.1)}
  .tdx-head .tdx-intro{font-size:13px;color:#647991;line-height:1.5;margin-top:7px}
  .tdx-tabs{display:grid;grid-template-columns:repeat(2,1fr);gap:4px;padding:4px;border-radius:14px;background:#f1f5f9}
  .tdx-tabs button{min-height:42px;border:0;border-radius:11px;background:transparent;color:#61758b;font-weight:800;font-size:14px;padding:0 8px}
  .tdx-tabs button.active{background:#fff;color:#0b2b50;box-shadow:0 1px 5px rgba(10,35,64,.1)}
  .tdx-next{border-radius:18px;padding:16px;background:linear-gradient(135deg,#edf5ff,#f7fbff);border:1px solid #c8dcf5;display:grid;gap:10px;text-align:left}
  .tdx-next-top,.tdx-row{display:flex;align-items:center;justify-content:space-between;gap:12px}
  .tdx-kicker{font-size:12px;text-transform:uppercase;letter-spacing:.12em;color:#2f75e8;font-weight:900}
  .tdx-next h3{margin:0;font-size:23px;color:#0b2b50}
  .tdx-meta{color:#6f8298;font-size:15px}
  .tdx-pill{display:inline-flex;align-items:center;white-space:nowrap;border-radius:999px;padding:7px 10px;background:#edf4ff;border:1px solid #c9dbf3;color:#174f91;font-size:13px;font-weight:800}
  .tdx-list{background:#fff;border:1px solid #dce5ed;border-radius:18px;overflow:hidden}
  .tdx-row{width:100%;text-align:left;background:#fff;border:0;border-bottom:1px solid #e7edf2;padding:15px 16px;min-height:82px;color:inherit}
  .tdx-row:last-child{border-bottom:0}
  .tdx-row-main{min-width:0;display:grid;gap:4px;flex:1}
  .tdx-row-title{font-size:18px;font-weight:850;color:#0b2b50;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .tdx-row-sub{font-size:14px;color:#70839a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .tdx-row-side{display:flex;align-items:center;gap:8px;flex-shrink:0}
  .tdx-chevron{font-size:30px;line-height:1;color:#2f75e8;font-weight:700}
  .tdx-empty{display:grid;gap:9px;justify-items:center;padding:24px 16px;text-align:center;color:#70839a;line-height:1.5}
  .tdx-empty strong{color:#24466a}
  .tdx-empty button{width:auto;min-height:42px;padding:9px 13px;border-radius:10px}
  .tdx-calendar-note{padding:10px 13px;border-radius:11px;border:1px solid #dbe7f3;background:#f5f9fe;color:#42607e;font-size:12px;line-height:1.5}
  .tdx-root .tdx-row[hidden]{display:none!important}
  .tdx-root,.tdx-root>*{min-width:0;max-width:100%;box-sizing:border-box}
  .tdx-row-side{min-width:0}
  @media(max-width:400px){.tdx-scope-tabs button{font-size:12px}.tdx-pill{white-space:normal;font-size:11px}}
  .tdx-detail{border:0;padding:0;width:100%;max-width:760px;height:100%;max-height:none;margin:0 0 0 auto;background:#f4f7fa}
  .tdx-detail::backdrop{background:rgba(7,26,48,.48)}
  .tdx-page{min-height:100%;display:flex;flex-direction:column}
  .tdx-page-head{position:sticky;top:0;z-index:2;background:#fff;border-bottom:1px solid #dce5ed;padding:14px 16px;display:flex;align-items:center;gap:12px}
  .tdx-back{width:44px;height:44px;border-radius:50%;padding:0;border:0;background:#edf2f6;color:#0b2b50;font-size:26px}
  .tdx-page-title{min-width:0;flex:1}.tdx-page-title h2{margin:0;color:#0b2b50;font-size:21px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tdx-page-title p{margin:2px 0 0;color:#75879a;font-size:13px}
  .tdx-content{padding:18px 16px calc(94px + env(safe-area-inset-bottom));display:grid;gap:16px}
  .tdx-hero{background:#fff;border:1px solid #dce5ed;border-radius:20px;padding:18px;display:grid;gap:14px}
  .tdx-hero h1{margin:0;color:#0b2b50;font-size:30px;line-height:1.04}
  .tdx-status-row{display:flex;gap:8px;flex-wrap:wrap}
  .tdx-facts{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  .tdx-fact{background:#f7fafc;border-radius:14px;padding:12px}.tdx-fact small{display:block;text-transform:uppercase;letter-spacing:.08em;color:#7a8ca0;font-size:10px;font-weight:900;margin-bottom:4px}.tdx-fact strong{color:#0b2b50;font-size:15px}
  .tdx-detail-tabs{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;background:#e9eff5;padding:4px;border-radius:14px;position:sticky;top:73px;z-index:1}
  .tdx-detail-tabs button{border:0;border-radius:10px;background:transparent;min-height:40px;font-weight:800;color:#6a7d91}.tdx-detail-tabs button.active{background:#fff;color:#0b2b50}
  .tdx-results{display:grid;gap:12px;min-width:0}.tdx-results h3{margin:0}.tdx-result-switch{display:flex;gap:8px}.tdx-result-switch button{flex:1;min-height:44px;border:1px solid #c9d8e6;background:#fff;color:#174f91;box-shadow:none;border-radius:10px}.tdx-result-switch button[aria-pressed=true]{background:#174f91;color:#fff}.tdx-result-picker{display:grid;gap:5px;font-size:13px;color:#526b82}.tdx-result-picker select{width:100%;min-height:44px}.tdx-result-counts{display:flex;gap:8px;flex-wrap:wrap}.tdx-result-counts span{flex:1;min-width:65px;padding:9px;background:#f4f7fa;border-radius:8px;text-align:center;font-size:12px;color:#526b82}.tdx-result-counts strong{display:block;font-size:20px;color:#0b2b50}.tdx-result-list{display:grid;gap:8px}.tdx-results .tdx-result-match{display:grid!important;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:6px 10px;align-items:center;background:#fff!important;color:#0b2b50!important;border:1px solid #dce5ed!important;border-radius:12px!important;min-height:80px;width:100%;text-align:left;box-shadow:none!important;padding:10px!important}.tdx-result-match>small{grid-column:1/-1;color:#647991;font-size:11px}.tdx-result-side{min-width:0;display:grid;gap:4px;font-size:13px;overflow-wrap:anywhere}.tdx-result-side:last-child{text-align:right}.tdx-result-side>span{font-size:11px;color:#647991}.tdx-result-side.is-winner>b{color:#176b35}.tdx-result-score{font-size:20px;white-space:nowrap;font-variant-numeric:tabular-nums}.tdx-section{background:#fff;border:1px solid #dce5ed;border-radius:18px;padding:16px}.tdx-section h3{margin:0 0 12px;color:#0b2b50;font-size:18px}
  .tdx-person{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 0;border-top:1px solid #e7edf2}.tdx-person:first-of-type{border-top:0}.tdx-person strong{color:#0b2b50}.tdx-person small{color:#788a9c}
  .tdx-actions{position:fixed;left:0;right:0;bottom:0;background:rgba(255,255,255,.96);backdrop-filter:blur(14px);border-top:1px solid #dce5ed;padding:10px 16px calc(10px + env(safe-area-inset-bottom));display:grid;gap:8px}
  .tdx-actions button{min-height:50px;border-radius:14px;font-size:17px;font-weight:850}.tdx-actions .ghost{background:#fff;color:#0b2b50;border:1px solid #d7e1e9}.tdx-actions button:disabled{background:#e7edf4!important;color:#7d8da0!important;border-color:#d7e0e8!important;box-shadow:none!important;cursor:not-allowed!important}
  @media(min-width:760px){.tdx-detail{height:min(900px,92vh);margin:auto;border-radius:24px;overflow:hidden}.tdx-actions{position:sticky;bottom:0}.tdx-page-head{top:0}}
`;
style.textContent += `
  /* One scroll container; tabs live beside it, not inside it. */
  body dialog.tdx-detail .tdx-page{height:100%;min-height:0!important;overflow:hidden;display:flex;flex-direction:column}
  body dialog.tdx-detail .tdx-page>.tdx-page-head{position:relative!important;top:auto!important;flex:0 0 auto;min-width:0}
  body dialog.tdx-detail .tdx-page>.tdx-content{flex:1 1 auto;min-height:0!important;overflow-y:auto!important;overflow-x:hidden!important;overscroll-behavior:contain;align-content:start!important;grid-auto-rows:max-content}
  body dialog.tdx-detail .tdx-page>.tdx-detail-tabs{position:relative!important;top:auto!important;inset:auto!important;flex:0 0 auto;align-self:stretch!important;display:flex!important;flex-wrap:wrap!important;gap:4px!important;box-sizing:border-box;min-width:0!important;min-height:0!important;max-height:none!important;overflow:visible!important;padding:5px!important;margin:0 12px!important;border:1px solid #dce5ed!important;border-radius:12px!important;background:#edf2f7!important;box-shadow:none!important;z-index:1}
  body dialog.tdx-detail .tdx-page>.tdx-detail-tabs>button{flex:1 1 0!important;width:auto!important;min-width:0!important;min-height:44px!important;height:auto!important;max-height:none!important;padding:7px 3px!important;border:0!important;border-radius:8px!important;background:transparent!important;background-image:none!important;color:#526b82!important;box-shadow:none!important;font-size:clamp(11px,3.1vw,14px)!important;font-weight:750!important;white-space:normal!important;overflow-wrap:anywhere;text-overflow:clip!important;line-height:1.15!important}
  body dialog.tdx-detail .tdx-page>.tdx-detail-tabs>button.active{background:#174f91!important;color:#fff!important;font-weight:850!important}
  body dialog.tdx-detail .tdx-page>.tdx-detail-tabs>button:focus-visible{outline:2px solid #174f91!important;outline-offset:1px}
  body dialog.tdx-detail .tdx-page>.tdx-detail-tabs>.tdx-admin-tab{flex:0 0 100%!important;min-height:36px!important}
  body dialog.tdx-detail .tdx-page:has(>.tdx-detail-tabs>[data-tab="results"].active)>.tdx-content>.tdx-hero{display:none!important}
  body dialog.tdx-detail .tdx-page .tdx-results{padding:12px!important}
  body dialog.tdx-detail .tdx-page .tdx-result-switch>button{min-width:0!important;min-height:44px!important;background:#fff!important;color:#174f91!important;border:1px solid #c9d8e6!important;box-shadow:none!important;font-size:14px!important;padding:8px 5px!important}
  body dialog.tdx-detail .tdx-page .tdx-result-switch>button[aria-pressed="true"]{background:#174f91!important;color:#fff!important}
  body dialog.tdx-detail .tdx-page .tdx-result-match{font-size:14px!important;white-space:normal!important}
  body dialog.tdx-detail .tdx-page>.tdx-actions{flex:0 0 auto}
  @media(max-width:759px){body dialog.tdx-detail .tdx-page>.tdx-content{padding:12px 12px calc(16px + env(safe-area-inset-bottom))!important}body dialog.tdx-detail .tdx-page>.tdx-page-head{padding:10px 12px!important;gap:10px!important}body dialog.tdx-detail .tdx-page>.tdx-page-head>.tdx-back{flex:0 0 44px;width:44px!important;min-height:44px!important;height:44px!important;padding:0!important;background:#edf2f6!important;color:#174f91!important;box-shadow:none!important}body dialog.tdx-detail .tdx-page-title h2{font-size:18px!important}}
`;
style.textContent += `
  /* The portal's default buttons are full-width. Reserve bounded columns for
     the header controls so neither can squeeze the tournament title to zero. */
  body dialog.tdx-detail .tdx-page>.tdx-page-head{display:grid!important;grid-template-columns:44px minmax(0,1fr);align-items:center;box-sizing:border-box;width:100%;max-width:100%;height:auto;min-width:0}
  body dialog.tdx-detail .tdx-page>.tdx-page-head.tdx-page-head--share{grid-template-columns:44px minmax(0,1fr) 56px}
  body dialog.tdx-detail .tdx-page>.tdx-page-head>.tdx-back{width:44px!important;max-width:44px!important;min-width:0!important;min-height:44px!important;height:44px!important;padding:0!important;justify-self:center}
  body dialog.tdx-detail .tdx-page>.tdx-page-head>.tdx-page-title{min-width:0;width:100%;max-width:100%;overflow:hidden}
  body dialog.tdx-detail .tdx-page>.tdx-page-head>.tdx-page-title h2{display:-webkit-box;white-space:normal!important;overflow-wrap:anywhere;overflow:hidden;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-height:1.2!important}
  body dialog.tdx-detail .tdx-page>.tdx-page-head>.tdx-page-title p{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  body dialog.tdx-detail .tdx-page>.tdx-page-head>.tdx-share-button{display:flex!important;align-items:center;justify-content:center;box-sizing:border-box;width:56px!important;min-width:0!important;max-width:56px!important;height:44px!important;min-height:44px!important;padding:0 6px!important;border-radius:10px!important;border:1px solid #d4e2f2!important;background:#edf5ff!important;color:#174f91!important;box-shadow:none!important;font-size:14px!important;line-height:1!important;font-weight:850;white-space:nowrap}
  .tdx-share-feedback{font-size:12px;color:#126b42}
  .tdx-share-feedback:empty{display:none}
`;
document.head.appendChild(style);

if(signupSection) signupSection.classList.add("hidden");
if(baseTournamentSection) baseTournamentSection.classList.add("hidden");
if(summariesSection) summariesSection.classList.add("hidden");

const root=document.createElement("section");
root.className="card tdx-root";
root.dataset.portalSection="tournaments";
if(baseTournamentSection?.parentNode) baseTournamentSection.parentNode.insertBefore(root,baseTournamentSection);

const dialog=document.createElement("dialog");
dialog.className="tdx-detail";
document.body.appendChild(dialog);

function filtered(){
  const own=(calendarScope==="mine");
  const source=own?allTournaments.filter(isMine):allTournaments;
  if(activeFilter==="past") return source.filter(isFinished).sort((a,b)=>(parseDate(b.start_at)?.getTime()||0)-(parseDate(a.start_at)?.getTime()||0));
  return source.filter(isUpcoming).sort((a,b)=>(parseDate(a.start_at)?.getTime()||Infinity)-(parseDate(b.start_at)?.getTime()||Infinity));
}
function nextForMe(){
  return allTournaments.filter(t=>isMine(t)&&!isFinished(t)&&!["eliminated","completed"].includes(String(regFor(t)?.status||"")))
    .sort((a,b)=>(parseDate(a.start_at)?.getTime()||Infinity)-(parseDate(b.start_at)?.getTime()||Infinity))[0] || null;
}
function emptyCalendar(){
  if(calendarScope==="mine"&&!token()) return '<div class="tdx-empty"><strong>Logg inn for å se dine turneringer</strong><span>Du kan fortsatt se alle kommende turneringer i klubbkalenderen.</span><button type="button" data-calendar-login>Gå til innlogging</button></div>';
  if(calendarScope==="mine"&&accountReadError) return `<div class="tdx-empty"><strong>Kunne ikke hente dine turneringer</strong><span>${esc(accountReadError)}</span><button type="button" data-calendar-retry>Prøv igjen</button></div>`;
  if(calendarScope==="mine"&&activeFilter==="past") return '<div class="tdx-empty"><strong>Ingen tidligere turneringer funnet</strong><span>Her vises turneringer med registrert innsjekking eller fullførte kamper – ikke turneringer du bare var påmeldt i.</span></div>';
  if(calendarScope==="mine") return '<div class="tdx-empty"><strong>Du har ingen kommende påmeldinger</strong><span>Finn en turnering i klubbkalenderen.</span><button type="button" data-calendar-explore>Se klubbkalenderen</button></div>';
  return activeFilter==="past"?'<div class="tdx-empty">Ingen tidligere klubbturneringer.</div>':'<div class="tdx-empty">Ingen kommende klubbturneringer akkurat nå.</div>';
}
function render(){
  const personalReady=Boolean(token())&&!accountReadError;
  const items=calendarScope==="mine"&&!personalReady?[]:filtered();
  const next=calendarScope==="mine"&&personalReady&&activeFilter==="upcoming"?nextForMe():null;
  const personalTitle=calendarScope==="mine";
  root.innerHTML=`<div class="tdx-head"><div><p class="eyebrow">${personalTitle?"For deg":"For alle"}</p><h2>${personalTitle?"Mine turneringer":"Klubbkalender"}</h2><p class="tdx-intro">${personalTitle?"Påmeldinger og turneringer du faktisk har deltatt i.":"Se alle turneringer i klubben, finn nye og meld deg på."}</p></div></div>
    <div class="tdx-scope-tabs" role="group" aria-label="Velg kalender">
      <button type="button" class="${personalTitle?"active":""}" data-calendar-scope="mine" aria-pressed="${personalTitle}">Mine turneringer</button>
      <button type="button" class="${!personalTitle?"active":""}" data-calendar-scope="club" aria-pressed="${!personalTitle}">Klubbkalender</button>
    </div>
    <div class="tdx-tabs" role="group" aria-label="Velg periode">
      <button type="button" class="${activeFilter==="upcoming"?"active":""}" data-filter="upcoming" aria-pressed="${activeFilter==="upcoming"}">Kommende</button>
      <button type="button" class="${activeFilter==="past"?"active":""}" data-filter="past" aria-pressed="${activeFilter==="past"}">Tidligere</button>
    </div>
    ${next?`<button class="tdx-next" data-open="${Number(next.id)}"><div class="tdx-next-top"><span class="tdx-kicker">Din neste turnering</span><span class="tdx-pill">${esc(statusLabel(regFor(next)?.status))}</span></div><h3>${esc(next.name)}</h3><div class="tdx-meta">${esc(fmtDate(next.start_at))}${fmtTime(next.start_at)?` · ${esc(fmtTime(next.start_at))}`:""}</div></button>`:""}
    ${calendarScope==="mine"&&activeFilter==="past"&&personalHistoryError?`<p class="tdx-calendar-note" role="status">${esc(personalHistoryError)}</p>`:""}
    <div class="tdx-list">${items.length?items.map(rowHtml).join(""):emptyCalendar()}</div>`;
  root.querySelectorAll("[data-calendar-scope]").forEach(b=>b.addEventListener("click",()=>{
    calendarScope=b.dataset.calendarScope;render();
    if(calendarScope==="mine"&&activeFilter==="past") void ensurePersonalHistory();
  }));
  root.querySelectorAll("[data-filter]").forEach(b=>b.addEventListener("click",()=>{
    activeFilter=b.dataset.filter;render();
    if(calendarScope==="mine"&&activeFilter==="past") void ensurePersonalHistory();
  }));
  root.querySelectorAll("[data-open]").forEach(b=>b.addEventListener("click",()=>openDetail(Number(b.dataset.open))));
  root.querySelector("[data-calendar-explore]")?.addEventListener("click",()=>{calendarScope="club";activeFilter="upcoming";render();});
  root.querySelector("[data-calendar-login]")?.addEventListener("click",()=>{window.location.hash="#profile";});
  root.querySelector("[data-calendar-retry]")?.addEventListener("click",()=>{void loadData();});
}
function rowHtml(t){
  const reg=regFor(t);
  const count=Number(t.registration_count||0);
  const mine=isMine(t),finished=isFinished(t);
  const played=confirmedPlayedIds.has(String(t.id));
  const badge=finished?(calendarScope==="mine"?participationBadge({finished:true,registrationStatus:reg?.status,hasCompletedMatch:played}):"Resultater")
    :mine?statusLabel(reg?.status):`${count} ${count===1?"deltaker":"deltakere"}`;
  return `<button class="tdx-row" type="button" data-open="${Number(t.id)}"><span class="tdx-row-main"><span class="tdx-row-title">${esc(t.name)}</span><span class="tdx-row-sub">${esc(fmtDate(t.start_at))}${fmtTime(t.start_at)?` · ${esc(fmtTime(t.start_at))}`:""} · ${esc(publicStatus(t))}</span></span><span class="tdx-row-side"><span class="tdx-pill">${esc(badge)}</span><span class="tdx-chevron" aria-hidden="true">›</span></span></button>`;
}

async function openDetail(id, { updateUrl = true, retry = false } = {}){
  const validId = validTournamentId(id);
  if (!validId) return;
  if (!retry && dialog.open && dialog.dataset.tournamentId === validId) return;
  if (updateUrl) setTournamentLocation(validId);
  currentDetail = null;
  clearTimeout(detailCheckinTimer);
  const revision=++detailRevision;
  resultData=null;resultError="";resultSelection="all";
  dialog.dataset.tournamentId=validId;
  dialog.innerHTML=`<div class="tdx-page"><div class="tdx-page-head"><button class="tdx-back">‹</button><div class="tdx-page-title"><h2>Turnering</h2><p>Henter detaljer …</p></div></div></div>`;
  dialog.querySelector(".tdx-back")?.addEventListener("click",()=>dialog.close()); if(!dialog.open)dialog.showModal();
  try {
    const detail=await api(`/tournaments/${validId}`);
    if(revision!==detailRevision||!dialog.open)return;
    const t=detail.tournament||detail;
    if (validTournamentId(t?.id) !== validId) throw new Error("Turneringsdata samsvarer ikke med lenken.");
    const players=Array.isArray(t.registrations)?t.registrations:[];
    const matches=Array.isArray(t.matches)?t.matches:[];
    const finished=["completed","archived"].includes(String(t.status));
    resultSelection=personalPlayerId&&calendarScope==="mine"?"mine":"all";
    renderDetail(t,players,matches,regFor(t),finished?"results":"overview");
  } catch(error) {
    if(revision!==detailRevision||!dialog.open)return;
    const missing = error?.status === 404;
    const message = missing ? "Turneringen finnes ikke lenger eller er fjernet." : "Kunne ikke hente turneringen akkurat nå. Prøv igjen.";
    dialog.innerHTML=`<div class="tdx-page"><div class="tdx-page-head"><button class="tdx-back">‹</button><div class="tdx-page-title"><h2>Kunne ikke åpne turneringen</h2></div></div><div class="tdx-content"><p role="status">${esc(message)}</p>${missing?"":'<button type="button" data-detail-retry>Prøv igjen</button>'}</div></div>`;
    dialog.querySelector('.tdx-back')?.addEventListener('click',()=>dialog.close());
    dialog.querySelector('[data-detail-retry]')?.addEventListener('click',()=>void openDetail(validId,{updateUrl:false,retry:true}));
  }
}
function renderDetail(t,players,matches,reg,tab){
  currentDetail=t;
  detailActionsMarkup=actionsHtml(t,reg);
  clearTimeout(detailCheckinTimer);
  const completed=matches.filter(m=>String(m.status)==="completed"); const participantCount=players.filter(p=>String(p.status)!=="withdrawn").length; const finished=isFinished(t); const groupsVisible=showsGroups(t);
  const preservedAdminTab=dialog.querySelector(".tdx-admin-tab");
  if(preservedAdminTab) preservedAdminTab.classList.remove("active");
  dialog.innerHTML=`<div class="tdx-page"><div class="tdx-page-head tdx-page-head--share"><button class="tdx-back">‹</button><div class="tdx-page-title"><h2>${esc(t.name)}</h2><p>${esc(fmtDate(t.start_at))}${fmtTime(t.start_at)?` · ${esc(fmtTime(t.start_at))}`:""}</p></div><button type="button" class="tdx-share-button" data-share-tournament>Del</button></div>
    <nav class="tdx-detail-tabs" aria-label="Turneringsvisning">${["completed","archived"].includes(String(t.status))?`<button class="${tab==="results"?"active":""}" data-tab="results">Resultater</button>`:""}<button class="${tab==="overview"?"active":""}" data-tab="overview">Oversikt</button>${groupsVisible?`<button data-tab="groups">Grupper</button>`:""}<button class="${tab==="players"?"active":""}" data-tab="players">Deltakere</button></nav>
    <div class="tdx-content"><div class="tdx-hero"><div class="tdx-status-row"><span class="tdx-pill">${esc(publicStatus(t))}</span>${!finished?`<span class="tdx-pill" data-personal-reg ${reg?"":"hidden"}>${reg?esc(statusLabel(reg.status)):""}</span>`:""}</div><h1>${esc(t.name)}</h1><div class="tdx-facts"><div class="tdx-fact"><small>Når</small><strong>${esc(fmtLong(t.start_at))}</strong></div><div class="tdx-fact"><small>Deltakere</small><strong>${participantCount}</strong></div>${groupsVisible?`<div class="tdx-fact"><small>Kamper</small><strong>${matches.length}</strong></div><div class="tdx-fact"><small>Ferdige</small><strong>${completed.length}</strong></div>`:""}</div></div>
    <p class="tdx-share-feedback" role="status" aria-live="polite"></p>${tab==="results"?`<section class="tdx-section tdx-results"><p class="muted">Henter resultater …</p></section>`:tab==="players"?playersHtml(players):overviewHtml(t,players,matches)}</div>${detailActionsMarkup}</div>`;
  const detailTabs=dialog.querySelector(".tdx-detail-tabs");
  if(preservedAdminTab&&detailTabs) detailTabs.appendChild(preservedAdminTab);
  detailTabs?.querySelectorAll("[data-tab]").forEach(b=>b.setAttribute("aria-pressed",String(b.classList.contains("active"))));
  dialog.querySelector('.tdx-back')?.addEventListener('click',()=>dialog.close());
  dialog.querySelectorAll('[data-tab]').forEach(b=>{
    if(b.dataset.tab==="groups") return;
    b.addEventListener('click',()=>renderDetail(t,players,matches,reg,b.dataset.tab));
  });
  const share=dialog.querySelector("[data-share-tournament]");
  share?.addEventListener("click",async()=>{
    share.disabled=true;
    try {
      const result=await shareTournament(t.id,t.name);
      const note=dialog.querySelector(".tdx-share-feedback");
      if(share.isConnected&&note) note.textContent=result==="copied"?"Lenke kopiert.":result==="manual"?"Kopier lenken som vises.":"";
    } catch { if(share.isConnected) dialog.querySelector(".tdx-share-feedback").textContent="Kunne ikke dele lenken. Prøv igjen."; }
    finally { if(share.isConnected)share.disabled=false; }
  });
  bindDetailActions(t);
  if(tab==="results")void showFinishedResults(t,players);
}

// Completed tournament results use the existing canonical results endpoint once.
// Filtering is local; opening a match reuses the shared detailed match card.
function resultId(value){const n=Number(value);return Number.isSafeInteger(n)&&n>0?String(n):"";}
function resultNumber(value){return value==null||value===""?null:Number.isFinite(Number(value))?Number(value):null;}
function resultAvg(value){const n=resultNumber(value);return n===null?"–":n.toLocaleString("nb-NO",{minimumFractionDigits:2,maximumFractionDigits:2});}
function buildResultModel(matches,registrations,ownId,selection){
  const done=(Array.isArray(matches)?matches:[]).filter(m=>String(m.status)==="completed"&&resultId(m.id));
  const people=new Map();
  for(const m of done)for(const side of ["a","b"]){
    const id=resultId(m["player_"+side+"_id"]);
    if(id&&!people.has(id))people.set(id,String(m["player_"+side+"_name"]||"Spiller "+id));
  }
  for(const r of registrations||[]){
    const id=resultId(r.player_id||r.id);
    if(id&&people.has(id))people.set(id,String(r.display_name||r.player_name||people.get(id)));
  }
  const mine=resultId(ownId);
  const selected=selection==="mine"?mine:resultId(selection);
  const valid=selection==="all"||(selection==="mine"&&people.has(mine))||people.has(selected);
  const current=valid?selection:"all";
  const player=current==="all"?"":selected;
  const visible=done.filter(m=>!player||[resultId(m.player_a_id),resultId(m.player_b_id)].includes(player));
  const wins=player?visible.filter(m=>resultId(m.winner_player_id)===player).length:0;
  const losses=player?visible.filter(m=>resultId(m.winner_player_id)&&resultId(m.winner_player_id)!==player).length:0;
  return {done,people:[...people].sort((a,b)=>a[1].localeCompare(b[1],"nb-NO")),mine:people.has(mine)?mine:"",current,player,visible,wins,losses,draws:visible.length-wins-losses};
}
async function showFinishedResults(t,players){
  const section=dialog.querySelector(".tdx-results");if(!section)return;
  const revision=detailRevision;
  if(!resultData&&!resultError){
    try{const data=await api(`/tournaments/${t.id}/results`);if(revision!==detailRevision)return;
      if(!Array.isArray(data?.items))throw Error("Resultatlisten mangler.");
      resultData=data.items;
    }catch(error){if(revision!==detailRevision)return;resultError=error.message||"Kunne ikke hente resultater.";}
  }
  if(!section.isConnected||revision!==detailRevision||!dialog.open)return;
  if(resultError){section.innerHTML=`<h3>Resultater</h3><p class="muted">${esc(resultError)}</p><button type="button" class="ghost" data-results-retry>Prøv igjen</button>`;section.querySelector("[data-results-retry]").onclick=()=>{resultError="";section.innerHTML="<p>Henter resultater …</p>";void showFinishedResults(t,players);};return;}
  const paint=()=>{
    const model=buildResultModel(resultData,players,personalPlayerId,resultSelection);resultSelection=model.current;
    const opts=model.people.map(([id,name])=>`<option value="${id}" ${model.current===id?"selected":""}>${esc(name)}</option>`).join("");
    section.innerHTML=`<h3>Resultater</h3><div class="tdx-result-switch"><button type="button" data-result-filter="all" aria-pressed="${model.current==="all"}">Alle kamper</button>${model.mine?`<button type="button" data-result-filter="mine" aria-pressed="${model.current==="mine"}">Mine kamper</button>`:""}</div><label class="tdx-result-picker">Velg spiller<select aria-label="Velg spiller"><option value="">Alle spillere</option>${opts}</select></label>${model.player?`<div class="tdx-result-counts"><span><strong>${model.visible.length}</strong> Kamper</span><span><strong>${model.wins}</strong> Seire</span><span><strong>${model.losses}</strong> Tap</span>${model.draws?`<span><strong>${model.draws}</strong> Uavgjort</span>`:""}</div>`:""}<p class="muted">${model.visible.length} fullførte kamper · Trykk for kampdetaljer</p><div class="tdx-result-list">${model.visible.map(m=>{
      const id=resultId(m.id),a=resultId(m.player_a_id),b=resultId(m.player_b_id),winner=resultId(m.winner_player_id);
      const al=resultNumber(m.player_a_legs),bl=resultNumber(m.player_b_legs);
      const score=al===null||bl===null?"–":`${al}–${bl}`;
      const outcome=model.player?(winner===model.player?"Seier":winner?"Tap":"Uavgjort"):"";
      return `<button type="button" class="tdx-result-match" data-result-match="${id}"><small>${esc(String(m.round_label||m.bracket_label||m.group_name||"Kamp").replace(/\bRound\b/gi,"Runde"))}${outcome?" · "+outcome:""}</small><span class="tdx-result-side ${winner===a?"is-winner":""}"><b>${esc(m.player_a_name||"Spiller A")}</b><span>3DA ${resultAvg(m.player_a_average)}</span></span><strong class="tdx-result-score">${score}</strong><span class="tdx-result-side ${winner===b?"is-winner":""}"><b>${esc(m.player_b_name||"Spiller B")}</b><span>3DA ${resultAvg(m.player_b_average)}</span></span></button>`;
    }).join("")||'<p class="muted">Ingen fullførte kamper i dette utvalget.</p>'}</div>`;
    const select=section.querySelector("select");select.value=model.player||"";
    select.onchange=()=>{resultSelection=select.value||"all";paint();};
    section.querySelectorAll("[data-result-filter]").forEach(b=>b.onclick=()=>{resultSelection=b.dataset.resultFilter;paint();});
    section.querySelectorAll("[data-result-match]").forEach(b=>b.onclick=async()=>{
      if(b.disabled)return;b.disabled=true;
      try{const {openSharedMatchCard}=await import("../../packages/ui-assets/match-detail-card.js?v=20261213-match-card-first9-01");await openSharedMatchCard(Number(b.dataset.resultMatch));}
      catch(error){b.title=error.message||"Kunne ikke åpne kampkort";const note=document.createElement("p");note.className="muted";note.textContent=b.title;b.after(note);}
      finally{b.disabled=false;}
    });
  };paint();
}

function overviewHtml(t,players,matches){ const active=players.filter(p=>String(p.status)!=="withdrawn"); return `<div class="tdx-section"><h3>${isFinished(t)?"Oppsummering":"Om turneringen"}</h3><p class="muted">${active.length} ${active.length===1?"deltaker":"deltakere"}${showsGroups(t)?` · ${matches.filter(m=>String(m.status)==="completed").length} ferdige kamper. Se Grupper for tabell og kamper, eller Deltakere for spillerlisten.`:". Se Deltakere for spillerlisten."}</p></div>`; }
function playersHtml(players){ const active=players.filter(p=>String(p.status)!=="withdrawn"); return `<div class="tdx-section"><h3>Deltakere (${active.length})</h3>${active.length?active.map(p=>{const playerId=Number(p.player_id||p.id||0);return `<div class="tdx-person" data-tdx-player-id="${playerId}"><span><strong>${esc(p.display_name||p.player_name||"Spiller")}</strong>${p.nickname?`<small> · ${esc(p.nickname)}</small>`:""}</span><small>${esc(statusLabel(p.status))}</small></div>`;}).join(""):`<p class="muted">Ingen deltakere registrert ennå.</p>`}</div>`; }
function registrationOpen(t) {
  // Prefer the detail's authoritative state; support a rolling deployment by
  // using the same tournament's catalog entry, never another tournament's state.
  const status = String(t.status || "").toLowerCase();
  const state = String(t.registration_state || allTournaments.find(item=>String(item.id)===String(t.id))?.registration_state || "");
  return !["ready","in_progress","completed","archived","cancelled","canceled"].includes(status) && state === "open";
}
function actionsHtml(t,reg){
  if(isFinished(t)) return "";
  if(!token()) return `<div class="tdx-actions">${registrationOpen(t)?'<button data-action="login">Logg inn for å melde deg på</button>':`<button disabled>${esc(publicStatus(t))}</button>`}</div>`;
  if(accountToken!==token()) return `<div class="tdx-actions"><button disabled>Henter påmeldingsstatus …</button></div>`;
  if(accountReadError) return `<div class="tdx-actions"><p role="status">${esc(accountReadError)}</p><button data-action="retry-account">Prøv igjen</button></div>`;
  const s=String(reg?.status||"");
  if(s==="registered") return `<div class="tdx-actions"><button data-action="checkin" disabled>Sjekk inn</button><button class="ghost" data-action="withdraw">Meld av</button></div>`;
  if(s==="checked_in") return `<div class="tdx-actions"><button disabled>Sjekket inn</button><button class="ghost" data-action="withdraw">Meld av</button></div>`;
  if(s==="waitlisted") return `<div class="tdx-actions"><button class="ghost" data-action="withdraw">Fjern meg fra ventelisten</button></div>`;
  if(eligibility?.can_register === false) {
    const reason = esc(eligibility.message || "Kontingenten må ordnes før du kan melde deg på.");
    return `<div class="tdx-actions"><p class="tdx-action-error" role="status">${reason}</p><button data-action="payments">Ordne kontingent</button></div>`;
  }
  return registrationOpen(t)?`<div class="tdx-actions"><button data-action="register">Meld meg på</button></div>`:`<div class="tdx-actions"><button disabled>${esc(publicStatus(t))}</button></div>`;
}
let actionPending = false;

function bindDetailActions(t) {
  dialog.querySelectorAll('[data-action]').forEach(b=>b.addEventListener('click',()=>performAction(t,b.dataset.action)));
  const checkin=dialog.querySelector('[data-action="checkin"]');
  if(checkin)void refreshDetailCheckin(t.id,checkin);
}

function refreshDetailActions(){
  if(!dialog.open||!currentDetail||actionPending)return;
  const reg=regFor(currentDetail);
  const badge=dialog.querySelector("[data-personal-reg]");
  if(badge){badge.hidden=!reg;badge.textContent=reg?statusLabel(reg.status):"";}
  const current = dialog.querySelector(".tdx-actions");
  const html = actionsHtml(currentDetail,reg);
  if (!current || !html || detailActionsMarkup===html) return;
  detailActionsMarkup=html;
  // The detail and active tab remain intact while identity loads in the background.
  const template = document.createElement("template");
  template.innerHTML=html;
  const next=template.content.firstElementChild;
  if (next) {
    clearTimeout(detailCheckinTimer);
    detailCheckinRevision++;
    current.replaceWith(next);
    bindDetailActions(currentDetail);
  }
}

// Fail closed until the authenticated status endpoint confirms the window is open.
// The button never starts enabled, including when switching tabs or opening from Home.
async function refreshDetailCheckin(tournamentId,button){
  if(!dialog.open||!button?.isConnected||Number(dialog.dataset.tournamentId)!==Number(tournamentId))return;
  clearTimeout(detailCheckinTimer);
  if(document.hidden)return;
  if(actionPending){
    detailCheckinTimer=setTimeout(()=>void refreshDetailCheckin(tournamentId,button),1000);
    return;
  }
  const revision=++detailCheckinRevision;
  button.disabled=true;
  let delay=30000;
  try{
    const status=await (window.BlindleiaCheckinWindow?.getStatus
      ? window.BlindleiaCheckinWindow.getStatus(Number(tournamentId))
      : api(`/tournaments/${tournamentId}/check-in-status`,{auth:true}));
    if(revision!==detailCheckinRevision||!dialog.open||!button.isConnected||Number(dialog.dataset.tournamentId)!==Number(tournamentId))return;
    if(status?.registration_status==="checked_in"){
      button.textContent="Sjekket inn";
    }else if(status?.window_state==="not_open"){
      const opens=parseDate(status.opens_at);
      button.textContent=opens?`Innsjekk åpner ${fmtDate(status.opens_at)} kl. ${fmtTime(status.opens_at)}`:"Innsjekk ikke åpnet";
      if(opens&&opens.getTime()>Date.now())delay=Math.min(delay,opens.getTime()-Date.now()+250);
    }else if(status?.window_state==="closed"){
      button.textContent="Innsjekk stengt";
    }else if(status?.window_state==="open"&&status.registration_status==="registered"){
      button.textContent="Sjekk inn";
      button.disabled=false;
    }else{
      button.textContent="Innsjekk ikke tilgjengelig";
    }
  }catch{
    if(revision===detailCheckinRevision&&button.isConnected)button.textContent="Innsjekk ikke tilgjengelig";
  }
  if(revision===detailCheckinRevision&&dialog.open&&button.isConnected&&Number(dialog.dataset.tournamentId)===Number(tournamentId)){
    detailCheckinTimer=setTimeout(()=>void refreshDetailCheckin(tournamentId,button),delay);
  }
}
dialog.addEventListener("close",()=>{
  if(dialog.open)return;
  clearTimeout(detailCheckinTimer);
  detailRevision++;
  currentDetail=null;
  // Login deliberately keeps the ID in the URL; calendar close removes it.
  if(window.location.hash==="#tournaments" && linkedTournamentId()===dialog.dataset.tournamentId) {
    setTournamentLocation("",{replace:true});
  }
});
function syncSharedRoute(){
  const id=linkedTournamentId();
  if(window.location.hash==="#tournaments" && id) {
    // Independent of selected club, calendar filters, or list/API completion.
    void openDetail(id,{updateUrl:false});
  } else if(dialog.open) {
    dialog.close();
  }
}
window.addEventListener("popstate",syncSharedRoute);
window.addEventListener("hashchange",syncSharedRoute);
function refreshVisibleDetailCheckin(){
  if(document.hidden||!dialog.open)return;
  const button=dialog.querySelector('[data-action="checkin"]');
  if(button)void refreshDetailCheckin(Number(dialog.dataset.tournamentId),button);
}
document.addEventListener("visibilitychange",refreshVisibleDetailCheckin);
window.addEventListener("bd:player-state-changed",refreshVisibleDetailCheckin);

async function performAction(t,action){
  const id=Number(t.id);
  if(actionPending || !Number.isSafeInteger(id) || id<=0) return;
  const button=dialog.querySelector(`[data-action="${action}"]`);
  if(!button||button.disabled)return;
  if(action==="login"){
    // Keep the tournament in the URL across refresh, including the profile page.
    setTournamentLocation(id,{replace:true,hash:"#profile"});
    dialog.close();
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    return;
  }
  if(action==="retry-account"){void loadData();return;}
  const detailAtStart=detailRevision;
  actionPending=true;
  const label=button?.textContent || "";
  if(button){button.disabled=true;button.setAttribute("aria-busy","true");}
  dialog.querySelector(".tdx-action-error")?.remove();
  try{
    if(action==="payments") {
      dialog.close();
      window.location.hash="#profile";
      window.setTimeout(()=>document.getElementById("memberAccountSection")?.scrollIntoView({behavior:"smooth",block:"start"}),80);
      return;
    }
    if(action==="checkin"){
      // The visible detail must use the same window/method/code validation as
      // Home and the main registration list, never an unauthenticated POST.
      if(typeof window.BlindleiaCheckinWindow?.open!=="function") throw new Error("Innsjekkmodulen er ikke klar. Prøv igjen.");
      await window.BlindleiaCheckinWindow.open(id);
      return;
    }
    if(action==="register") await api(`/tournaments/${id}/register`,{method:"POST",auth:true});
    else if(action==="withdraw") await api(`/tournaments/${id}/register`,{method:"DELETE",auth:true});
    await loadData();
    // Refresh the detail in place rather than close and reopen the dialog.
    const data=await api(`/tournaments/${id}`);
    const updated=data.tournament||data;
    if (!dialog.open || detailRevision!==detailAtStart || String(updated.id)!==String(id)) return;
    renderDetail(updated,Array.isArray(updated.registrations)?updated.registrations:[],Array.isArray(updated.matches)?updated.matches:[],regFor(updated),"overview");
  }catch(error){
    const actions=dialog.querySelector(".tdx-actions");
    if(actions){
      const note=document.createElement("p");
      note.className="tdx-action-error";
      note.setAttribute("role","alert");
      note.textContent=error?.message||"Handlingen kunne ikke gjennomføres. Prøv på nytt.";
      actions.prepend(note);
    }
  }finally{
    actionPending=false;
    if(button?.isConnected){
      button.removeAttribute("aria-busy");
      if(action==="checkin")void refreshDetailCheckin(id,button);
      else{button.disabled=false;button.textContent=label;}
    }
  }
}


async function ensurePersonalHistory(){
  if(!token()||!personalPlayerId) return;
  const requestKey=String(clubId())+":"+String(personalPlayerId);
  if(historyCacheKey===requestKey) return;
  if(historyRequest) return historyRequest;
  historyRequest=(async()=>{
    try{
      // Read only on demand for personal history: legacy tournament records can
      // still say "registered" after somebody actually played a match.
      const data=await api("/players/"+personalPlayerId+"/matches");
      if(requestKey!==String(clubId())+":"+String(personalPlayerId)) return;
      const rows=Array.isArray(data?.items)?data.items:[];
      confirmedPlayedIds=new Set(rows
        .filter(match=>!match.status||String(match.status)==="completed")
        .map(match=>String(match.tournament_id||""))
        .filter(id=>/^[1-9][0-9]*$/.test(id)));
      historyCacheKey=requestKey;
      personalHistoryError="";
    }catch(error){
      if(requestKey===String(clubId())+":"+String(personalPlayerId)){
        personalHistoryError="Kamphistorikken kunne ikke hentes. Tidligere turneringer kan være ufullstendige. Prøv Oppdater.";
      }
    }finally{
      historyRequest=null;
      if(calendarScope==="mine"&&activeFilter==="past") render();
    }
  })();
  return historyRequest;
}

async function loadData(){
  if(loading){reloadQueued=true;return;}
  loading=true;
  try{
    const cid=clubId();
    const requestToken=token();
    const signedIn=Boolean(requestToken);
    const [regResult,allResult,dashboardResult,eligibilityResult]=await Promise.all([
      cid?api("/clubs/"+cid+"/registration-tournaments").then(data=>({data})).catch(error=>({error})):Promise.resolve({data:null}),
      cid?api("/clubs/"+cid+"/tournaments").then(data=>({data})).catch(error=>({error})):Promise.resolve({data:null}),
      signedIn?api("/me/dashboard",{auth:true}).then(data=>({data})).catch(error=>({error})):Promise.resolve({data:null}),
      signedIn?api("/me/eligibility",{auth:true}).catch(()=>null):Promise.resolve(null),
    ]);
    if(cid!==clubId()||requestToken!==token()){reloadQueued=true;return;}
    accountToken=requestToken;
    accountReadError=dashboardResult.error
      ? "Kunne ikke hente påmeldingene dine. Oppdater og prøv igjen." : "";
    eligibility=eligibilityResult?.eligibility||null;
    upcoming=regResult.data?.items||[];
    const all=allResult.data?.items||[];
    const byId=new Map();
    // A detail from the registration endpoint must never turn a club-wide
    // entry into a personal registration. Only /me/dashboard does that.
    [...all,...upcoming].forEach(t=>{
      const id=Number(t.id);
      if(Number.isSafeInteger(id)&&id>0) byId.set(id,{...(byId.get(id)||{}),...t});
    });
    allTournaments=[...byId.values()];
    const dashboard=dashboardResult.data;
    registrations=Array.isArray(dashboard?.dashboard?.registrations)
      ?dashboard.dashboard.registrations:[];
    const nextPlayerId=signedIn&&!accountReadError?Number(
      dashboard?.user?.player?.id||
      dashboard?.dashboard?.user?.player_id||
      window.BlindleiaPlayerRuntime?.snapshot?.()?.me?.player?.id||0
    ):0;
    if(nextPlayerId!==personalPlayerId||historyCacheKey&&!historyCacheKey.startsWith(String(cid)+":")){
      confirmedPlayedIds=new Set();
      historyCacheKey="";
      personalHistoryError="";
    }
    personalPlayerId=nextPlayerId;
    render();
    refreshDetailActions();
    consumeHomeRequest();
    if(calendarScope==="mine"&&activeFilter==="past") void ensurePersonalHistory();
  }catch(error){
    accountReadError="Kunne ikke hente kalenderen. Oppdater og prøv igjen.";
    render();
  }finally{
    loading=false;
    consumeHomeRequest();
    if(reloadQueued){reloadQueued=false;void loadData();}
  }
}
function consumeHomeRequest(){
  const request=window.__bdHomeTournamentRequest;
  if(!request||loading||String(window.location.hash).replace(/^#/,"")!=="tournaments")return;
  if(linkedTournamentId()){delete window.__bdHomeTournamentRequest;return;}
  if(request.clubId&&request.clubId!==clubId()){delete window.__bdHomeTournamentRequest;return;}
  delete window.__bdHomeTournamentRequest;
  calendarScope=request.scope==="mine"?"mine":"club";
  const target=allTournaments.find(t=>Number(t.id)===request.id);
  activeFilter=target?(isFinished(target)?"past":"upcoming"):(request.filter==="past"?"past":"upcoming");
  render();
  if(calendarScope==="mine"&&activeFilter==="past")void ensurePersonalHistory();
  if(target)void openDetail(request.id);
}
window.addEventListener("bd:home-tournament-request",()=>{if(!loading){void loadData();}});
window.addEventListener("bd:portal-view",e=>{if(e.detail?.target==="tournaments"){syncSharedRoute();void loadData();}});
window.addEventListener("bd:player-state-changed",()=>loadData());
window.addEventListener("bd:player-data",e=>{
  if(e.detail?.reason==="user"||e.detail?.reason==="anonymous") {
    if(accountToken!==token())refreshDetailActions();
    void loadData();
  }
});
document.getElementById("clubSelect")?.addEventListener("change",()=>loadData());
syncSharedRoute();
window.setTimeout(loadData,350);
