<?php
declare(strict_types=1);
return static function (mysqli $db, string $prefix): void {
    if ($prefix !== 'bd_test_') return;
    $db->query("CREATE TABLE IF NOT EXISTS bd_test_match_projection_jobs (
        match_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
        tournament_id BIGINT UNSIGNED NOT NULL,
        revision BIGINT UNSIGNED NOT NULL DEFAULT 1,
        status ENUM('pending','completed','failed') NOT NULL DEFAULT 'pending',
        attempts INT UNSIGNED NOT NULL DEFAULT 0,
        next_attempt_at DATETIME(6) NOT NULL,
        updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
        last_error VARCHAR(255) NULL,
        KEY idx_projection_due (status,next_attempt_at,match_id),
        KEY idx_projection_tournament (tournament_id)
    ) ENGINE=InnoDB");
    $db->query("CREATE TABLE IF NOT EXISTS bd_test_maintenance_runs (
        run_day DATE NOT NULL PRIMARY KEY,
        completed_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
        audit_json JSON NOT NULL
    ) ENGINE=InnoDB");
};
