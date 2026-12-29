/** One public URL per tournament; the existing #tournaments route stays unchanged. */
export const TOURNAMENT_PARAM = "turnering";
export function validTournamentId(input) {
  const value = String(input ?? "");
  return /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value)) ? value : "";
}

export function linkedTournamentId(location = window.location) {
  const params = new URLSearchParams(location.search);
  return params.getAll(TOURNAMENT_PARAM).length === 1
    ? validTournamentId(params.get(TOURNAMENT_PARAM)) : "";
}

export function tournamentUrl(id, origin = window.location.origin) {
  const value = validTournamentId(id);
  if (!value) throw new RangeError("Ugyldig turnerings-ID.");
  const url = new URL("/", origin);
  url.searchParams.set(TOURNAMENT_PARAM, value);
  url.hash = "#tournaments";
  return url.href;
}

export function setTournamentLocation(id, { replace = false, hash = "#tournaments" } = {}) {
  const value = validTournamentId(id);
  const url = new URL(window.location.href);
  if (value) url.searchParams.set(TOURNAMENT_PARAM, value);
  else url.searchParams.delete(TOURNAMENT_PARAM);
  url.hash = hash;
  if (url.href !== window.location.href) {
    history[replace ? "replaceState" : "pushState"](history.state, "", url.href);
  }
}

export async function copyTournamentUrl(id) {
  const url = tournamentUrl(id);
  try {
    await navigator.clipboard.writeText(url);
    return "copied";
  } catch { /* iOS/unsupported clipboard: offer the actual URL, never pretend success. */ }
  window.prompt("Kopier lenken til turneringen:", url);
  return "manual";
}

export async function shareTournament(id, name) {
  const url = tournamentUrl(id);
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ title: String(name || "Turnering"), url });
      return "shared";
    } catch (error) {
      if (error?.name === "AbortError") return "cancelled";
    }
  }
  return copyTournamentUrl(id);
}
