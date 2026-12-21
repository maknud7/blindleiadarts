import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";

const origin = "http://avatar-presentations.invalid";
const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/qz8AAAAASUVORK5CYII=", "base64");
const sharedScript = '<script src="/shared-avatar.js"></script>';
const scripts = {
  "/shared-avatar.js": "packages/ui-assets/player-avatar.js",
  "/kiosk-start.js": "apps/kiosk/kiosk-player-avatars.js",
  "/kiosk-complete.js": "apps/kiosk/kiosk-match-completion.js",
  "/live-final.js": "apps/live/playoff-live-v6.js",
};
async function mock(page, html, missing = false) {
  await page.route(origin + "/**", async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/") return route.fulfill({ body: html, contentType: "text/html" });
    if (pathname.startsWith("/api/v1/players/") && pathname.endsWith("/avatar"))
      return missing ? route.fulfill({ status: 404, body: "" })
        : route.fulfill({ status: 200, contentType: "image/png", body: pixel });
    if (scripts[pathname])
      return route.fulfill({ body: await fs.readFile(scripts[pathname], "utf8"), contentType: "text/javascript" });
    return route.fulfill({ status: 404, body: "" });
  });
}
test("kiosk shows both player photos and initials at matchup", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const html = '<!doctype html><html><head><meta charset="utf-8"></head><body><section id="assignedState"><div id="assignedAvatarA"></div><div id="assignedAvatarB"></div></section><script>function currentMatch(){return {id:9,player_a:{id:12,display_name:"Test Spiller"},player_b:{id:24,display_name:"En Annen"}};} function renderAssigned(){}</script>'
    + sharedScript + '<script src="/kiosk-start.js"></script></body></html>';
  await mock(page, html);
  await page.goto(origin);
  await expect(page.locator("#assignedAvatarA img")).toHaveAttribute("src", "/api/v1/players/12/avatar");
  await expect(page.locator("#assignedAvatarB img")).toHaveAttribute("src", "/api/v1/players/24/avatar");
  await expect(page.locator("#assignedAvatarA")).toContainText("TS");
  await expect(page.locator("#assignedAvatarB")).toContainText("EA");
});
test("kiosk winner portrait preserves the next-match action", async ({ page }) => {
  const html = '<!doctype html><html><head><meta charset="utf-8"></head><body><script>var state={matchStartPending:false,visitFinalPending:false,visitQueueConflict:false,visitStorageFailed:false};function currentMatch(){return null;}function render(){}function escapeHtml(v){return String(v);}function api(){return Promise.resolve({});}</script>'
    + sharedScript + '<script src="/kiosk-complete.js"></script></body></html>';
  await mock(page, html);
  await page.goto(origin);
  await page.evaluate(() => window.showOptimisticMatchCompletion({
    id:19,playerAId:12,playerAName:"Test Spiller",playerALegs:3,
    playerBId:24,playerBName:"En Annen",playerBLegs:1,round:"Finale",
  }));
  await expect(page.locator("#kioskMatchWinnerAvatar img")).toHaveAttribute("src", "/api/v1/players/12/avatar");
  await expect(page.locator("#kioskMatchWinner")).toHaveText("Test Spiller vinner");
  await expect(page.locator("#kioskMatchCompletionSkip")).toHaveText("Vis neste kamp nå");
  await expect(page.locator("#kioskMatchCompletionSkip")).toBeDisabled(); // final score is still optimistic
});
test("LIVE finale and champion use player IDs for portraits", async ({ page }) => {
  const html = '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="tournamentStage"></div><div id="liveDashboard"></div><div id="tournamentMeta"></div><script>var state={payload:null,phase:"live"};var el={liveDashboard:document.querySelector("#liveDashboard"),tournamentMeta:document.querySelector("#tournamentMeta"),boards:document.createElement("div")};var wallSceneState={manualSelection:false};function renderPlayoff(){}function render(){}function renderBoards(){}function esc(v){return String(v);}function formatDateTime(){return "";}function canShowFullWall(){return true;}function showWallScene(){}</script>'
    + sharedScript + '<script src="/live-final.js"></script></body></html>';
  await mock(page, html);
  await page.goto(origin);
  const final = {position:1,match_id:22,status:"in_progress",player_a_id:12,player_b_id:24,player_a_name:"Test Spiller",player_b_name:"En Annen",legs_a:2,legs_b:2};
  await page.evaluate(node => window.render({tournament:{name:"Klubbmesterskap",status:"in_progress"},
    playoff:{playoff:{status:"in_progress",best_of_legs:7},rounds:[{round_number:1,nodes:[node]}]}}), final);
  await expect(page.locator(".stage-final-player img")).toHaveCount(2);
  await expect(page.locator(".stage-final-player img").first()).toHaveAttribute("src", "/api/v1/players/12/avatar");
  await page.evaluate(node => window.render({tournament:{name:"Klubbmesterskap",status:"completed"},
    playoff:{playoff:{status:"completed",champion_name:"Test Spiller",champion_player_id:12},rounds:[{round_number:1,nodes:[{...node,status:"completed",winner_player_id:12,legs_a:4,legs_b:2}]}]}}), final);
  await expect(page.locator(".stage-winner img")).toHaveAttribute("src", "/api/v1/players/12/avatar");
  await expect(page.locator(".stage-winner-name")).toHaveText("Test Spiller");
});
test("missing photo falls back to initials without a broken icon", async ({ page }) => {
  const html = '<!doctype html><html><head><meta charset="utf-8"></head><body>' + sharedScript +
    '<div id="target"></div><script>document.getElementById("target").innerHTML=window.bdPlayerAvatars.markup(12,"Test Spiller","large");</script></body></html>';
  await mock(page, html, true);
  await page.goto(origin);
  await expect(page.locator("#target")).toContainText("TS");
  await expect(page.locator("#target [data-bd-avatar-image]")).toHaveCount(0);
});
