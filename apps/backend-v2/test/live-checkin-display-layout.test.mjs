import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source=fs.readFileSync("apps/live/app.js","utf8");
const start=source.indexOf("const CHECKIN_GROUPS");
const end=source.indexOf("function markCheckinRefreshProblem()",start);
assert.ok(start>=0&&end>start);
const displaySource=source.slice(start,end);
const escape=value=>String(value).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
function harness({tv=true}={}){
  const create=()=>({textContent:"",dataset:{},style:{},classList:{toggle(){}},setAttribute(k,v){this[k]=v;}});
  const groups=["pending","checked","waitlisted"].map(key=>{
    const rows=[],count=create(),label=create();
    const list={...create(),clientHeight:140,rows,writes:0,querySelectorAll(){return rows;}};
    Object.defineProperty(list,"innerHTML",{set(markup){this.writes++;this.markup=markup;rows.splice(0,rows.length,...[...markup.matchAll(/class="checkin-player"/g)].map(()=>({hidden:false})));}});
    return {key,hidden:false,dataset:{checkinGroup:key},list,count,label,
      querySelector(selector){return {"[data-checkin-list]":list,"[data-checkin-group-count]":count,"[data-checkin-page]":label}[selector];}};
  });
  const el=Object.fromEntries(["clubName","tournamentName","tournamentMeta","connectionLabel","checkinLead","checkinCodeCard","checkinCodeLabel","checkinCode","checkinUpdatedAt","checkinWindow","checkinCount","checkinProgressBar","checkinProgressTrack","checkinRosterCount"].map(k=>[k,create()]));
  el.checkinParticipants={querySelector:selector=>groups.find(g=>selector.includes('"'+g.key+'"')),querySelectorAll:()=>groups};
  const state={phase:"checkin"};
  const timers=[];
  const runtime=vm.runInNewContext(displaySource+"\n({renderCheckin,syncCheckinRosterPages,checkinPageInfo});",{
    state,el,document:{title:""},Date,Intl,Math,Number,String,esc:escape,
    formatDateTime:()=>"29.12. kl. 18:30",formatTime:()=>"18:30",
    window:{addEventListener(){},setInterval(fn){timers.push(fn);},matchMedia:()=>({matches:tv}),getComputedStyle:()=>({gridAutoRows:"40px",rowGap:"5px"})},
  });
  return {...runtime,state,el,groups,timers};
}
const fixture=()=>({active:true,checkin:{tournament_id:"1",tournament_name:"Test",method:"admin_or_code",code:"K2P7",participant_count:8,checked_in_count:2,
  participants:[...Array.from({length:6},(_,i)=>({status:"registered",display_name:"Ventende "+i})),
    {status:"checked_in",display_name:"Ada & Ben"},{status:"checked_in",display_name:"<Cato>"},{status:"waitlisted",display_name:"Dan"}]}});
test("Check-in renders distinct status groups, escaped names and an accurate progress count",()=>{
  const h=harness();const data=fixture();
  assert.equal(h.renderCheckin(data),true);
  assert.deepEqual(h.groups.map(g=>g.count.textContent),["6","2","1"]);
  assert.equal(h.el.checkinCount.textContent,"2 / 8");
  assert.equal(h.el.checkinRosterCount.textContent,"8 påmeldte");
  assert.equal(h.el.checkinProgressTrack["aria-valuenow"],"25");
  assert.match(h.groups[1].list.markup,/Ada &amp; Ben/);
  assert.match(h.groups[1].list.markup,/&lt;Cato&gt;/);
  assert.equal(h.el.checkinCode.textContent,"K2P7");
});
test("TV pages automatically, leaves room for all rows, and unchanged polling preserves current page",()=>{
  const h=harness();const data=fixture();h.renderCheckin(data);
  const pending=h.groups[0];
  assert.equal(pending.label.textContent,"Side 1 av 2 · bytter automatisk");
  assert.equal(pending.list.rows.filter(row=>!row.hidden).length,3);
  h.state.checkinPageNextAt=0;h.timers[0]();
  assert.equal(pending.label.textContent,"Side 2 av 2 · bytter automatisk");
  assert.deepEqual(pending.list.rows.map(r=>r.hidden),[true,true,true,false,false,false]);
  const writes=pending.list.writes;h.renderCheckin(data);
  assert.equal(pending.list.writes,writes);
  assert.equal(pending.label.textContent,"Side 2 av 2 · bytter automatisk");
  h.syncCheckinRosterPages(true);
  assert.equal(pending.label.textContent,"Side 1 av 2 · bytter automatisk");
});
test("A newly checked-in player moves to the correct group without adding to the tournament total",()=>{
  const h=harness();const data=fixture();h.renderCheckin(data);
  data.checkin.participants[0].status="checked_in";data.checkin.checked_in_count++;
  h.renderCheckin(data);
  assert.deepEqual(h.groups.map(g=>g.count.textContent),["5","3","1"]);
  assert.equal(h.el.checkinCount.textContent,"3 / 8");
  assert.doesNotMatch(h.groups[0].list.markup,/Ventende 0/);
  assert.match(h.groups[1].list.markup,/Ventende 0/);
});
test("Mobile keeps all players visible, hides empty waitlist and never exposes an admin-only code",()=>{
  const h=harness({tv:false});const data=fixture();
  data.checkin.method="admin_only";data.checkin.participants.pop();
  h.renderCheckin(data);
  assert.equal(h.el.checkinCode.textContent,"Hos turneringsleder");
  assert.equal(h.groups[2].hidden,true);
  assert.equal(h.groups[0].list.rows.every(row=>!row.hidden),true);
  assert.equal(h.groups[0].label.textContent,"");
});
test("Page bounds clamp after the list gets smaller",()=>{
  const h=harness();
  assert.equal(h.checkinPageInfo(4,3,9).page,1);
  assert.equal(h.checkinPageInfo(1,3,9).end,1);
  assert.equal(h.checkinPageInfo(0,3,9).total,1);
});
