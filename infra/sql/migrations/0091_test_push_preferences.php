<?php
declare(strict_types=1);
return static function (mysqli $db, string $prefix): void {
    if ($prefix !== 'bd_test_') return;
    $db->query("CREATE TABLE IF NOT EXISTS bd_test_push_preferences (
        user_account_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
        dues TINYINT(1) NOT NULL DEFAULT 0,
        registration TINYINT(1) NOT NULL DEFAULT 0,
        last_test_at DATETIME NULL
    ) ENGINE=InnoDB");
    $db->query("CREATE TABLE IF NOT EXISTS bd_test_push_subscriptions (
        endpoint_hash CHAR(64) NOT NULL PRIMARY KEY,
        user_account_id BIGINT UNSIGNED NOT NULL,
        subscription_json JSON NOT NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_push_user (user_account_id)
    ) ENGINE=InnoDB");
    $db->query("CREATE TABLE IF NOT EXISTS bd_test_push_vapid (
        id TINYINT UNSIGNED PRIMARY KEY, public_key VARCHAR(128) NOT NULL, private_key VARCHAR(128) NOT NULL
    ) ENGINE=InnoDB");
};
