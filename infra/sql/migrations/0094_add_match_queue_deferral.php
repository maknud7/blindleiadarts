<?php
declare(strict_types=1);

return static function (mysqli $db, string $prefix): void {
    if (!preg_match('/^[A-Za-z0-9_]+$/', $prefix)) {
        throw new RuntimeException('Invalid match table prefix.');
    }
    $table = $prefix . 'matches';
    $columns = $db->query("SHOW COLUMNS FROM `{$table}` LIKE 'queue_deferred_until_match_id'");
    if ($columns->num_rows === 0) {
        $db->query("ALTER TABLE `{$table}` ADD COLUMN queue_deferred_until_match_id BIGINT UNSIGNED NULL DEFAULT NULL");
    }
};
