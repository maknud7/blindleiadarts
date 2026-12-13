import { expect, test } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const base = "http://127.0.0.1:4195";
const html = '<!doctype html><html lang="no"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/player/styles.css"><link rel="stylesheet" href="/player/player-design-system.css"><link rel="stylesheet" href="/player/statistics-ux.css"><link rel="stylesheet" href="/player/elo-tournament-history.css"><link rel="stylesheet" href="/player/statistics-desktop-match-cards.css"><style>html,body{margin:0;max-width:100%;font-family:system-ui;background:#f3f6fa;color:#132f51}body{padding:12px;box-sizing:border-box}.card{padding:12px;border-radius:15px;background:#fff}.hidden{display:none!important}</style></head><body data-portal-default="home" data-portal-active="statistics"><div class="shell"><select id="clubSelect"><option value="7">Blindleia</option></select><button id="refreshButton">Oppdater</button><section id="statistics" class="card stack statistics-page" data-portal-section="statistics"><div class="statistics-panel-head statistics-page-head"><h2>Statistikk</h2></div><div class="statistics-tabs" data-tab-count="4" role="tablist"><button type="button" class="active" data-statistics-view="players">Finn spiller</button><button type="button" data-statistics-view="season">Sesong</button><button type="button" data-statistics-view="tournament">Turnering</button><button type="button" data-statistics-view="mine">Mine kamper</button></div><div class="statistics-panel" data-statistics-panel="players"><div class="statistics-panel-head player-directory-head"><div><h3>Finn spiller</h3></div><label class="player-search"><input id="playerSearch" type="search" placeholder="Søk spiller"></label></div><p id="playerSearchCount" class="statistics-player-count"></p><div id="playerDirectory" class="player-directory"></div><article id="playerProfile" class="profile-card hidden"></article></div><div class="statistics-panel hidden" data-statistics-panel="season"><div class="statistics-panel-head"><h3>Sesongranking</h3></div><div id="seasonStandings"></div></div><div class="statistics-panel hidden" data-statistics-panel="tournament"><select id="tableTournamentSelect"></select><button type="button" data-tournament-view="table">Tabell</button><div id="groupTables" data-tournament-panel="table"></div><div id="tournamentMatches"></div></div><div id="myMatches" class="statistics-panel hidden" data-statistics-panel="mine"><div id="myMatchList"></div></div><div id="eloTable" class="hidden"></div></section></div><dialog id="matchDetailDialog"><div id="matchDetailContent"></div></dialog><script type="module" src="/player/portal-content.js"></script><script type="module" src="/player/statistics-ux.js"></script><script type="module" src="/player/elo-history-exact.js"></script></body></html>';

const event = (id, name, before, after, matches, date) => ({
  tournament_id: id, season_id: 6, tournament_name: name, start_at: date,
  end_at: date, completed: true, tournament_status: "completed",
  rating_before: before, rating_after: after, tournament_matches: matches,
  delta: after - before, played_elo: matches > 0,
});
const history = [
  event("1001", "August Grand Prix", 1000, 1000, 0, "2026-08-10"),
  event("1002", "Mandagsdart runde 2", 1000, 1030, 3, "2026-08-17"),
  event("1003", "DIDO uten deltakelse", 1030, 1030, 0, "2026-08-24"),
  event("1004", "September Grand Prix", 1030, 1014, 2, "2026-09-04"),
];

function data(url) {
  const p = url.pathname;
  if (p === "/api/v1/clubs/7/player-directory" || p === "/api/v1/clubs/7/club-elo") {
    return { items: [
      { id: 12, display_name: "Bjørn Jarle", nickname: "Bullseye", elo_rating: 1014,
        matches_played: 5, three_dart_average: 54.7 },
      { id: 13, display_name: "Andreas Hansen", nickname: "Andy", elo_rating: 1024,
        matches_played: 5, three_dart_average: 52 },
    ] };
  }
  if (p === "/api/v1/clubs/7/registration-tournaments") return { items: [] };
  if (p === "/api/v1/clubs/7/seasons") return { items: [] };
  if (p === "/api/v1/players/12/profile" || p === "/api/v1/players/13/profile") {
    return { player: { id: Number(p.split("/")[4]), display_name: p.includes("/12/") ? "Bjørn Jarle" : "Andreas Hansen", nickname: "Bullseye" },
      stats: { matches_played: 5, matches_won: 3, three_dart_average: 54.7, visits_180: 1,
        highest_checkout: 116 }, elo: { rating: 1014 }, elo_history: [], recent_matches: [] };
  }
  if (/^\/api\/v1\/players\/(12|13)\/club-elo-tournaments$/.test(p)) return { player_id: Number(p.split("/")[4]), period: { id: 1, name: "Blindleia ELO" }, items: history, matches: [] };
  if (p === "/api/player-elo-history.php") return { player_id: Number(url.searchParams.get("player_id")), items: [] };
  return {};
}

async function boot(page) {
  const errors = [];
  const requests = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("bd:playerClubId", "7"));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/player/") return route.fulfill({ status: 200, contentType: "text/html", body: html });
    if (url.pathname.startsWith("/api/")) {
      requests.push({ method: route.request().method(), path: url.pathname });
      return route.fulfill({ status: 200, contentType: "application/json",
        body: JSON.stringify({ ok: true, data: data(url) }) });
    }
    if (url.pathname.startsWith("/player/") || url.pathname.startsWith("/packages/ui-assets/")) {
      const filename = url.pathname.startsWith("/player/") ? path.join(root, "apps", url.pathname.slice(1)) : path.join(root, url.pathname.slice(1));
      const bytes = await fs.readFile(filename).catch(() => null);
      if (bytes) return route.fulfill({ status: 200, body: bytes,
        contentType: url.pathname.endsWith(".css") ? "text/css" : "text/javascript" });
    }
    return route.fulfill({ status: 404, body: "Not mocked" });
  });
  await page.goto(base + "/player/", { waitUntil: "domcontentloaded" });
  await expect(page.locator('#playerDirectory [data-player-profile]')).toHaveCount(2);
  return { requests, errors };
}

for (const width of [360, 390, 768, 1365]) {
  test("player discovery, ELO points, and no overflow at " + width + "px", async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const { errors, requests } = await boot(page);
    await expect(page.locator('[data-statistics-panel="players"]')).toBeVisible();
    await page.locator("#playerSearch").fill("Bjørn");
    await expect(page.locator("#playerSearchCount")).toContainText("1 av 2");
    await expect(page.locator("#playerDirectory .player-card:visible")).toHaveCount(1);
    await page.locator("#playerDirectory .player-card:visible").click();
    await expect(page.locator("#playerEloSection .elo-chart-navigation button")).toHaveCount(4);
    await expect(page.locator("#playerEloSection .elo-chart-selection")).toContainText("September Grand Prix");
    await page.locator('[data-elo-point-index="2"]').click();
    await expect(page.locator("#playerEloSection .elo-chart-selection")).toContainText("DIDO uten deltakelse");
    await expect(page.locator("#playerEloSection .elo-chart-selection")).toContainText("Ingen ELO-kamper");
    await expect(page.locator("#playerEloSection [data-elo-point-index='2']")).toHaveAttribute("aria-pressed", "true");
    const noOverflow = await page.evaluate(() =>
      document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
    expect(noOverflow).toBe(true);
    await page.locator("#playerProfile [data-player-back]").click();
    await expect(page.locator("#playerDirectory .player-card:visible")).toHaveCount(1);
    await expect(page.locator("#playerProfile")).toBeHidden();
    expect(errors).toEqual([]);
    expect(requests.every(({ method }) => method === "GET")).toBe(true);
  });
}


for (const width of [360, 390, 768]) {
  test("wide ranking and tournament tables scroll locally instead of overflowing at " + width + "px", async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const { errors } = await boot(page);
    const wideTable = '<div class="table-card"><div class="table-scroll">' +
      '<table class="portal-table combined-season-table"><thead><tr>' +
      Array.from({ length: 12 }, (_, i) => '<th>Statistikk ' + i + '</th>').join("") +
      '</tr></thead><tbody><tr>' +
      Array.from({ length: 12 }, (_, i) => '<td>' + (1000 + i) + '</td>').join("") +
      '</tr></tbody></table></div></div>';

    await page.locator('[data-statistics-view="season"]').click();
    await page.locator("#seasonStandings").evaluate((element, markup) => { element.innerHTML = markup; }, wideTable);
    const season = await page.locator('#seasonStandings .table-scroll').evaluate((element) => ({
      scrolling: element.scrollWidth > element.clientWidth,
      rootWidth: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
      hidden: getComputedStyle(element).display === "none",
    }));
    // Actual player portal replaces wide season tables with mobile ranking cards.
    expect(season.hidden || season.scrolling).toBe(true);
    expect(season.rootWidth).toBeLessThanOrEqual(season.viewport + 1);

    await page.locator('[data-statistics-view="tournament"]').click();
    await page.locator("#groupTables").evaluate((element, markup) => { element.innerHTML = markup; }, wideTable);
    const tournament = await page.locator('#groupTables .table-scroll').evaluate((element) => ({
      scrolling: element.scrollWidth > element.clientWidth,
      rootWidth: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
    }));
    expect(tournament.scrolling).toBe(true);
    expect(tournament.rootWidth).toBeLessThanOrEqual(tournament.viewport + 1);
    expect(errors).toEqual([]);
  });
}

for (const width of [360, 620, 768, 1440]) {
  test("player break action never covers its explanatory text at " + width + "px", async ({ page }) => {
    await page.setViewportSize({width,height:900});
    await page.addInitScript(() => localStorage.setItem("bd:token","layout-test-token"));
    const requests=[];
    await page.route("**/*", async route => {
      const url=new URL(route.request().url());
      if(url.pathname==="/player/") return route.fulfill({status:200,contentType:"text/html",body:
        '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/player/styles.css"><link rel="stylesheet" href="/player/tournament-hub.css"><link rel="stylesheet" href="/player/player-design-system.css"></head><body data-portal-default="home" data-portal-active="tournaments"><main style="padding:12px"><section id="activeTournamentHub" class="tournament-hub"><div class="hub-heading"><h2>SeptemberKast</h2></div></section><section id="playerBreakSection"><div id="playerBreakCard"></div></section></main><script type="module" src="/player/player-breaks.js"></script></body></html>'});
      if(url.pathname.startsWith("/api/")){
        requests.push(route.request().method());
        return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({ok:true,data:{context:{tournament_id:1,tournament_name:"SeptemberKast",registration_status:"checked_in",match:{status:"in_progress"}}}})});
      }
      if(url.pathname.startsWith("/player/")){
        const bytes=await fs.readFile(path.join(root,"apps",url.pathname.slice(1))).catch(()=>null);
        if(bytes) return route.fulfill({status:200,body:bytes,contentType:url.pathname.endsWith(".css")?"text/css":"text/javascript"});
      }
      return route.fulfill({status:404,body:"Not mocked"});
    });
    await page.goto(base+"/player/");
    const slot=page.locator("#activeTournamentHub .hub-player-break-inline");
    const copy=slot.locator(":scope > div");
    const button=slot.getByRole("button",{name:"Ta 7 min pause etter kampen"});
    await expect(copy).toContainText("Pausen starter når kampen din er ferdig.");
    await expect(button).toBeVisible();
    const boxes=await Promise.all([copy.boundingBox(),button.boundingBox(),slot.boundingBox()]);
    const [a,b,c]=boxes;
    expect(a&&b&&c).toBeTruthy();
    expect(a.x+a.width<=b.x+1 || a.y+a.height<=b.y+1).toBeTruthy();
    expect(b.x+b.width).toBeLessThanOrEqual(c.x+c.width+1);
    expect(a.width).toBeGreaterThan(100);
    expect(b.height).toBeGreaterThanOrEqual(44);
    if(width<=620) expect(b.y).toBeGreaterThanOrEqual(a.y+a.height-1);
    expect(requests.every(method=>method==="GET")).toBeTruthy();
  });
}
