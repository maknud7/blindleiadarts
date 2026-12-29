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
report($db,'state',"SELECT k.board_number,r.connection_state,r.board_status,r.board_phase,r.fallback_active,r.needs_reconciliation,r.last_event_at,r.last_bridge_heartbeat_at,r.last_disconnect_at,r.last_reconciled_at FROM bd_prod_kiosks k JOIN bd_prod_scolia_board_runtime r ON k.id=r.kiosk_id WHERE k.board_number=4");
report($db,'event_counts',"SELECT e.event_type,e.processing_status,COUNT(*) AS count, MAX(e.received_at) AS latest FROM bd_prod_scolia_events e JOIN bd_prod_kiosks k ON k.id=e.kiosk_id WHERE k.board_number=4 GROUP BY e.event_type,e.processing_status");
report($db,'events',"SELECT e.id,e.match_id,e.event_type,e.processing_status,e.attempt_count,e.received_at,CASE WHEN LOWER(e.last_error) REGEXP 'token|secret|password|authorization|bearer|api.?key|https?://' THEN '[redacted sensitive error]' ELSE LEFT(e.last_error,240) END AS error FROM bd_prod_scolia_events e JOIN bd_prod_kiosks k ON k.id=e.kiosk_id WHERE k.board_number=4 ORDER BY e.id DESC LIMIT 24");
report($db,'dead_letter',"SELECT e.id,e.match_id,e.event_type,e.processing_status,e.attempt_count,e.received_at,CASE WHEN LOWER(e.last_error) REGEXP 'token|secret|password|authorization|bearer|api.?key|https?://' THEN '[redacted sensitive error]' ELSE LEFT(e.last_error,240) END AS error FROM bd_prod_scolia_events e JOIN bd_prod_kiosks k ON k.id=e.kiosk_id WHERE k.board_number=4 AND e.processing_status IN ('dead_letter','failed') ORDER BY e.id DESC LIMIT 12");
$db->rollback();
