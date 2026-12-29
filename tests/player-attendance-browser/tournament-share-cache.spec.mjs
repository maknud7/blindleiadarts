import {test, expect} from "@playwright/test";
import {createServer} from "node:http";
import fs from "node:fs/promises";
const cacheName="blindleia-pwa-test-browser-v2";
const workerSource=(await fs.readFile(new URL("../../apps/api/pwa-service-worker.php",import.meta.url),"utf8"))
  .split("echo <<<JS\n")[1].split("\nJS;")[0]
  .replace("{\$envJson}",'"test"').replace("{\$cacheJson}",JSON.stringify(cacheName)).replace("{\$shellJson}","[]");
let server, origin, scriptReads=0;
test.use({serviceWorkers:"allow"});
test.beforeAll(async()=>{
  server=createServer((req,res)=>{
    const p=new URL(req.url,"http://localhost").pathname;
    if(p==="/api/pwa-service-worker.php"){
      res.writeHead(200,{"Content-Type":"application/javascript","Service-Worker-Allowed":"/","Cache-Control":"no-cache"});
      return res.end(workerSource);
    }
    if(p==="/player/regression.js"){
      scriptReads++;
      res.writeHead(200,{"Content-Type":"text/javascript","Cache-Control":"public,max-age=86400"});
      return res.end('export const value="fresh module";');
    }
    if(p==="/player/missing.js"){
      res.writeHead(404,{"Content-Type":"text/javascript"});
      return res.end("missing module");
    }
    res.writeHead(200,{"Content-Type":"text/html","Cache-Control":"public,max-age=86400"});
    res.end(`<!doctype html><html><body><h1>${p==="/kiosk/"?"Kiosk":"Portal"}</h1></body></html>`);
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  origin="http://127.0.0.1:"+server.address().port;
});
test.afterAll(async()=>{if(server)await new Promise(resolve=>server.close(resolve));});
test("installed root worker refreshes mixed-version modules, migrates old cache and cannot overwrite the shell with kiosk HTML",async({page,context})=>{
  await page.goto(origin);
  await page.evaluate(async name=>{
    const previous=await caches.open("blindleia-pwa-test-old");
    await previous.put("/index.html",new Response("OLD shell"));
    const current=await caches.open(name);
    await current.put("/player/regression.js",new Response('export const value="STALE module";',{headers:{"Content-Type":"text/javascript"}}));
    await current.put("/player/missing.js",new Response('export const value="STALE missing module";',{headers:{"Content-Type":"text/javascript"}}));
    await navigator.serviceWorker.register("/api/pwa-service-worker.php",{scope:"/",updateViaCache:"none"});
    await navigator.serviceWorker.ready;
  },cacheName);
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  await expect.poll(()=>page.evaluate(()=>caches.keys())).not.toContain("blindleia-pwa-test-old");
  await page.goto(origin+"/?turnering=123#tournaments");
  await expect(page.getByRole("heading",{name:"Portal"})).toBeVisible();
  expect(await page.evaluate(async()=> (await import("/player/regression.js")).value)).toBe("fresh module");
  expect(scriptReads).toBeGreaterThan(0);
  expect(await page.evaluate(async()=>{try{await import("/player/missing.js");return false;}catch{return true;}})).toBe(true);
  await page.goto(origin+"/kiosk/");
  await expect(page.getByRole("heading",{name:"Kiosk"})).toBeVisible();
  expect(await page.evaluate(async name=>(await (await (await caches.open(name)).match("/index.html")).text()),cacheName)).toContain("Portal");
  await context.setOffline(true);
  await page.goto(origin+"/?turnering=123#tournaments");
  await expect(page.getByRole("heading",{name:"Portal"})).toBeVisible();
  await context.setOffline(false);
});
