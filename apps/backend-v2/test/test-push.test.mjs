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
