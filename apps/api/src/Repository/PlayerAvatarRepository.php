<?php

declare(strict_types=1);

namespace Blindleia\Dartkiosk\Api\Repository;

use Blindleia\Dartkiosk\Api\Support\Database;
use mysqli;
use RuntimeException;
use Throwable;

final class PlayerAvatarRepository
{
    private mysqli $connection;
    private string $mediaTable;
    private string $playersTable;

    public function __construct(Database $database)
    {
        $this->connection = $database->connection();
        $prefix = $database->tablePrefix();
        if (!preg_match('/^[A-Za-z0-9_]+$/', $prefix)) {
            throw new RuntimeException('Invalid database table prefix.');
        }
        $this->mediaTable = $prefix . 'player_avatar_media';
        $this->playersTable = $prefix . 'players';
    }

    /** @return array{mime_type:string,image_data:string,sha256:string}|null */
    public function find(int $playerId): ?array
    {
        $statement = $this->connection->prepare(
            "SELECT mime_type, image_data, sha256 FROM `{$this->mediaTable}` WHERE player_id = ? LIMIT 1"
        );
        $statement->bind_param('i', $playerId);
        $statement->execute();
        $record = $statement->get_result()->fetch_assoc() ?: null;
        $statement->close();
        return $record;
    }

    public function save(int $playerId, string $mime, string $imageData): string
    {
        $hash = hash('sha256', $imageData);
        $url = '/api/v1/players/' . $playerId . '/avatar?v=' . substr($hash, 0, 16);
        $this->connection->begin_transaction();
        try {
            $statement = $this->connection->prepare(
                "INSERT INTO `{$this->mediaTable}` (player_id, mime_type, image_data, sha256)
                 VALUES (?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE mime_type = VALUES(mime_type),
                   image_data = VALUES(image_data), sha256 = VALUES(sha256), updated_at = CURRENT_TIMESTAMP"
            );
            $statement->bind_param('isss', $playerId, $mime, $imageData, $hash);
            $statement->execute();
            $statement->close();

            $player = $this->connection->prepare(
                "UPDATE `{$this->playersTable}` SET avatar_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
            );
            $player->bind_param('si', $url, $playerId);
            $player->execute();
            $changed = $player->affected_rows;
            $player->close();
            if ($changed === 0) {
                throw new RuntimeException('Player was not found or avatar update was rejected.');
            }
            $this->connection->commit();
        } catch (Throwable $error) {
            $this->connection->rollback();
            throw $error;
        }
        return $url;
    }

    public function remove(int $playerId): void
    {
        $this->connection->begin_transaction();
        try {
            $delete = $this->connection->prepare("DELETE FROM `{$this->mediaTable}` WHERE player_id = ?");
            $delete->bind_param('i', $playerId);
            $delete->execute();
            $delete->close();
            $update = $this->connection->prepare(
                "UPDATE `{$this->playersTable}` SET avatar_url = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
            );
            $update->bind_param('i', $playerId);
            $update->execute();
            $update->close();
            $this->connection->commit();
        } catch (Throwable $error) {
            $this->connection->rollback();
            throw $error;
        }
    }
}
