const API_ROOT = "../api/v1";

const tournamentSelect = document.getElementById("tcTournament");
const saveRegistrationButton = document.getElementById("tcSaveSettings");

if (tournamentSelect && saveRegistrationButton) {
  const wrapper = document.createElement("label");
  wrapper.className = "tc-elo-setting";
  wrapper.innerHTML = `
    <span>Ranking og poengberegning – ELO</span>
    <span class="checkbox-row">
      <input id="tcEloEnabled" type="checkbox" disabled>
      <span>Denne turneringen teller på ELO</span>
    </span>
    <small class="muted">ELO er normalt på. Slå av for urangerte turneringer. Sesongpoeng, resultater og vanlig statistikk påvirkes ikke.</small>
  `;
  saveRegistrationButton.before(wrapper);

  const eloEnabled = document.getElementById("tcEloEnabled");
  const status = document.createElement("small");
  status.className = "muted";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  wrapper.appendChild(status);
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "button secondary";
  retry.textContent = "Hent ELO-innstilling på nytt";
  retry.hidden = true;
  wrapper.appendChild(retry);
  let loadedKey = null;
  let readKey = null;
  let revision = 0;
  let controller = null;
  let saving = false;

  function token() {
    return localStorage.getItem("bd:token") || "";
  }

  async function api(path, { method = "GET", body, auth = false, signal } = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (auth && token()) headers.Authorization = `Bearer ${token()}`;
    const response = await fetch(`${API_ROOT}${path}`, {
      method,
      headers,
      cache: "no-store",
      signal,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const payload = await response.json();
    if (!response.ok || !payload?.ok) {
      throw new Error(payload?.error?.message || `Forespørselen feilet (${response.status})`);
    }
    return payload.data;
  }

  const selectedId = () => String(tournamentSelect.value || "");
  const selectionKey = () => JSON.stringify([selectedId(),token()]);
  function applySetting(data) {
    const value = data?.tournament?.elo_enabled;
    if (![true,false,0,1,"0","1"].includes(value)) throw Error("Ugyldig ELO-innstilling fra serveren.");
    eloEnabled.checked = value === true || value === 1 || value === "1";
    status.textContent = eloEnabled.checked ? "Rangert turnering" : "Urangert turnering";
  }

  async function loadSetting(force = false) {
    const tournamentId = selectedId();
    const key = selectionKey();
    if (readKey === key || (!force && loadedKey === key)) return false;
    if (saving && loadedKey === key) return false;
    controller?.abort();
    const version = ++revision;
    readKey = null;
    loadedKey = null;
    eloEnabled.disabled = true;
    eloEnabled.indeterminate = true;
    retry.hidden = true;
    if (!/^[1-9][0-9]*$/.test(tournamentId) || !token()) {
      status.textContent = "Velg en turnering for å se ELO-innstillingen.";
      return false;
    }
    const request = new AbortController();
    controller = request;
    readKey = key;
    status.textContent = "Henter ELO-innstilling …";
    const timer = setTimeout(() => request.abort(), 12000);
    const isCurrent = () => version === revision && key === selectionKey();
    try {
      const data = await api(`/tournaments/${tournamentId}/elo-settings`, { signal: request.signal });
      if (!isCurrent()) return false;
      if (data?.tournament?.id != null && String(data.tournament.id) !== tournamentId) throw Error("Serveren svarte for en annen turnering.");
      applySetting(data);
      loadedKey = key;
      eloEnabled.indeterminate = false;
      eloEnabled.disabled = saving;
      return true;
    } catch (error) {
      if (isCurrent()) {
        status.textContent = request.signal.aborted ? "Henting tok for lang tid." : (error.message || "Kunne ikke hente ELO-innstillingen.");
        retry.hidden = false;
      }
      return false;
    } finally {
      clearTimeout(timer);
      if (version === revision) {
        readKey = null;
        controller = null;
      }
    }
  }

  eloEnabled.addEventListener("change", async () => {
    const tournamentId = selectedId();
    const key = selectionKey();
    if (saving || loadedKey !== key || !/^[1-9][0-9]*$/.test(tournamentId)) {
      eloEnabled.disabled = true;
      if (!saving) void loadSetting(true);
      return;
    }
    const intended = eloEnabled.checked;
    saving = true;
    eloEnabled.disabled = true;
    status.textContent = "Lagrer …";
    let confirmed = false;
    try {
      const data = await api(`/tournaments/${tournamentId}/elo-settings`, {
        method: "PUT", auth: true, body: { elo_enabled: intended },
      });
      if (data?.tournament?.id != null && String(data.tournament.id) !== tournamentId) throw Error("Feil turnerings-ID.");
      if (key === selectionKey()) applySetting(data);
      confirmed = true;
    } catch {
      // Do not undo or retry a write based on an ambiguous network failure.
    } finally {
      saving = false;
    }
    if (key !== selectionKey()) {
      void loadSetting(true);
      return;
    }
    if (confirmed && loadedKey === key) {
      eloEnabled.disabled = false;
      return;
    }
    const refreshed = await loadSetting(true);
    if (key === selectionKey()) {
      const current = refreshed ? (eloEnabled.checked ? "Rangert turnering. " : "Urangert turnering. ") : "";
      status.textContent = current + "Lagringen kunne ikke bekreftes. Kontroller innstillingen før du prøver igjen.";
    }
  });

  retry.addEventListener("click", () => void loadSetting(true));
  tournamentSelect.addEventListener("change", () => void loadSetting());
  document.getElementById("tcRefresh")?.addEventListener("click", () => void loadSetting(true));
  window.addEventListener("bd:tournament-context", () => void loadSetting());
  window.addEventListener("bd:session", () => void loadSetting());
  setTimeout(() => void loadSetting(), 0);
}
