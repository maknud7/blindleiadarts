const API="/api/push-preferences.php";
const token=()=>localStorage.getItem("bd:token")||"";
const supported=()=>("Notification" in window && "serviceWorker" in navigator && "PushManager" in window);
async function api(body){
  const current=token();
  if(!current)throw new Error("Logg inn på nytt.");
  const res=await fetch(API,{method:body?"POST":"GET",headers:{Authorization:"Bearer "+current,...(body?{"Content-Type":"application/json"}:{})},cache:"no-store",...(body?{body:JSON.stringify(body)}:{})});
  const data=await res.json();
  if(!res.ok||!data.ok)throw new Error(data.error?.message||"Varsler er ikke tilgjengelig.");
  if(current!==token())throw new Error("Kontoen er endret.");
  return data.data;
}
function keyBytes(base64){return Uint8Array.from(atob(base64.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-base64.length%4)%4)),c=>c.charCodeAt(0));}
async function worker(){
  const reg=await navigator.serviceWorker.register("/api/pwa-service-worker.php",{scope:"/"});
  if(!reg.active)await Promise.race([navigator.serviceWorker.ready,new Promise((_,reject)=>setTimeout(()=>reject(new Error("Appen må lastes på nytt.")),8000))]);
  return reg;
}
export function mountPushSettings(panel){
  if(!panel||panel.dataset.pushBound)return;
  panel.dataset.pushBound="1";
  const root=panel.querySelector("#profilePushSettings");
  if(!root)return;
  let busy=false;
  async function render(){
    if(!panel.isConnected||busy)return;
    root.textContent="Laster varslingsinnstillinger …";
    try{
      const data=await api();
      if(!panel.isConnected)return;
      root.innerHTML='<p class="muted">Kun TEST og kun din egen enhet. Ingen virkelige betalings- eller turneringsvarsler sendes.</p><div class="profile-v2-form"><label><input type="checkbox" id="pushDues"> Kontingent – betalingsbekreftelse</label><label><input type="checkbox" id="pushRegistration"> Turnering – påmelding åpner</label><button type="button" id="pushSave">Lagre valg</button><p id="pushDeviceStatus" class="muted"></p><button type="button" id="pushToggle">Aktiver push på denne enheten</button><button type="button" class="ghost" id="pushTestDues">Send TEST-kontingentvarsel</button><button type="button" class="ghost" id="pushTestRegistration">Send TEST-påmeldingsvarsel</button><p id="pushMessage" role="status" class="muted"></p></div>';
      const el=id=>root.querySelector("#"+id);
      el("pushDues").checked=!!data.dues; el("pushRegistration").checked=!!data.registration;
      let reg=null,sub=null;
      if(supported()){try{reg=await navigator.serviceWorker.getRegistration("/");sub=await reg?.pushManager.getSubscription();}catch{}}
      const registered=!!sub&&Notification.permission==="granted";
      el("pushDeviceStatus").textContent=!supported()?"Push støttes ikke her. På iPhone: åpne installert app fra hjemskjermen.":Notification.permission==="denied"?"Varsler er blokkert i telefonens innstillinger.":registered?"Denne enheten har et push-abonnement.":"Push er ikke aktivert på denne enheten.";
      el("pushToggle").textContent=registered?"Slå av push på denne enheten":"Aktiver push på denne enheten";
      el("pushToggle").disabled=!supported()||Notification.permission==="denied";
      el("pushTestDues").disabled=!registered;el("pushTestRegistration").disabled=!registered;
      async function run(work){if(busy)return;busy=true;const buttons=[...root.querySelectorAll("button")];buttons.forEach(b=>b.disabled=true);try{el("pushMessage").textContent=await work();}catch(e){el("pushMessage").textContent=e.message||"Kunne ikke fullføre.";}finally{busy=false;buttons.forEach(b=>b.disabled=false);el("pushToggle").disabled=!supported()||(supported()&&Notification.permission==="denied");el("pushTestDues").disabled=!sub;el("pushTestRegistration").disabled=!sub;}}
      const save=()=>api({action:"preferences",dues:el("pushDues").checked,registration:el("pushRegistration").checked});
      el("pushSave").onclick=()=>run(async()=>{await save();return "Valgene er lagret.";});
      el("pushToggle").onclick=()=>run(async()=>{
        if(sub){await api({action:"unsubscribe",subscription:sub.toJSON()});await sub.unsubscribe();sub=null;el("pushToggle").textContent="Aktiver push på denne enheten";el("pushDeviceStatus").textContent="Push er avslått.";return "Push deaktivert.";}
        const permission=await Notification.requestPermission();
        if(permission!=="granted")throw new Error("Varsling ble ikke godkjent.");
        const config=await api({action:"prepare"});
        reg=await worker();
        sub=await reg.pushManager.getSubscription()||await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:keyBytes(config.public_key)});
        try{await api({action:"subscribe",subscription:sub.toJSON()});}catch(e){await sub.unsubscribe().catch(()=>{});sub=null;throw e;}
        el("pushToggle").textContent="Slå av push på denne enheten";el("pushDeviceStatus").textContent="Push registrert på denne enheten.";
        return "Push aktivert. Velg varseltype og send et testvarsel.";
      });
      for(const [id,type] of [["pushTestDues","dues"],["pushTestRegistration","registration"]]){
        el(id).onclick=()=>run(async()=>{if(!sub)throw new Error("Aktiver push først.");await save();await api({action:"subscribe",subscription:sub.toJSON()});await api({action:"send_test",type,subscription:sub.toJSON()});return "Testvarsel akseptert av push-leverandøren. Sjekk varslingssenteret.";});
      }
    }catch(e){root.textContent=e.message||"Kunne ikke laste varsler.";}
  }
  panel.addEventListener("toggle",()=>{if(panel.open)render();});
  if(panel.open)render();
}
