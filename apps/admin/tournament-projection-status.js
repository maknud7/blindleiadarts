const host = document.getElementById("tournaments");
const anchor = host?.querySelector(".tc-context-card");
const runtimeHost = location.hostname.startsWith("test.") || location.hostname === "blindleiadarts.ingenting.org";

if (runtimeHost && host && anchor) {
  const panel = document.createElement("section");
  panel.id = "tcProjectionStatus";
  panel.hidden = true;
  panel.setAttribute("aria-label", "Etterberegning");
  panel.innerHTML = '<div class="tc-projection-copy"><div class="tc-projection-title"><strong>Etterberegning</strong><span id="tcProjectionBadge" role="status" aria-live="polite"></span></div><p id="tcProjectionDetail" class="muted"></p></div><button id="tcProjectionRefresh" type="button" class="button quiet">Oppdater</button>';
  anchor.after(panel);
  const style = document.createElement("style");
  style.textContent = `#tcProjectionStatus{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;margin:8px 0;border:1px solid var(--line,#ccd5e0);border-radius:12px;background:var(--panel,#fff)}#tcProjectionStatus[hidden],#tcProjectionRefresh[hidden]{display:none!important}.tc-projection-copy{min-width:0;flex:1}.tc-projection-title{display:flex;align-items:center;flex-wrap:wrap;gap:8px}.tc-projection-title strong{font-size:15px}#tcProjectionDetail{margin:5px 0 0;line-height:1.4;font-size:13px;overflow-wrap:break-word}#tcProjectionBadge{display:inline-flex;align-items:center;border:1px solid currentColor;border-radius:999px;padding:3px 8px;font-size:12px;font-weight:800;color:#526579;background:#eaf0f5}#tcProjectionBadge[data-tone="waiting"]{color:#8b5209;background:#fff4db}#tcProjectionBadge[data-tone="running"]{color:#175aa7;background:#e8f2ff}#tcProjectionBadge[data-tone="success"]{color:#126640;background:#def5e8}#tcProjectionBadge[data-tone="error"]{color:#a1242b;background:#ffe9e9}#tcProjectionRefresh{font-size:13px;white-space:nowrap;min-height:40px;flex-shrink:0}@media(max-width:420px){#tcProjectionStatus{padding:10px;gap:8px}.tc-projection-title{gap:5px}#tcProjectionRefresh{padding:7px 9px}}`;
  document.head.appendChild(style);

  const badge = panel.querySelector("#tcProjectionBadge");
  const detail = panel.querySelector("#tcProjectionDetail");
  const button = panel.querySelector("#tcProjectionRefresh");
  const picker = host.querySelector("#tcTournament");
  let key = "", timer = null, request = null;
  const token = () => localStorage.getItem("bd:token") || "";
  const finished = status => ["completed","archived"].includes(status);
  function current() {
    const ctx = window.__bdTournamentContext;
    const id = String(ctx?.id || "");
    const status = String(ctx?.status || "");
    const active = document.body.dataset.portalActive;
    const hash = location.hash;
    const onRoute = active ? ["tournaments","tournament-admin"].includes(active) : hash === "#tournaments" || hash === "#tournament-admin" || hash.endsWith("/tournament-admin");
    if (document.hidden || !onRoute || !token() || !/^[1-9][0-9]*$/.test(id) || (picker && picker.value !== id) || (!finished(status) && status !== "in_progress")) return null;
    return {id,status,token:token(),key:JSON.stringify([id,status,token()])};
  }
  function show(label,tone,copy) {
    if (badge.textContent !== label) badge.textContent = label;
    badge.dataset.tone = tone;
    if (detail.textContent !== copy) detail.textContent = copy;
  }
  function stop() {
    clearTimeout(timer);
    timer=null;
    request?.abort();
    request=null;
    button.disabled=false;
  }
  function suspend() {
    stop();
    key="";
    panel.hidden=true;
  }
  function schedule(delay) {
    clearTimeout(timer);
    if (delay && current()?.key === key) timer=setTimeout(()=>{timer=null;void refresh();},delay);
  }
  function render(projection) {
    const scope=projection.elo_enabled === false ? "Sesongranking" : "ELO og sesongranking";
    const unrated=projection.elo_enabled === false ? " ELO er slått av." : "";
    switch(projection.state) {
      case "waiting_for_finish": show("Avventer avslutning","waiting","Etterberegningen starter når turneringen er avsluttet."); return 20000;
      case "pending": show("Avventer","waiting",projection.worker_ready ? scope+" behandles når køen er klar."+unrated : "Venter på at bakgrunnsjobben blir tilgjengelig."); return 20000;
      case "running": show("Beregner","running",scope+" behandles nå."+unrated); return 15000;
      case "retrying": show("Prøver igjen","waiting","En jobb kunne ikke fullføres. Systemet prøver automatisk på nytt."); return 30000;
      case "completed": {
        const date=new Date(projection.completed_at || "");
        const time=Number.isNaN(date.getTime())?"":new Intl.DateTimeFormat("nb-NO",{timeZone:"Europe/Oslo",day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit",second:"2-digit"}).format(date);
        show("Ferdig","success",projection.elo_enabled===false ? "Etterberegning fullført. ELO er slått av."+(time?" · "+time:"") : "ELO og sesongranking er ferdigbehandlet."+(time?" · "+time:""));
        return 0;
      }
      case "not_scheduled": show("Ingen jobb registrert","neutral","Køen har ingen etterberegning for denne turneringen. Fullføring kan ikke bekreftes."); return 0;
      case "blocked": show("Avventer oppfølging","error","Turneringen er arkivert før etterberegningen ble fullført."); return 0;
      case "failed": show("Feilet","error","Etterberegningen er ikke fullført. Krever oppfølging."); return 30000;
      default: throw new Error("Ukjent status");
    }
  }
  async function refresh() {
    const selection=current();
    if(!selection || !finished(selection.status))return;
    if(selection.key!==key){sync();return;}
    if(request)return;
    clearTimeout(timer);timer=null;
    const controller=new AbortController();
    request=controller;
    button.disabled=true;
    const timeout=setTimeout(()=>controller.abort(),12000);
    let delay=0;
    const isCurrent=()=>request===controller && current()?.key===selection.key;
    try{
      const response=await fetch(`../api/v1/tournaments/${selection.id}/projection-status`,{headers:{Authorization:`Bearer ${selection.token}`},cache:"no-store",signal:controller.signal});
      const payload=await response.json().catch(()=>null);
      if(!isCurrent())return;
      if([401,403,404].includes(response.status) && !response.ok){
        show("Utilgjengelig","neutral","Status kunne ikke hentes for denne turneringen.");return;
      }
      const projection=payload?.data?.projection;
      if(!response.ok||!payload?.ok||String(projection?.tournament_id)!==selection.id)throw new Error("Status not verified");
      delay=render(projection);
    }catch{
      if(!isCurrent())return;
      show("Status ukjent","waiting","Kunne ikke bekrefte etterberegningen. Prøver igjen.");delay=30000;
    }finally{
      clearTimeout(timeout);
      if(request===controller){
        request=null;
        button.disabled=false;
        if(current()?.key===selection.key)schedule(delay);
      }
    }
  }
  function sync(force=false) {
    const selection=current();
    if(!selection){suspend();return;}
    if(selection.key===key){if(force&&finished(selection.status))void refresh();return;}
    stop();
    key=selection.key;
    panel.hidden=false;
    button.hidden=!finished(selection.status);
    if(!finished(selection.status)){
      show("Avventer avslutning","waiting","Etterberegningen starter etter at turneringen er ferdig.");
      return;
    }
    show("Henter status","neutral","Kontrollerer køen for denne turneringen.");
    void refresh();
  }

  button.addEventListener("click",()=>sync(true));
  picker?.addEventListener("change",()=>sync());
  window.addEventListener("bd:tournament-context",()=>sync());
  window.addEventListener("bd:portal-view",()=>setTimeout(()=>sync(),0));
  window.addEventListener("hashchange",()=>setTimeout(()=>sync(),0));
  window.addEventListener("storage",event=>{if(event.key==="bd:token")sync();});
  document.addEventListener("visibilitychange",()=>sync());
  document.addEventListener("click",event=>{
    if(event.target.closest?.("#tcRefresh,#tcLeaderRefresh"))sync(true);
  });
  sync();
}

