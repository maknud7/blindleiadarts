const API_ROOT = "../api/v1";
let refreshTimer = null;
let enhancing = false;
const planCache = new Map();

function token(){ return localStorage.getItem("bd:token") || ""; }
function esc(value){ return String(value ?? "").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#039;"); }
function formatLabel(value){ return ({groups_playoff:"Gruppespill → sluttspill",groups_only:"Gruppespill",single_elimination:"Cup",swiss:"Swiss"})[String(value||"")] || String(value||""); }
async function api(path,{auth=false}={}){ const headers={}; if(auth&&token()) headers.Authorization=`Bearer ${token()}`; const r=await fetch(`${API_ROOT}${path}`,{headers,cache:"no-store"}); const p=await r.json().catch(()=>null); if(!r.ok||!p?.ok) throw new Error(p?.error?.message||`Forespørselen feilet (${r.status})`); return p.data; }

const style=document.createElement("style");
style.textContent=`
.tdx-detail .tdx-actions{position:static!important;left:auto!important;right:auto!important;bottom:auto!important;margin:0;padding:10px 16px calc(18px + env(safe-area-inset-bottom));background:#fff;border-top:1px solid #dce5ed;backdrop-filter:none!important}
.tdx-detail .tdx-content{padding-bottom:18px!important}
.tdx-format-lines{display:grid;gap:8px;margin-top:12px}.tdx-format-line{display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-top:1px solid #e7edf2}.tdx-format-line:first-child{border-top:0}.tdx-format-line span{color:#74869a}.tdx-format-line strong{color:#0b2b50;text-align:right}
`;
document.head.appendChild(style);

function schedule(delay=80){
  clearTimeout(refreshTimer);
  refreshTimer=setTimeout(enhance,delay);
}

function polishCurrentTab(dialog){
  const overviewActive=!!dialog.querySelector('[data-tab="overview"].active');
  if(!overviewActive) dialog.querySelectorAll(".tdx-format-lines").forEach((node)=>node.remove());

  const playersActive=!!dialog.querySelector('[data-tab="players"].active');
  if(playersActive){
    dialog.querySelectorAll(".tdx-person small").forEach((node)=>{
      if(String(node.textContent||"").trim()==="Påmeldt") node.remove();
    });
  }
  return overviewActive;
}

async function cachedPlan(id){
  if(planCache.has(id)) return planCache.get(id);
  const promise=api(`/tournaments/${id}/wizard-plan`).catch(()=>null);
  planCache.set(id,promise);
  return promise;
}

function applyPlan(overview,plan){
  if(!overview||!plan||overview.querySelector(".tdx-format-lines")) return;
  const format=String(plan.tournament_format||"");
  const score=Number(plan.starting_score||0);
  const groupBo=Number(plan.group_best_of_legs||0), playoffBo=Number(plan.playoff_best_of_legs||0), qualifiers=Number(plan.qualifiers_per_group||0);
  if(!format||!score) return;

  const lines=[`<div class="tdx-format-line"><span>Format</span><strong>${esc(formatLabel(format))}</strong></div>`];
  if(["groups_playoff","groups_only"].includes(format)){
    lines.push(`<div class="tdx-format-line"><span>Gruppespill</span><strong>${score}${groupBo?` · Best av ${groupBo}`:""}</strong></div>`);
  }
  if(format==="groups_playoff"&&qualifiers){
    lines.push(`<div class="tdx-format-line"><span>Videre</span><strong>Topp ${qualifiers} fra hver gruppe</strong></div>`);
  }
  if(format==="groups_playoff"&&playoffBo){
    lines.push(`<div class="tdx-format-line"><span>Sluttspill</span><strong>${score} · Best av ${playoffBo}</strong></div>`);
  }
  if(format==="single_elimination"&&playoffBo){
    lines.push(`<div class="tdx-format-line"><span>Kamper</span><strong>${score} · Best av ${playoffBo}</strong></div>`);
  }
  const box=document.createElement("div");
  box.className="tdx-format-lines";
  box.innerHTML=lines.join("");
  overview.appendChild(box);
}

async function enhance(){
  if(enhancing) return;
  const dialog=document.querySelector("dialog.tdx-detail");
  const tournamentId=Number(dialog?.dataset.tournamentId);
  if(!dialog?.open||!tournamentId) return;
  const overviewActive=polishCurrentTab(dialog);
  const overview=overviewActive?dialog.querySelector('.tdx-section'):null;
  const needsPlan=!!overview&&!overview.querySelector(".tdx-format-lines");
  if(!needsPlan) return;

  enhancing=true;
  try{
    const planData=await cachedPlan(tournamentId);
    if(!dialog.open||Number(dialog.dataset.tournamentId)!==tournamentId) return;
    if(overview&&overview.isConnected) applyPlan(overview,planData?.plan||null);
  }finally{
    enhancing=false;
  }
}

const dialog=document.querySelector("dialog.tdx-detail");
if(dialog){
  const observer=new MutationObserver(()=>{
    if(!dialog.open) return;
    const overview=dialog.querySelector('[data-tab="overview"].active')?dialog.querySelector('.tdx-section'):null;
    const needsPlan=!!overview&&!overview.querySelector('.tdx-format-lines');
    const needsPlayerPolish=!!dialog.querySelector('[data-tab="players"].active .tdx-person small');
    if(needsPlan||needsPlayerPolish) schedule(60);
  });
  observer.observe(dialog,{subtree:true,childList:true});
}
