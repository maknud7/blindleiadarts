<?php
mysqli_report(MYSQLI_REPORT_ERROR | MYSQLI_REPORT_STRICT);
try{$db=new mysqli(getenv('DB_HOST'),getenv('DB_USERNAME'),getenv('DB_PASSWORD'),getenv('DB_NAME'),(int)(getenv('DB_PORT')?:3306));$db->query('START TRANSACTION READ ONLY');}
catch(Throwable $e){echo "connection_error ".$e->getCode()."\n";exit(1);}
function p($db,$label,$q){try{echo "LATENCY ".$label." ".json_encode($db->query($q)->fetch_all(MYSQLI_ASSOC),JSON_INVALID_UTF8_SUBSTITUTE)."\n";}catch(Throwable $e){echo "LATENCY ".$label." error=".$e->getCode()."\n";}}
p($db,'clock',"SELECT NOW(3) db_now");
p($db,'recent',"SELECT id,event_type,processing_status,attempt_count,received_at,processed_at,processing_started_at,ROUND(TIMESTAMPDIFF(MICROSECOND,received_at,processed_at)/1000000,3) AS elapsed_seconds,canonical_visit_id,CASE WHEN LOWER(last_error) REGEXP 'token|secret|password|authorization|bearer|api.?key|https?://' THEN '[redacted]' ELSE LEFT(last_error,200) END error FROM bd_prod_scolia_events WHERE kiosk_id=4 AND id>=437 ORDER BY id DESC LIMIT 60");
p($db,'type_stats',"SELECT event_type,processing_status,COUNT(*) AS count,ROUND(AVG(TIMESTAMPDIFF(MICROSECOND,received_at,processed_at)/1000000),2) AS avg_seconds,ROUND(MAX(TIMESTAMPDIFF(MICROSECOND,received_at,processed_at)/1000000),2) AS max_seconds FROM bd_prod_scolia_events WHERE kiosk_id=4 AND id>=437 GROUP BY event_type,processing_status");
p($db,'pending',"SELECT id,kiosk_id,event_type,processing_status,attempt_count,ROUND(TIMESTAMPDIFF(MICROSECOND,received_at,NOW(3))/1000000,2) AS age_seconds FROM bd_prod_scolia_events WHERE processing_status IN ('queued','processing','failed','dead_letter') ORDER BY id LIMIT 40");
p($db,'command_stats',"SELECT command_type,status,COUNT(*) AS count,MAX(created_at) AS latest FROM bd_prod_scolia_commands WHERE kiosk_id=4 AND created_at>DATE_SUB(NOW(3),INTERVAL 15 MINUTE) GROUP BY command_type,status");
p($db,'command_recent',"SELECT id,command_type,status,created_at,delivered_at,completed_at,CASE WHEN LOWER(last_error) REGEXP 'token|secret|password|authorization|bearer|api.?key|https?://' THEN '[redacted]' ELSE LEFT(last_error,150) END error FROM bd_prod_scolia_commands WHERE kiosk_id=4 ORDER BY id DESC LIMIT 8");
p($db,'active_matches',"SELECT id,kiosk_id,status FROM bd_prod_matches WHERE status IN ('assigned','in_progress') ORDER BY kiosk_id");
p($db,'worker_jobs',"SELECT status,COUNT(*) count FROM bd_prod_match_projection_jobs GROUP BY status");
p($db,'sequence',"SELECT id,event_type,received_at,processed_at,JSON_UNQUOTE(JSON_EXTRACT(payload_json,'$.bridgeSequence')) AS seq,processing_status,canonical_visit_id FROM bd_prod_scolia_events WHERE kiosk_id=4 AND id>=531 ORDER BY id DESC LIMIT 35");
$db->rollback();
