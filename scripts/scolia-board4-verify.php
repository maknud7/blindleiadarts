<?php
mysqli_report(MYSQLI_REPORT_ERROR | MYSQLI_REPORT_STRICT);
try{$db=new mysqli(getenv('DB_HOST'),getenv('DB_USERNAME'),getenv('DB_PASSWORD'),getenv('DB_NAME'),(int)(getenv('DB_PORT')?:3306));$db->query('START TRANSACTION READ ONLY');}
catch(Throwable $e){echo "DB error ".$e->getCode()."\n";exit(1);}
function report($db,$label,$sql){try{echo "VERIFY ".$label." ".json_encode($db->query($sql)->fetch_all(MYSQLI_ASSOC),JSON_INVALID_UTF8_SUBSTITUTE)."\n";}catch(Throwable $e){echo "VERIFY ".$label." error_code=".$e->getCode()."\n";}}
report($db,'runtime',"SELECT k.board_number,r.connection_state,r.board_status,r.board_phase,r.fallback_active,r.needs_reconciliation,r.last_reconciled_at,r.last_event_at,TIMESTAMPDIFF(SECOND,r.last_bridge_heartbeat_at,NOW(3)) AS heartbeat_age FROM bd_prod_scolia_board_runtime r JOIN bd_prod_kiosks k ON k.id=r.kiosk_id WHERE k.id=4");
report($db,'ignored_test_events',"SELECT event_type,COUNT(*) AS total FROM bd_prod_scolia_events WHERE kiosk_id=4 AND id>383 AND processing_status='ignored' AND JSON_UNQUOTE(JSON_EXTRACT(processing_meta_json,'$.reason'))='operator_confirmed_test_throws_discarded' GROUP BY event_type");
report($db,'old_blocker',"SELECT id,event_type,processing_status,attempt_count FROM bd_prod_scolia_events WHERE kiosk_id=4 AND id=383");
report($db,'pending',"SELECT id,event_type,processing_status,attempt_count FROM bd_prod_scolia_events WHERE kiosk_id=4 AND processing_status IN ('queued','processing','failed','dead_letter') ORDER BY id LIMIT 10");
report($db,'new_events',"SELECT id,event_type,processing_status,canonical_visit_id,received_at,JSON_UNQUOTE(JSON_EXTRACT(processing_meta_json,'$.reason')) AS reason FROM bd_prod_scolia_events WHERE kiosk_id=4 AND id>431 ORDER BY id DESC LIMIT 18");
report($db,'buffer',"SELECT match_id,JSON_LENGTH(darts_json) AS darts,updated_at FROM bd_prod_scolia_visit_buffers WHERE kiosk_id=4");
report($db,'commands',"SELECT id,command_type,status FROM bd_prod_scolia_commands WHERE kiosk_id=4 ORDER BY id DESC LIMIT 5");
report($db,'match',"SELECT id,status,updated_at FROM bd_prod_matches WHERE id=964 AND kiosk_id=4");
$db->rollback();
