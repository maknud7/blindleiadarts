const API_ROOT = "../api/v1";
const host = document.getElementById("tournaments");

if (host) {
  let currentSettings = null;
  let loadTimer = null;

  function token() { return localStorage.getItem("bd:token") || ""; }
  function tournamentId() { return Number(document.getElementById("tcTournament")?.value || 0); }
  function localInput(value) { return value ? String(value).replace(" ", "T").slice(0, 16) : ""; }
  function methodLabel(value) { return ({admin_or_code:"Turneringsleder + kode",admin_only:"Kun turneringsleder",code:"Kun kode"})[value] || value || "—"; }

  async function api(path, { method = "GET", body } = {}) {
    const headers = { Authorization: `Bearer ${token()}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`${API_ROOT}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store" });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.ok) throw new Error(payload?.error?.message || `Forespørselen feilet (${response.status})`);
    return payload.data;
  }

  function ensureCard() {
    if (document.getElementById("tcCheckinSettings")) return true;
    const settingsHost = document.getElementById("tcCheckinSettingsHost");
    if (!settingsHost) return false;
    settingsHost.innerHTML = `
      <details id="tcCheckinSettings" class="tc-disclosure tc-checkin-settings">
        <summary><span>Innsjekk</span><small id="tcCheckinSummary">Klubbstandard</small></summary>
        <div class="tc-disclosure-body stack">
          <label><span>Metode</span><select id="tcCheckinMethod"><option value="admin_or_code">Turneringsleder + kode</option><option value="admin_only">Kun turneringsleder</option><option value="code">Kun kode</option></select></label>
          <label><span>Innsjekk åpner</span><input id="tcCheckinOpens" type="datetime-local"></label>
          <div id="tcCheckinCodeBox" class="tc-code-box"><div><small class="muted">Innsjekk-kode</small><strong id="tcCheckinCode">—</strong></div><button id="tcRotateCode" type="button" class="button secondary">Ny kode</button></div>
          ${location.hostname.startsWith("test.")?'<details id="tcGeoSettings" class="tc-disclosure"><summary>GPS-innsjekk (TEST)</summary><div class="stack"><strong>Storgata 18B, 4790 Lillesand</strong><p class="muted" id="tcGeoStatus">Henter innstillinger …</p><label><span>Bruk GPS som alternativ til kode i denne turneringen</span><input id="tcGeoEnabled" type="checkbox"></label><button id="tcGeoCapture" type="button" class="button secondary">Bekreft posisjonen i klubblokalene</button><label><span>Radius (meter)</span><input id="tcGeoRadius" type="number" min="50" max="250" value="100"></label><button id="tcGeoSave" type="button" class="button secondary">Lagre GPS-innstillinger</button></div></details>':""}
          <button id="tcSaveCheckin" type="button" class="button secondary">Lagre</button>
        </div>
      </details>`;
    document.getElementById("tcSaveCheckin")?.addEventListener("click", save);
    document.getElementById("tcGeoSave")?.addEventListener("click",()=>saveGeo(false));
    document.getElementById("tcGeoCapture")?.addEventListener("click",()=>saveGeo(true));
    document.getElementById("tcRotateCode")?.addEventListener("click", rotateCode);
    document.getElementById("tcCheckinMethod")?.addEventListener("change", renderCodeVisibility);
    return true;
  }

  function show(message, tone = "success") {
    const root = document.getElementById("tcMessage");
    if (!root) return;
    root.textContent = message;
    root.className = `message ${tone}`;
  }

  function methodUsesCode(method) { return ["admin_or_code", "code"].includes(String(method)); }
  function renderCodeVisibility() {
    const method = document.getElementById("tcCheckinMethod")?.value || "admin_or_code";
    document.getElementById("tcCheckinCodeBox")?.classList.toggle("hidden", !methodUsesCode(method));
  }

  async function load() {
    if (!ensureCard()) return;
    const id = tournamentId();
    if (!id || !token()) return;
    try {
      const data = await api(`/tournaments/${id}/checkin-settings`);
      currentSettings = data.settings || null;
      if (!currentSettings) return;
      const method = currentSettings.effective_method || currentSettings.checkin_method || "admin_or_code";
      document.getElementById("tcCheckinMethod").value = method;
      document.getElementById("tcCheckinOpens").value = localInput(currentSettings.checkin_opens_at);
      document.getElementById("tcCheckinCode").textContent = currentSettings.checkin_code || "Lages ved behov";
      document.getElementById("tcCheckinSummary").textContent = methodUsesCode(method) && currentSettings.checkin_code
        ? `${methodLabel(method)} · ${currentSettings.checkin_code}`
        : methodLabel(method);
      renderCodeVisibility();
      if(document.getElementById("tcGeoSettings"))await loadGeo(id);
    } catch (error) { show(error.message, "error"); }
  }

  async function loadGeo(id){
    const root=document.getElementById("tcGeoSettings");if(!root)return;
    try{
      const {settings:s}=await api(`/tournaments/${id}/geofence/settings`);
      if(id!==tournamentId())return;
      root.hidden=!s.available;
      document.getElementById("tcGeoEnabled").checked=!!s.enabled;
      document.getElementById("tcGeoRadius").value=Number(s.radius_meters||100);
      document.getElementById("tcGeoStatus").textContent=s.configured?"Spillestedets sone er konfigurert. Kodeinnsjekk fungerer fortsatt.":"Posisjonen til klubblokalene må bekreftes én gang før GPS kan brukes.";
    }catch(e){document.getElementById("tcGeoStatus").textContent=e.message||"GPS-innstillinger er utilgjengelige.";}
  }
  async function saveGeo(capture){
    const id=tournamentId(),accountToken=token();if(!id||!accountToken)return;
    const status=document.getElementById("tcGeoStatus"),buttons=[document.getElementById("tcGeoCapture"),document.getElementById("tcGeoSave")];
    const body={enabled:document.getElementById("tcGeoEnabled").checked};
    buttons.forEach(b=>b.disabled=true);
    try{
      if(capture){
        if(!navigator.geolocation)throw new Error("Denne enheten støtter ikke GPS.");
        if(!window.confirm("Står du fysisk i Blindleia sine klubblokaler i Storgata 18B nå? Posisjonen blir sentrum i klubbens geografiske sone."))return;
        status.textContent="Henter posisjon …";
        const p=await new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(resolve,()=>reject(new Error("Fikk ikke en nøyaktig GPS-posisjon. Prøv igjen.")),{enableHighAccuracy:true,maximumAge:0,timeout:15000}));
        const {latitude,longitude,accuracy}=p.coords;
        body.venue_position={latitude,longitude,accuracy};body.confirm_at_venue=true;body.radius_meters=Number(document.getElementById("tcGeoRadius").value);
      }
      if(tournamentId()!==id||token()!==accountToken)return;
      await api(`/tournaments/${id}/geofence/settings`,{method:"PUT",body});
      await loadGeo(id);
      show("GPS-innstillinger er lagret i TEST.");
    }catch(e){status.textContent=e.message||"Kunne ikke lagre GPS-innstillinger.";}finally{buttons.forEach(b=>b.disabled=false);}
  }

  async function save() {
    const id = tournamentId();
    if (!id) return;
    const button = document.getElementById("tcSaveCheckin");
    button.disabled = true;
    try {
      const data = await api(`/tournaments/${id}/checkin-settings`, { method: "PUT", body: {
        checkin_method: document.getElementById("tcCheckinMethod").value,
        checkin_opens_at: document.getElementById("tcCheckinOpens").value || null,
      }});
      currentSettings = data.settings || null;
      show("Innsjekk er oppdatert.");
      await load();
    } catch (error) { show(error.message, "error"); }
    finally { button.disabled = false; }
  }

  async function rotateCode() {
    const id = tournamentId();
    if (!id) return;
    const button = document.getElementById("tcRotateCode");
    button.disabled = true;
    try {
      const data = await api(`/tournaments/${id}/checkin-code/rotate`, { method: "POST" });
      currentSettings = data.settings || null;
      show("Ny innsjekk-kode er klar.");
      await load();
    } catch (error) { show(error.message, "error"); }
    finally { button.disabled = false; }
  }

  const waitForControls = window.setInterval(() => {
    if (!ensureCard()) return;
    const select = document.getElementById("tcTournament");
    if (!select) return;
    window.clearInterval(waitForControls);
    select.addEventListener("change", () => { clearTimeout(loadTimer); loadTimer = setTimeout(load, 100); });
    document.getElementById("tcRefresh")?.addEventListener("click", () => { clearTimeout(loadTimer); loadTimer = setTimeout(load, 150); });
    load();
  }, 100);
}
