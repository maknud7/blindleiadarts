<?php
declare(strict_types=1);
mysqli_report(MYSQLI_REPORT_ERROR|MYSQLI_REPORT_STRICT);
$db=new mysqli(getenv('DB_HOST'),getenv('DB_USERNAME'),getenv('DB_PASSWORD'),getenv('DB_NAME'),(int)(getenv('DB_PORT')?:3306));
$db->query("START TRANSACTION READ ONLY");
function getRows(mysqli $db,string $q): array {return $db->query($q)->fetch_all(MYSQLI_ASSOC);}
function present(mysqli $db,string $table,string $col):bool { return $db->query("SHOW COLUMNS FROM `$table` LIKE '$col'")->num_rows>0; }
function ts(mysqli $db,string $table,string $alias,array $options):string {foreach($options as $c)if(present($db,$table,$c))return "$alias.`$c`"; return 'NULL';}
$activity=ts($db,'bd_prod_visits','v',['updated_at','created_at','recorded_at','submitted_at']);
$matchUpdated=ts($db,'bd_prod_matches','m',['updated_at','completed_at','started_at','created_at']);
$matches="m.status IN ('pending','assigned','in_progress')";
echo "ACTIVE_TOURNAMENTS_DETAIL=".json_encode(getRows($db,"SELECT t.id,t.name,t.status,t.start_at,t.end_at,(SELECT COUNT(*) FROM bd_prod_matches m WHERE m.tournament_id=t.id AND $matches) AS open_matches,(SELECT MAX($activity) FROM bd_prod_visits v JOIN bd_prod_matches m ON m.id=v.match_id WHERE m.tournament_id=t.id) AS last_visit, NOW() AS db_now FROM bd_prod_tournaments t WHERE t.status IN ('ready','in_progress')"),JSON_UNESCAPED_UNICODE).PHP_EOL;
echo "ACTIVE_MATCHES_DETAIL=".json_encode(getRows($db,"SELECT m.id,m.tournament_id,m.status,m.kiosk_id,$matchUpdated AS last_match_update,k.last_seen_at AS kiosk_last_seen,(SELECT MAX($activity) FROM bd_prod_visits v WHERE v.match_id=m.id) AS last_visit FROM bd_prod_matches m LEFT JOIN bd_prod_kiosks k ON k.id=m.kiosk_id WHERE $matches ORDER BY m.tournament_id,m.id"),JSON_UNESCAPED_UNICODE).PHP_EOL;
$db->rollback();
