import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";

const src=fs.readFileSync("apps/kiosk/app.js","utf8");
const extract=(a,b)=>src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)));

test("stable score rendering does not replace unchanged text",()=>{
 let writes=0;
 const node=()=>({get textContent(){return this.value||""},set textContent(v){this.value=v;writes++},classList:{toggle(){},contains(){return true}}});
 const el=Object.fromEntries(["sumModeButton","dartModeButton","sumMode","dartMode","sumDisplay","sumHint","dart1","dart2","dart3","dartTotal","dartSubmitButton"].map(k=>[k,node()]));
 const state={inputMode:"sum",sumValue:"",darts:[],multiplier:"S"};
 const context=vm.createContext({state,el,document:{body:node(),querySelectorAll:()=>[]},currentRemaining:()=>501,POSSIBLE:new Set([0,6,60]),isCheckoutNumber:()=>false,dartLabel:()=>"—",totalDarts:()=>0});
 vm.runInContext(extract("function renderInput()","function resetInput()"),context);
 context.renderInput();const initial=writes;
 context.renderInput();assert.equal(writes,initial);
 state.sumValue="6";context.renderInput();assert.equal(writes,initial+2);
 assert.equal(el.sumDisplay.textContent,"6");
 assert.equal(el.sumHint.textContent,"Gjenstår 495");
});
test("checkout cancellation settles and selection cannot submit twice",async()=>{
 const listeners=new Map();
 const dialog={open:false,addEventListener:(k,v)=>listeners.set(k,v),removeEventListener:(k,v)=>{if(listeners.get(k)===v)listeners.delete(k)},showModal(){this.open=true},close(){this.open=false}};
 const context=vm.createContext({el:{checkoutDialog:dialog}});
 vm.runInContext(extract("function requestCheckoutDarts()","// Manual scoring"),context);
 const cancelled=context.requestCheckoutDarts();dialog.open=false;listeners.get("close")();
 assert.equal(await cancelled,null);assert.equal(listeners.size,0);
 const selected=context.requestCheckoutDarts();const handler=listeners.get("click");
 handler({target:{closest:()=>({dataset:{dartsUsed:"2"}})}});
 handler({target:{closest:()=>({dataset:{dartsUsed:"3"}})}});
 assert.equal(await selected,2);assert.equal(listeners.size,0);
});
test("checkout cannot be submitted a second time while selection is pending",async()=>{
 const state={sumValue:"40",kioskCode:"board",checkoutSelecting:false};
 let finish,submits=0,dialogs=0;
 const context=vm.createContext({state,isManual:()=>true,visitInputBlocked:()=>state.checkoutSelecting,currentRemaining:()=>40,currentMatch:()=>({id:1,current_leg:{leg_number:1},current_player_id:2}),POSSIBLE:new Set([40]),isCheckoutNumber:()=>true,minimumCheckoutDarts:()=>1,requestCheckoutDarts:()=>{dialogs++;return new Promise(r=>finish=r)},enqueueOptimisticVisit:()=>submits++,showToast:()=>{}});
 vm.runInContext(extract("async function submitSum()","async function submitDarts()"),context);
 const first=context.submitSum();await context.submitSum();
 assert.equal(dialogs,1);finish(1);await first;
 assert.equal(submits,1);assert.equal(state.checkoutSelecting,false);
});
