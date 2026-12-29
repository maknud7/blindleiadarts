import test from "node:test";
import assert from "node:assert/strict";
import {distanceMeters,verifyGeofence,parsePosition,geofenceSummary,saveGeofence,venueSettings} from "../dist/mysql/test-geofence.js";
import {MySqlTournamentAttendanceRepository} from "../dist/mysql/tournament-attendance-repository.js";

const f={enabled:1,configured:true,latitude:58,longitude:8,radius:100,clubId:"1",status:"draft",slug:"test",venueId:"1",venueName:"Klubblokalene"};
const position={latitude:58,longitude:8,accuracy:10};
const fenceRow={club_id:"1",status:"draft",slug:"test",venue_id:"1",venue_name:"Klubblokalene",address:"Teststed",latitude:58,longitude:8,radius_meters:100,enabled:1};
test("GPS requires a valid, accurate position fully inside an enabled draft venue",()=>{
 assert.equal(distanceMeters(position,position),0);
 assert.doesNotThrow(()=>verifyGeofence(f,position));
 for(const p of [{latitude:58.002,longitude:8,accuracy:10},{latitude:58.0008,longitude:8,accuracy:20}])assert.throws(()=>verifyGeofence(f,p),/utenfor/);
 assert.throws(()=>verifyGeofence(f,{...position,accuracy:75}),/unøyaktig/);
 for(const p of [null,{...position,latitude:"58"},{...position,latitude:91},{...position,accuracy:0},{...position,longitude:Infinity}])assert.throws(()=>parsePosition(p));
 for(const override of [{enabled:0},{configured:false},{status:"ready"},{latitude:null}])assert.throws(()=>verifyGeofence({...f,...override},position),/ikke aktivert/);
 assert.equal("latitude" in geofenceSummary(f),false);
 assert.equal("longitude" in geofenceSummary(f),false);
});
function attendance({prefix="bd_test_",state="registered",method="code",open=1,fence=fenceRow}={}){
 const writes=[];
 let reg={id:"10",tournament_id:"20",player_id:"30",status:state,checked_in_at:null,checkin_source:null};
 const db={query:async(sql)=>{
   if(sql.includes("FROM `"+prefix+"tournaments` t"))return [{id:"20",club_id:"1",status:"draft",start_at:"2026-12-29",effective_method:method,window_open:open,checkin_code:"ABC"}];
   if(sql.includes("FROM `"+prefix+"tournament_players`"))return [reg];
   if(sql.includes("FROM "+prefix+"tournaments t"))return fence?[fence]:[];
   throw Error("Unexpected query: "+sql);
 },execute:async(sql,params)=>{writes.push({sql,params});reg={...reg,status:"checked_in",checkin_source:params[0],checked_in_at:"2026-12-29"};return{affectedRows:1};}};
 return{repo:new MySqlTournamentAttendanceRepository({withConnection:async fn=>fn(db),withTransaction:async fn=>fn(db)},prefix),writes};
}
test("GPS check-in persists method and registration IDs only, is idempotent, and preserves code fallback",async()=>{
 const {repo,writes}=attendance();
 const result=await repo.checkInPlayer("20","30",null,position);
 assert.equal(result.status,"checked_in");assert.equal(result.checkin_source,"player_geolocation");
 assert.deepEqual(writes[0].params,["player_geolocation","10","20"]);
 assert.equal(writes.length,1);assert.equal((await repo.checkInPlayer("20","30",null,position)).already_checked_in,true);assert.equal(writes.length,1);
 const fallback=attendance();await assert.rejects(fallback.repo.checkInPlayer("20","30",null,{...position,accuracy:90}));assert.equal(fallback.writes.length,0);
 const code=await fallback.repo.checkInPlayer("20","30","ABC");assert.equal(code.checkin_source,"player_code");
});
test("GPS cannot bypass closed, admin-only, waitlist, disabled or invalid environment attendance rules",async()=>{
 for(const opts of [{open:0},{method:"admin_only"},{state:"waitlisted"},{fence:{...fenceRow,enabled:0}},{prefix:"bd_other_"}]){
   const {repo,writes}=attendance(opts);await assert.rejects(repo.checkInPlayer("20","30",null,position));assert.equal(writes.length,0);
 }
});
function venueDb({venue={id:"1",latitude:58,longitude:8}}={}){
 const writes=[];
 const db={query:async(sql)=>sql.includes("FROM bd_test_tournaments t")?[fenceRow]:sql.includes("SELECT id,latitude,longitude")?(venue?[venue]:[]):[],execute:async(sql,params)=>{writes.push({sql,params});return{affectedRows:1,insertId:2};}};
 return{db,writes};
}
test("venue calibration needs explicit confirmation; temporary venues and radius are scoped to TEST club",async()=>{
 const a=venueDb();
 await assert.rejects(saveGeofence(a.db,"20","9",{enabled:true,venue_id:"1"}));assert.equal(a.writes.length,0);
 await assert.rejects(saveGeofence(a.db,"20","1",{enabled:true,venue_id:"1",radius_meters:999}));assert.equal(a.writes.length,0);
 await assert.rejects(saveGeofence(a.db,"20","1",{enabled:true,venue_id:"1",venue_position:position}));assert.equal(a.writes.length,0);
 await saveGeofence(a.db,"20","1",{enabled:true,venue_id:"1",venue_position:position,confirm_at_venue:true,radius_meters:75});
 assert.deepEqual(a.writes[0].params,[58,8,75,"1","1"]);
 const temp=venueDb({venue:{id:"2",latitude:null,longitude:null}});
 await saveGeofence(temp.db,"20","1",{enabled:false,new_venue:{name:"Sommer",address:"Testadresse",kind:"temporary"}});
 assert.deepEqual(temp.writes[0].params,["1","Sommer","Testadresse","temporary"]);
 assert.ok(temp.writes.every(x=>!x.sql.includes("bd_prod_")&&!/UPDATE .*kiosks/.test(x.sql)));
 const forbidden=venueDb({venue:null});await assert.rejects(saveGeofence(forbidden.db,"20","1",{enabled:true,venue_id:"99"}));assert.equal(forbidden.writes.length,0);
 const view=await venueSettings(a.db,"20");assert.equal("latitude" in view,false);
});


test("production GPS attendance writes only local PROD registration and preserves window", async()=>{
 const {repo,writes}=attendance({prefix:"bd_prod_"});
 const result=await repo.checkInPlayer("20","30",null,position);
 assert.equal(result.checkin_source,"player_geolocation");
 assert.match(writes[0].sql,/bd_prod_tournament_players/);
 assert.doesNotMatch(writes[0].sql,/bd_test_/);
 const blocked=attendance({prefix:"bd_prod_",open:0});
 await assert.rejects(blocked.repo.checkInPlayer("20","30",null,position));
 assert.equal(blocked.writes.length,0);
});
test("PROD venue SQL uses only PROD runtime, never TEST",async()=>{
 const reads=[],writes=[];
 const db={query:async sql=>{reads.push(sql);return sql.includes("FROM bd_prod_tournaments t")?[fenceRow]:sql.includes("SELECT id,latitude,longitude")?[{id:"1",latitude:58,longitude:8}]:[];},execute:async(sql,params)=>{writes.push(sql);return{affectedRows:1};}};
 await saveGeofence(db,"20","1",{enabled:true,venue_id:"1"},"bd_prod_");
 assert.ok(reads.every(sql=>sql.includes("bd_prod_")&&!sql.includes("bd_test_")));
 assert.ok(writes.every(sql=>sql.includes("bd_prod_")&&!sql.includes("bd_test_")));
 await assert.rejects(saveGeofence(db,"20","1",{enabled:true,venue_id:"1"},"bd_other_"));
});
