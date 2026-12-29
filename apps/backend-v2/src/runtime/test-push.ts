import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import type { MySqlSessionProvider } from "../mysql/contracts.js";
import { RuntimeAccessError } from "./config.js";
const require = createRequire(import.meta.url);
type Subscription = {endpoint:string; keys:{p256dh:string;auth:string}};
type Keys = {publicKey:string;privateKey:string};
const push = require("web-push") as {
  generateVAPIDKeys():Keys;
  sendNotification(s:Subscription,payload:string,options:{TTL:number;timeout:number;vapidDetails:Keys & {subject:string}}):Promise<unknown>;
};
const fail=(status:number,code:string,message:string):never=>{throw new RuntimeAccessError(status,code,message);};
export function validateSubscription(input:unknown):Subscription {
  if(!input || typeof input!=="object") return fail(422,"invalid_subscription","Ugyldig push-abonnement.");
  const value=input as Record<string,unknown>;
  const endpoint=typeof value.endpoint==="string"?value.endpoint:"";
  const keys=value.keys as Record<string,unknown>|undefined;
  let u:URL;
  try { u=new URL(endpoint); } catch { return fail(422,"invalid_subscription","Ugyldig push-adresse."); }
  const allowed=u.hostname==="fcm.googleapis.com" || u.hostname==="updates.push.services.mozilla.com" || u.hostname==="web.push.apple.com" || u.hostname.endsWith(".push.apple.com") || u.hostname.endsWith(".notify.windows.com");
  if(!allowed || u.protocol!=="https:" || u.username || u.password || u.port || u.hash || endpoint.length>2048) return fail(422,"invalid_subscription","Push-leverandøren støttes ikke.");
  const p256dh=typeof keys?.p256dh==="string"?keys.p256dh:"";
  const auth=typeof keys?.auth==="string"?keys.auth:"";
  if(!/^[A-Za-z0-9_-]{87}$/.test(p256dh) || !/^[A-Za-z0-9_-]{22}$/.test(auth)) return fail(422,"invalid_subscription","Ugyldig push-nøkkel.");
  return {endpoint,keys:{p256dh,auth}};
}
const hash=(endpoint:string)=>createHash("sha256").update(endpoint).digest("hex");
export async function handleTestPush(sessions:MySqlSessionProvider,user:string,body:Record<string,unknown>,method:string, prefix:string = "bd_test_"):Promise<Record<string,unknown>> {
  if(prefix!=="bd_test_"&&prefix!=="bd_prod_")return fail(403,"invalid_runtime","Ugyldig varslingsmiljø.");
  if(!/^[1-9][0-9]*$/.test(user)) return fail(403,"invalid_user","Ugyldig konto.");
  if(method==="GET") return sessions.withConnection(async db=>{
    const p=(await db.query(`SELECT dues,registration FROM ${prefix}push_preferences WHERE user_account_id=?`,[user]))[0];
    const k=(await db.query(`SELECT public_key FROM ${prefix}push_vapid WHERE id=1`))[0];
    const n=(await db.query(`SELECT COUNT(*) AS n FROM ${prefix}push_subscriptions WHERE user_account_id=?`,[user]))[0];
    const devices=await db.query(`SELECT endpoint_hash,updated_at,subscription_json FROM ${prefix}push_subscriptions WHERE user_account_id=? ORDER BY updated_at DESC,endpoint_hash LIMIT 50`,[user]);
    const registered_devices=devices.map(row=>{
      let provider="Push-enhet";
      try{
        const sub=validateSubscription(typeof row.subscription_json==="string"?JSON.parse(row.subscription_json):row.subscription_json);
        const host=new URL(sub.endpoint).hostname;
        provider=host.endsWith(".push.apple.com")?"Apple":host==="fcm.googleapis.com"?"Google":host==="updates.push.services.mozilla.com"?"Firefox":host.endsWith(".notify.windows.com")?"Windows":"Push-enhet";
      }catch{}
      return {id:String(row.endpoint_hash),provider,updated_at:row.updated_at};
    });
    return {preferences_configured:!!p,dues:Number(p?.dues)===1,registration:Number(p?.registration)===1,public_key:k?.public_key??null,devices:Number(n?.n??0),registered_devices};
  });
  const action=body.action;
  if(action==="preferences"){
    if(typeof body.dues!=="boolean" || typeof body.registration!=="boolean")return fail(422,"invalid_preferences","Velg varseltyper.");
    await sessions.withConnection(db=>db.execute(`INSERT INTO ${prefix}push_preferences (user_account_id,dues,registration) VALUES (?,?,?) ON DUPLICATE KEY UPDATE dues=VALUES(dues),registration=VALUES(registration)`,[user,body.dues?1:0,body.registration?1:0]));
    return {saved:true};
  }
  if(action==="prepare"){
    return sessions.withConnection(async db=>{
      let k=(await db.query(`SELECT public_key FROM ${prefix}push_vapid WHERE id=1`))[0];
      if(!k){const generated=push.generateVAPIDKeys();await db.execute(`INSERT IGNORE INTO ${prefix}push_vapid(id,public_key,private_key) VALUES (1,?,?)`,[generated.publicKey,generated.privateKey]);k=(await db.query(`SELECT public_key FROM ${prefix}push_vapid WHERE id=1`))[0];}
      return {public_key:k?.public_key??null};
    });
  }
  if(action==="subscribe" || action==="unsubscribe"){
    const subscription=validateSubscription(body.subscription);
    const key=hash(subscription.endpoint);
    if(action==="subscribe"){
      await sessions.withConnection(db=>db.execute(`INSERT INTO ${prefix}push_subscriptions(endpoint_hash,user_account_id,subscription_json) VALUES (?,?,?) ON DUPLICATE KEY UPDATE user_account_id=VALUES(user_account_id),subscription_json=VALUES(subscription_json)`,[key,user,JSON.stringify(subscription)]));
      return {subscribed:true};
    }
    if(action==="unsubscribe"){
      await sessions.withConnection(db=>db.execute(`DELETE FROM ${prefix}push_subscriptions WHERE endpoint_hash=? AND user_account_id=?`,[key,user]));
      return {subscribed:false};
    }
  }
  if(action==="send_test" || action==="send_test_registered"){
    const key=action==="send_test"?hash(validateSubscription(body.subscription).endpoint):String(body.device_id??"");
    if(!/^[a-f0-9]{64}$/.test(key))return fail(422,"invalid_device","Velg en registrert enhet.");
    const type=body.type;
    if(type!=="dues" && type!=="registration") return fail(422,"invalid_type","Ugyldig varseltype.");
    const delivery=await sessions.withTransaction(async db=>{
      const sub=(await db.query(`SELECT subscription_json FROM ${prefix}push_subscriptions WHERE endpoint_hash=? AND user_account_id=?`,[key,user]))[0];
      if(!sub)return fail(409,"not_subscribed","Enheten er ikke registrert på kontoen din.");
      const pref=(await db.query(`SELECT dues,registration FROM ${prefix}push_preferences WHERE user_account_id=? FOR UPDATE`,[user]))[0];
      if(Number(pref?.[type])!==1)return fail(409,"preference_disabled","Aktiver denne varseltypen først.");
      const updated=await db.execute(`UPDATE ${prefix}push_preferences SET last_test_at=NOW() WHERE user_account_id=? AND (last_test_at IS NULL OR last_test_at < DATE_SUB(NOW(),INTERVAL 60 SECOND))`,[user]);
      if(updated.affectedRows!==1)return fail(429,"test_push_rate_limit","Vent minst ett minutt mellom testvarsler.");
      const k=(await db.query(`SELECT public_key,private_key FROM ${prefix}push_vapid WHERE id=1`))[0];
      if(!k)return fail(503,"push_key_missing","Push er ikke konfigurert.");
      const raw=typeof sub.subscription_json==="string"?JSON.parse(sub.subscription_json):sub.subscription_json;
      const subscription=validateSubscription(raw);
      const audit=await db.execute(`INSERT INTO ${prefix}push_delivery_log(user_account_id,notification_type,status) VALUES (?,?,'pending')`,[user,type]);
      if(!audit.insertId)throw new Error("Push audit ID missing");
      return {subscription,publicKey:String(k.public_key),privateKey:String(k.private_key),auditId:audit.insertId};
    });
    const finish=async(status:string)=>sessions.withConnection(db=>db.execute(`UPDATE ${prefix}push_delivery_log SET status=?,finished_at=NOW() WHERE id=? AND user_account_id=? AND status='pending'`,[status,delivery.auditId,user]));
    // Network is deliberately outside the DB transaction and scoring paths.
    try{
      await push.sendNotification(delivery.subscription,JSON.stringify({type,demo:true}),{TTL:60,timeout:5000,vapidDetails:{subject:prefix==="bd_test_"?"https://test.blindleiadarts.ingenting.org":"https://blindleiadarts.ingenting.org",publicKey:delivery.publicKey,privateKey:delivery.privateKey}});
    }catch(error){
      const status=Number((error as {statusCode?:number})?.statusCode);
      await finish(Number.isInteger(status)&&status>=400&&status<600?"failed":"unknown");
      if(status===404||status===410){
        await sessions.withConnection(db=>db.execute(`DELETE FROM ${prefix}push_subscriptions WHERE endpoint_hash=? AND user_account_id=?`,[key,user]));
        return fail(409,"subscription_expired","Abonnementet er utløpt. Slå push av og på igjen.");
      }
      return fail(502,"push_delivery_failed","Push-leverandøren godtok ikke testvarselet.");
    }
    await finish("accepted");
    return {accepted:true};
  }
  return fail(422,"invalid_action","Ugyldig handling.");
}

