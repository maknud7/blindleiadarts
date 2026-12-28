import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";

const origin = "http://tournament-links.invalid";
const modules = {
  "/player/tournament-discovery-ux.js": "apps/player/tournament-discovery-ux.js",
  "/player/player-calendar-model.js": "apps/player/player-calendar-model.js",
  "/packages/ui-assets/tournament-share-links.js": "packages/ui-assets/tournament-share-links.js",
  "/packages/ui-assets/app-core.js": "packages/ui-assets/app-core.js",
};

const html = `<!doctype html><html lang="no"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body data-portal-active="tournaments">
<main><select id="clubSelect"><option value="1">Blindleia</option></select>
<section data-portal-section="tournaments"><div id="tournamentList"></div></section>
<section data-portal-section="tournaments"><div id="registrationList"></div></section>
<section id="summaries"></section></main>
<script type="module" src="/player/tournament-discovery-ux.js"></script></body></html>`;

const tournament = { id: 123, club_id: 1, name: "Lagturneringen 2027", start_at:"2027-01-02 14:00:00", status:"draft",
  registration_state:"open", registrations:[], matches:[], registration_count:0 };

async function setup(page, { missingFromList = false } = {}) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable:true,
      value:{writeText:async(value)=>{window.__copiedTournamentUrl=value;}},
    });
    localStorage.setItem("bd:playerClubId","1");
  });
  await page.route(origin + "/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ body: html, contentType: "text/html; charset=utf-8" });
    if (modules[path]) return route.fulfill({ body: await fs.readFile(modules[path],"utf8"), contentType:"text/javascript; charset=utf-8" });
    let data = {};
    if (path.endsWith("/clubs/1/registration-tournaments") || path.endsWith("/clubs/1/tournaments"))
      data = {items: missingFromList ? [] : [tournament]};
    else if (path.endsWith("/tournaments/123")) data = {tournament};
    else if (path.endsWith("/tournaments/123/results")) data = {items:[]};
    else if (path.endsWith("/clubs")) data = {items:[{id:1,name:"Blindleia"}]};
    else return route.fulfill({status:404,body:""});
    return route.fulfill({contentType:"application/json",body:JSON.stringify({ok:true,data})});
  });
}

test("public tournament URL opens details directly without login, even if absent from calendar",async({page})=>{
  await setup(page,{missingFromList:true});
  await page.goto(origin+"/#tournaments/123");
  await expect(page.locator("dialog.tdx-detail")).toBeVisible();
  await expect(page.locator(".tdx-page-title h2")).toHaveText("Lagturneringen 2027");
  await expect(page.getByRole("button",{name:"Logg inn for å melde deg på"})).toBeVisible();
  await expect(page.locator('input[aria-label="Delbar turneringslenke"]')).toHaveValue(origin+"/#tournaments/123");
  await page.getByRole("button",{name:"Kopier lenke"}).click();
  await expect.poll(()=>page.evaluate(()=>window.__copiedTournamentUrl)).toBe(origin+"/#tournaments/123");
  await expect(page.locator(".tdx-share-message")).toContainText("kopiert");
});

test("opening from club calendar makes a stable URL and closing removes detail hash",async({page})=>{
  await setup(page);
  await page.goto(origin+"/#tournaments");
  await page.getByRole("button",{name:"Klubbkalender"}).click();
  await expect(page.getByRole("button",{name:/Lagturneringen 2027/})).toBeVisible();
  await page.getByRole("button",{name:/Lagturneringen 2027/}).click();
  await expect(page.locator("dialog.tdx-detail")).toBeVisible();
  await expect(page).toHaveURL(origin+"/#tournaments/123");
  await page.locator(".tdx-page-head .tdx-back").click();
  await expect(page.locator("dialog.tdx-detail")).not.toBeVisible();
  await expect(page).toHaveURL(origin+"/#tournaments");
});

test("shared link preserves the registration target through login",async({page})=>{
  await setup(page);
  await page.goto(origin+"/#tournaments/123");
  await expect(page.locator("dialog.tdx-detail")).toBeVisible();
  await page.getByRole("button",{name:"Logg inn for å melde deg på"}).click();
  await expect(page).toHaveURL(origin+"/#profile");
  expect(await page.evaluate(()=>sessionStorage.getItem("bd:resumeTournament"))).toBe("123");
  await page.evaluate(()=>{
    localStorage.setItem("bd:token","demo-token");
    document.body.dataset.portalActive="profile";
    window.dispatchEvent(new CustomEvent("bd:player-data",{detail:{reason:"user"}}));
  });
  await expect(page).toHaveURL(origin+"/#tournaments/123");
  await expect(page.locator(".tdx-page-title h2")).toHaveText("Lagturneringen 2027");
});

test("app router resolves tournament deep links as the player tournaments route",async({page})=>{
  await setup(page);
  await page.goto(origin+"/");
  await page.addScriptTag({type:"module",url:origin+"/packages/ui-assets/app-core.js"});
  const route=await page.evaluate(()=>window.BlindleiaApp.router.route("#tournaments/123"));
  expect(route).toEqual({surface:"player",view:"tournaments",hash:"#tournaments/123",tournamentId:123});
});


test("canonical root loads the player shell without stripping the tournament ID",async({page})=>{
  await page.route(origin + "/**",async(route)=>{
    const path=new URL(route.request().url()).pathname;
    if(path==="/")return route.fulfill({body:await fs.readFile("index.html","utf8"),contentType:"text/html; charset=utf-8"});
    if(path==="/packages/ui-assets/app-core.js")return route.fulfill({body:await fs.readFile("packages/ui-assets/app-core.js","utf8"),contentType:"text/javascript; charset=utf-8"});
    if(path==="/player/index.html")return route.fulfill({
      body:'<!doctype html><html><head><meta charset="utf-8"></head><body id="playerSurface"><p>Spillerportal</p></body></html>',
      contentType:"text/html; charset=utf-8",
    });
    return route.fulfill({status:404,body:""});
  });
  await page.goto(origin+"/#tournaments/123");
  await expect(page.locator("#playerSurface")).toBeVisible();
  await expect(page).toHaveURL(origin+"/#tournaments/123");
  await expect(page.locator("body")).toHaveAttribute("data-canonical-root","1");
});

test("tournament leader keeps the share button visible after moving the tournament selector",async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  await page.route(origin+"/**",async(route)=>{
    const path=new URL(route.request().url()).pathname;
    if(path==="/")return route.fulfill({
      contentType:"text/html; charset=utf-8",
      body:`<!doctype html><html><head><meta charset="utf-8"></head><body>
      <section id="tournaments" class="tc-leader-v2-active">
      <div class="tc-workspace"><div class="tc-workflow-main">
        <div class="tc-context-card">
          <div class="tc-context-picker-share">
            <label class="tc-tournament-picker"><span>Turnering</span>
              <select id="tcTournament"><option value="123">Lagturneringen 2027</option></select>
            </label>
            <button type="button" id="tcShareTournament" disabled>Kopier lenke</button>
          </div>
        </div>
      </div></div></section>
      <script type="module" src="/admin/tournament-leader-v2.js"></script>
      </body></html>`});
    if(path==="/admin/tournament-leader-v2.js")return route.fulfill({
      body:await fs.readFile("apps/admin/tournament-leader-v2.js","utf8"),contentType:"text/javascript"});
    if(path==="/admin/tournament-leader-v2.css")return route.fulfill({
      body:await fs.readFile("apps/admin/tournament-leader-v2.css","utf8"),contentType:"text/css"});
    return route.fulfill({status:404,body:""});
  });
  await page.goto(origin+"/");
  const picker=page.locator("#tcLeaderV2 #tcTournament");
  const button=page.locator("#tcLeaderV2 #tcShareTournament");
  await expect(picker).toBeVisible();
  await expect(button).toBeVisible();
  await expect(button).toHaveText("Kopier lenke");
  expect(await page.locator("#tcLeaderV2 .tc-leader-picker-slot .tc-context-picker-share").count()).toBe(1);
  for(const width of [390,360]){
    await page.setViewportSize({width,height:800});
    await expect(picker).toBeVisible();
    await expect(button).toBeVisible();
    const box=await button.boundingBox();
    expect(box).not.toBeNull();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x+box.width).toBeLessThanOrEqual(width+1);
  }
});
