import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";

const root="https://test.elo-create.invalid";
const ok=(data,status=200)=>({status,contentType:"application/json",body:JSON.stringify({ok:true,data})});

async function wizard(page,{wrongSetting=false}={}){
  const writes=[];
  await page.addInitScript(()=>localStorage.setItem("bd:token","fixture"));
  await page.route(root+"/**",async route=>{
    const p=new URL(route.request().url()).pathname;
    const method=route.request().method();
    if(p==="/admin/") return route.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{--panel:#172435;--panel-2:#172435;--line:#52637a;--accent:#589fff;--muted:#b4c0d0}.button{padding:10px}</style><section id="tournaments"><div class="panel-head"></div></section><select id="clubSelect"><option value="1">Klubb</option></select><select id="tcTournament"><option value="10">Opprettet</option></select><script type="module" src="/admin/tournament-wizard-v2.js"></script>'});
    if(p==="/admin/tournament-wizard-v2.js")return route.fulfill({contentType:"text/javascript",body:await fs.readFile("apps/admin/tournament-wizard-v2.js")});
    if(method!=="GET")writes.push({p,method,body:route.request().postDataJSON()});
    if(p.endsWith("/clubs/1/checkin-settings"))return route.fulfill(ok({settings:{opens_minutes_before_start:60}}));
    if(p.endsWith("/clubs/1/tournaments")&&method==="POST"){
      const enabled=route.request().postDataJSON().elo_enabled;
      return route.fulfill(ok({tournament:{id:10,elo_enabled:wrongSetting?!enabled:enabled}},201));
    }
    return route.fulfill(ok({}));
  });
  await page.goto(root+"/admin/");
  await page.getByRole("button",{name:"+ Ny turnering"}).click();
  await expect(page.getByRole("checkbox",{name:/Teller på ELO/})).toBeChecked();
  await page.locator("#twName").fill("Testturnering");
  return writes;
}

for(const enabled of [true,false]){
  test("creation saves ELO "+(enabled?"on":"off")+" in the initial POST",async({page})=>{
    if(!enabled)await page.setViewportSize({width:390,height:700});
    const writes=await wizard(page);
    if(!enabled)await page.getByRole("checkbox",{name:/Teller på ELO/}).uncheck();
    await page.getByRole("button",{name:"Opprett turnering"}).click();
    await expect(page.locator("#twBackdrop")).toBeHidden();
    expect(writes[0]).toMatchObject({method:"POST",p:"/api/v1/clubs/1/tournaments",body:{name:"Testturnering",elo_enabled:enabled}});
    expect(writes.map(x=>x.p)).toEqual(["/api/v1/clubs/1/tournaments","/api/v1/tournaments/10/registration-settings","/api/v1/tournaments/10/checkin-settings","/api/v1/tournaments/10/wizard-plan"]);
    await page.getByRole("button",{name:"+ Ny turnering"}).click();
    await expect(page.getByRole("checkbox",{name:/Teller på ELO/})).toBeChecked();
  });
}

test("wizard does not silently accept the wrong saved ELO setting",async({page})=>{
  const writes=await wizard(page,{wrongSetting:true});
  await page.getByRole("checkbox",{name:/Teller på ELO/}).uncheck();
  await page.getByRole("button",{name:"Opprett turnering"}).click();
  await expect(page.locator("#twMessage")).toContainText("ELO-innstillingen kunne ikke bekreftes");
  expect(writes).toHaveLength(1);
});
