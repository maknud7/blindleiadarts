<?php
declare(strict_types=1);
mysqli_report(MYSQLI_REPORT_ERROR | MYSQLI_REPORT_STRICT);
try {
  $db = new mysqli(getenv('DB_HOST'),getenv('DB_USERNAME'),getenv('DB_PASSWORD'),getenv('DB_NAME'),(int)(getenv('DB_PORT') ?: 3306));
  $db->set_charset('utf8mb4');
  $db->query('SET SESSION innodb_lock_wait_timeout=3');
} catch(Throwable $e) { echo "DB access failed code=".$e->getCode()."\n"; exit(1); }
function rows(mysqli $db,string $sql):array { return $db->query($sql)->fetch_all(MYSQLI_ASSOC); }
function need(bool $condition,string $message):void { if(!$condition) throw new RuntimeException($message); }
function snapshot(mysqli $db,bool $lock=false):array {
  $r=rows($db,"SELECT k.id,k.club_id,k.board_number,k.scoring_mode,k.is_active,s.mode,r.connection_state,r.board_status,r.board_phase,r.error_type,r.fallback_active,r.needs_reconciliation,r.turn_locked_until_takeout,TIMESTAMPDIFF(SECOND,r.last_bridge_heartbeat_at,NOW(3)) AS heartbeat_age,r.last_reconciled_at FROM bd_prod_kiosks k JOIN bd_prod_scolia_board_settings s ON s.kiosk_id=k.id JOIN bd_prod_scolia_board_runtime r ON r.kiosk_id=k.id WHERE k.id=4 AND k.club_id=1 AND k.board_number=4".($lock?" FOR UPDATE":""));
  need(count($r)===1,"Board identity guard failed");
  $b=$r[0];
  need($b['is_active']==1 && $b['scoring_mode']==='scolia' && $b['mode']==='live',"Board 4 is not in Scolia live mode");
  need(count(rows($db,"SELECT physical_kiosk_id FROM bd_prod_scolia_test_leases WHERE physical_kiosk_id=4 AND expires_at>NOW(3)"))===0,"Active TEST lease; refusing PROD recovery");
  $m=rows($db,"SELECT id,tournament_id,status FROM bd_prod_matches WHERE kiosk_id=4 AND status IN ('in_progress','assigned') ORDER BY id");
  need(count($m)===1 && (int)$m[0]['id']===964 && (int)$m[0]['tournament_id']===32 && $m[0]['status']==='in_progress',"Match changed; refusing automatic resume");
  return $b;
}
function status_data(mysqli $db):array {
  $q=rows($db,"SELECT processing_status,event_type,COUNT(*) AS count FROM bd_prod_scolia_events WHERE kiosk_id=4 AND id>=383 GROUP BY processing_status,event_type ORDER BY processing_status,event_type");
  $c=rows($db,"SELECT id,command_type,status FROM bd_prod_scolia_commands WHERE kiosk_id=4 AND command_type IN ('RESET_PHASE','GET_SBC_STATUS') ORDER BY id DESC LIMIT 2");
  $p=rows($db,"SELECT id,event_type,COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(payload_json,'$.payload.boardStatus')),'null'),NULLIF(JSON_UNQUOTE(JSON_EXTRACT(payload_json,'$.payload.board_status')),'null'),NULLIF(JSON_UNQUOTE(JSON_EXTRACT(payload_json,'$.payload.status')),'null')) AS physical_status,TIMESTAMPDIFF(SECOND,received_at,NOW(3)) AS age_seconds FROM bd_prod_scolia_events WHERE kiosk_id=4 AND (event_type='HELLO_CLIENT' OR event_type LIKE '%STATUS%' OR event_type LIKE '%AVAILABILITY%') ORDER BY id DESC LIMIT 1");
  $failed=rows($db,"SELECT id,event_type,processing_status FROM bd_prod_scolia_events WHERE kiosk_id=4 AND processing_status IN ('queued','failed','processing','dead_letter') ORDER BY id LIMIT 30");
  return ['queue'=>$q,'commands'=>$c,'physical'=>$p[0]??null,'pending'=>$failed];
}
function ready(array $b,array $d):bool {
  $p=$d['physical']; $physical=strtolower(trim((string)($p['physical_status']??'')));
  $commands=[];foreach($d['commands'] as $c){$commands[$c['command_type']]=$c['status'];}
  return $b['connection_state']==='connected' && $b['heartbeat_age']!==null && (int)$b['heartbeat_age']<=45 &&
    $physical!=='' && !in_array($physical,['offline','unavailable','disconnected','error','camera error','calibration error'],true) &&
    (int)($p['age_seconds']??9999)<=20 &&
    count($d['pending'])===0 &&
    ($commands['RESET_PHASE']??null)==='acked' && ($commands['GET_SBC_STATUS']??null)==='acked';
}
$action=$argv[1]??'';
try {
  if($action==='prepare'){
    $db->begin_transaction();
    $b=snapshot($db,true);
    need($b['fallback_active']==1 && $b['needs_reconciliation']==1,"Expected fallback/reconciliation guard absent");
    $pending=rows($db,"SELECT id,event_type,processing_status,canonical_visit_id,last_error FROM bd_prod_scolia_events WHERE kiosk_id=4 AND processing_status IN ('queued','failed','processing','dead_letter') ORDER BY id FOR UPDATE");
    $blocked=false;
    foreach($pending as $e){
      need($e['processing_status']!=='processing',"Worker currently processing board event; no changes");
      need($e['canonical_visit_id']===null,"Canonical visit linked to pending event; no changes");
      if($e['processing_status']==='dead_letter'){
        need((int)$e['id']===383 && $e['event_type']==='BRIDGE_CONNECTED' && str_contains((string)$e['last_error'],"Unknown column 'k.source_kiosk_id'"),"Unexpected dead letter; no changes");
        $blocked=true;
      }
    }
    need($blocked,"Expected schema-error event no longer blocked; no changes");
    $outstanding=rows($db,"SELECT id FROM bd_prod_scolia_commands WHERE kiosk_id=4 AND status IN ('queued','failed','delivered') FOR UPDATE");
    need(count($outstanding)===0,"Outstanding commands; no changes");
    // Preserve each original event and payload in the queue audit. Do not apply test scores.
    $db->query("UPDATE bd_prod_scolia_events SET processing_status='ignored',processed_at=NOW(3),processing_started_at=NULL,processing_meta_json=JSON_OBJECT('reason','operator_confirmed_test_throws_discarded','recovery','scolia_prod_schema_hotfix_20261229') WHERE kiosk_id=4 AND id>383 AND event_type IN ('THROW_DETECTED','TAKEOUT_STARTED','TAKEOUT_FINISHED') AND processing_status IN ('queued','failed') AND canonical_visit_id IS NULL");
    $discarded=$db->affected_rows;
    $db->query("UPDATE bd_prod_scolia_events SET processing_status='queued',attempt_count=0,next_attempt_at=NOW(3),processing_started_at=NULL,last_error=NULL WHERE id=383 AND kiosk_id=4 AND event_type='BRIDGE_CONNECTED' AND processing_status='dead_letter'");
    need($db->affected_rows===1,"Failed to requeue exact blocker");
    // Clear only the temporary Scolia visit buffer, as the normal resume endpoint does.
    // Canonical match scores and completed visits remain untouched.
    $db->query("DELETE FROM bd_prod_scolia_visit_buffers WHERE kiosk_id=4");
    $buffer=$db->affected_rows;
    $db->query("INSERT INTO bd_prod_scolia_commands (club_id,kiosk_id,command_type,message_id,payload_json,status,priority,created_by_user_id) VALUES (1,4,'RESET_PHASE',UUID(),NULL,'queued',100,NULL),(1,4,'GET_SBC_STATUS',UUID(),NULL,'queued',100,NULL)");
    $db->commit();
    echo "RECOVERY_PREPARED discarded_test_events=$discarded cleared_temporary_buffers=$buffer blocker_requeued=383 fallback_retained=yes\n";
  } elseif($action==='verify' || $action==='report'){
    $db->query('START TRANSACTION READ ONLY');
    $b=snapshot($db);$d=status_data($db);
    $db->rollback();
    echo "RECOVERY_STATE ".json_encode(['board'=>$b,...$d],JSON_UNESCAPED_SLASHES|JSON_INVALID_UTF8_SUBSTITUTE)."\n";
    if($action==='verify' && !ready($b,$d)) exit(2);
  } elseif($action==='resume'){
    $db->begin_transaction();
    $b=snapshot($db,true);$d=status_data($db);
    need($b['fallback_active']==1 && $b['needs_reconciliation']==1,"Fallback guard changed");
    need(ready($b,$d),"Not safe to resume; queue, hardware status or reset not verified");
    // Same state transition as the existing admin resume endpoint; reset already acknowledged.
    $db->query("UPDATE bd_prod_scolia_board_runtime SET fallback_active=0,needs_reconciliation=0,turn_locked_until_takeout=0,last_reconciled_at=NOW(3) WHERE kiosk_id=4 AND fallback_active=1 AND needs_reconciliation=1");
    need($db->affected_rows===1,"Resume guard changed");
    $db->query("UPDATE bd_prod_scolia_incidents SET status='resolved',resolved_at=NOW(3),resolved_by_user_id=NULL WHERE club_id=1 AND kiosk_id=4 AND status='open' AND (category IN ('connection_lost_during_match','reconciliation_required') OR (category='event_dead_letter' AND match_id=964 AND details LIKE '%source_kiosk_id%'))");
    $db->commit();
    echo "SCOLIA_BOARD4_RESUMED=yes match_id=964 canonical_scores_unchanged=yes\n";
  } else { throw new RuntimeException("Unsupported recovery stage"); }
} catch(Throwable $e) {
  try {$db->rollback();} catch(Throwable $ignored){}
  echo "RECOVERY_STOPPED ".($e instanceof RuntimeException && !($e instanceof mysqli_sql_exception)?$e->getMessage():"DB query error code=".$e->getCode())."\n";
  exit(1);
}
