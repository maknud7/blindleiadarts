import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const WebSocket = require("/tmp/live-ws-probe/node_modules/ws");

const BACKEND_ID = "srv-dahq6o142hec73a1dr10";
const BACKEND_URL = "https://blindleia-backend-v2-readonly.onrender.com";
const PROD_URL = "https://blindleiadarts.ingenting.org";
const PROD_ALIAS = "https://blindleiadart.ingenting.org";
const RELEASE = "96642cbf1d84f60c43c55323f68982f5f23271fc";
const BEFORE = "91dc560d6ff13c04e76bab2813c06dce00bf0c0e";
const RELAY_RELEASE = "2506d442e929d6038e807a539d0d6e7c2477890f";
const RELAY_BRANCH = "render/realtime-prod";
const RELAY_NAME = "blindleia-realtime-prod";
const API = "https://api.render.com/v1";
const token = process.env.RENDER_API_KEY;
assert.ok(token, "Missing deployment credential");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const safeCode = obj => typeof obj?.code === "string" && /^[a-z0-9_:-]{1,80}$/i.test(obj.code) ? obj.code : "";
const render = async (path, method = "GET", body) => {
  const response = await fetch(API + path, {
    method,
    headers: { Authorization: "Bearer " + token, Accept:"application/json", "Content-Type":"application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error("Render " + method + " " + path + ": HTTP " + response.status + " " + safeCode(data));
  return data;
};
const jsonGet = async (url) => {
  const response = await fetch(url, {signal: AbortSignal.timeout(20000), headers: { "Cache-Control":"no-cache" }});
  if (!response.ok) throw new Error("HTTP " + response.status + " from " + url);
  return response.json();
};
const waitDeploy = async (id, deployId, expected) => {
  assert.ok(typeof deployId === "string" && deployId.startsWith("dep-"), "Deployment ID missing");
  let last;
  for (let i = 0; i < 150; i++) {
    const d = await render("/services/" + id + "/deploys/" + deployId);
    if (last !== d.status) { console.log("Deploy",id,deployId,d.status); last = d.status; }
    if (d.status === "live") {
      assert.equal(d.commit?.id, expected, "Unexpected deployed commit");
      return;
    }
    if (/failed|canceled|cancelled|deactivated/i.test(d.status)) throw new Error("Deploy did not become live: " + d.status);
    await sleep(4000);
  }
  throw new Error("Timed out waiting for exact deploy " + deployId);
};
const backend = await render("/services/" + BACKEND_ID);
assert.equal(backend.id, BACKEND_ID);
assert.equal(backend.serviceDetails?.url, BACKEND_URL);
assert.match(backend.repo, /^https:\/\/github\.com\/maknud7\/blindleiadarts(?:\.git)?$/i);
assert.equal(backend.branch, "render/backend-v2-prod-readonly-b6d9862");
assert.ok(backend.ownerId && backend.serviceDetails?.region);
const initial = await jsonGet(BACKEND_URL + "/health");
assert.ok(initial.ok === true && initial.environment === "prod" && initial.mode === "prod-canary" &&
  initial.runtime_prefix === "bd_prod_" && initial.canonical_side_effects_ready === true &&
  initial.max_connections === 1 && [BEFORE, RELEASE].includes(initial.release_sha),
  "Unexpected PROD backend state; refusing production configuration change");
console.log("Existing PROD backend identity and single DB connection budget validated.");

const params = new URLSearchParams({ownerId: backend.ownerId, name:RELAY_NAME, includePreviews:"false", limit:"100"});
const matching = (await render("/services?" + params)).map(x => x.service ?? x).filter(s => s.name === RELAY_NAME);
assert.ok(matching.length <= 1, "Ambiguous PROD relay name");
let relay = matching[0], relaySecret, deployId;
if (!relay) {
  relaySecret = randomBytes(48).toString("base64url");
  const created = await render("/services","POST",{
    type:"web_service",name:RELAY_NAME,ownerId:backend.ownerId,repo:backend.repo,
    branch:RELAY_BRANCH,rootDir:"apps/realtime",autoDeployTrigger:"off",
    ...(backend.environmentId ? { environmentId: backend.environmentId } : {}),
    envVars:[
      {key:"REALTIME_PUBLISH_SECRET",value:relaySecret},
      {key:"REALTIME_ALLOWED_ORIGINS",value:PROD_URL+","+PROD_ALIAS},
      {key:"NODE_VERSION",value:"22"}
    ],
    serviceDetails:{
      runtime:"node",region:backend.serviceDetails.region,plan:"0.5c-512mb",numInstances:1,
      healthCheckPath:"/health",pullRequestPreviewsEnabled:"no",
      envSpecificDetails:{buildCommand:"npm install --omit=dev --no-audit --no-fund",startCommand:"npm start"}
    }
  });
  relay = created.service; deployId = created.deployId;
  console.log("Created one paid PROD relay:",relay?.id,"deploy:",deployId);
} else {
  console.log("Reusing existing approved PROD relay; not creating a second instance:",relay.id);
}
assert.ok(relay?.id?.startsWith("srv-"), "Relay identity missing");
relay = await render("/services/" + relay.id);
assert.equal(relay.ownerId,backend.ownerId);
assert.equal(relay.name,RELAY_NAME);
assert.equal(relay.repo,backend.repo);
assert.equal(relay.branch,RELAY_BRANCH);
assert.equal(relay.rootDir,"apps/realtime");
assert.ok(["0.5c-512mb","starter"].includes(relay.serviceDetails?.plan), "Unexpected paid plan");
assert.equal(relay.serviceDetails?.numInstances,1);
assert.equal(relay.serviceDetails?.region,backend.serviceDetails?.region);
const relayURL = relay.serviceDetails?.url;
assert.match(relayURL,/^https:\/\/[a-z0-9-]+\.onrender\.com$/);
assert.ok(!/test|staging/i.test(new URL(relayURL).hostname));
const wsURL = relayURL.replace(/^https:/,"wss:") + "/ws";
const publishURL = relayURL + "/publish";
if (!relaySecret) {
  const setting = await render("/services/" + relay.id + "/env-vars/REALTIME_PUBLISH_SECRET");
  relaySecret = (setting.envVar ?? setting).value;
}
assert.ok(typeof relaySecret === "string" && relaySecret.length >= 32,"PROD relay key missing");
if (!deployId) {
  const recent = (await render("/services/" + relay.id + "/deploys?limit=20")).map(x => x.deploy ?? x);
  const exact = recent.find(d => d.commit?.id === RELAY_RELEASE && !/failed|canceled|deactivated/i.test(d.status));
  if (exact) deployId = exact.id;
  else {
    const d = await render("/services/" + relay.id + "/deploys","POST",{clearCache:"do_not_clear",commitId:RELAY_RELEASE});
    deployId = d?.id;
  }
}
await waitDeploy(relay.id,deployId,RELAY_RELEASE);
const relayHealth = await jsonGet(relayURL + "/health");
assert.equal(relayHealth.ok,true);
assert.equal(relayHealth.service,"blindleia-darts-realtime");
console.log("PROD_RELAY_LIVE=yes",relay.id,relayURL);

const unauthorized = await fetch(publishURL,{method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({channels:["deployment-probe:" + randomUUID()],payload:{probe:true}}),
  signal:AbortSignal.timeout(15000)});
assert.equal(unauthorized.status,401,"Unauthenticated publish accepted");
await unauthorized.arrayBuffer();

const nonce = randomUUID(), channel = "deployment-probe:" + nonce;
const score = { match_id:"9000000000001",leg_id:"9000000000002",visit_id:"9000000000003",
  previous_visit_id:null,player_a_id:"9000000000004",player_b_id:"9000000000005",remaining_a:441,remaining_b:501,current_player_id:"9000000000005" };
const publishProbe = async origin => {
  await new Promise((resolve,reject) => {
    const socket = new WebSocket(wsURL,{origin});
    let complete=false, subscribed=false, sent=false, sentAt;
    const finish = (error) => {
      if (complete) return;
      complete = true; clearTimeout(timer); socket.close();
      error ? reject(error) : resolve();
    };
    const timer = setTimeout(() => finish(new Error("Timed out in isolated WebSocket publish probe")),30000);
    socket.on("error",() => finish(new Error("WebSocket probe connection failed")));
    socket.on("close",() => {if (!complete) finish(new Error("WebSocket closed before probe completed"));});
    socket.on("message",async raw => {
      try {
        const msg=JSON.parse(raw);
        if(msg.type==="welcome") socket.send(JSON.stringify({type:"subscribe",channels:[channel]}));
        if(msg.type==="subscribed" && msg.channels?.includes(channel)){
          subscribed=true; socket.send(JSON.stringify({type:"ping"}));
        }
        if(msg.type==="pong" && subscribed && !sent){
          sent=true; sentAt=Date.now();
          const r=await fetch(publishURL,{method:"POST",headers:{"content-type":"application/json"},
            body:JSON.stringify({secret:relaySecret,channels:[channel],event:"snapshot",payload:{probe:nonce,score_patch:score}}),
            signal:AbortSignal.timeout(15000)});
          const x=await r.json();
          if(r.status!==202 || x.ok!==true || x.receivers<1) throw new Error("Authenticated isolated publish failed, HTTP " + r.status);
        }
        if(msg.type==="event" && msg.event==="snapshot" && msg.payload?.probe===nonce) {
          assert.deepEqual(msg.payload.score_patch,score);
          console.log("PROD_WS_SUBSCRIBE_PUBLISH=yes",origin,"latency_ms="+(Date.now()-sentAt));
          finish();
        }
      } catch(error) { finish(new Error("Isolated relay probe failed: "+error.message)); }
    });
  });
};
await publishProbe(PROD_URL);
await publishProbe(PROD_ALIAS);

// Only the three realtime keys are touched. No changes to DB, ELO, mode,
// connection limit, other env vars, or the TEST relay.
const v = await jsonGet(BACKEND_URL + "/health");
assert.ok(v.ok && v.environment==="prod" && v.mode==="prod-canary" && [BEFORE,RELEASE].includes(v.release_sha), "Backend changed during relay creation");
for(const [key,value] of [["REALTIME_WEBSOCKET_URL",wsURL],["REALTIME_PUBLISH_URL",publishURL],["REALTIME_PUBLISH_SECRET",relaySecret]]) {
  await render("/services/" + BACKEND_ID + "/env-vars/" + key,"PUT",{value});
}
console.log("Only three PROD realtime variables saved.");
const deployed = await render("/services/" + BACKEND_ID + "/deploys","POST",{clearCache:"do_not_clear",commitId:RELEASE});
await waitDeploy(BACKEND_ID,deployed?.id,RELEASE);
let healthy = false;
for(let i=0;i<60;i++){
  const h=await jsonGet(BACKEND_URL+"/health").catch(()=>null);
  if(h?.ok && h.environment==="prod" && h.mode==="prod-canary" && h.release_sha===RELEASE &&
    h.runtime_prefix==="bd_prod_" && h.writes_armed===true && h.canonical_side_effects_ready===true &&
    h.realtime_publish_enabled===true && h.max_connections===1 && h.connection_mode==="idle-reuse"){
    healthy=true; break;
  }
  await sleep(3000);
}
assert.ok(healthy,"Backend realtime health or canonical DB budget is not ready");
const ready=await jsonGet(BACKEND_URL+"/ready");
assert.ok(ready.ok && ready.environment==="prod" && ready.release_sha===RELEASE && ready.writes_armed===true);
const c=await jsonGet(BACKEND_URL+"/v1/realtime/config");
assert.ok(c.ok && c.enabled && c.transport==="websocket" && c.websocket_url===wsURL);
console.log("PROD_BACKEND_REALTIME_READY=yes",RELEASE,wsURL);
