import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source=fs.readFileSync("apps/live/app.js","utf8");
const start=source.indexOf("const CHECKIN_STATUS");
const end=source.indexOf("function markCheckinRefreshProblem()",start);
assert.ok(start>=0&&end>start);
const displaySource=source.slice(start,end);
const escape=value=>String(value).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
function harness({tv=true,width=350,height=140}={}){
  const create=()=>({textContent:"",dataset:{},style:{setProperty(k,v){this[k]=v;},removeProperty(k){delete this[k];}},classList:{toggle(){}},setAttribute(k,v){this[k]=v;}});
  const el=Object.fromEntries(["clubName","tournamentName","tournamentMeta","connectionLabel","checkinLead","checkinCodeCard","checkinCodeLabel","checkinCode","checkinUpdatedAt","checkinWindow","checkinCount","checkinProgressBar","checkinProgressTrack","checkinRosterCount","checkinRosterPage"].map(k=>[k,create()]));
  const rows=[];
  const list={...create(),clientWidth:width,clientHeight:height,rows,writes:0,querySelectorAll(){return rows;}};
  Object.defineProperty(list,"innerHTML",{set(markup){this.writes++;this.markup=markup;rows.splice(0,rows.length,...[...markup.matchAll(/class="checkin-player" data-status="([^"]+)"/g)].map(match=>({hidden:false,status:match[1]})));}});
  el.checkinParticipants=list;
  const state={phase:"checkin"};
  const timers=[];
  const runtime=vm.runInNewContext(displaySource+"\n({renderCheckin,syncCheckinRosterPages,checkinPageInfo,checkinListLayout});",{
    state,el,document:{title:""},Date,Intl,Math,Number,String,esc:escape,
    formatDateTime:()=>"29.12. kl. 18:30",formatTime:()=>"18:30",
    window:{addEventListener(){},setInterval(fn){timers.push(fn);},matchMedia:()=>({matches:tv}),getComputedStyle:()=>({gridAutoRows:"40px",rowGap:"5px",fontSize:"18px"})},
  });
  return {...runtime,state,el,list,timers};
}
const fixture=()=>({active:true,checkin:{tournament_id:"1",tournament_name:"Test",method:"admin_or_code",code:"K2P7",participant_count:8,checked_in_count:2,waitlisted_count:1,
  participants:[...Array.from({length:6},(_,i)=>({status:"registered",display_name:"Ventende "+i})),
    {status:"checked_in",display_name:"Ada & Ben"},{status:"checked_in",display_name:"<Cato>"},{status:"waitlisted",display_name:"Dan"}]}});
test("One alphabetic list renders every name, status and an accurate attendance count",()=>{
  const h=harness();const data=fixture();
  assert.equal(h.renderCheckin(data),true);
  assert.equal(h.list.rows.length,9);
  assert.equal(h.list.rows.filter(r=>r.status==="pending").length,6);
  assert.equal(h.list.rows.filter(r=>r.status==="checked").length,2);
  assert.equal(h.list.rows.filter(r=>r.status==="waitlisted").length,1);
  assert.equal(h.el.checkinCount.textContent,"2 / 8");
  assert.equal(h.el.checkinRosterCount.textContent,"8 påmeldte · 1 på venteliste");
  assert.equal(h.el.checkinProgressTrack["aria-valuenow"],"25");
  assert.match(h.list.markup,/Ada &amp; Ben/);
  assert.match(h.list.markup,/&lt;Cato&gt;/);
  assert.ok(h.list.markup.indexOf("Dan")<h.list.markup.indexOf("Ventende 0"));
  assert.equal(h.el.checkinCode.textContent,"K2P7");
});
test("TV pages automatically and unchanged polling preserves the page",()=>{
  const h=harness();const data=fixture();h.renderCheckin(data);
  assert.equal(h.el.checkinRosterPage.textContent,"Side 1 av 3 · bytter automatisk");
  assert.equal(h.list.rows.filter(row=>!row.hidden).length,3);
  h.state.checkinPageNextAt=0;h.timers[0]();
  assert.equal(h.el.checkinRosterPage.textContent,"Side 2 av 3 · bytter automatisk");
  assert.deepEqual(h.list.rows.map(r=>r.hidden),[true,true,true,false,false,false,true,true,true]);
  const writes=h.list.writes;h.renderCheckin(data);
  assert.equal(h.list.writes,writes);
  assert.equal(h.el.checkinRosterPage.textContent,"Side 2 av 3 · bytter automatisk");
  h.syncCheckinRosterPages(true);
  assert.equal(h.el.checkinRosterPage.textContent,"Side 3 av 3 · bytter automatisk");
});
test("A new check-in changes status beside the same name without adding to total",()=>{
  const h=harness();const data=fixture();h.renderCheckin(data);
  data.checkin.participants[0].status="checked_in";data.checkin.checked_in_count++;
  h.renderCheckin(data);
  assert.equal(h.list.rows.filter(r=>r.status==="checked").length,3);
  assert.equal(h.el.checkinCount.textContent,"3 / 8");
  assert.match(h.list.markup,/data-status="checked" title="Ventende 0"/);
});
test("Mobile shows every player and never exposes an organizer-only code",()=>{
  const h=harness({tv:false});const data=fixture();
  data.checkin.method="admin_only";data.checkin.participants.pop();data.checkin.waitlisted_count=0;
  h.renderCheckin(data);
  assert.equal(h.el.checkinCode.textContent,"Hos turneringsleder");
  assert.equal(h.list.rows.every(row=>!row.hidden),true);
  assert.equal(h.el.checkinRosterPage.textContent,"");
  assert.equal(h.el.checkinRosterCount.textContent,"8 påmeldte");
});
test("Automatic column sizing fills the screen without unnecessary pages",()=>{
  const h=harness();
  assert.equal(h.checkinListLayout(6,1850,800,56,7,420,0).columns,1);
  const medium=h.checkinListLayout(24,1330,540,43,7,330,0);
  assert.equal(medium.total,1);assert.equal(medium.columns,3);
  const large=h.checkinListLayout(41,1850,800,56,7,420,0);
  assert.equal(large.total,1);assert.equal(large.columns,4);
  const overflow=h.checkinListLayout(70,1330,540,43,7,330,0);
  assert.ok(overflow.total>1);assert.ok(overflow.end<70);
  assert.equal(h.checkinPageInfo(4,3,9).page,1);
});
