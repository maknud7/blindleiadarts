import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {loadRuntimeConfig} from '../dist/runtime/config.js';
import {MySql2SessionProvider} from '../dist/mysql/mysql2-session-provider.js';
const config=loadRuntimeConfig(process.env);
assert.equal(config.environment,'prod');
assert.equal(config.mysql.host,'127.0.0.1');
assert.equal(config.prefixes.runtime,'bd_prod_');
assert.equal(config.mysql.budget.maxConcurrentConnections,1);
const provider=new MySql2SessionProvider({...config.mysql,writable:true});
const boards=[];
let tournament, child, output='';
const root='http://127.0.0.1:'+config.port;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function request(path,body){
 const start=performance.now();
 const response=await fetch(root+path,{method:body?'POST':'GET',headers:{'content-type':'application/json','x-bd-backend-v2-token':config.internalToken},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(10000)});
 const json=await response.json();
 assert.ok(response.ok,JSON.stringify(json));
 return {json,ms:performance.now()-start};
}
try{
 await provider.withConnection(async sql=>{
  let club=(await sql.execute("INSERT INTO bd_prod_clubs(name,slug) VALUES ('CI scoring','ci-scoring')")).insertId;
  tournament=(await sql.execute("INSERT INTO bd_prod_tournaments(club_id,name,slug,provider_system,status,start_at,elo_enabled) VALUES (?,'CI four boards','ci-four-boards','local','ready',NOW(),0)",[club])).insertId;
  for(let i=0;i<4;i++){
   const a=(await sql.execute("INSERT INTO bd_prod_players(club_id,display_name) VALUES (?,?)",[club,'CI A '+i])).insertId;
   const b=(await sql.execute("INSERT INTO bd_prod_players(club_id,display_name) VALUES (?,?)",[club,'CI B '+i])).insertId;
   const kiosk=(await sql.execute("INSERT INTO bd_prod_kiosks(club_id,code,name,board_number) VALUES (?,?,?,?)",[club,'CI-BOARD-'+i,'CI '+i,i+1])).insertId;
   const match=(await sql.execute("INSERT INTO bd_prod_matches(tournament_id,kiosk_id,status,best_of_legs,legs_to_win,player_a_id,player_b_id) VALUES (?,?,'assigned',1,1,?,?)",[tournament,kiosk,a,b])).insertId;
   boards.push({kiosk,match,source:i<2?'manual':'scolia',a,b});
  }
 });
 await provider.close();
 child=spawn(process.execPath,['apps/backend-v2/dist/server.js'],{env:process.env,stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',x=>output+=x);child.stderr.on('data',x=>output+=x);
 let ready=false;
 for(let i=0;i<80;i++){try{const h=(await request('/health')).json;if(h.projection_worker_ready){ready=true;break;}}catch{} await sleep(250);}
 assert.ok(ready,'PROD worker not ready');
 await request('/ready');
 let spans=[];
 let start=await Promise.all(boards.map(b=>request('/internal/v1/scoring/start-match',{kiosk_id:b.kiosk,source:b.source,starting_player_id:b.a,expected_match_id:b.match})));
 start.forEach(x=>{assert.equal(x.json.result.kind,'started');spans.push(x.ms);});
 const scoreRounds=[
  [180,[['T',20],['T',20],['T',20]]],
  [60,[['S',20],['S',20],['S',20]]],
  [160,[['T',20],['T',20],['D',20]]],
  [60,[['S',20],['S',20],['S',20]]],
  [161,[['T',20],['T',17],['D','BULL']]]
 ];
 for(let i=0;i<scoreRounds.length;i++){
  let [score,darts]=scoreRounds[i];
  let visits=await Promise.all(boards.map(b=>{
   const visit={darts_used:3,request_id:'ci-'+b.kiosk+'-'+i};
   if(b.source==='scolia'||i===4){visit.input_mode='per_dart';visit.darts=darts.map(([multiplier,value])=>({multiplier,value}));}
   else {visit.input_mode='sum';visit.score=score;}
   return request('/internal/v1/scoring/visit',{kiosk_id:b.kiosk,source:b.source,payload:visit});
  }));
  visits.forEach((v,j)=>{assert.equal(v.json.result.kind,'recorded');if(i===4){assert.equal(v.json.result.match_completed,true);assert.equal(v.json.result.projections_queued,true);}spans.push(v.ms);});
 }
 await provider.withConnection(async sql=>{
  const [r]=await sql.query("SELECT COUNT(*) AS n FROM bd_prod_matches WHERE tournament_id=? AND status='completed'",[tournament]);
  assert.equal(Number(r.n),4);
  const [j]=await sql.query("SELECT COUNT(*) AS n FROM bd_prod_match_projection_jobs WHERE tournament_id=? AND status='pending'",[tournament]);
  assert.equal(Number(j.n),4);
  const [v]=await sql.query("SELECT COUNT(*) AS n FROM bd_prod_visits v JOIN bd_prod_matches m ON m.id=v.match_id WHERE m.tournament_id=?",[tournament]);assert.equal(Number(v.n),20);
  await sql.execute("UPDATE bd_prod_tournaments SET status='completed',end_at=DATE_SUB(NOW(),INTERVAL 120 SECOND) WHERE id=?",[tournament]);
  await sql.execute("UPDATE bd_prod_match_projection_jobs SET next_attempt_at=NOW() WHERE tournament_id=?",[tournament]);
 });
 let completed=false;
 for(let i=0;i<40;i++){
  const n=await provider.withConnection(async sql=>Number((await sql.query("SELECT COUNT(*) AS n FROM bd_prod_match_projection_jobs WHERE tournament_id=? AND status='completed'",[tournament]))[0].n));
  if(n===4){completed=true;break;}await sleep(1000);
 }
 assert.ok(completed,'deferred projection jobs did not complete');
 await provider.withConnection(async sql=>{
  const [e]=await sql.query("SELECT COUNT(*) AS n FROM bd_prod_elo_match_events WHERE tournament_id=? AND status='applied'",[tournament]);assert.equal(Number(e.n),0);
 });
 console.log(JSON.stringify({ok:true,boards:4,visits:20,completed_jobs:4,max_request_ms:Math.round(Math.max(...spans)),elo_enabled:false}));
}finally{if(child){child.kill('SIGTERM');await Promise.race([new Promise(r=>child.once('exit',r)),sleep(2000)]);if(child.exitCode===null)child.kill('SIGKILL');}await provider.close();console.log(output);}
