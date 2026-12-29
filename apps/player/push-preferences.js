const API="/api/push-preferences.php";
const token=()=>localStorage.getItem("bd:token")||"";
const supported=()=>("Notification" in window && "serviceWorker" in navigator && "PushManager" in window);
async function api(body){
  const current=token();
  if(!current)throw new Error("Logg inn på nytt.");
  const res=await fetch(API,{method:body?"POST":"GET",headers:{Authorization:"Bearer "+current,...(body?{"Content-Type":"application/json"}:{})},cache:"no-store",...(body?{body:JSON.stringify(body)}:{})});
  const data=await res.json();
  if(!res.ok||!data.ok){const e=new Error(data.error?.message||"Varsler er ikke tilgjengelig.");e.status=res.status;throw e;}
  if(current!==token())throw new Error("Kontoen er endret.");
  return data.data;
}
function keyBytes(base64){return Uint8Array.from(atob(base64.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-base64.length%4)%4)),c=>c.charCodeAt(0));}
async function worker(){
  const reg=await navigator.serviceWorker.register("/api/pwa-service-worker.php",{scope:"/"});
  if(!reg.active)await Promise.race([navigator.serviceWorker.ready,new Promise((_,reject)=>setTimeout(()=>reject(new Error("Appen må lastes på nytt.")),8000))]);
  return reg;
}
export function mountPushSettings(panel, accountKey=""){
  if(!panel||panel.dataset.pushBound)return;
  panel.dataset.pushBound="1";
  const root=panel.querySelector("#profilePushSettings");
  if(!root)return;
  let busy=false, loading=false;
  const dismissKey="bd:test:push-intro-dismissed:"+String(accountKey||"device");
  const dismissed=()=>{try{return localStorage.getItem(dismissKey)==="1";}catch{return false;}};
  const dismiss=()=>{try{localStorage.setItem(dismissKey,"1");}catch{}};
  async function render(){
    if(!panel.isConnected||busy||loading)return;
    loading=true;
    root.textContent="Laster varslingsinnstillinger …";
    try{
      const data=await api();
      if(!panel.isConnected)return;
      root.innerHTML=`
        <div class="push-benefit-head">
          <span class="push-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></svg></span>
          <div><h3>Få beskjed når det gjelder</h3><p>Få nyttige varsler fra Blindleia direkte på mobilen, også når appen er lukket.</p></div>
        </div>
        <div class="push-choice-list">
          <label class="push-choice"><span class="push-choice-copy"><strong>Kontingent og betaling</strong><small>Få en bekreftelse når klubben har registrert innbetalingen din.</small></span><input type="checkbox" id="pushDues" aria-label="Kontingent og betaling"></label>
          <label class="push-choice"><span class="push-choice-copy"><strong>Turneringspåmelding</strong><small>Få beskjed når en ny turnering åpner for påmelding.</small></span><input type="checkbox" id="pushRegistration" aria-label="Turneringspåmelding"></label>
        </div>
        <p class="push-note">Du velger selv hva du vil motta, og kan endre valgene når som helst.</p><p class="push-note">Bare testvarsler sendes foreløpig.</p>
        <div class="push-device"><p id="pushDeviceStatus" class="muted"></p><button type="button" id="pushToggle">Aktiver varsler</button><button type="button" class="ghost" id="pushSave">Lagre varselvalg</button><button type="button" class="ghost" id="pushLater">Ikke nå</button></div>
        <details class="push-test-tools"><summary>Testverktøy</summary><p class="push-note">Ingen ekte betalings- eller turneringsvarsler sendes. Velg en enhet på din egen konto.</p><label class="profile-v2-field"><span>Motta testvarsel på</span><select id="pushTarget"></select></label><p id="pushTargetHint" class="muted"></p><button type="button" class="ghost" id="pushTestDues">Test kontingentvarsel</button><button type="button" class="ghost" id="pushTestRegistration">Test påmeldingsvarsel</button></details>
        <p id="pushMessage" role="status" class="muted"></p>
      `;
      const el=id=>root.querySelector("#"+id);
      const firstChoice=!data.preferences_configured;
      el("pushDues").checked=firstChoice?true:!!data.dues; el("pushRegistration").checked=firstChoice?true:!!data.registration;
      let reg=null,sub=null;
      if(supported()){try{reg=await navigator.serviceWorker.getRegistration("/");sub=await reg?.pushManager.getSubscription();}catch{}}
      const registered=!!sub&&Notification.permission==="granted";
      el("pushDeviceStatus").textContent=!supported()?"Push støttes ikke her. På iPhone: åpne installert app fra hjemskjermen.":Notification.permission==="denied"?"Varsler er blokkert i telefonens innstillinger.":registered?"Denne enheten har et push-abonnement.":"Push er ikke aktivert på denne enheten.";
      el("pushToggle").textContent=registered?"Slå av varsler på denne enheten":"Aktiver varsler";
      el("pushLater").hidden=registered||dismissed();
      el("pushLater").onclick=()=>{dismiss();panel.open=false;};
      el("pushToggle").disabled=!supported()||Notification.permission==="denied";
      function syncTestButtons(){
        const available=!!el("pushTarget").value;
        el("pushTestDues").disabled=busy||!available;
        el("pushTestRegistration").disabled=busy||!available;
      }
      function showTargets(devices){
        const select=el("pushTarget"),previous=select.value;
        select.replaceChildren();
        for(const [index,device] of (Array.isArray(devices)?devices:[]).entries()){
          if(!/^[a-f0-9]{64}$/.test(String(device.id)))continue;
          const option=document.createElement("option");
          option.value=device.id;
          const time=device.updated_at?String(device.updated_at).replace("T"," ").slice(0,16):"";
          option.textContent=(device.provider||"Enhet")+" "+(index+1)+(time?" · "+time:"");
          select.append(option);
        }
        if(!select.options.length){
          const option=document.createElement("option");option.value="";option.textContent="Ingen registrerte enheter";select.append(option);
        }
        if([...select.options].some(o=>o.value===previous))select.value=previous;
        select.disabled=!select.value;
        el("pushTargetHint").textContent=select.value?"Du kan sende til denne enheten også fra PC.":"Aktiver push i appen på telefonen først. Åpne varslingspanelet på nytt for å oppdatere listen.";
        syncTestButtons();
      }
      const refreshTargets=async()=>showTargets((await api()).registered_devices);
      showTargets(data.registered_devices);
      el("pushTarget").onchange=syncTestButtons;
      async function run(work){if(busy)return;busy=true;const buttons=[...root.querySelectorAll("button")];buttons.forEach(b=>b.disabled=true);try{el("pushMessage").textContent=await work();}catch(e){el("pushMessage").textContent=e.message||"Kunne ikke fullføre.";}finally{busy=false;buttons.forEach(b=>b.disabled=false);el("pushToggle").disabled=!supported()||(supported()&&Notification.permission==="denied");syncTestButtons();}}
      const save=()=>api({action:"preferences",dues:el("pushDues").checked,registration:el("pushRegistration").checked});
      el("pushSave").onclick=()=>run(async()=>{await save();return "Valgene er lagret.";});
      el("pushToggle").onclick=()=>run(async()=>{
        if(sub){await api({action:"unsubscribe",subscription:sub.toJSON()});await sub.unsubscribe();sub=null;el("pushToggle").textContent="Aktiver varsler";el("pushDeviceStatus").textContent="Push er avslått.";await refreshTargets();return "Push deaktivert.";}
        if(!el("pushDues").checked&&!el("pushRegistration").checked)throw new Error("Velg minst én varseltype først.");
        const permission=await Notification.requestPermission();
        if(permission!=="granted")throw new Error("Varsling ble ikke godkjent.");
        const config=await api({action:"prepare"});
        reg=await worker();
        sub=await reg.pushManager.getSubscription()||await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:keyBytes(config.public_key)});
        try{await api({action:"subscribe",subscription:sub.toJSON()});}catch(e){await sub.unsubscribe().catch(()=>{});sub=null;throw e;}
        await save();
        dismiss();el("pushLater").hidden=true;
        el("pushToggle").textContent="Slå av varsler på denne enheten";el("pushDeviceStatus").textContent="Push registrert på denne enheten.";
        await refreshTargets();
        return "Varsler er aktivert. Du kan endre valgene når som helst.";
      });
      for(const [id,type] of [["pushTestDues","dues"],["pushTestRegistration","registration"]]){
        el(id).onclick=()=>run(async()=>{const target=el("pushTarget").value;if(!target)throw new Error("Velg en registrert enhet.");await save();try{await api({action:"send_test_registered",type,device_id:target});}catch(e){await refreshTargets().catch(()=>{});throw e;}return "Testvarsel akseptert av push-leverandøren for valgt enhet. Sjekk varslingssenteret.";});
      }
    }catch(e){if(e.status===403&&!location.hostname.startsWith("test."))panel.hidden=true;else root.textContent=e.message||"Kunne ikke laste varsler.";}finally{loading=false;}
  }
  panel.addEventListener("toggle",()=>{if(panel.open)render();});
  // A visible invitation, never an automatic system permission prompt.
  if(!dismissed() && supported() && Notification.permission==="default") panel.open=true;
  if(panel.open)render();
}

