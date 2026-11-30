import { expect,test } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../..");
const base="http://127.0.0.1:4197";
const fixture='<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/admin/styles.css"><link rel="stylesheet" href="/admin/member-onboarding-admin.css"><link rel="stylesheet" href="/admin/admin-ux.css"><link rel="stylesheet" href="/packages/ui-assets/blindleia-system.css"><style>body{margin:0}main{margin-left:220px;padding:20px;min-width:0}@media(max-width:760px){main{margin-left:0;padding:12px}}</style></head><body data-bd-surface="admin" data-portal-active="players"><main><section id="players"></section></main><script type="module" src="/admin/member-onboarding-admin.js"></script></body></html>';
const future=new Date(Date.now()+86400000).toISOString(),past=new Date(Date.now()-86400000).toISOString();
const item=(id,name,account)=>({member_id:id,member_name:name,account,membership:{is_active_member:true,paid_current:true,member_number:id}});
const items=[item(1,"A Ingen konto",null),item(2,"B Ikke aktivert",{id:2,status:"unclaimed"}),item(3,"C Utløpt",{id:3,status:"invited",invite_expires_at:past}),item(4,"D Invitert",{id:4,status:"invited",invite_expires_at:future}),item(5,"E Aktiv",{id:5,status:"active",email:"verylongemailaddresswithoutbreaks@example.test",access_level:"player"}),item(6,"F Deaktivert",{id:6,status:"disabled",claimed_at:past,email:"disabled@example.test"})];
for(const width of [360,390,768,1024,1440,1790]){
 test("account statuses and viewport-safe member actions at "+width,async({page})=>{
  const writes=[],errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.setViewportSize({width,height:900});
  await page.addInitScript(()=>{localStorage.setItem("bd:token","qa");localStorage.setItem("bd:selectedClubId","7")});
  await page.route("**/*",async route=>{
   const url=new URL(route.request().url());
   if(url.pathname==="/admin/")return route.fulfill({status:200,contentType:"text/html",body:fixture});
   if(url.pathname.endsWith("/member-onboarding.php")){
    if(route.request().method()!=="GET")writes.push(route.request().method());
    return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({ok:true,data:{items,pending_registrations:[],permissions:{current_user_account_id:99,can_manage_roles:true}}})});
   }
   if(url.pathname.startsWith("/admin/")||url.pathname.startsWith("/packages/")){
    const file=path.join(root,url.pathname.startsWith("/admin/")?"apps":"",url.pathname.slice(1));
    const bytes=await fs.readFile(file).catch(()=>null);
    if(bytes)return route.fulfill({status:200,body:bytes,contentType:url.pathname.endsWith(".css")?"text/css":"text/javascript"});
   }
   return route.fulfill({status:404,body:""});
  });
  await page.goto(base+"/admin/");
  const row=id=>page.locator('tr[data-member-id="'+id+'"]');
  await expect(row(1).locator(".member-account-compact>.badge")).toHaveText("Ikke aktivert");
  await expect(row(2).locator(".member-account-compact>.badge")).toHaveText("Ikke aktivert");
  await expect(row(3).locator(".member-account-compact>.badge")).toHaveText("Ikke aktivert");
  await expect(row(4).locator(".member-account-compact>.badge")).toHaveText("Invitasjon sendt");
  await expect(row(5).locator(".member-account-compact>.badge")).toHaveText("Aktiv konto");
  await expect(row(6).locator(".member-account-compact>.badge")).toHaveText("Deaktivert");
  if(width<=1050)await row(1).locator(".member-person").click();
  await row(1).locator(".member-account-detail summary").click();
  await expect(row(1).locator(".member-account-detail small")).toBeVisible();
  await expect(row(1).locator(".member-account-detail small")).toHaveText("Ingen brukerkonto opprettet.");
  const button=row(1).getByRole("button",{name:"Aktiver medlem"});
  await expect(button).toBeVisible();
  const rect=await button.boundingBox();
  expect(rect.x+rect.width).toBeLessThanOrEqual(width+1);
  expect(rect.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2)).toBeTruthy();
  if(width<=1050)await row(2).locator(".member-person").click();
  await row(2).locator(".member-account-detail summary").click();
  await expect(row(2).locator(".member-account-detail small")).toHaveText("Brukerkonto finnes, men er ikke aktivert.");
  expect(writes).toEqual([]);expect(errors).toEqual([]);
 });
}
