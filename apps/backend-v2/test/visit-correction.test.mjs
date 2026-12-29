import test from "node:test";
import assert from "node:assert/strict";
import {planVisitCorrection} from "../dist/domain/visit-correction.js";
import {MySqlCanonicalScoringRepository} from "../dist/mysql/canonical-scoring-repository.js";
import {CanonicalScoringService} from "../dist/service/canonical-scoring-service.js";
import {MatchProjectionJobs} from "../dist/mysql/match-projection-jobs.js";
import {MySqlCanonicalEloLedger} from "../dist/mysql/canonical-elo-ledger.js";

const visit=(id,player,score,remaining,bust=0)=>({id,player_id:player,score,remaining_after:remaining,is_bust:bust,darts_used:3,input_mode:"sum"});
test("correction replays affected player only, preserving visit identities",()=>{
 const rows=[visit("1","8",100,401),visit("2","9",60,441),visit("3","8",140,261),visit("4","9",45,396)];
 const actual=planVisitCorrection(501,rows,"1",120);
 assert.deepEqual(actual.map(x=>[x.id,x.evaluation.score,x.evaluation.remaining_after]),[["1",120,381],["3",140,241]]);
});
test("bust is recomputed, completed leg boundary may not move",()=>{
 assert.equal(planVisitCorrection(101,[visit("1","8",60,41),visit("2","8",50,41,1)],"1",50)[1].evaluation.remaining_after,51);
 assert.throws(()=>planVisitCorrection(100,[visit("1","8",60,40),visit("2","8",40,0)],"1",50),/avslutningen/);
 assert.throws(()=>planVisitCorrection(100,[visit("1","8",60,40)],"1",100),/avslutningen/);
});
test("atomic correction rejects stale visits before any writes",async()=>{
 let writes=0,transactions=0;
 const sql={query:async q=>q.includes("WHERE kiosk_id")?[{id:"42",status:"in_progress",legs_to_win:1,player_a_id:"8",player_b_id:"9"}]:[{id:"100",leg_id:"55",score:60}],execute:async()=>{writes++;return {affectedRows:1}}};
 const repo=new MySqlCanonicalScoringRepository({withTransaction:async f=>{transactions++;return f(sql)},withConnection:async()=>{throw Error("unexpected connection")}},"bd_test_");
 await assert.rejects(()=>repo.correctVisit({kiosk_id:"1",match_id:"42",visit_id:"100",expected_latest_visit_id:"101",expected_score:60,score:80}),/endret/);
 assert.equal(writes,0);assert.equal(transactions,1);
});
test("deferred scoring acknowledges canonical result without synchronous projections",async()=>{
 const result={kind:"recorded",match_id:"42",match_completed:true,projections_queued:true};
 const unexpected=()=>{throw Error("unexpected synchronous side effect")};
 const service=new CanonicalScoringService({recordVisit:async()=>result}, {targetMatchIdForKiosk:unexpected}, {afterMutation:unexpected}, {applyCompletedMatch:unexpected},{syncTournamentElo:unexpected},{reconcileLinearRanking:unexpected},{publishRefresh:async()=>{}}, true);
 assert.equal(await service.recordVisit({kiosk_id:"1",source:"manual",payload:{score:40}}),result);
});
test("completed tournament batches events with exactly one season replay",async()=>{
 const sql={query:async q=>q.includes("FROM `bd_test_tournaments`")?[{status:"completed",season_id:"2",elo_enabled:1}]:[{id:"11"},{id:"12"}]};
 const ledger=new MySqlCanonicalEloLedger({withTransaction:async f=>f(sql)},"bd_test_");
 let events=[],rebuilds=0;
 ledger.lockSeason=async()=>{};
 ledger.findMatch=async()=>({status:"completed"});
 ledger.upsertMatchEvent=async(_sql,id)=>{events.push(id);return true};
 ledger.rebuildSeason=async()=>{rebuilds++};
 assert.equal(await ledger.reconcileCompletedTournament("3"),"11");
 assert.deepEqual(events,["11","12"]);assert.equal(rebuilds,1);
});
test("background worker recognizes active scoring and selects completed tournaments only",async()=>{
 const queries=[];
 const sql={query:async q=>{queries.push(q);return q.includes("last_seen_at")?[{n:1}]:[]}};
 const worker=new MatchProjectionJobs({withConnection:async f=>f(sql)},"bd_test_");
 assert.equal(await worker.scoringActive(),true);
 await worker.processOne();
 assert.match(queries[1],/t.status='completed'/);
});
