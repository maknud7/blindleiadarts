const host = document.getElementById("tournaments");

if (host) {
  let context = window.__bdTournamentContext || { id: 0, status: "", view: "checkin" };
  let liveTool = "operations";
  let historyTool = "overview";
  const finished = () => ["completed","archived"].includes(String(context.status));
  const cancelled = () => ["cancelled","canceled"].includes(String(context.status));
  let settleTimers = [];

  function syncSelect(id) {
    const select = document.getElementById(id);
    const tournamentId = String(context.id || "");
    if (!select || !tournamentId || select.value === tournamentId) return;
    const hasOption = [...select.options].some((option) => option.value === tournamentId);
    if (!hasOption) return;
    select.value = String(tournamentId);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function hideOwnTournamentPicker() {
    const opsSelect = document.getElementById("opsTournament");
    opsSelect?.closest("label")?.classList.add("tc-context-selector-hidden");
    const playoffSelect = document.getElementById("poTournament");
    playoffSelect?.closest("label")?.classList.add("tc-context-selector-hidden");
    const summarySelect = document.getElementById("tsaTournament");
    summarySelect?.closest("label")?.classList.add("tc-context-selector-hidden");
  }

  function dedupePanels(selector, preferredParent) {
    const panels = [...host.querySelectorAll(selector)];
    if (panels.length <= 1) return panels[0] || null;
    const keep = panels.find((panel) => preferredParent && panel.parentElement === preferredParent) || panels[0];
    panels.forEach((panel) => {
      if (panel !== keep) panel.remove();
    });
    return keep;
  }

  function embedExternalTools() {
    const liveStage = document.getElementById("tcStageLive");
    const afterStage = document.getElementById("tcStageAfter");
    const operations = dedupePanels(".ops-admin-panel", liveStage);
    const playoff = dedupePanels(".playoff-control", finished() ? afterStage : liveStage);
    const summary = dedupePanels(".tc-summary-admin", afterStage);

    if (liveStage && operations && operations.parentElement !== liveStage) {
      operations.classList.add("tc-embedded-tool");
      liveStage.appendChild(operations);
    }
    const playoffStage = finished() ? afterStage : liveStage;
    if (playoffStage && playoff && playoff.parentElement !== playoffStage) {
      playoff.classList.add("tc-embedded-tool");
      playoffStage.appendChild(playoff);
    }
    playoff?.classList.toggle("tc-history-playoff", finished());
    if (afterStage && summary && summary.parentElement !== afterStage) {
      summary.classList.add("tc-embedded-tool");
      afterStage.appendChild(summary);
    }
  }

  function ensureLiveTools() {
    const stage = document.getElementById("tcStageLive");
    if (!stage) return;

    const title = stage.querySelector(".tc-stage-head h3");
    const copy = stage.querySelector(".tc-stage-head .muted");
    if (title) title.textContent = "Kampdrift";
    if (copy) copy.textContent = "Skiver, kampkø og sluttspill samlet i samme arbeidsfase.";
    if (!document.getElementById("tcLiveOverview")) {
      const overview=document.createElement("div"); overview.id="tcLiveOverview"; overview.className="tc-live-overview";
      overview.innerHTML="<p class=\"muted\">Henter kampstatus …</p>";
      stage.querySelector(".tc-stage-head")?.after(overview);
    }

    if (!document.getElementById("tcLiveTools")) {
      const toolbar = document.createElement("div");
      toolbar.id = "tcLiveTools";
      toolbar.className = "tc-live-tools";
      toolbar.setAttribute("role", "tablist");
      toolbar.setAttribute("aria-label", "Driftsvisning");
      toolbar.innerHTML = `
        <button type="button" data-live-tool="operations" class="active" role="tab">Kampdrift</button>
        <button type="button" data-live-tool="playoff" role="tab">Sluttspill</button>`;
      const groups = document.getElementById("tcGroups");
      groups?.before(toolbar);
      toolbar.querySelectorAll("[data-live-tool]").forEach((button) => button.addEventListener("click", () => {
        liveTool = button.dataset.liveTool || "operations";
        apply({ sync: true });
      }));
    }

    const groups = document.getElementById("tcGroups");
    if (groups && !document.getElementById("tcLiveGroupsDisclosure")) {
      const details = document.createElement("details");
      details.id = "tcLiveGroupsDisclosure";
      details.className = "tc-disclosure tc-live-groups";
      details.innerHTML = `<summary>Grupper og seeding</summary><div class="tc-disclosure-body"></div>`;
      groups.before(details);
      details.querySelector(".tc-disclosure-body")?.appendChild(groups);
    }
  }

  function organizeOperationsPanel() {
    const panel = host.querySelector(".ops-admin-panel");
    if (!panel || panel.dataset.tcUxOrganized === "1") return;

    const nativeHead = panel.querySelector(":scope > .subsection-head");
    nativeHead?.classList.add("tc-ops-native-head");

    const progress = document.getElementById("opsProgress");
    const toolbar = panel.querySelector(".ops-toolbar");
    const reconcile = document.getElementById("opsReconcile");
    const liveLink = document.getElementById("opsLiveLink");

    const primary = document.createElement("div");
    primary.className = "tc-ops-primary";
    if (reconcile) primary.appendChild(reconcile);
    if (liveLink) primary.appendChild(liveLink);
    if (progress) progress.before(primary);
    else panel.prepend(primary);

    if (toolbar) {
      const details = document.createElement("details");
      details.className = "tc-disclosure tc-ops-settings";
      details.innerHTML = `<summary>Driftsinnstillinger</summary><div class="tc-disclosure-body"></div>`;
      details.querySelector(".tc-disclosure-body")?.appendChild(toolbar);
      primary.after(details);
    }

    panel.dataset.tcUxOrganized = "1";
  }

  function ensureHistoryTools() {
    const stage=document.getElementById("tcStageAfter");
    if(!stage||document.getElementById("tcHistoryTools"))return;
    const head=stage.querySelector(".tc-stage-head");
    if(head){ const title=head.querySelector("h3"); if(title)title.textContent="Resultater og historikk"; }
    const wrap=document.createElement("div");wrap.id="tcHistoryTools";
    wrap.innerHTML=`<nav class="tc-history-tabs" aria-label="Resultatvisning">${[["overview","Oversikt"],["tables","Gruppespill"],["playoff","Sluttspill"],["matches","Kamper"],["summary","Oppsummering"]].map(([key,label])=>`<button type="button" data-history-tool="${key}" aria-pressed="false">${label}</button>`).join("")}</nav>
      <div id="tcHistoryOverview" data-history-panel="overview"><p class="muted">Henter resultater …</p></div>
      <div id="tcHistoryTables" data-history-panel="tables" hidden><p class="muted">Henter gruppetabeller …</p></div>
      <div id="tcHistoryMatches" data-history-panel="matches" hidden><p class="muted">Henter kampresultater …</p></div>`;
    head?.after(wrap);
    wrap.addEventListener("click",event=>{const button=event.target.closest("[data-history-tool]");if(!button)return;historyTool=button.dataset.historyTool;apply();});
  }

  function apply({ sync = true } = {}) {
    host.dataset.tcView = context.view || "checkin";
    host.dataset.tcLiveTool = liveTool;
    ensureLiveTools();
    ensureHistoryTools();
    embedExternalTools();
    host.dataset.tcTournamentStatus=String(context.status||"");
    hideOwnTournamentPicker();
    organizeOperationsPanel();

    if (sync) {
      if (context.view === "live") ["opsTournament", "poTournament"].forEach(syncSelect);
      if (context.view === "after" && finished()) ["tsaTournament","poTournament"].forEach(syncSelect);
    }

    host.querySelectorAll("[data-live-tool]").forEach((button) => {
      const active = button.dataset.liveTool === liveTool;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });

    const operations = host.querySelector(".ops-admin-panel");
    const playoff = host.querySelector(".playoff-control");
    const summary = host.querySelector(".tc-summary-admin");
    operations?.classList.toggle("tc-external-hidden", context.view !== "live" || liveTool !== "operations" || finished() || cancelled());
    playoff?.classList.toggle("tc-external-hidden", finished() ? context.view !== "after" || historyTool !== "playoff" : context.view !== "live" || liveTool !== "playoff" || cancelled());
    summary?.classList.toggle("tc-external-hidden", context.view !== "after" || !finished() || historyTool !== "summary");
    host.querySelectorAll("[data-history-panel]").forEach(panel=>panel.hidden=panel.dataset.historyPanel!==historyTool);
    host.querySelectorAll("[data-history-tool]").forEach(button=>{button.hidden=cancelled()&&button.dataset.historyTool!=="overview";button.setAttribute("aria-pressed",String(button.dataset.historyTool===historyTool));});
    const historyTitle=document.querySelector("#tcStageAfter .tc-stage-head h3");if(historyTitle)historyTitle.textContent=cancelled()?"Avlyst turnering":"Resultater og historikk";
  }

  function settle() {
    settleTimers.forEach((timer) => window.clearTimeout(timer));
    settleTimers = [0, 120, 350].map((delay) => window.setTimeout(() => apply(), delay));
  }

  window.addEventListener("bd:tournament-context", (event) => {
    const next=event.detail||context;
    if(String(next.id)!==String(context.id)||String(next.status)!==String(context.status)){historyTool="overview";liveTool="operations";}
    context = next;
    if (context.view !== "live") liveTool = "operations";
    settle();
  });

  window.addEventListener("bd:tournament-tools-ready", () => {
    settle();
  });

  apply();
  settle();
}
