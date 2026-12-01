<?php

declare(strict_types=1);

mysqli_report(MYSQLI_REPORT_ERROR | MYSQLI_REPORT_STRICT);

$required = static function (string $key): string {
    $value = getenv($key);
    if ($value === false || trim($value) === '') {
        throw new RuntimeException("Missing {$key}");
    }
    return trim($value);
};

if (PHP_SAPI !== 'cli') {
    throw new RuntimeException('CLI only.');
}
if ($required('DB_TABLE_PREFIX') !== 'bd_prod_') {
    throw new RuntimeException('Direct summary publication is PROD-only.');
}
if ($required('ALLOW_PROD_MIGRATED_SUMMARY') !== 'yes') {
    throw new RuntimeException('Refusing PROD summary publication without explicit allow flag.');
}

$fixturePath = $argv[1] ?? '';
if ($fixturePath === '' || !is_file($fixturePath)) {
    throw new RuntimeException('Missing summary fixture.');
}

$fixture = json_decode((string) file_get_contents($fixturePath), true, 512, JSON_THROW_ON_ERROR);
$externalId = trim((string) ($fixture['tournament_external_id'] ?? ''));
$expectedTournamentId = (int) ($fixture['tournament_id'] ?? 0);
$title = trim((string) ($fixture['title'] ?? ''));
$body = trim((string) ($fixture['body_text'] ?? ''));
$status = strtolower(trim((string) ($fixture['status'] ?? '')));

if ($externalId === '' || $expectedTournamentId < 1 || $title === '' || $body === '' || $status !== 'published') {
    throw new RuntimeException('Summary fixture is incomplete or invalid.');
}

$db = new mysqli(
    $required('DB_HOST'),
    $required('DB_USERNAME'),
    $required('DB_PASSWORD'),
    $required('DB_NAME'),
    (int) $required('DB_PORT')
);
$db->set_charset('utf8mb4');
$prefix = 'bd_prod_';

$db->begin_transaction();
try {
    $stmt = $db->prepare(
        "SELECT t.id,t.status,t.end_at,
                (SELECT COUNT(*) FROM \`{$prefix}tournament_players\` tp WHERE tp.tournament_id=t.id) player_count,
                (SELECT COUNT(*) FROM \`{$prefix}matches\` m WHERE m.tournament_id=t.id) match_count
           FROM \`{$prefix}external_references\` er
           INNER JOIN \`{$prefix}tournaments\` t ON t.id=er.internal_id
          WHERE er.external_system='dartsatlas'
            AND er.external_entity_type='tournament'
            AND er.internal_entity_type='tournament'
            AND er.external_id=?
          LIMIT 1
          FOR UPDATE"
    );
    $stmt->bind_param('s', $externalId);
    $stmt->execute();
    $tournament = $stmt->get_result()->fetch_assoc() ?: null;
    $stmt->close();

    if ($tournament === null) {
        throw new RuntimeException('Refusing summary: DartsAtlas tournament is not migrated to canonical PROD.');
    }

    $tournamentId = (int) $tournament['id'];
    if ($tournamentId !== $expectedTournamentId) {
        throw new RuntimeException("Refusing summary: canonical tournament id {$tournamentId} does not match fixture {$expectedTournamentId}.");
    }
    if ((string) $tournament['status'] !== 'completed' || empty($tournament['end_at'])) {
        throw new RuntimeException('Refusing summary: canonical PROD tournament is not completed.');
    }
    if ((int) $tournament['player_count'] < 2 || (int) $tournament['match_count'] < 1) {
        throw new RuntimeException('Refusing summary: canonical PROD tournament has no complete migrated result set.');
    }

    $stmt = $db->prepare(
        "INSERT INTO \`{$prefix}tournament_summaries\`
           (tournament_id,title,body_text,status,published_at,created_by_user_account_id,updated_by_user_account_id)
         VALUES (?,?,?,'published',NOW(),NULL,NULL)
         ON DUPLICATE KEY UPDATE
           title=VALUES(title),
           body_text=VALUES(body_text),
           status='published',
           published_at=COALESCE(published_at,NOW()),
           updated_by_user_account_id=NULL,
           updated_at=NOW()"
    );
    $stmt->bind_param('iss', $tournamentId, $title, $body);
    $stmt->execute();
    $stmt->close();

    $verify = $db->prepare(
        "SELECT title,body_text,status,published_at
           FROM \`{$prefix}tournament_summaries\`
          WHERE tournament_id=?
          LIMIT 1"
    );
    $verify->bind_param('i', $tournamentId);
    $verify->execute();
    $saved = $verify->get_result()->fetch_assoc() ?: null;
    $verify->close();

    if (
        $saved === null
        || (string) $saved['title'] !== $title
        || (string) $saved['body_text'] !== $body
        || (string) $saved['status'] !== 'published'
        || empty($saved['published_at'])
    ) {
        throw new RuntimeException('PROD summary verification failed.');
    }

    $db->commit();
    fwrite(
        STDOUT,
        "MIGRATED_PROD_SUMMARY_PUBLISHED=yes tournament_id={$tournamentId} external_id={$externalId} players="
        . (int) $tournament['player_count']
        . " matches="
        . (int) $tournament['match_count']
        . "\n"
    );
} catch (Throwable $error) {
    $db->rollback();
    throw $error;
}
