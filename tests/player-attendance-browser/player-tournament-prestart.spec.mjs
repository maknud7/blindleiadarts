import { test, expect } from "@playwright/test";
import fs from "node:fs";

const root = "apps/player";
const pageUrl = "http://127.0.0.1:4191/player/#tournaments";
const tournaments = [
  { id: 21, name: "Påmeldingstest", status: "draft", registration_state: "open", registration_count: 2 },
  { id: 22, name: "Gruppene er klare", status: "ready", registration_count: 2 },
];
const registrations = [{ tournament_id: 21, club_id: 7, status: "registered" }];
const players = [{ player_id: 1, display_name: "Spiller 1", status: "registered" }, { player_id: 2, display_name: "Spiller 2", status: "registered" }];

test("prestart groups stay hidden and check-in fails closed until the server opens it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let windowState = "not_open";
  let opensAt = new Date(Date.now() + 60000).toISOString();
  let hold = true;
  let release;
  let groupsReads = 0;
  const held = new Promise(resolve => { release = resolve; });
  await page.addInitScript(() => {
    localStorage.setItem("bd:token", "test-token");
    localStorage.setItem("bd:playerClubId", "7");
    window.BlindleiaCheckinWindow = { open(id) { window.checkinOpened = id; } };
  });
  await page.route("**/*", async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/player/") return route.fulfill({ contentType: "text/html", body: `
      <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
      <main><section><div id="registrationList"></div></section><section><div id="tournamentList"></div></section></main>
      <script type="module">
        await import("./tournament-discovery-ux.js");
        await import("./tournament-prestart-detail.js");
        await import("./tournament-groups-detail.js");
      </script>` });
    if (pathname === "/packages/ui-assets/tournament-link-v2.js") return route.fulfill({contentType:"text/javascript",body:fs.readFileSync(new URL("../../packages/ui-assets/tournament-link-v2.js",import.meta.url),"utf8")});
    if (pathname.startsWith("/player/") && pathname.endsWith(".js")) {
      return route.fulfill({ contentType: "text/javascript", body: fs.readFileSync(root + "/" + pathname.split("/").pop(), "utf8") });
    }
    let data = {};
    if (/\/clubs\/7\/(registration-tournaments|tournaments)$/.test(pathname)) data = { items: tournaments };
    else if (pathname.endsWith("/me/dashboard")) data = { dashboard: { registrations }, user: { player: { id: 1 } } };
    else if (pathname.endsWith("/me/eligibility")) data = { eligibility: { can_register: true } };
    else if (/\/tournaments\/(21|22)$/.test(pathname)) {
      const t = tournaments.find(item => pathname.endsWith("/" + item.id));
      data = { tournament: { ...t, start_at: "2030-12-21 18:30:00", registrations: players, matches: [] } };
    } else if (pathname.endsWith("/check-in-status")) {
      if (hold) await held;
      if (windowState === "error") return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ ok: false }) });
      data = { registration_status: "registered", window_state: windowState, opens_at: opensAt };
    } else if (pathname.endsWith("/groups")) { groupsReads++; data = { groups: [{ id: 2, name: "Gruppe A", players }] }; }
    else if (pathname.endsWith("/wizard-plan")) data = { plan: { tournament_format: "groups_only", starting_score: 501, group_best_of_legs: 3 } };
    else if (pathname.endsWith("/matches")) data = { items: [] };
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true, data }) });
  });
  await page.goto(pageUrl);
  await page.locator(".tdx-row[data-open='21']").click();
  const dialog = page.locator("dialog.tdx-detail");
  const checkin = dialog.locator('[data-action="checkin"]');
  await expect(checkin).toBeDisabled();
  await expect(dialog.locator('[data-tab="groups"]')).toHaveCount(0);
  await expect(dialog.locator(".tdx-facts")).not.toContainText("Kamper");
  await expect(dialog.locator('[data-action="withdraw"]')).toBeEnabled();
  hold = false;
  release();
  await expect(checkin).toContainText("Innsjekk åpner");
  await expect(checkin).toBeDisabled();
  await dialog.locator('[data-tab="players"]').click();
  await expect(dialog.locator('[data-tab="groups"]')).toHaveCount(0);
  await expect(checkin).toBeDisabled();
  windowState = "error";
  await dialog.locator('[data-tab="overview"]').click();
  await expect(checkin).toHaveText("Innsjekk ikke tilgjengelig");
  await expect(checkin).toBeDisabled();
  windowState = "closed";
  await dialog.locator('[data-tab="players"]').click();
  await expect(checkin).toHaveText("Innsjekk stengt");
  await expect(checkin).toBeDisabled();
  windowState = "not_open";
  opensAt = new Date(Date.now() + 1800).toISOString();
  await dialog.locator('[data-tab="overview"]').click();
  await expect(checkin).toContainText("Innsjekk åpner");
  await expect(checkin).toBeDisabled();
  windowState = "open";
  // The opening timer re-reads the backend without navigation or reload.
  await expect(checkin).toBeEnabled({ timeout: 5000 });
  await checkin.click();
  await expect.poll(() => page.evaluate(() => window.checkinOpened)).toBe(21);
  await expect(dialog.locator('[data-tab="groups"]')).toHaveCount(0);
  expect(groupsReads).toBe(0);
  await dialog.locator(".tdx-back").click();
  await page.locator('[data-calendar-scope="club"]').click();
  await page.locator(".tdx-row[data-open='22']").click();
  await expect(dialog.locator('[data-tab="groups"]')).toBeVisible();
  await dialog.locator('[data-tab="groups"]').click();
  await expect(dialog.locator(".tdx-groups-panel")).toContainText("Gruppe A");
  expect(groupsReads).toBe(1);
});

