import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../..");
const origin="http://tournament-links.invalid";
const link=id=>origin+"/?turnering="+id+"#tournaments";
const tournament={id:123,club_id:2,name:"Lagturneringen 2027",start_at:"2027-01-02 14:00:00",status:"draft",registration_state:"open",registrations:[],matches:[]};
const other={...tournament,id:456,club_id:1,name:"Annen turnering",registration_state:"closed"};
const user={id:2,role:"player",username:"test@example.invalid",display_name:"Test",player:{id:12,display_name:"Test"}};
const adminFixture=`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;--line:#dbe3eb;--muted:#526b85;--text:#132f51}</style></head><body><section id="tournaments"><div class="tc-workspace"><div class="tc-workflow-main"><div class="tc-context-card"><label class="tc-tournament-picker"><span>Turnering</span><select id="tcTournament"><option value="123">Lagturneringen</option><option value="456">Annen</option></select></label></div></div></div></section><script type="module" src="/admin/tournament-leader-v2.js"></script></body></html>`;

test.use({serviceWorkers:"block"});
async function setup(page,{missingFromCalendar=false,admin=false,failOnce=false,registered=false,active=false}={}){
  const requests=[];let failed=false;
  await page.addInitScript(({admin,active})=>{
    window.addEventListener("bd:player-section-deferred-ready",event=>{if(event.detail?.target==="tournaments")window.tournamentEnhancementsReady=true;});
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async(value)=>{window.copiedTournamentUrl=value;}}});
    Object.defineProperty(navigator,"share",{configurable:true,value:undefined});
    localStorage.setItem("bd:playerClubId","1");
    if(admin)localStorage.setItem("bd:token","admin-test");
    else if(active)localStorage.setItem("bd:token","player-test");
  },{admin,active});
  await page.route(origin+"/**",async route=>{
    const u=new URL(route.request().url()), p=u.pathname;
    if(p.startsWith("/api/")){
      const method=route.request().method();
      const auth=route.request().headers().authorization;
      requests.push({p,method,auth});
      const ok=data=>route.fulfill({contentType:"application/json",body:JSON.stringify({ok:true,data})});
      if(p==="/api/v1/clubs")return ok({items:[{id:1,name:"Annen klubb"},{id:2,name:"Blindleia"}]});
      if(/\/clubs\/\d+\/(registration-tournaments|tournaments)$/.test(p))return ok({items:missingFromCalendar?[]:[tournament,other]});
      if(p==="/api/v1/auth/login" && method==="POST")return ok({access_token:"player-test",user});
      if(p==="/api/v1/auth/me")return auth?ok({user}):route.fulfill({status:401,body:""});
      if(p==="/api/v1/me/dashboard")return ok({user,dashboard:{stats:{},registrations:registered?[{tournament_id:123,club_id:2,status:active?"checked_in":"registered"}]:[]}});
      if(p==="/api/v1/me/eligibility")return ok({eligibility:{can_register:true}});
      if(p.endsWith("/check-in-status"))return ok({registration_status:"registered",window_state:"closed"});
      if(/^\/api\/v1\/tournaments\/\d+$/.test(p)){
        const id=Number(p.split("/").at(-1));
        if(id===123&&failOnce&&!failed){failed=true;return route.fulfill({status:503,body:""});}
        if(id===123||id===456)return ok({tournament:id===123?(active?{...tournament,name:"Blindleia Dartklubb – Mandagsserien høst 2026",status:"in_progress",registration_state:"closed"}:tournament):other});
        return route.fulfill({status:404,contentType:"application/json",body:JSON.stringify({ok:false,error:{message:"not found"}})});
      }
      if(p.endsWith("/checkin-settings"))return route.fulfill({status:403,body:""});
      return ok({items:[],groups:[],matches:[],boards:[]});
    }
    if(p==="/admin-fixture")return route.fulfill({contentType:"text/html",body:adminFixture});
    const relative=p==="/"?"index.html":/^\/(?:player|admin)\//.test(p)?"apps"+p:p.slice(1);
    const name=path.join(root,relative);
    const body=await fs.readFile(name).catch(()=>null);
    if(!body)return route.fulfill({status:404,body:""});
    const type=p.endsWith(".js")?"text/javascript":p.endsWith(".css")?"text/css":p.endsWith(".svg")?"image/svg+xml":p.endsWith(".png")?"image/png":"text/html";
    return route.fulfill({contentType:type+"; charset=utf-8",body});
  });
  return requests;
}
const detail=page=>page.locator("dialog.tdx-detail");
const title=page=>detail(page).locator(".tdx-page-title h2");
test("actual canonical portal opens the exact shared tournament without a login or calendar membership",async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const requests=await setup(page,{missingFromCalendar:true});
  await page.goto(link(123));
  await expect(title(page)).toHaveText(tournament.name);
  await expect(page.locator("body")).toHaveAttribute("data-canonical-root","1");
  await expect(page.locator("body")).toHaveAttribute("data-portal-active","tournaments");
  await expect(detail(page).getByRole("button",{name:"Logg inn for å melde deg på"})).toBeEnabled();
  await detail(page).getByRole("button",{name:"Del",exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>window.copiedTournamentUrl)).toBe(link(123));
  await page.reload();
  await expect(title(page)).toHaveText(tournament.name);
  expect(requests.filter(r=>r.p.endsWith("/tournaments/123")).every(r=>r.method==="GET"&&!r.auth)).toBe(true);
  await detail(page).locator(".tdx-back").click();
  await expect(detail(page)).not.toBeVisible();
  await expect(page).toHaveURL(origin+"/#tournaments");
});
test("shared tournament header stays compact and readable at mobile and desktop widths",async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await setup(page,{active:true,registered:true});
  await page.goto(link(123));
  await expect(title(page)).toHaveText("Blindleia Dartklubb – Mandagsserien høst 2026");
  await expect(detail(page).getByRole("button",{name:"Grupper",exact:true})).toBeVisible();
  await expect(detail(page).getByRole("button",{name:"Sjekket inn",exact:true})).toBeVisible();
  // The actual canonical portal loads additional tournament CSS asynchronously.
  await expect.poll(()=>page.evaluate(()=>window.tournamentEnhancementsReady)).toBe(true);
  await expect(page.locator('link[href*="tournament-detail-desktop-ux.css"]')).toHaveCount(1);
  for(const width of [320,360,390,430,768,1440]){
    await page.setViewportSize({width,height:844});
    await expect.poll(async()=>detail(page).locator(".tdx-page-head").evaluate(header=>{
      const r=el=>el.getBoundingClientRect();
      const h=r(header),back=r(header.querySelector(".tdx-back")),heading=r(header.querySelector(".tdx-page-title")),name=r(header.querySelector("h2")),date=r(header.querySelector("p")),share=r(header.querySelector("[data-share-tournament]"));
      return {
        compact:h.height>42&&h.height<=125,
        ordered:back.right<=heading.left+1&&heading.right<=share.left+1,
        oneRow:back.top>=h.top&&back.bottom<=h.bottom+1&&share.top>=h.top&&share.bottom<=h.bottom+1,
        controls:back.width>=40&&back.width<=46&&share.width>=48&&share.width<=72&&share.height>=42,
        title:heading.width>=120&&name.height>=16&&name.width>=120,
        date:date.height>=12&&date.height<=28&&date.width>=120,
        inside:h.left>=-1&&h.right<=window.innerWidth+1&&share.right<=h.right+1,
        noOverflow:header.scrollWidth<=header.clientWidth+1
      };
    }),{message:"Header geometry at "+width+"px"}).toEqual({compact:true,ordered:true,oneRow:true,controls:true,title:true,date:true,inside:true,noOverflow:true});
    if(width===390)await page.screenshot({path:test.info().outputPath("tournament-header-iphone.png")});
  }
  await page.setViewportSize({width:390,height:844});
  await detail(page).getByRole("button",{name:"Del",exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>window.copiedTournamentUrl)).toBe(link(123));
  await detail(page).getByRole("button",{name:"Deltakere",exact:true}).click();
  await expect(title(page)).toBeVisible();
  await expect(detail(page).getByRole("button",{name:"Del",exact:true})).toBeVisible();
});
test("previous hash links and links pasted without the fragment normalize to one URL",async({page})=>{
  await setup(page,{missingFromCalendar:true});
  await page.goto(origin+"/#tournaments/123");
  await expect(title(page)).toHaveText(tournament.name);
  await expect(page).toHaveURL(link(123));
  await page.goto(origin+"/?turnering=456");
  await expect(title(page)).toHaveText(other.name);
  await expect(page).toHaveURL(link(456));
  await expect(detail(page).getByRole("button",{name:"Påmelding stengt"})).toBeDisabled();
});
test("opening from the actual club calendar, back and forward maintain the right detail",async({page})=>{
  await setup(page);
  await page.goto(origin+"/#tournaments");
  await page.getByRole("button",{name:"Klubbkalender",exact:true}).click();
  await page.locator('.tdx-row[data-open="123"]').click();
  await expect(title(page)).toHaveText(tournament.name);
  await expect(page).toHaveURL(link(123));
  await page.goBack();
  await expect(detail(page)).not.toBeVisible();
  await page.goForward();
  await expect(title(page)).toHaveText(tournament.name);
});
test("real sign-in after profile reload returns to the original tournament and accounts for existing registration",async({page})=>{
  await setup(page,{missingFromCalendar:true,registered:true});
  await page.goto(link(123));
  await detail(page).getByRole("button",{name:"Logg inn for å melde deg på"}).click();
  await expect(page).toHaveURL(origin+"/?turnering=123#profile");
  await page.reload();
  await page.locator("#loginUsername").fill(user.username);
  await page.locator("#loginPassword").fill("fixture-password");
  await page.locator("#loginForm button[type=submit]").click();
  await expect(page).toHaveURL(link(123));
  await expect(title(page)).toHaveText(tournament.name);
  await expect(detail(page).getByRole("button",{name:"Meld av",exact:true})).toBeVisible();
  await expect(detail(page).getByRole("button",{name:"Meld meg på",exact:true})).toHaveCount(0);
});
test("missing and temporarily unavailable tournaments fail locally, not at app startup",async({page})=>{
  await setup(page,{failOnce:true,missingFromCalendar:true});
  await page.goto(link(123));
  await expect(title(page)).toHaveText("Kunne ikke åpne turneringen");
  await detail(page).getByRole("button",{name:"Prøv igjen"}).click();
  await expect(title(page)).toHaveText(tournament.name);
  await page.goto(link(999));
  await expect(detail(page).getByRole("status")).toContainText("finnes ikke lenger");
  await detail(page).locator(".tdx-back").click();
  await expect(page).toHaveURL(origin+"/#tournaments");
  await expect(page.getByRole("button",{name:"Klubbkalender",exact:true})).toBeVisible();
});
test("leader share is visible on desktop/mobile and always copies the confirmed selection",async({page})=>{
  await setup(page,{admin:true});
  await page.goto(origin+"/admin-fixture");
  const share=page.locator("#tcLeaderShare");
  await expect(page.locator("#tcLeaderV2 #tcTournament")).toBeVisible();
  await expect(share).toBeEnabled();
  for(const width of [1440,390,360]){
    await page.setViewportSize({width,height:900});
    const box=await share.boundingBox();
    expect(box).not.toBeNull();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x+box.width).toBeLessThanOrEqual(width+1);
  }
  await share.click();
  await expect.poll(()=>page.evaluate(()=>window.copiedTournamentUrl)).toBe(link(123));
  // The real admin control emits this context event after fetching the new selection.
  await page.locator("#tcTournament").selectOption("456");
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent("bd:tournament-context",{detail:{id:456,status:"draft"}})));
  await expect(page.locator("#tcLeaderName")).toHaveText(other.name);
  await expect(share).toBeEnabled();
  await share.click();
  await expect.poll(()=>page.evaluate(()=>window.copiedTournamentUrl)).toBe(link(456));
});
