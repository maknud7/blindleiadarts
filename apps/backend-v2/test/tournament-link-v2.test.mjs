import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validTournamentId, linkedTournamentId, tournamentUrl } from "../../../packages/ui-assets/tournament-link-v2.js";

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../../..");
const read=(file)=>fs.readFileSync(path.join(root,file),"utf8");
test("stable URL contains only the tournament identity and existing route; TEST stays on TEST",()=>{
  assert.equal(tournamentUrl(123,"https://darts.example"),"https://darts.example/?turnering=123#tournaments");
  assert.equal(tournamentUrl("123","https://test.darts.example/?token=private"),"https://test.darts.example/?turnering=123#tournaments");
  assert.equal(linkedTournamentId(new URL(tournamentUrl(123,"https://test.darts.example"))),"123");
  for(const id of ["0","-1","1e2","01","1/2","9007199254740992","abc","",null])
    assert.equal(validTournamentId(id),"");
  assert.equal(linkedTournamentId(new URL("https://darts.example/?turnering=123&turnering=456#tournaments")),"");
  assert.throws(()=>tournamentUrl("invalid","https://darts.example"));
});

function workerHarness({reject=false,networkResult=new Response("fresh",{headers:{"content-type":"text/html"}})}={}) {
  const code=read("apps/api/pwa-service-worker.php").split("echo <<<JS\n")[1].split("\nJS;")[0]
      .replace("{\$envJson}",'"test"').replace("{\$cacheJson}",'"blindleia-pwa-test-fresh-v2"').replace("{\$shellJson}","[]");
  const handlers={}, stored=[], matched=[], fetchCalls=[];
  const caches={
    async open(name){assert.equal(name,"blindleia-pwa-test-fresh-v2");return {
      async match(key){matched.push(typeof key==="string"?key:key.url);return new Response("exact-release-offline");},
      async put(key,response){stored.push([typeof key==="string"?key:key.url,await response.text()]);}
    };},
    async match(){throw new Error("Must not search other release caches");}
  };
  vm.runInNewContext(code,{
    self:{location:{origin:"https://test.darts.example"},addEventListener:(name,handler)=>handlers[name]=handler},
    caches, URL, Response, Request, fetch:async(req,opts)=>{fetchCalls.push(opts);if(reject)throw new Error("offline");return networkResult.clone();}
  });
  async function request(pathname,{mode="cors",destination="script",headers={}}={}){
    const event={request:{url:"https://test.darts.example"+pathname,method:"GET",mode,destination,headers:new Headers(headers)},waitUntil(p){this.work.push(p);},work:[],respondWith(p){this.response=p;}};
    handlers.fetch(event);
    const text=event.response ? await (await event.response).text() : null;
    await Promise.all(event.work);
    return text;
  }
  return {request,stored,matched,fetchCalls};
}
test("root worker ignores a stale script online, bypasses HTTP cache, and stores only fresh response",async()=>{
  const w=workerHarness();
  assert.equal(await w.request("/player/player-section-loader.js?v=new"),"fresh");
  assert.equal(w.matched.length,0);
  assert.equal(w.fetchCalls[0].cache,"no-store");
  assert.equal(w.stored.length,1);
});
test("root worker uses exact release cache offline and never caches authenticated API",async()=>{
  const w=workerHarness({reject:true});
  assert.equal(await w.request("/player/player-section-loader.js?v=new"),"exact-release-offline");
  assert.deepEqual(w.matched,["https://test.darts.example/player/player-section-loader.js?v=new"]);
  await assert.rejects(()=>w.request("/api/v1/me/dashboard"));
  assert.equal(w.stored.length,0);
});
test("root offline shell cannot be contaminated by kiosk/live/admin navigations",async()=>{
  const w=workerHarness();
  for (const route of ["/kiosk/","/live/","/admin/","/player/"])assert.equal(await w.request(route,{mode:"navigate",destination:"document"}),null);
  assert.equal(w.stored.length,0);
  assert.equal(await w.request("/?turnering=123",{mode:"navigate",destination:"document"}),"fresh");
  assert.deepEqual(w.stored,[["/index.html","fresh"]]);
});
test("worker does not hide a failed online release by serving a stale module",async()=>{
  const w=workerHarness({networkResult:new Response("missing",{status:404})});
  assert.equal(await w.request("/player/not-found.js"),"missing");
  assert.equal(w.stored.length,0);assert.equal(w.matched.length,0);
});
test("public tournament detail queries registration state without selecting contact data",()=>{
  const node=read("apps/backend-v2/src/mysql/tournament-catalog-read-repository.ts");
  const registration=node.split("private async listRegistrationsWith")[1].split("private async listMatchesWith")[0];
  assert.doesNotMatch(registration,/contact_email|contact_phone|member_profiles/);
  assert.match(node,/END AS registration_state/);
  const php=read("apps/api/src/Application.php");
  assert.match(php,/unset\(\$registration\['contact_email'\], \$registration\['contact_phone'\]\)/);
  assert.match(read("apps/api/src/BackendV2TournamentProxyApplication.php"),/unset\(\$registration\['contact_email'\], \$registration\['contact_phone'\]\)/);
  assert.match(read("apps/api/src/Repository/TournamentRepository.php"),/END AS registration_state/);
});
