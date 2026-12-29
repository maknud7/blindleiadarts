import test from "node:test";
import assert from "node:assert/strict";
import {validateSubscription} from "../dist/runtime/test-push.js";
const keys={p256dh:"A".repeat(87),auth:"A".repeat(22)};
test("test push accepts only HTTPS endpoints on known push providers",()=>{
  assert.equal(validateSubscription({endpoint:"https://fcm.googleapis.com/fcm/send/test",keys}).endpoint,"https://fcm.googleapis.com/fcm/send/test");
  for(const endpoint of ["http://fcm.googleapis.com/test","https://localhost/test","https://fcm.googleapis.com.evil.invalid/test","https://user@fcm.googleapis.com/test","https://fcm.googleapis.com:8443/test"]){
    assert.throws(()=>validateSubscription({endpoint,keys}),/Push-leverandøren/);
  }
});
test("test push rejects malformed keys",()=>assert.throws(()=>validateSubscription({endpoint:"https://web.push.apple.com/test",keys:{p256dh:"bad",auth:"bad"}}),/Ugyldig push-nøkkel/));

import {handleTestPush} from "../dist/runtime/test-push.js";
test("remote test cannot select another account's subscription",async()=>{
  const queries=[];
  const db={query:async(sql,params)=>{queries.push({sql,params});return [];},execute:async()=>{throw Error("Unexpected mutation");}};
  const sessions={withTransaction:fn=>fn(db),withConnection:fn=>fn(db)};
  await assert.rejects(handleTestPush(sessions,"42",{action:"send_test_registered",type:"dues",device_id:"a".repeat(64)},"POST"),e=>e.code==="not_subscribed");
  assert.deepEqual(queries[0].params,["a".repeat(64),"42"]);
  assert.match(queries[0].sql,/user_account_id=\?/);
});
test("remote test rejects an invalid device ID before database work",async()=>{
  await assert.rejects(handleTestPush({},"42",{action:"send_test_registered",type:"dues",device_id:"https://example.invalid"},"POST"),e=>e.code==="invalid_device");
});
test("device list exposes only opaque IDs, provider and registration time",async()=>{
  const db={query:async(sql)=>sql.includes("SELECT endpoint_hash")?[{endpoint_hash:"a".repeat(64),updated_at:"2026-12-14 10:00:00",subscription_json:JSON.stringify({endpoint:"https://web.push.apple.com/private",keys})}]:[]};
  const result=await handleTestPush({withConnection:fn=>fn(db)},"42",{},"GET");
  assert.deepEqual(result.registered_devices,[{id:"a".repeat(64),provider:"Apple",updated_at:"2026-12-14 10:00:00"}]);
});


test("PROD opt-in and device list use only PROD, no push is sent by saving preferences",async()=>{
 const calls=[];
 const db={query:async(sql,params)=>{calls.push({sql,params});return[];},execute:async(sql,params)=>{calls.push({sql,params});return{affectedRows:1};}};
 const sessions={withConnection:fn=>fn(db)};
 await handleTestPush(sessions,"42",{action:"preferences",dues:true,registration:false},"POST","bd_prod_");
 await handleTestPush(sessions,"42",{},"GET","bd_prod_");
 assert.ok(calls.every(({sql})=>sql.includes("bd_prod_")&&!sql.includes("bd_test_")));
 assert.deepEqual(calls[0].params,["42",1,0]);
 await assert.rejects(handleTestPush({},"42",{},"GET","bd_other_"),e=>e.code==="invalid_runtime");
});
