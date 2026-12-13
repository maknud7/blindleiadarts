const API_ROOT = "../api/v1";

function esc(value){return String(value??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#039;");}
function n(value){if(value===null||value===undefined||value===""||typeof value==="boolean")return null;const parsed=Number(value);return Number.isFinite(parsed)?parsed:null;}
function val(value,digits=0){const parsed=n(value);return parsed===null?"—":parsed.toFixed(digits);}
function first(...values){return values.find(value=>value!==undefined&&value!==null&&value!=="")??null;}
async function api(path){const r=await fetch(`${API_ROOT}${path}`,{cache:"no-store"});const p=await r.json().catch(()=>null);if(!r.ok||!p?.ok)throw new Error(p?.error?.message||`Forespørselen feilet (${r.status})`);return p.data;}

function ensureStyles(){
  if(document.getElementById("bd-shared-match-card-style"))return;
  const s=document.createElement("style");s.id="bd-shared-match-card-style";s.textContent=`
.bd-shared-match-dialog{width:min(720px,calc(100vw - 18px));max-height:92dvh;border:0;border-radius:22px;padding:0;overflow:hidden;background:#fff;color:#0b2b50;box-shadow:0 28px 80px rgba(8,29,54,.34)}.bd-shared-match-dialog::backdrop{background:rgba(8,29,54,.52);backdrop-filter:blur(2px)}
.bd-shared-match-content{max-height:92dvh;padding:20px 18px 24px;overflow:auto}.bd-shared-match-head{position:relative;margin-bottom:16px}.bd-shared-match-head>p:first-child{min-height:40px;padding-right:52px;display:flex;align-items:center}.bd-shared-match-head>h2:not(.bd-shared-match-title){padding-right:52px}.bd-shared-match-head>p{margin:0;color:#71849a;font-size:.82rem}.bd-shared-match-close{position:absolute;right:0;top:0;width:40px!important;height:40px!important;padding:0!important;border-radius:50%!important;border:1px solid #d7e1ec!important;background:#fff!important;color:#5f738c!important;box-shadow:none!important;font-size:1.45rem!important}
.bd-shared-match-title{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:8px;font-size:clamp(1rem,3vw,1.55rem);line-height:1.2;margin:10px 0 10px}.bd-shared-match-title-score{font-size:clamp(1.55rem,5vw,2rem);font-weight:900;white-space:nowrap;font-variant-numeric:tabular-nums}.bd-shared-player-link{appearance:none!important;-webkit-appearance:none!important;width:auto!important;min-width:0!important;min-height:36px!important;margin:0!important;padding:4px 6px!important;border:0!important;border-radius:9px!important;background:transparent!important;color:#0b2b50!important;box-shadow:none!important;font:inherit!important;font-weight:850!important;text-align:left!important;display:inline-flex!important;align-items:center!important;gap:5px!important;justify-content:flex-start!important;overflow:hidden!important}.bd-shared-player-link:last-child{justify-content:flex-end!important;text-align:right!important}.bd-shared-player-link:hover,.bd-shared-player-link:focus-visible{background:#eaf2fb!important;color:#174f91!important}.bd-shared-player-link span:first-child{min-width:0;white-space:normal;overflow-wrap:anywhere;word-break:normal;text-wrap:pretty}.bd-shared-player-link .bd-shared-player-arrow{flex:0 0 auto;color:#5d7fa5;font-size:1.05em;line-height:1}
.bd-shared-match-board{border:1px solid #d9e3ee;border-radius:16px;overflow:hidden}.bd-shared-match-row{display:grid;grid-template-columns:minmax(0,1fr) 118px minmax(0,1fr);gap:8px;align-items:center;text-align:center;padding:11px 12px;border-top:1px solid #e7edf2}.bd-shared-match-row:first-child{border-top:0}.bd-shared-match-row>strong:first-child,.bd-shared-match-row>span:first-child{text-align:left}.bd-shared-match-row>strong:last-child,.bd-shared-match-row>span:last-child{text-align:right}.bd-shared-match-row>span:nth-child(2){font-size:.75rem;color:#71849a;font-weight:800}.bd-shared-match-row.primary{background:#f4f8ff}.bd-shared-match-row.primary strong{font-size:1.08rem;color:#123f74}.bd-shared-match-row.checkout{background:#f8fbff}.bd-shared-match-row.checkout>span:nth-child(2){color:#2f6fed}.bd-shared-elo-value{display:flex;align-items:baseline;gap:5px}.bd-shared-match-row>.bd-shared-elo-value:last-child{justify-content:flex-end}.bd-shared-elo-value em{font-style:normal;font-size:.75rem;font-weight:850}.bd-shared-elo-value em.up{color:#087a4b}.bd-shared-elo-value em.down{color:#b4232e}
.bd-shared-match-meta{display:flex;gap:7px;flex-wrap:wrap;margin:0 0 12px}.bd-shared-match-meta span{border-radius:999px;background:#edf4fb;color:#526b82;padding:6px 9px;font-size:.72rem;font-weight:800}
.bd-shared-match-legs{display:grid;gap:8px;margin-top:16px}.bd-shared-match-leg{border:1px solid #e0e8ef;border-radius:12px;overflow:hidden}.bd-shared-match-leg>button{width:100%;display:flex;justify-content:space-between;gap:10px;padding:11px 12px!important;background:#fff!important;color:#0b2b50!important;border:0!important;border-radius:0!important;box-shadow:none!important;text-align:left!important}.bd-shared-match-leg>button span:first-child{display:flex;align-items:center;gap:8px}.bd-shared-match-leg>button span:last-child{text-align:right;color:#205da7;font-weight:800}.bd-shared-leg-winner{color:#71849a;font-size:.75rem;font-weight:800}.bd-shared-leg-winner.left{color:#087a4b}.bd-shared-leg-winner.right{color:#087a4b}
.bd-shared-match-visits{padding:5px 12px 10px;background:#fbfcfe}.bd-shared-visit-heading{display:grid;grid-template-columns:minmax(0,1fr) 56px minmax(0,1fr);align-items:start;gap:9px;padding:8px 0;border-bottom:1px solid #dbe5ef;font-size:.8rem}.bd-shared-visit-heading>span{display:grid;gap:4px;min-width:0;overflow-wrap:anywhere}.bd-shared-visit-heading>span:last-child{text-align:right;justify-items:end}.bd-shared-visit-heading-center{text-align:center;color:#71849a;font-size:.7rem}.bd-shared-start-label{display:inline-block;width:fit-content;color:#174f91;background:#e7effb;padding:3px 6px;border-radius:5px;font-weight:800;font-size:.68rem}.bd-shared-leg-start{color:#174f91;font-size:.72rem;line-height:1.2;font-weight:700;text-align:left!important;overflow-wrap:anywhere}.bd-shared-match-leg>button .bd-shared-leg-caption{display:grid!important;gap:4px;min-width:0;flex:1}.bd-shared-match-leg>button .bd-shared-leg-title{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.bd-shared-starter-missing{font-size:.72rem;color:#71849a;margin:5px 0}@media(max-width:560px){.bd-shared-visit-heading{grid-template-columns:minmax(0,1fr) 44px minmax(0,1fr);gap:5px}}.bd-shared-visit{display:grid;grid-template-columns:minmax(0,1fr) 56px minmax(0,1fr);gap:9px;align-items:center;padding:6px 0;border-top:1px solid #edf1f5;font-size:.8rem}.bd-shared-visit:first-child{border-top:0}.bd-shared-visit-side{display:flex;align-items:baseline;gap:7px;min-width:0}.bd-shared-visit-side.right{justify-content:flex-end;text-align:right}.bd-shared-visit-side strong{font-size:.85rem}.bd-shared-visit-side small{color:#71849a;white-space:nowrap}.bd-shared-visit-index{text-align:center;color:#9aa9b8;font-size:.68rem;font-weight:800;text-transform:uppercase}.bd-shared-visit-empty{min-height:1px}
@media(max-width:560px){.bd-shared-match-row{grid-template-columns:minmax(0,1fr) 102px minmax(0,1fr);padding:10px 9px}.bd-shared-match-content{padding:17px 14px 22px}.bd-shared-match-title{gap:7px;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr)}.bd-shared-player-link{font-size:clamp(.9rem,3.65vw,1.1rem)!important;line-height:1.23!important}.bd-shared-player-link .bd-shared-player-arrow{display:none}.bd-shared-player-link:not(:disabled) span:first-child{text-decoration:underline;text-decoration-color:#b8cce2;text-underline-offset:3px}.bd-shared-player-link{padding-left:2px!important;padding-right:2px!important}.bd-shared-visit{grid-template-columns:minmax(0,1fr) 44px minmax(0,1fr);gap:5px}.bd-shared-visit-side{gap:4px}}
`;document.head.appendChild(s);
}

async function elo(matchId){
  try{const r=await fetch(`../api/match-elo.php?match_id=${encodeURIComponent(matchId)}`,{cache:"no-store"});const p=await r.json().catch(()=>null);return r.ok&&p?.ok?p.data?.event||null:null;}catch{return null;}
}
function row(label,a,b,digits=0,extra=""){return `<div class="bd-shared-match-row ${extra}"><strong>${val(a,digits)}</strong><span>${esc(label)}</span><strong>${val(b,digits)}</strong></div>`;}
function eloValue(before,after){const b=n(before),a=n(after),delta=b!==null&&a!==null?a-b:null;return `<span class="bd-shared-elo-value"><strong>${a===null?"—":a.toFixed(1)}</strong>${delta===null?"":`<em class="${delta>0?"up":delta<0?"down":""}">${delta>0?"+":""}${delta.toFixed(1)}</em>`}</span>`;}
function eloRow(event){return `<div class="bd-shared-match-row"><span class="bd-shared-elo-value">${eloValue(event?.rating_a_before,event?.rating_a_after)}</span><span>ELO</span><span class="bd-shared-elo-value">${eloValue(event?.rating_b_before,event?.rating_b_after)}</span></div>`;}
function playerLink(playerId,name){const id=Number(playerId||0);return `<button type="button" class="bd-shared-player-link" data-shared-player-id="${id}" ${id?"":"disabled"}><span>${esc(name)}</span>${id?'<span class="bd-shared-player-arrow" aria-hidden="true">›</span>':""}</button>`;}
// First 9 is a per-leg metric, not the first three visits of the match.
// Only complete nine-dart windows count; a bust consumes its darts for zero points.
function firstNineAverage(visits,playerId,stored=null){
  const groups=new Map();
  if(Array.isArray(visits))for(const v of visits){
    if(String(v.player_id)!==String(playerId))continue;
    const leg=n(v.leg_number),no=n(v.visit_number);
    if(!Number.isInteger(leg)||leg<1)continue;
    if(!groups.has(leg))groups.set(leg,[]);
    groups.get(leg).push({...v,_no:no});
  }
  let points=0,darts=0;
  for(const rows of groups.values()){
    if(rows.length<3||rows.some(v=>!Number.isInteger(v._no)||v._no<1))continue;
    rows.sort((a,b)=>a._no-b._no);
    const first=rows.slice(0,3),step=first[1]._no-first[0]._no;
    // Native/global and imported per-player visit numbering are both supported.
    if(![1,2].includes(first[0]._no)||![1,2].includes(step)||first[2]._no-first[1]._no!==step||(step===1&&first[0]._no!==1))continue;
    if(rows.length>3&&rows[3]._no===first[2]._no)continue;
    if(!first.every(v=>n(v.darts_used)===3&&Number.isInteger(n(v.score))&&n(v.score)>=0&&n(v.score)<=180))continue;
    points+=first.reduce((sum,v)=>sum+((v.is_bust===true||Number(v.is_bust)===1)?0:n(v.score)),0);
    darts+=9;
  }
  if(darts>0)return points*3/darts;
  const saved=n(stored);
  return saved!==null&&saved>0?saved:null;
}
function winningCheckout(match,legs,visits){
  if(!legs.length)return {a:null,b:null};
  const finalLeg=[...legs].sort((x,y)=>Number(x.leg_number||0)-Number(y.leg_number||0)).at(-1);
  const winnerId=Number(finalLeg?.winner_player_id||0);
  if(!winnerId)return {a:null,b:null};
  const legNo=Number(finalLeg.leg_number||0);
  const winningVisit=[...visits].filter(v=>Number(v.leg_number||0)===legNo&&Number(v.player_id||0)===winnerId&&!Number(v.is_bust||0)&&Number(v.remaining_after)===0).sort((x,y)=>Number(x.visit_number||0)-Number(y.visit_number||0)).at(-1);
  const checkout=first(finalLeg?.winning_checkout,winningVisit?.score);
  if(winnerId===Number(match.player_a_id))return {a:checkout,b:null};
  if(winnerId===Number(match.player_b_id))return {a:null,b:checkout};
  return {a:null,b:null};
}
// Imported Atlas legs intentionally lack a stored starting player. Infer only
// from a completed leg with consistent score accounting and visit sequences.
function resolveLegStarterId(leg,match,visits=[]){
  const a=Number(match?.player_a_id||0),b=Number(match?.player_b_id||0);
  const valid=id=>id>0&&(id===a||id===b);
  const stored=Number(leg?.starting_player_id||0);
  if(valid(stored))return stored;
  const winner=Number(leg?.winner_player_id||0);
  const start=Number(leg?.start_score||0);
  if(leg?.status!=="completed"||!valid(winner)||!a||!b||a===b||!Number.isInteger(start)||start<2||!Array.isArray(visits)||!visits.length)return 0;
  const groups=new Map([[a,[]],[b,[]]]);
  for(const visit of visits){
    const id=Number(visit.player_id||0);
    if(!valid(id))return 0;
    groups.get(id).push(visit);
  }
  const loser=winner===a?b:a;
  const win=groups.get(winner),lose=groups.get(loser);
  if(!win.length||(win.length!==lose.length&&win.length!==lose.length+1))return 0;
  const inferred=win.length===lose.length?loser:winner;
  for(const [id,rows] of groups){
    rows.sort((x,y)=>Number(x.visit_number)-Number(y.visit_number));
    let remaining=start,last=0;
    for(let i=0;i<rows.length;i++){
      const v=rows[i],no=Number(v.visit_number),score=Number(v.score),after=Number(v.remaining_after);
      if(v.score==null||v.remaining_after==null||!Number.isInteger(no)||no<=last||!Number.isInteger(score)||score<0||score>180||!Number.isInteger(after)||after<0||after===1||remaining===0)return 0;
      const bust=v.is_bust===true||Number(v.is_bust)===1;
      if(after!==(bust?remaining:remaining-score))return 0;
      if(after===0&&(id!==winner||i!==rows.length-1))return 0;
      remaining=after;last=no;
    }
    if(id===winner?remaining!==0:remaining===0)return 0;
  }
  // Atlas counts each player's visits independently; native global numbering
  // is also accepted when its order confirms the alternating sequence.
  const perPlayer=[win,lose].every(rows=>rows.every((v,i)=>Number(v.visit_number)===i+1));
  const global=[...visits].sort((x,y)=>Number(x.visit_number)-Number(y.visit_number));
  const globalValid=global.every((v,i)=>Number(v.visit_number)===i+1&&Number(v.player_id)===(i%2===0?inferred:inferred===a?b:a));
  return perPlayer||globalValid?inferred:0;
}
function orderedLegVisits(leg,visits,match){
  const startId=resolveLegStarterId(leg,match,visits);
  const aId=Number(match?.player_a_id||0),bId=Number(match?.player_b_id||0);
  const otherId=startId===aId?bId:startId===bId?aId:0;
  return [...visits].sort((x,y)=>{
    const xv=Number(x.visit_number||0),yv=Number(y.visit_number||0);
    if(xv!==yv)return xv-yv;
    const xp=Number(x.player_id||0),yp=Number(y.player_id||0);
    if(startId&&xp!==yp){if(xp===startId)return -1;if(yp===startId)return 1;if(otherId&&xp===otherId)return -1;if(otherId&&yp===otherId)return 1;}
    const xc=String(x.created_at||""),yc=String(y.created_at||"");
    if(xc!==yc)return xc.localeCompare(yc);
    return Number(x.id||0)-Number(y.id||0);
  });
}
function legStarterSide(leg,match,visits=[]){
  const id=resolveLegStarterId(leg,match,visits);
  if(id>0&&id===Number(match?.player_a_id))return "a";
  if(id>0&&id===Number(match?.player_b_id))return "b";
  return "";
}
function legStarterName(leg,match,visits=[]){
  const side=legStarterSide(leg,match,visits);
  return side==="a"?(match.player_a_name||"Spiller A"):side==="b"?(match.player_b_name||"Spiller B"):"";
}
function legVisitHeader(leg,match,visits=[]){
  const side=legStarterSide(leg,match,visits);
  return `<div class="bd-shared-visit-heading"><span><b>${esc(match.player_a_name||"Spiller A")}</b>${side==="a"?'<small class="bd-shared-start-label">Starter</small>':""}</span><span class="bd-shared-visit-heading-center">Kast</span><span><b>${esc(match.player_b_name||"Spiller B")}</b>${side==="b"?'<small class="bd-shared-start-label">Starter</small>':""}</span></div>${side?"":'<p class="bd-shared-starter-missing">Startrekkefølgen kan ikke fastslås fra tilgjengelige kast.</p>'}`;
}
function visitSide(visit){return `<span class="bd-shared-visit-side"><strong>${Number(visit.score)}</strong><small>${visit.is_bust?"Bust":`${Number(visit.remaining_after)} igjen`}</small></span>`;}
function visitRow(visit,match){const isA=Number(visit.player_id)===Number(match.player_a_id);return `<div class="bd-shared-visit">${isA?visitSide(visit):'<span class="bd-shared-visit-empty"></span>'}<span class="bd-shared-visit-index">K${Number(visit.visit_number||0)}</span>${isA?'<span class="bd-shared-visit-empty"></span>':visitSide(visit).replace('bd-shared-visit-side','bd-shared-visit-side right')}</div>`;}

export async function openSharedMatchCard(matchId){
  const id=Number(matchId||0);if(!id)return;
  ensureStyles();
  let dialog=document.querySelector("dialog.bd-shared-match-dialog");if(!dialog){dialog=document.createElement("dialog");dialog.className="bd-shared-match-dialog";dialog.innerHTML='<div class="bd-shared-match-content"></div>';document.body.appendChild(dialog);dialog.addEventListener("click",e=>{if(e.target===dialog)dialog.close();});}
  const root=dialog.querySelector(".bd-shared-match-content");root.innerHTML='<p class="muted">Henter kamp …</p>';if(!dialog.open)dialog.showModal();
  try{
    const [data,eloEvent]=await Promise.all([api(`/matches/${id}/detail`),elo(id)]);const match=data.match||{},a=data.player_a_stats||{},b=data.player_b_stats||{},legs=Array.isArray(data.legs)?data.legs:[],visits=Array.isArray(data.visits)?data.visits:[];
    const visitsByLeg=new Map();visits.forEach(v=>{const key=Number(v.leg_number||0);if(!visitsByLeg.has(key))visitsByLeg.set(key,[]);visitsByLeg.get(key).push(v);});
    const nameA=match.player_a_name||"Spiller A",nameB=match.player_b_name||"Spiller B";const aLegs=first(a.legs_won,match.player_a_legs,match.player_a_score),bLegs=first(b.legs_won,match.player_b_legs,match.player_b_score);const checkout=winningCheckout(match,legs,visits);
    root.innerHTML=`<div class="bd-shared-match-head"><p>${esc(match.tournament_name||"")}</p><h2 class="bd-shared-match-title">${playerLink(match.player_a_id,nameA)}<span class="bd-shared-match-title-score">${val(aLegs)}–${val(bLegs)}</span>${playerLink(match.player_b_id,nameB)}</h2><p>${esc(match.round_label||match.bracket_label||match.group_name||"Kamp")}${match.board_number?` · Skive ${Number(match.board_number)}`:""}</p><button type="button" class="bd-shared-match-close" aria-label="Lukk">×</button></div>
    <div class="bd-shared-match-meta">${match.best_of_legs?`<span>Best av ${Number(match.best_of_legs)}</span>`:""}<span>${esc(({completed:"Ferdig",in_progress:"Pågår",assigned:"Tildelt",pending:"Ikke startet"})[String(match.status||"")]||String(match.status||""))}</span></div>
    <div class="bd-shared-match-board">${eloRow(eloEvent)}${row("3DA",a.average,b.average,2,"primary")}${row("First 9",firstNineAverage(visits,match.player_a_id,a.first_nine_average),firstNineAverage(visits,match.player_b_id,b.first_nine_average),2)}${row("Vinnende checkout",checkout.a,checkout.b,0,"checkout")}${row("100+",a.score_100_plus,b.score_100_plus)}${row("140+",a.score_140_plus,b.score_140_plus)}${row("180",a.score_180,b.score_180)}</div>
    <div class="bd-shared-match-legs"><strong>Legs</strong>${legs.length?legs.map(leg=>{const raw=visitsByLeg.get(Number(leg.leg_number))||[];const lv=orderedLegVisits(leg,raw,match);const winnerId=Number(leg.winner_player_id||0);const winnerSide=winnerId===Number(match.player_a_id)?"left":winnerId===Number(match.player_b_id)?"right":"";const winnerLabel=winnerSide==="left"?"← vant":winnerSide==="right"?"vant →":"";return `<article class="bd-shared-match-leg"><button type="button" data-shared-leg="${Number(leg.leg_number)}"><span class="bd-shared-leg-caption"><span class="bd-shared-leg-title"><strong>Leg ${Number(leg.leg_number)}</strong>${winnerLabel?`<small class="bd-shared-leg-winner ${winnerSide}">${winnerLabel}</small>`:""}</span>${legStarterName(leg,match,raw)?`<small class="bd-shared-leg-start">Starter: ${esc(legStarterName(leg,match,raw))}</small>`:""}</span><span>3DA ${val(leg.player_a_average,2)} / ${val(leg.player_b_average,2)}</span></button><div class="bd-shared-match-visits hidden" data-shared-visits="${Number(leg.leg_number)}">${legVisitHeader(leg,match,raw)}${lv.length?lv.map(v=>visitRow(v,match)).join(""):'<p class="muted">Ingen kastdetaljer lagret.</p>'}</div></article>`;}).join(""):'<p class="muted">Ingen leg-detaljer lagret.</p>'}</div>`;
    root.querySelector(".bd-shared-match-close")?.addEventListener("click",()=>dialog.close());
    root.querySelectorAll("[data-shared-player-id]").forEach(btn=>btn.addEventListener("click",()=>{const playerId=Number(btn.dataset.sharedPlayerId||0);if(playerId)document.dispatchEvent(new CustomEvent("bd:open-player-profile",{detail:{playerId}}));}));
    root.querySelectorAll("[data-shared-leg]").forEach(btn=>btn.addEventListener("click",()=>root.querySelector(`[data-shared-visits="${btn.dataset.sharedLeg}"]`)?.classList.toggle("hidden")));
  }catch(error){root.innerHTML=`<div class="bd-shared-match-head"><h2>Kunne ikke hente kampen</h2><p>${esc(error.message)}</p><button type="button" class="bd-shared-match-close">×</button></div>`;root.querySelector(".bd-shared-match-close")?.addEventListener("click",()=>dialog.close());}
}

if(!window.BlindleiaMatchCard){window.BlindleiaMatchCard={open:openSharedMatchCard};}
export { resolveLegStarterId, firstNineAverage };
