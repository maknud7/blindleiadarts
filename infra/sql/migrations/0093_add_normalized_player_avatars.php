<?php

declare(strict_types=1);

// Avatar data lives in the same environment's player namespace. TEST must
// never overwrite a PROD player's picture while previews are being developed.
return static function (mysqli $mysqli, string $prefix): void {
    if (!preg_match('/^[A-Za-z0-9_]+$/', $prefix)) {
        throw new RuntimeException('Invalid avatar table prefix.');
    }
    $table = $prefix . 'player_avatar_media';
    $mysqli->query(
        "CREATE TABLE IF NOT EXISTS `{$table}` (
            player_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
            mime_type VARCHAR(16) NOT NULL,
            image_data MEDIUMBLOB NOT NULL,
            sha256 CHAR(64) NOT NULL,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
    );
};
