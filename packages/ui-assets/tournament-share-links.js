/** Stable, public tournament deep links. IDs are canonical; names can change. */
export function parseTournamentId(hash = "") {
  const match = /^#tournaments\/([1-9][0-9]*)$/.exec(String(hash || ""));
  if (!match) return 0;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) ? id : 0;
}

export function tournamentUrl(id, origin) {
  const number = Number(id);
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new RangeError("Ugyldig turnerings-ID.");
  }
  const base = origin || (typeof window !== "undefined" ? window.location.origin : "");
  const url = new URL("/", base);
  url.hash = `tournaments/${number}`;
  return url.href;
}

export async function copyTournamentUrl(id) {
  const url = tournamentUrl(id);
  try {
    if (globalThis.navigator?.clipboard?.writeText) {
      await globalThis.navigator.clipboard.writeText(url);
      return { action: "copied", url };
    }
  } catch { /* Fall through to legacy browsers. */ }

  const field = document.createElement("textarea");
  field.value = url;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.left = "-9999px";
  document.body.appendChild(field);
  field.select();
  let copied = false;
  try { copied = document.execCommand("copy"); } catch { /* Manual fallback. */ }
  field.remove();
  if (copied) return { action: "copied", url };
  window.prompt("Kopier lenken til turneringen:", url);
  return { action: "manual", url };
}

export async function shareTournament(id, name = "Turnering") {
  const url = tournamentUrl(id);
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ title: String(name || "Turnering"), text: "Se turneringen i Blindleia Darts", url });
      return { action: "shared", url };
    } catch (error) {
      if (error?.name === "AbortError") return { action: "cancelled", url };
    }
  }
  return copyTournamentUrl(id);
}
