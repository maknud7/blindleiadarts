import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../..");
const base="http://127.0.0.1:4196";
const html=`<!doctype html><html lang="no"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/admin/styles.css"><link rel="stylesheet" href="/admin/tournament-admin.css"><style>html,body{margin:0;background:#fff;color:#132f51;--text:#132f51;--ink:#132f51;--line:#dbe3eb;--muted:#526b85;--accent:#2f6fed}main{padding:12px;min-width:0}.hidden{display:none!important}</style></head><body data-portal-active="tournaments"><main><select id="clubSelect"><option value="7">Testklubb</option></select><div id="tournaments"></div></main><script type="module" src="/admin/tournament-admin.js"></script><script type="module" src="/admin/tournament-workspace-ux.js"></script><script type="module" src="/admin/tournament-leader-v2.js"></script></body></html>`;
const registrations=[1,2,3,4].map(id=>({player_id:id,display_name:"Spiller "+id,status:"checked_in"}));
const tournaments=[{id:1,name:"Ferdig testturnering",status:"completed",start_at:"2026-11-16 18:30:00",elo_enabled:true},{id:2,name:"Aktiv testturnering",status:"in_progress",start_at:"2026-11-30 18:30:00"},{id:3,name:"Klar testturnering",status:"ready"},{id:4,name:"Planlagt testturnering",status:"draft"}];
async function boot(page){
  const errors=[],writes=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.addInitScript(()=>{localStorage.setItem("bd:token","test-token");localStorage.setItem("bd:selectedClubId","7")});
  await page.route("**/*",async route=>{
    const url=new URL(route.request().url());
    if(url.pathname==="/admin/")return route.fulfill({status:200,contentType:"text/html",body:html});
    if(url.pathname.startsWith("/api/")){
      if(route.request().method()!=="GET")writes.push(route.request().method());
      const match=url.pathname.match(/\/tournaments\/(\d+)(?:\/(.*))?$/);
      const id=Number(match?.[1]),t=tournaments.find(x=>x.id===id),suffix=match?.[2]||"";
      let data={items:[]};
      if(url.pathname.endsWith("/registration-tournaments"))data={items:tournaments};
      else if(t&&!suffix)data={tournament:{...t,registrations}};
      else if(suffix==="groups")data={groups:[{name:"Gruppe A",players:[]}]};
      else if(suffix==="wizard-plan")data={plan:{group_count:1,group_best_of_legs:3,playoff_best_of_legs:3}};
      else if(suffix==="operations/boards")data={boards:[{id:1,selected:true}]};
      else if(suffix==="operations")data={progress:{total:6,completed:id===1?6:2,in_progress:1,assigned:0,pending:3},boards:[{id:1,active_match_id:10}],queue:{items:[]}};
      else if(suffix==="playoffs")data={bracket:id===1?{playoff:{status:"completed",champion_name:"Spiller 1"}}:null};
      else if(suffix==="tables")data={groups:[{name:"Gruppe A",rows:[{position:1,display_name:"Spiller 1",played:3,wins:3,points:6}]}]};
      else if(suffix==="results")data={items:[{id:10,player_a_id:1,player_b_id:2,player_a_name:"Spiller 1",player_b_name:"Spiller 2",player_a_legs:2,player_b_legs:1}]};
      return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({ok:true,data})});
    }
    if(url.pathname==="/packages/ui-assets/tournament-link-v2.js")return route.fulfill({contentType:"text/javascript",body:await fs.readFile(new URL("../../packages/ui-assets/tournament-link-v2.js",import.meta.url),"utf8")});
    if(url.pathname.startsWith("/admin/")){
      const bytes=await fs.readFile(path.join(root,"apps",url.pathname.slice(1))).catch(()=>null);
      if(bytes)return route.fulfill({status:200,body:bytes,contentType:url.pathname.endsWith(".css")?"text/css":"text/javascript"});
    }
    return route.fulfill({status:404,body:""});
  });
  await page.goto(base+"/admin/");
  await expect(page.locator("#tcLeaderName")).toHaveText("Ferdig testturnering");
  await expect(page.locator("#tcHistoryOverview")).toContainText("Spiller 1");
  return {errors,writes};
}
for(const width of [360,390,768,1440]){
  test("completed history and active phase remain distinct at "+width,async({page})=>{
    await page.setViewportSize({width,height:900});
    const {errors,writes}=await boot(page);
    await expect(page.locator("#tcStageAfter")).toBeVisible();
    await expect(page.locator("#tcStageLive")).toBeHidden();
    await expect(page.locator("#tcLeaderSteps")).toBeHidden();
    await page.locator('[data-history-tool="tables"]').click();
    await expect(page.locator("#tcHistoryTables")).toContainText("Spiller 1");
    await expect(page.locator("#tcHistoryTables")).toBeVisible();
    await page.locator('[data-history-tool="matches"]').click();
    await expect(page.locator("#tcHistoryMatches")).toContainText("2 – 1");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2)).toBeTruthy();
    await page.locator("#tcTournament").selectOption("2");
    await expect(page.locator("#tcStageLive")).toBeVisible();
    await expect(page.locator("#tcLiveOverview")).toContainText("2 av 6");
    await expect(page.locator("#tcStageAfter")).toBeHidden();
    await page.locator("#tcTournament").selectOption("3");
    await expect(page.locator("#tcStageFormat")).toBeVisible();
    await page.locator("#tcTournament").selectOption("4");
    await expect(page.locator("#tcStageCheckin")).toBeVisible();
    expect(errors).toEqual([]);expect(writes).toEqual([]);
  });
}

