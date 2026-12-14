<?php
declare(strict_types=1);
return static function (mysqli $db, string $prefix): void {
    if ($prefix !== 'bd_test_') return;
    $db->query("CREATE TABLE IF NOT EXISTS bd_test_push_delivery_log (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        user_account_id BIGINT UNSIGNED NOT NULL,
        notification_type ENUM('dues','registration') NOT NULL,
        status ENUM('pending','accepted','failed','unknown') NOT NULL DEFAULT 'pending',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        finished_at DATETIME NULL,
        KEY idx_push_log_user_type (user_account_id,notification_type,status)
    ) ENGINE=InnoDB");
};
