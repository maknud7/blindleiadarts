import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../..");
const base="http://127.0.0.1:4199";
test("cold start displays loading instead of lifetime matches or false check-in state; refresh keeps verified season numbers",async({page})=>{
 const html=await fs.readFile(path.join(root,"apps/player/index.html"),"utf8");
 const fixture=html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"")+
 '<script type="module" src="/player/app.js"></script><script type="module" src="/player/home-dashboard-ux.js"></script><script type="module" src="/player/player-breaks.js"></script>';
 let releaseDashboard,releaseSeason,releaseBreak;
 const dashboardGate=new Promise(r=>releaseDashboard=r),seasonGate=new Promise(r=>releaseSeason=r),breakGate=new Promise(r=>releaseBreak=r);
 let failSeason=false, seasonRequests=0;
 const user={id:5,display_name:"Testspiller",player:{id:1,display_name:"Testspiller"}};
 await page.addInitScript(({user})=>{
   localStorage.setItem("bd:token","qa");localStorage.setItem("bd:playerClubId","7");
   window.BlindleiaApp={session:{snapshot:()=>({resolved:true,token:"qa",user})}};
   window.seenStats=[];window.seenPause=[];
   const watch=()=>{const stats=document.getElementById("statsGrid"),pause=document.getElementById("playerBreakCard");if(!stats||!pause)return;
   const capture=()=>{window.seenStats.push(stats.textContent);window.seenPause.push(pause.textContent);};
   capture();const o=new MutationObserver(capture);o.observe(stats,{childList:true,subtree:true});o.observe(pause,{childList:true,subtree:true});};
   if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",watch,{once:true});else watch();
 },{user});
 await page.route("**/*",async route=>{
   const u=new URL(route.request().url());
   if(u.pathname==="/player/")return route.fulfill({contentType:"text/html",body:fixture});
   if(u.pathname.startsWith("/api/")){
     let data={items:[]};
     if(u.pathname.endsWith("/clubs"))data={items:[{id:7,name:"Blindleia"}]};
     else if(u.pathname.endsWith("/me/dashboard")){await dashboardGate;data={dashboard:{stats:{matches_played:87,matches_won:40},registrations:[]}};}
     else if(u.pathname.endsWith("/me/break-context")){await breakGate;data={context:null};}
     else if(u.pathname.endsWith("/players/1/profile"))data={player:{id:1,display_name:"Testspiller"},stats:{},recent_matches:[]};
     else if(u.pathname.endsWith("/seasons")){data={items:[{id:10,name:"Aktiv sesong",is_active:true}]};}
     else if(u.pathname.endsWith("/standings")){seasonRequests++;await seasonGate;if(failSeason)return route.fulfill({status:503,contentType:"application/json",body:JSON.stringify({ok:false})});data={items:[{id:1,matches_played:23,wins:12,position:2,three_dart_average:48}]};}
     return route.fulfill({contentType:"application/json",body:JSON.stringify({ok:true,data})});
   }
   if(u.pathname.startsWith("/player/")){const bytes=await fs.readFile(path.join(root,"apps",u.pathname.slice(1))).catch(()=>null);if(bytes)return route.fulfill({body:bytes,contentType:u.pathname.endsWith(".css")?"text/css":"text/javascript"});}
   return route.fulfill({status:404,body:""});
 });
 try{
   await page.goto(base+"/player/",{waitUntil:"domcontentloaded"});
   await expect(page.locator("#statsGrid")).toContainText("Henter dine spillerdata");
   await expect(page.locator("#playerBreakSection")).toBeHidden();
   releaseDashboard();
   await expect.poll(()=>seasonRequests).toBeGreaterThan(0);
   await expect(page.locator("#statsGrid")).toContainText("Henter dine spillerdata");
   await expect(page.locator("#statsGrid")).not.toContainText("87");
   releaseSeason();releaseBreak();
   const matches=page.locator("#statsGrid .home-stat-card").filter({hasText:"Kamper"});
   await expect(matches.locator("strong")).toHaveText("23");
   failSeason=true;const before=seasonRequests;
   await page.evaluate(()=>window.BlindleiaPlayerRuntime.refresh());
   await expect.poll(()=>seasonRequests).toBeGreaterThan(before);
   await expect(matches.locator("strong")).toHaveText("23");
   expect(await page.evaluate(()=>window.seenStats.some(s=>s.includes("87")))).toBe(false);
   expect(await page.evaluate(()=>window.seenPause.some(s=>s.includes("Ingen aktiv turnering der du er checket inn")))).toBe(false);
 }finally{releaseDashboard();releaseSeason();releaseBreak();}
});
