// Season membership and ELO are distinct settings. Explicit save and
// optimistic concurrency guard protect existing tournament history.
const picker=document.getElementById("tcTournament");
if(picker){
 const wrap=document.createElement("section");
 wrap.className="tc-elo-setting";
 wrap.style.cssText="display:grid;gap:8px;padding:12px;border:1px solid var(--line,#d3dce5);border-radius:10px;margin:10px 0";
 wrap.innerHTML='<strong>Sesongtilknytning</strong><label><span>Sesong</span><select id="tcSeasonLink" disabled></select></label><small id="tcSeasonLinkHelp" class="muted" role="status"></small><button id="tcSaveSeasonLink" type="button" class="button secondary" disabled>Lagre sesongtilknytning</button>';
 picker.closest("label")?.after(wrap);
 const select=wrap.querySelector("select"),save=wrap.querySelector("button"),help=wrap.querySelector("small");
 let current=null,key="",revision=0,saving=false;
 const token=()=>localStorage.getItem("bd:token")||"";
 const selected=()=>String(picker.value||"");
 async function api(path,method="GET",body){
   const response=await fetch("../api/v1"+path,{method,cache:"no-store",headers:{"Authorization":"Bearer "+token(),...(body?{"Content-Type":"application/json"}:{})},body:body?JSON.stringify(body):undefined});
   const data=await response.json();if(!response.ok||!data.ok)throw Error(data.error?.message||"Kunne ikke hente sesong.");return data.data;
 }
 function sync(){save.disabled=saving||!current||select.disabled||select.value===String(current.season_id??"");}
 async function load(force=false){
   const id=selected(),next=id+"|"+token();
   if(!force&&key===next)return;key=next;
   const version=++revision;current=null;select.disabled=true;save.disabled=true;
   if(!id||!token()){help.textContent="Velg turnering.";return;}
   help.textContent="Henter sesong …";
   try{
     const {tournament:t}=await api("/tournaments/"+id+"/season-settings");
     const {items=[]}=await api("/clubs/"+t.club_id+"/seasons");
     if(version!==revision)return;
     current=t;select.replaceChildren(new Option("Ingen – frittstående",""));
     for(const season of items){const option=new Option(season.name,String(season.id));option.disabled=season.status==="completed"&&String(season.id)!==String(t.season_id);select.add(option);}
     if(t.season_id!=null&&!Array.from(select.options).some(o=>o.value===String(t.season_id)))select.add(new Option("Sesong "+t.season_id,String(t.season_id)));
     select.value=String(t.season_id??"");
     select.disabled=saving||!["draft","ready","completed"].includes(String(t.status));
     help.textContent=t.elo_enabled?"ELO må slås av før frikobling.":"Frikobling tilbakefører sesongpoeng. Kampresultater og kast beholdes.";
     sync();
   }catch(error){if(version===revision){help.textContent=error.message;key="";}}
 }
 select.addEventListener("change",sync);
 save.addEventListener("click",async()=>{
   if(!current||saving||save.disabled)return;
   const id=selected(),before=current.season_id??null,target=select.value||null;
   if(target===null&&!window.confirm("Fjerne turneringen fra sesongen? Sesongpoeng tilbakeføres. Kamper og statistikk beholdes."))return;
   saving=true;select.disabled=true;sync();
   let message="";
   try{const result=await api("/tournaments/"+id+"/season-settings","PUT",{season_id:target,expected_season_id:before});message="Sesongtilknytning oppdatert. "+Number(result.tournament?.season_points_reverted||0)+" poengregistreringer tilbakeført.";}
   catch(error){message=error.message;}
   finally{saving=false;await load(true);if(selected()===id)help.textContent=message;}
 });
 picker.addEventListener("change",()=>void load());
 document.getElementById("tcRefresh")?.addEventListener("click",()=>void load(true));
 window.addEventListener("bd:tournament-context",()=>void load());
 window.addEventListener("bd:session",()=>void load());
 void load();
}
