<?php
declare(strict_types=1);
mysqli_report(MYSQLI_REPORT_ERROR | MYSQLI_REPORT_STRICT);
$db = new mysqli(getenv('DB_HOST'), getenv('DB_USERNAME'), getenv('DB_PASSWORD'), getenv('DB_NAME'), (int)(getenv('DB_PORT') ?: 3306));
$db->set_charset('utf8mb4');
$db->query("SET TRANSACTION READ ONLY");
$db->begin_transaction();
try {
    $club = $db->query("SELECT id FROM bd_prod_clubs WHERE slug='blindleia-dartklubb'")->fetch_all(MYSQLI_ASSOC);
    if (count($club)!==1) throw new RuntimeException('Expected exactly one production club.');
    $clubId=(int)$club[0]['id'];
    $self = $db->query("SELECT DISTINCT m.id FROM medlemmer m INNER JOIN bd_prod_user_accounts u ON u.member_id=m.id INNER JOIN bd_prod_players p ON p.member_id=m.id AND p.club_id={$clubId} WHERE LOWER(TRIM(m.navn)) IN ('magnus knudsen','magnus nicolai flørenæs knudsen','magnus flørenæs knudsen','magnus nicolai knudsen')")->fetch_all(MYSQLI_ASSOC);
    if(count($self)!==1) {
        echo "SELF_IDENTITY_NOT_UNIQUE count=".count($self).PHP_EOL;
        exit(2);
    }
    $selfId=(int)$self[0]['id'];
    foreach ([1,7,30] as $days) {
        $sql="SELECT COUNT(DISTINCT u.member_id) AS other_members,
                     COUNT(DISTINCT CASE WHEN ae.surface='player' THEN u.member_id END) AS other_player_members,
                     COUNT(*) AS other_events, MAX(ae.occurred_at) AS last_other_activity
                FROM bd_prod_activity_events ae
                INNER JOIN bd_prod_user_accounts u ON u.id=ae.user_account_id
                WHERE ae.club_id={$clubId}
                  AND ae.auth_session_id IS NOT NULL
                  AND ae.surface IN ('player','admin','site','live','onboarding')
                  AND ae.event_name IN ('page_view','navigation','action','form_submit')
                  AND ae.occurred_at BETWEEN DATE_SUB(NOW(), INTERVAL {$days} DAY) AND NOW()
                  AND u.member_id IS NOT NULL AND u.member_id<>{$selfId}
                  AND EXISTS(SELECT 1 FROM bd_prod_players p WHERE p.club_id={$clubId} AND p.member_id=u.member_id)";
        $row=$db->query($sql)->fetch_assoc();
        echo 'USAGE_AGGREGATE '.json_encode(['days'=>$days]+$row, JSON_UNESCAPED_UNICODE|JSON_THROW_ON_ERROR).PHP_EOL;
    }
} finally {
    $db->rollback();
    $db->close();
}
