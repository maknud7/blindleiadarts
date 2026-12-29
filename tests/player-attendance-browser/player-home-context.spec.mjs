import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../..");
const base="http://127.0.0.1:4198";
const html=`<!doctype html><html lang="no"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/player/styles.css"><link rel="stylesheet" href="/player/player-ux.css"></head><body data-portal-active="home"><header id="unifiedPlayerTopbar">Blindleia</header><div class="shell"><header class="portal-header hero">Duplicate title</header><select id="clubSelect"><option value="7">Klubb</option></select><nav class="portal-nav portal-menu"><a href="#home">Hjem</a><a href="#tournaments">Turneringer</a></nav><section data-portal-section="home"><div id="statsGrid">Min sesong</div></section><section><div id="registrationList"></div></section><section><div id="tournamentList"></div></section><section id="summaries"></section></div><script type="module" src="/player/player-ux.js"></script></body></html>`;
const date=(offset)=>new Date(Date.now()+offset*86400000).toISOString();
const next={id:11,club_id:7,name:"VM start",status:"draft",start_at:date(10),registration_state:"not_open"};
const other={id:12,club_id:7,name:"Annen turnering",status:"draft",start_at:date(15),registration_state:"not_open"};
async function boot(page,{tournaments=[next,other],registrations=[],checkin=null,matchCalls=[]}={}){
 const writes=[],errors=[];
 page.on("pageerror",e=>errors.push(e.message));
 await page.addInitScript(({tournaments,registrations,checkin})=>{
  localStorage.setItem("bd:token","qa");localStorage.setItem("bd:playerClubId","7");
  window.BlindleiaPlayerRuntime={ready:Promise.resolve(),snapshot:()=>({selectedClubId:7,me:{player:{id:1}},dashboard:{registrations},tournaments})};
  window.BlindleiaCheckinWindow={getStatus:async()=>checkin,open:async id=>{window.openedCheckin=id;}};
 },{tournaments,registrations,checkin});
 await page.route("**/*",async route=>{
  const u=new URL(route.request().url());
  if(u.pathname==="/player/")return route.fulfill({status:200,contentType:"text/html",body:html});
  if(u.pathname.startsWith("/api/")){
    if(route.request().method()!=="GET")writes.push(route.request().method());
    let data={items:[]};
    if(u.pathname.endsWith("/match-calls"))data={items:matchCalls};
    else if(u.pathname.endsWith("/eligibility"))data={eligibility:{can_register:true}};
    else if(u.pathname.endsWith("/me/dashboard"))data={user:{player:{id:1}},dashboard:{registrations}};
    else if(u.pathname.endsWith("/tournaments")||u.pathname.endsWith("/registration-tournaments"))data={items:tournaments};
    else if(/\/tournaments\/\d+$/.test(u.pathname))data={tournament:{...tournaments.find(t=>t.id===Number(u.pathname.split("/").at(-1))),registrations:[],matches:[]}};
    return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({ok:true,data})});
  }
  if(u.pathname==="/packages/ui-assets/tournament-link-v2.js")return route.fulfill({contentType:"text/javascript",body:await fs.readFile(new URL("../../packages/ui-assets/tournament-link-v2.js",import.meta.url),"utf8")});
    if(u.pathname.startsWith("/player/")){
    const bytes=await fs.readFile(path.join(root,"apps",u.pathname.slice(1))).catch(()=>null);
    if(bytes)return route.fulfill({status:200,body:bytes,contentType:u.pathname.endsWith(".css")?"text/css":"text/javascript"});
  }
  return route.fulfill({status:404,body:""});
 });
 await page.goto(base+"/player/");
 // The contextual card may be intentionally hidden once the calendar has rendered.
 await expect(page.locator("#playerNowCard")).toHaveAttribute("data-situation", /.+/);
 return {writes,errors};
}
for(const width of [360,390,768,1440]){
 test("future Home card has a single contextual action at "+width,async({page})=>{
  await page.setViewportSize({width,height:844});
  const {writes,errors}=await boot(page);
  await expect(page.locator("#playerNowTitle")).toHaveText("Neste turnering");
  await expect(page.locator("#playerNowBody")).toContainText("VM start");
  await expect(page.locator("#playerNowBody")).toContainText("Påmeldingen har ikke åpnet");
  await expect(page.locator("#playerNowBody button")).toHaveCount(1);
  await expect(page.locator("#playerNowBody")).not.toContainText("Mine kamper");
  if(width<=760)await expect(page.locator(".portal-header")).toBeHidden();
  else await expect(page.locator(".portal-header")).toBeVisible();
  // The older contextual card is intentionally hidden for future events.
  // Follow the actual visible Home calendar row instead of its obsolete button.
  const visibleEvent=page.locator('[data-home-list="upcoming"] [data-home-event="11"]');
  await expect(visibleEvent).toBeVisible();
  await expect(visibleEvent).toContainText("VM start");
  await visibleEvent.click();
  await page.addScriptTag({url:base+"/player/tournament-discovery-ux.js",type:"module"});
  await expect(page.locator(".tdx-detail[open] .tdx-page-title h2")).toHaveText("VM start");
  expect(writes).toEqual([]);expect(errors).toEqual([]);
 });
}
for(const [name,checkin,expected] of [["closed",{window_state:"not_open",opens_at:date(9)},"Din neste turnering"],["open",{window_state:"open",method:"code",code_allowed:true},"Din dartkveld"],["admin",{window_state:"open",method:"admin_only"},"Din dartkveld"]]){
 test("registered Home waits for verified check-in: "+name,async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const {writes}=await boot(page,{registrations:[{tournament_id:11,status:"registered"}],checkin});
  await expect(page.locator("#playerNowTitle")).toHaveText(expected);
  if(name==="open"){await page.getByRole("button",{name:"Sjekk inn",exact:true}).click();expect(await page.evaluate(()=>window.openedCheckin)).toBe(11);}
  else await expect(page.locator("#playerNowBody [data-px-checkin]")).toHaveCount(0);
  expect(writes).toEqual([]);
 });
}
test("empty home points to club calendar and never to unrelated statistics",async({page})=>{
 const {writes}=await boot(page,{tournaments:[]});
 await expect(page.locator("#playerNowTitle")).toHaveText("Velkommen");
 await expect(page.locator("#playerNowBody button")).toHaveText("Se turneringskalender");
 expect(writes).toEqual([]);
});

