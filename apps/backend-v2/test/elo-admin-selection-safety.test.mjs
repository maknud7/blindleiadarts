import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source=readFileSync(new URL("../../../apps/admin/tournament-elo-admin.js",import.meta.url),"utf8");
const clubSource=readFileSync(new URL("../../../apps/admin/elo-admin.js",import.meta.url),"utf8");

function fixture(){
  const requests=[];
  const node=()=>({
    value:"",checked:false,disabled:false,hidden:false,indeterminate:false,textContent:"",
    listeners:{},addEventListener(name,fn){this.listeners[name]=fn;},
    setAttribute(){},appendChild(){},before(){},
  });
  const select=node(),input=node(),save=node(),win=node();
  const created=[];
  const doc={
    getElementById(id){return ({tcTournament:select,tcSaveSettings:save,tcEloEnabled:input})[id]||null;},
    createElement(){const n=node();created.push(n);return n;},
  };
  select.value="101";
  const context={document:doc,window:win,localStorage:{getItem:()=>"token"},AbortController,
    setTimeout:()=>1,clearTimeout(){},fetch:(url,options)=>new Promise(resolve=>requests.push({url,options,resolve}))};
  vm.runInNewContext(source,context);
  const status=created[1],retry=created[2];
  const response=(r,value,id)=>r.resolve({ok:true,json:async()=>({ok:true,data:{tournament:{id,elo_enabled:value}}})});
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  return {requests,select,input,win,status,retry,response,flush};
}

test("delayed response for previous tournament cannot enable or overwrite current switch",async()=>{
  const f=fixture();
  f.select.listeners.change();
  f.select.value="102";
  f.select.listeners.change();
  assert.equal(f.requests.length,2);
  assert.equal(f.requests[0].options.signal.aborted,true);
  f.response(f.requests[1],"0","102");
  await f.flush();
  assert.equal(f.input.disabled,false);
  assert.equal(f.input.checked,false);
  f.response(f.requests[0],true,"101");
  await f.flush();
  assert.equal(f.input.checked,false);
  assert.equal(f.status.textContent,"Urangert turnering");
});

test("failed read leaves switch disabled and exposes retry rather than permitting write",async()=>{
  const f=fixture();
  f.select.listeners.change();
  f.requests[0].resolve({ok:false,status:502,json:async()=>({ok:false})});
  await f.flush();
  assert.equal(f.input.disabled,true);
  assert.equal(f.retry.hidden,false);
  assert.equal(f.input.indeterminate,true);
  f.input.listeners.change();
  assert.ok(f.requests.every(r=>r.options.method==="GET"));
});

test("write uses verified selection and does not overwrite next tournament",async()=>{
  const f=fixture();
  f.select.listeners.change();
  f.response(f.requests[0],true,"101");
  await f.flush();
  f.input.checked=false;
  const saving=f.input.listeners.change();
  assert.equal(f.requests[1].options.method,"PUT");
  assert.match(f.requests[1].url,/101\/elo-settings$/);
  f.select.value="102";
  f.select.listeners.change();
  f.response(f.requests[2],true,"102");
  await f.flush();
  assert.equal(f.input.disabled,true);
  f.response(f.requests[1],false,"101");
  await saving;
  assert.equal(f.input.checked,true);
  assert.equal(f.requests[3].options.method,"GET");
  f.response(f.requests[3],true,"102");
  await f.flush();
  assert.equal(f.input.disabled,false);
  assert.equal(f.input.checked,true);
  assert.equal(f.requests.filter(r=>r.options.method==="PUT").length,1);
});

test("club ELO discards old selection, validates club IDs and never retries writes",()=>{
  assert.match(clubSource,/version===revision&&key===contextKey\(\)/);
  assert.match(clubSource,/renderedKey!==key/);
  assert.match(clubSource,/String\(periodData\?\.club_id\)!==id/);
  assert.match(clubSource,/String\(ratingData\?\.club_id\)!==id/);
  assert.match(clubSource,/readController\?\.abort\(\)/);
  assert.match(clubSource,/clearSelection\("Henter ratingperiode/);
  assert.match(clubSource,/const refreshed=await load\(true\)/);
  assert.doesNotMatch(clubSource,/ratingData\.items\.slice\(0,8\)/);
});
