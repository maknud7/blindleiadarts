<?php

declare(strict_types=1);

// Clubs created after migration 0089 (including hosted E2E fixtures)
// may not yet have an independent ELO period. Repair TEST only, without
// altering any existing period, match, season or rating history.
if (PHP_SAPI !== 'cli' || getenv('DB_TABLE_PREFIX') !== 'bd_test_') {
    throw new RuntimeException('Initial ELO period repair is TEST-only and CLI-only.');
}
mysqli_report(MYSQLI_REPORT_ERROR | MYSQLI_REPORT_STRICT);
$required = static function (string $key): string {
    $value = getenv($key);
    if ($value === false || trim($value) === '') throw new RuntimeException("Missing {$key}");
    return $value;
};
$db = new mysqli($required('DB_HOST'), $required('DB_USERNAME'), $required('DB_PASSWORD'),
    $required('DB_NAME'), (int) ($required('DB_PORT')));
$db->set_charset('utf8mb4');
$today = (new DateTimeImmutable('now', new DateTimeZone('Europe/Oslo')))->format('Y-m-d');
$inserted = 0;
try {
    $ids = $db->query("SELECT c.id FROM bd_test_clubs c
        WHERE NOT EXISTS (SELECT 1 FROM bd_test_club_elo_periods ep WHERE ep.club_id=c.id)
        ORDER BY c.id")->fetch_all(MYSQLI_ASSOC);
    foreach ($ids as $row) {
        $clubId = (int) $row['id'];
        $db->begin_transaction();
        try {
            // Match the club row lock used by explicit first-period creation.
            $lock = $db->prepare("SELECT id FROM bd_test_clubs WHERE id=? FOR UPDATE");
            $lock->bind_param('i', $clubId);
            $lock->execute();
            $club = $lock->get_result()->fetch_assoc();
            $lock->close();
            if ($club !== null) {
                $stmt = $db->prepare(
                    "INSERT INTO bd_test_club_elo_periods (club_id,name,starts_on,ends_on,open_slot)
                    SELECT c.id, LEFT(CONCAT(c.name,' ELO'),150),
                        LEAST(COALESCE(
                            (SELECT s.starts_on FROM bd_test_seasons s
                             WHERE s.club_id=c.id AND s.is_active=1 AND s.starts_on IS NOT NULL
                             ORDER BY s.starts_on DESC,s.id DESC LIMIT 1),
                            (SELECT DATE(MIN(t.start_at)) FROM bd_test_tournaments t
                             WHERE t.club_id=c.id AND t.elo_enabled=1 AND t.start_at IS NOT NULL),
                            ?), ?), NULL,1
                    FROM bd_test_clubs c WHERE c.id=?
                    AND NOT EXISTS (SELECT 1 FROM bd_test_club_elo_periods ep WHERE ep.club_id=c.id)"
                );
                $stmt->bind_param('ssi', $today, $today, $clubId);
                $stmt->execute();
                $changed = $stmt->affected_rows;
                $stmt->close();
                $db->commit();
                $inserted += $changed;
                if ($changed === 1) echo "Provisioned initial TEST ELO period for club {$clubId}.\n";
            } else {
                $db->commit();
            }
        } catch (Throwable $e) {
            $db->rollback();
            throw $e;
        }
    }
    echo "TEST_ELO_PERIOD_REPAIR_OK=yes INSERTED={$inserted}\n";
} finally {
    $db->close();
}
