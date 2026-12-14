import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";

for (const [label, standalone, mediaMode, expected] of [
  ["Android PWA", undefined, "standalone", "pwa"],
  ["iOS home screen", true, "browser", "pwa"],
  ["mobile browser", false, "browser", "browser"],
  ["unknown context", undefined, "", "unknown"],
]) {
  test("activity records " + label + " in existing batch", async ({ page }) => {
    await page.setViewportSize({width:390,height:844});
    const events=[];
    await page.addInitScript(({standalone,mediaMode})=>{
      Object.defineProperty(navigator,"standalone",{configurable:true,value:standalone});
      const original=window.matchMedia.bind(window);
      window.matchMedia=(q)=>q.startsWith("(display-mode:")?{matches:q==="(display-mode: "+mediaMode+")"}:original(q);
    },{standalone,mediaMode});
    await page.route("http://activity.invalid/**",async route=>{
      const path=new URL(route.request().url()).pathname;
      if(path==="/player/")return route.fulfill({contentType:"text/html",body:'<!doctype html><title>QA</title><script type="module" src="/packages/ui-assets/activity.js"></script>'});
      if(path==="/packages/ui-assets/activity.js")return route.fulfill({contentType:"text/javascript",body:await fs.readFile("packages/ui-assets/activity.js","utf8")});
      if(path==="/api/v1/activity"){
        events.push(...route.request().postDataJSON().events);
        return route.fulfill({status:201,contentType:"application/json",body:"{}"});
      }
      return route.fulfill({status:200,contentType:"text/javascript",body:""});
    });
    await page.goto("http://activity.invalid/player/");
    await page.waitForFunction(()=>!!window.BlindleiaActivity);
    await page.evaluate(()=>window.BlindleiaActivity.flush());
    expect(events.length).toBeGreaterThan(0);
    expect(events[0].metadata.display_mode).toBe(expected);
    expect(events[0].device_class).toBe("mobile");
  });
}
