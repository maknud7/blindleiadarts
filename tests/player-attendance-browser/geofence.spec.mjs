import {test,expect} from "@playwright/test";
import fs from "node:fs/promises";
const root="https://test.geofence.invalid";
const ok=data=>({status:200,contentType:"application/json",body:JSON.stringify({ok:true,data})});
async function player(page,{origin=root,allow=true,method="code",deny=false,outside=false}={}){
 let checked=false;const requests=[];
 await page.addInitScript(({deny})=>{
   localStorage.setItem("bd:token","fixture");
   window.gpsCalls=0;
   Object.defineProperty(navigator,"geolocation",{configurable:true,value:{getCurrentPosition:(success,error)=>{window.gpsCalls++;if(deny)error({code:1});else success({coords:{latitude:58,longitude:8,accuracy:10}});}}});
   window.BlindleiaPlayerRuntime={refresh:async()=>{}};
 },{deny});
 await page.route(origin+"/**",async route=>{
   const p=new URL(route.request().url()).pathname,m=route.request().method();
   if(p==="/player/")return route.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body data-portal-active="tournaments"><div id="statusArea"></div><div id="registrationList"><button data-checkin="20">Sjekk inn</button></div><script type="module" src="/player/checkin-runtime.js"></script></body>'});
   if(p==="/player/checkin-runtime.js")return route.fulfill({contentType:"text/javascript",body:await fs.readFile("apps/player/checkin-runtime.js")});
   requests.push({p,m,body:route.request().postDataJSON()});
   if(p.endsWith("check-in-status"))return route.fulfill(ok({registration_status:checked?"checked_in":"registered",window_state:"open",method,code_allowed:method!=="admin_only"}));
   if(p.endsWith("/geofence"))return route.fulfill(ok({enabled:allow,address:"Teststed"}));
   if(p.endsWith("/geofence/check-in")&&outside)return route.fulfill({status:409,contentType:"application/json",body:JSON.stringify({ok:false,error:{message:"Posisjonen er utenfor sonen."}})});
   if(p.endsWith("/check-in")){checked=true;return route.fulfill(ok({registration:{status:"checked_in"}}));}
   return route.fulfill(ok({}));
 });
 await page.goto(origin+"/player/");
 await page.waitForFunction(()=>!!window.BlindleiaCheckinWindow);
 await page.locator("[data-checkin]").click();
 return requests;
}
test("GPS check-in is voluntary; successful check-in uses only the chosen tournament endpoint",async({page})=>{
 const requests=await player(page);
 await expect(page.locator("#ciGeoSubmit")).toBeVisible();
 expect(await page.evaluate(()=>window.gpsCalls)).toBe(0);
 await page.locator("#ciGeoSubmit").click();
 await expect(page.locator("#checkinCodeDialog")).not.toBeVisible();
 await expect(page.locator("#statusArea")).toContainText("sjekket inn");
 const post=requests.filter(x=>x.m==="POST");
 expect(post).toEqual([{p:"/api/v1/tournaments/20/geofence/check-in",m:"POST",body:{location:{latitude:58,longitude:8,accuracy:10}}}]);
});
for(const scenario of [{deny:true},{outside:true}]){
 test("GPS failure leaves code fallback available: "+JSON.stringify(scenario),async({page})=>{
  const requests=await player(page,scenario);
  await expect(page.locator("#ciGeoSubmit")).toBeVisible();
  await page.locator("#ciGeoSubmit").click();
  await expect(page.locator("#ciMessage")).not.toBeEmpty();
  await expect(page.locator("#ciSubmit")).toBeEnabled();
  await page.locator("#ciCode").fill("ABC");
  await page.locator("#ciSubmit").click();
  await expect(page.locator("#checkinCodeDialog")).not.toBeVisible();
  expect(requests.some(x=>x.p.endsWith("/20/check-in")&&x.body?.code==="ABC")).toBe(true);
  if(scenario.deny)expect(requests.some(x=>x.p.endsWith("/geofence/check-in"))).toBe(false);
 });
}
test("GPS is hidden outside TEST and while disabled",async({page})=>{
 let requests=await player(page,{origin:"https://prod.geofence.invalid"});
 await expect(page.locator("#checkinCodeDialog")).toBeVisible();
 await expect(page.locator("#ciGeoPanel")).toBeHidden();
 expect(requests.some(x=>x.p.endsWith("/geofence"))).toBe(false);
 await page.unrouteAll({behavior:"wait"});
 requests=await player(page,{allow:false});
 await expect.poll(()=>requests.some(x=>x.p.endsWith("/geofence"))).toBe(true);
 await expect(page.locator("#ciGeoPanel")).toBeHidden();
});
test("Admin selects a venue, calibrates only after permission, and creates temporary venues without moving kiosks",async({page})=>{
 let settings={available:true,enabled:false,configured:true,venue_id:"1",venues:[{id:"1",name:"Klubblokaler",address:"Teststed",configured:1,radius_meters:100}],equipment:[{name:"Skive 1",home_venue:"Klubblokaler",selected:1}]};
 const writes=[];
 await page.addInitScript(()=>{localStorage.setItem("bd:token","fixture");window.gpsCalls=0;Object.defineProperty(navigator,"geolocation",{configurable:true,value:{getCurrentPosition:success=>{window.gpsCalls++;success({coords:{latitude:58,longitude:8,accuracy:10}});}}});});
 await page.route(root+"/**",async route=>{
  const p=new URL(route.request().url()).pathname;
  if(p==="/admin/")return route.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><section id="tournaments"><select id="tcTournament"><option value="20">Turnering</option></select><div id="tcCheckinSettingsHost"></div><div id="tcMessage"></div></section><script type="module" src="/admin/tournament-checkin-admin.js"></script>'});
  if(p==="/admin/tournament-checkin-admin.js")return route.fulfill({contentType:"text/javascript",body:await fs.readFile("apps/admin/tournament-checkin-admin.js")});
  if(p.endsWith("/checkin-settings"))return route.fulfill(ok({settings:{effective_method:"code",checkin_code:"ABC"}}));
  if(p.endsWith("/geofence/settings")){
    if(route.request().method()==="PUT"){
      const b=route.request().postDataJSON();writes.push(b);
      if(b.new_venue){settings={...settings,venue_id:"2",configured:false,enabled:false,venues:[...settings.venues,{id:"2",...b.new_venue,configured:0,radius_meters:100}]};}
      else settings={...settings,enabled:b.enabled,configured:true,venues:settings.venues.map(v=>v.id===b.venue_id?{...v,radius_meters:b.radius_meters}:v)};
    }
    return route.fulfill(ok({settings}));
  }
  return route.fulfill(ok({}));
 });
 await page.goto(root+"/admin/");
 await page.locator("#tcCheckinSettings > summary").click();
 await page.locator("#tcGeoSettings > summary").click();
 await expect(page.locator("#tcVenue option")).toHaveCount(2);
 expect(await page.evaluate(()=>window.gpsCalls)).toBe(0);
 await page.locator("#tcGeoEnabled").check();
 await page.locator("#tcGeoRadius").fill("75");
 page.once("dialog",d=>d.accept());
 await page.locator("#tcGeoCapture").click();
 await expect.poll(()=>writes.length).toBe(1);
 expect(writes[0]).toEqual({enabled:true,venue_id:"1",radius_meters:75,venue_position:{latitude:58,longitude:8,accuracy:10},confirm_at_venue:true});
 await expect(page.locator("#tcGeoSave")).toBeEnabled();
 await page.locator("#tcVenue").selectOption("new");
 await page.locator("#tcVenueName").fill("Sommerturnering");
 await page.locator("#tcVenueAddress").fill("Testadresse");
 await page.locator("#tcGeoSave").click();
 await expect.poll(()=>writes.length).toBe(2);
 expect(writes[1]).toEqual({enabled:false,new_venue:{name:"Sommerturnering",address:"Testadresse",kind:"temporary"}});
 await expect(page.locator("#tcVenue")).toHaveValue("2");
 await expect(page.locator("#tcVenueEquipment")).toContainText("Skive 1");
});
