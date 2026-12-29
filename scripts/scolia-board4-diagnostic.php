<?php
mysqli_report(MYSQLI_REPORT_ERROR | MYSQLI_REPORT_STRICT);
try {
  $db = new mysqli(getenv('DB_HOST'), getenv('DB_USERNAME'), getenv('DB_PASSWORD'), getenv('DB_NAME'), (int)(getenv('DB_PORT') ?: 3306));
  $db->set_charset('utf8mb4');
  $db->query('START TRANSACTION READ ONLY');
} catch (Throwable $e) { echo "Connection failed: code " . $e->getCode() . "\n"; exit(1); }
function report($db,$label,$query) {
  try {
    $rows = $db->query($query)->fetch_all(MYSQLI_ASSOC);
    echo "DIAG " . $label . " " . json_encode($rows, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE) . "\n";
  } catch (Throwable $e) { echo "DIAG " . $label . " error_code=" . $e->getCode() . "\n"; }
}
report($db,'clock','SELECT NOW(3) AS db_now');
report($db,'kiosks','SELECT id,club_id,board_number,is_active,scoring_mode FROM bd_prod_kiosks ORDER BY board_number');
report($db,'settings',"SELECT k.id,k.board_number,s.mode,IF(s.serial_number IS NULL OR s.serial_number='',0,1) AS has_serial FROM bd_prod_kiosks k LEFT JOIN bd_prod_scolia_board_settings s ON k.id=s.kiosk_id ORDER BY k.board_number");
report($db,'club_settings',"SELECT club_id,enabled,IF(access_token IS NULL OR access_token='',0,1) AS has_access_token FROM bd_prod_scolia_club_settings");
report($db,'runtime',"SELECT k.board_number,r.connection_state,r.board_status,r.board_phase,r.error_type,r.fallback_active,r.needs_reconciliation,r.last_bridge_heartbeat_at,r.last_event_at,TIMESTAMPDIFF(SECOND,r.last_bridge_heartbeat_at,NOW(3)) AS heartbeat_age_seconds FROM bd_prod_kiosks k LEFT JOIN bd_prod_scolia_board_runtime r ON k.id=r.kiosk_id ORDER BY k.board_number");
report($db,'runtime_extra',"SELECT k.board_number,r.turn_locked_until_takeout,r.connected_at,r.last_disconnect_at FROM bd_prod_kiosks k JOIN bd_prod_scolia_board_runtime r ON k.id=r.kiosk_id ORDER BY k.board_number");
report($db,'leases',"SELECT k.board_number,l.test_kiosk_id,l.expires_at,l.expires_at>NOW(3) AS active FROM bd_prod_scolia_test_leases l JOIN bd_prod_kiosks k ON k.id=l.physical_kiosk_id");
report($db,'test_runtime',"SELECT l.physical_kiosk_id,l.test_kiosk_id,r.connection_state,r.board_status,r.board_phase,r.error_type,r.fallback_active,r.needs_reconciliation,r.last_bridge_heartbeat_at,r.last_event_at FROM bd_prod_scolia_test_leases l LEFT JOIN bd_test_scolia_board_runtime r ON r.kiosk_id=l.test_kiosk_id WHERE l.expires_at>NOW(3)");
report($db,'active_tournaments',"SELECT id,club_id,status,start_at FROM bd_prod_tournaments WHERE status IN ('in_progress','ready') ORDER BY id DESC LIMIT 15");
report($db,'matches',"SELECT m.id,m.tournament_id,k.board_number,m.status,m.updated_at FROM bd_prod_matches m JOIN bd_prod_kiosks k ON k.id=m.kiosk_id WHERE m.status IN ('assigned','in_progress') ORDER BY m.id DESC LIMIT 20");
report($db,'matches_s4',"SELECT m.id,m.tournament_id,m.status,m.updated_at FROM bd_prod_matches m JOIN bd_prod_kiosks k ON k.id=m.kiosk_id WHERE k.board_number=4 ORDER BY m.id DESC LIMIT 8");
report($db,'events',"SELECT e.id,e.event_type,e.status,e.attempt_count,e.received_at FROM bd_prod_scolia_events e JOIN bd_prod_kiosks k ON k.id=e.kiosk_id WHERE k.board_number=4 ORDER BY e.id DESC LIMIT 12");
report($db,'commands',"SELECT c.id,c.command_type,c.status,c.created_at FROM bd_prod_scolia_commands c JOIN bd_prod_kiosks k ON k.id=c.kiosk_id WHERE k.board_number=4 ORDER BY c.id DESC LIMIT 12");
report($db,'incident',"SELECT i.category,i.severity,i.status,i.last_seen_at FROM bd_prod_scolia_incidents i JOIN bd_prod_kiosks k ON k.id=i.kiosk_id WHERE k.board_number=4 ORDER BY i.last_seen_at DESC LIMIT 12");
$db->rollback();
