<?php
declare(strict_types=1);

// Post-Render-hotfix validation: read-only, non-PII diagnostic. Run via the scoped GitHub Actions job; do not print credentials.
mysqli_report(MYSQLI_REPORT_ERROR | MYSQLI_REPORT_STRICT);
foreach (['DB_HOST', 'DB_NAME', 'DB_USERNAME', 'DB_PASSWORD'] as $name) {
    if (!getenv($name)) {
        fwrite(STDERR, "Missing database configuration.\n");
        exit(2);
    }
}
$stage = 'connect';
try {
    $db = new mysqli(
        (string) getenv('DB_HOST'),
        (string) getenv('DB_USERNAME'),
        (string) getenv('DB_PASSWORD'),
        (string) getenv('DB_NAME'),
        (int) (getenv('DB_PORT') ?: 3306)
    );
    $db->set_charset('utf8mb4');
    $sql = "SELECT k.id AS kiosk_id,k.board_number,k.scoring_mode,s.mode AS scolia_mode,
                   r.connection_state,r.board_status,r.board_phase,r.fallback_active,r.needs_reconciliation,
                   r.last_bridge_heartbeat_at,r.last_event_at,r.last_disconnect_at,r.last_disconnect_reason,
                   TIMESTAMPDIFF(SECOND,r.last_bridge_heartbeat_at,NOW(3)) AS heartbeat_age_seconds,
                   TIMESTAMPDIFF(SECOND,r.last_event_at,NOW(3)) AS event_age_seconds
              FROM bd_prod_kiosks k
              JOIN bd_prod_scolia_board_settings s ON s.kiosk_id=k.id
              LEFT JOIN bd_prod_scolia_board_runtime r ON r.kiosk_id=k.id
             WHERE k.board_number=4 AND k.is_active=1";
    $stage = 'boards';
    $boards = $db->query($sql)->fetch_all(MYSQLI_ASSOC);
    foreach ($boards as &$board) {
        $id = (int) $board['kiosk_id'];
        $stage = 'matches';
        $q = $db->prepare("SELECT m.id AS match_id,m.status AS match_status,l.status AS leg_status
                            FROM bd_prod_matches m
                            LEFT JOIN bd_prod_legs l ON l.match_id=m.id AND l.status='in_progress'
                           WHERE m.kiosk_id=? AND m.status='in_progress' ORDER BY m.id DESC LIMIT 5");
        $q->bind_param('i', $id);
        $q->execute();
        $active = $q->get_result()->fetch_all(MYSQLI_ASSOC);
        $q->close();
        $reason = (string)($board['last_disconnect_reason'] ?? '');
        $board['disconnect_cause'] = str_contains($reason, 'board-terminal') ? 'kiosk_manual_fallback'
            : (preg_match('/\\b(1000|1001|1006|1008|1011)\\b/', $reason, $match) ? 'websocket_'.$match[1] : 'other_or_unknown');
        unset($board['last_disconnect_reason']);
        $board['active_matches'] = count($active);
        $board['active_scoring_legs'] = count(array_filter($active, fn($row) => $row['leg_status'] === 'in_progress'));
        $stage = 'event_counts';
        $q = $db->prepare("SELECT processing_status,COUNT(*) AS count FROM bd_prod_scolia_events WHERE kiosk_id=? AND processing_status IN ('queued','processing','failed','dead_letter') GROUP BY processing_status");
        $q->bind_param('i', $id);
        $q->execute();
        $board['pending_event_counts'] = $q->get_result()->fetch_all(MYSQLI_ASSOC);
        $q->close();
        $stage = 'commands';
        $q = $db->prepare("SELECT id,command_type,status,attempt_count,
                TIMESTAMPDIFF(SECOND,created_at,NOW(3)) AS age_seconds
              FROM bd_prod_scolia_commands WHERE kiosk_id=? AND command_type='GET_SBC_STATUS'
              ORDER BY id DESC LIMIT 8");
        $q->bind_param('i', $id);
        $q->execute();
        $board['status_probe_commands'] = $q->get_result()->fetch_all(MYSQLI_ASSOC);
        $q->close();
        $stage = 'failed_events';
        $q = $db->prepare("SELECT id,event_type,processing_status,attempt_count,last_error,
                CASE
                  WHEN last_error LIKE '%Unknown column%' THEN 'schema_unknown_column'
                  WHEN last_error LIKE '%Lock wait timeout%' THEN 'mysql_lock_timeout'
                  WHEN last_error LIKE '%Deadlock%' THEN 'mysql_deadlock'
                  WHEN last_error LIKE '%Scolia-bufferen%' THEN 'buffer_context_mismatch'
                  WHEN last_error LIKE '%canonical%' THEN 'canonical_scoring'
                  WHEN last_error LIKE '%Data too long%' THEN 'mysql_data_length'
                  WHEN last_error LIKE '%timeout%' THEN 'timeout'
                  WHEN last_error IS NULL THEN 'no_error_text'
                  ELSE 'unclassified'
                END AS error_kind,
                GREATEST(0,TIMESTAMPDIFF(SECOND,next_attempt_at,NOW(3))) AS retry_due_seconds_ago
              FROM bd_prod_scolia_events
              WHERE kiosk_id=? AND processing_status IN ('failed','dead_letter')
              ORDER BY id ASC LIMIT 8");
        $q->bind_param('i', $id);
        $q->execute();
        $board['failed_event_details'] = $q->get_result()->fetch_all(MYSQLI_ASSOC);
        foreach ($board['failed_event_details'] as &$failed) {
            $errorText = (string)($failed['last_error'] ?? '');
            $failed['missing_column'] = preg_match('/Unknown column .([a-zA-Z0-9_.]+)./', $errorText, $parts)
                ? $parts[1] : null;
            unset($failed['last_error']);
        }
        unset($failed);
        $q->close();
        $stage = 'nonterminal_commands';
        $q = $db->prepare("SELECT id,command_type,status,attempt_count,
                TIMESTAMPDIFF(SECOND,created_at,NOW(3)) AS age_seconds
              FROM bd_prod_scolia_commands
              WHERE kiosk_id=? AND status IN ('queued','failed','delivered')
              ORDER BY id ASC LIMIT 12");
        $q->bind_param('i', $id);
        $q->execute();
        $board['nonterminal_commands'] = $q->get_result()->fetch_all(MYSQLI_ASSOC);
        $q->close();
        $stage = 'physical_status_shape';
        $q = $db->prepare("SELECT id,event_type,
                JSON_KEYS(payload_json) AS root_keys,
                JSON_KEYS(JSON_EXTRACT(payload_json,'$.payload')) AS payload_keys,
                JSON_UNQUOTE(JSON_EXTRACT(payload_json,'$.payload.status')) AS status_value,
                JSON_UNQUOTE(JSON_EXTRACT(payload_json,'$.payload.boardStatus')) AS board_status_value,
                JSON_UNQUOTE(JSON_EXTRACT(payload_json,'$.payload.sbcStatus')) AS sbc_status_value,
                JSON_UNQUOTE(JSON_EXTRACT(payload_json,'$.payload.sbcState')) AS sbc_state_value
              FROM bd_prod_scolia_events
              WHERE kiosk_id=? AND event_type IN ('SBC_STATUS','SBC_STATUS_CHANGED','SBC_BOARD_AVAILABILITY_CHANGED')
              ORDER BY id DESC LIMIT 5");
        $q->bind_param('i', $id);
        $q->execute();
        $board['physical_status_shape'] = $q->get_result()->fetch_all(MYSQLI_ASSOC);
        $q->close();
        $stage = 'recent_events';
        $q = $db->prepare("SELECT id,event_type,processing_status FROM bd_prod_scolia_events WHERE kiosk_id=? ORDER BY id DESC LIMIT 8");
        $q->bind_param('i', $id);
        $q->execute();
        $board['recent_event_types'] = $q->get_result()->fetch_all(MYSQLI_ASSOC);
        $q->close();
    }
    unset($board);
    $stage = 'tournaments';
    $tournaments = $db->query("SELECT status,COUNT(*) AS count FROM bd_prod_tournaments WHERE status IN ('in_progress','ready','draft') GROUP BY status")->fetch_all(MYSQLI_ASSOC);
    echo json_encode(['checked_at' => gmdate('c'), 'boards' => $boards, 'tournaments' => $tournaments], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES), "\n";
    $db->close();
} catch (Throwable $error) {
    // Avoid echoing potentially sensitive server or SQL details in a public Actions log.
    fwrite(STDERR, "Read-only Scolia diagnostic failed at ".$stage." (".$error::class.", code ".$error->getCode().", SQLSTATE ".($error instanceof mysqli_sql_exception ? $error->getSqlState() : "n/a").").\n");
    exit(2);
}
