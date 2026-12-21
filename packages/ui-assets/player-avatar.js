/* Shared image presentation for kiosks and the public live wall.
 * The authenticated uploader owns image updates; displays only read /avatar.
 * Every player is identified by their canonical player ID, never by name.
 */
(() => {
  const failures = new Map();
  const failedForMs = 120000;
  function initials(name) {
    return String(name || "Spiller").trim().split(/\s+/).filter(Boolean)
      .slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "BD";
  }
  function esc(value) {
    return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;");
  }
  function markup(playerId, displayName, size = "medium") {
    const id = Number(playerId);
    const valid = Number.isSafeInteger(id) && id > 0;
    const variant = ["small", "medium", "large", "hero"].includes(size) ? size : "medium";
    const avatar = valid && (failures.get(id) || 0) <= Date.now()
      ? `<img data-bd-avatar-image data-player-id="${id}" alt="" src="/api/v1/players/${id}/avatar" decoding="async" loading="lazy">`
      : "";
    return `<span class="bd-player-avatar bd-player-avatar--${variant}" aria-hidden="true"><span class="bd-player-avatar-initials">${esc(initials(displayName))}</span>${avatar}</span>`;
  }
  document.addEventListener("error", (event) => {
    const element = event.target;
    if (!(element instanceof HTMLImageElement) || !element.matches("[data-bd-avatar-image]")) return;
    failures.set(Number(element.dataset.playerId), Date.now() + failedForMs);
    element.remove();
  }, true);
  window.bdPlayerAvatars = Object.freeze({ markup });
})();
