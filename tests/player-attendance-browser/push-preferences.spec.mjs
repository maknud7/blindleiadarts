import {test,expect} from "@playwright/test";
import fs from "node:fs/promises";
const base="http://push.invalid";
test("push invitation describes both categories without automatically requesting permission or writing preferences",async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const writes=[];
  await page.addInitScript(()=>{
    localStorage.setItem("bd:token","fixture");
    window.PushManager=window.PushManager||function(){};
    Object.defineProperty(window.Notification,"permission",{configurable:true,value:"default"});
    window.Notification.requestPermission=()=>{window.permissionAsked=true;return Promise.resolve("denied");};
    window.permissionAsked=false;
  });
  await page.route(base+"/**",async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==="/")return route.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><details id="panel"><summary>Varslinger</summary><div id="profilePushSettings"></div></details><script type="module">import {mountPushSettings} from "/push.js";mountPushSettings(document.getElementById("panel"),"qa");</script>'});
    if(path==="/push.js")return route.fulfill({contentType:"text/javascript",body:await fs.readFile("apps/player/push-preferences.js","utf8")});
    if(path==="/api/push-preferences.php"){if(route.request().method()!=="GET")writes.push(route.request().method());return route.fulfill({contentType:"application/json",body:JSON.stringify({ok:true,data:{preferences_configured:false,registered_devices:[]}})});}
    return route.fulfill({status:404,body:""});
  });
  await page.goto(base);
  await page.locator("#panel summary").first().click({trial:true});
  if(!(await page.locator("#panel").evaluate(el=>el.open)))await page.locator("#panel summary").first().click();
  await expect(page.getByText("Få beskjed når det gjelder")).toBeVisible();
  await expect(page.getByText("Kontingent og betaling",{exact:true})).toBeVisible();
  await expect(page.getByText("Turneringspåmelding",{exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"Test kontingentvarsel"})).not.toBeVisible();
  expect(await page.evaluate(()=>window.permissionAsked)).toBe(false);
  expect(writes).toEqual([]);
  await page.getByRole("button",{name:"Ikke nå"}).click();
  await expect(page.locator("#panel")).not.toHaveAttribute("open","");
  expect(await page.evaluate(()=>localStorage.getItem("bd:test:push-intro-dismissed:qa"))).toBe("1");
});
