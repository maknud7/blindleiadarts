import {test,expect} from "@playwright/test";
import fs from "node:fs/promises";
const ok=data=>({status:200,contentType:"application/json",body:JSON.stringify({ok:true,data})});
async function fixture(page,{origin="https://test.projection.invalid",status="in_progress",state="pending"}={}){
 let currentState=state;const reads=[];
 await page.addInitScript(({status})=>{
   localStorage.setItem("bd:token","admin-fixture");
   window.__bdTournamentContext={id:42,status,view:status==="in_progress"?"live":"after"};
   window.setTournament=(id,status)=>{document.getElementById("tcTournament").value=String(id);window.__bdTournamentContext={id,status,view:"after"};window.dispatchEvent(new CustomEvent("bd:tournament-context",{detail:window.__bdTournamentContext}));};
 },{status});
 await page.route(origin+"/**",async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==="/admin/")return route.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body data-portal-active="tournaments"><section id="tournaments"><div class="tc-context-card"><select id="tcTournament"><option value="42">Test A</option><option value="43">Test B</option></select></div></section><script type="module" src="/admin/tournament-projection-status.js"></script></body>'});
   if(path==="/admin/tournament-projection-status.js")return route.fulfill({contentType:"text/javascript",body:await fs.readFile("apps/admin/tournament-projection-status.js")});
   const id=/\/tournaments\/(\d+)\/projection-status$/.exec(path)?.[1];
   if(id){reads.push(id);return route.fulfill(ok({projection:{tournament_id:id,state:currentState,elo_enabled:id==="42",worker_ready:true,completed_at:"2026-12-29T09:00:00Z"}}));}
   return route.fulfill({status:404,body:"Not found"});
 });
 await page.goto(origin+"/admin/#tournament-admin");
 return {reads,setState:state=>{currentState=state;}};
}
test("after completion the indicator polls through waiting, calculating, retry and committed completion",async({page})=>{
 await page.clock.install();
 await page.setViewportSize({width:390,height:720});
 const f=await fixture(page);
 await expect(page.locator("#tcProjectionBadge")).toHaveText("Avventer avslutning");
 await page.clock.runFor(30000);
 expect(f.reads).toEqual([]);
 await page.evaluate(()=>window.setTournament(42,"completed"));
 await expect(page.locator("#tcProjectionBadge")).toHaveText("Avventer");
 f.setState("running");
 await page.clock.runFor(21000);
 await expect(page.locator("#tcProjectionBadge")).toHaveText("Beregner");
 f.setState("retrying");
 await page.clock.runFor(16000);
 await expect(page.locator("#tcProjectionBadge")).toHaveText("Prøver igjen");
 f.setState("completed");
 await page.clock.runFor(31000);
 await expect(page.locator("#tcProjectionBadge")).toHaveText("Ferdig");
 await expect(page.locator("#tcProjectionDetail")).toContainText("10:00:00");
 const count=f.reads.length;await page.clock.runFor(60000);expect(f.reads.length).toBe(count);
});
test("missing history is not complete and selecting a different tournament resets the status",async({page})=>{
 const f=await fixture(page,{status:"completed",state:"not_scheduled"});
 await expect(page.locator("#tcProjectionBadge")).toHaveText("Ingen jobb registrert");
 f.setState("completed");
 await page.evaluate(()=>window.setTournament(43,"completed"));
 await expect(page.locator("#tcProjectionBadge")).toHaveText("Ferdig");
 await expect(page.locator("#tcProjectionDetail")).toContainText("ELO er slått av");
 expect(f.reads).toEqual(["42","43"]);
 await page.evaluate(()=>{document.body.dataset.portalActive="players";window.dispatchEvent(new CustomEvent("bd:portal-view"));});
 await expect(page.locator("#tcProjectionStatus")).toBeHidden();
});
test("status hidden on unknown hosts with no network calls",async({page})=>{
 const f=await fixture(page,{origin:"https://prod.projection.invalid",status:"completed"});
 await expect(page.locator("#tcProjectionStatus")).toHaveCount(0);
 expect(f.reads).toEqual([]);
});
test("canonical portal and direct admin use the same new loader and preserve ELO and GPS versions",async()=>{
 const root=await fs.readFile("index.html","utf8");
 const admin=await fs.readFile("apps/admin/index.html","utf8");
 const loader=await fs.readFile("apps/admin/tournament-loader.js","utf8");
 for(const asset of [root,admin])expect(asset).toContain("tournament-loader.js?v=20261229-full-runtime-01");
 expect(loader).toContain("20261229-create-elo-01");
 expect(loader).toContain("20261229-full-runtime-01");
 expect(loader).toContain("20261229-full-runtime-01");
});


test("canonical production shows status without crossing environment boundaries",async({page})=>{
 const f=await fixture(page,{origin:"https://blindleiadarts.ingenting.org",status:"completed",state:"completed"});
 await expect(page.locator("#tcProjectionBadge")).toHaveText("Ferdig");
 expect(f.reads).toEqual(["42"]);
});
