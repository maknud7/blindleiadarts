/* Optional photos for the pre-match matchup. Does not alter scoring state. */
(() => {
  if (typeof renderAssigned !== "function" || typeof currentMatch !== "function") return;
  const original = renderAssigned;
  function updatePortraits() {
    const match = currentMatch();
    if (!match || document.getElementById("assignedState")?.classList.contains("hidden")) return;
    for (const [slot, player] of [["A", match.player_a], ["B", match.player_b]]) {
      const container = document.getElementById("assignedAvatar" + slot);
      if (!container || !player) continue;
      const fingerprint = String(player.id) + ":" + String(player.display_name || "");
      if (container.dataset.fingerprint === fingerprint) continue;
      container.dataset.fingerprint = fingerprint;
      container.innerHTML = window.bdPlayerAvatars?.markup(player.id, player.display_name, "medium") || "";
    }
  }
  renderAssigned = function renderAssignedWithAvatars(...args) {
    original(...args);
    updatePortraits();
  };
  updatePortraits();
})();
