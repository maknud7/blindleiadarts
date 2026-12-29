<?php
declare(strict_types=1);
mysqli_report(MYSQLI_REPORT_ERROR | MYSQLI_REPORT_STRICT);
$db=new mysqli('127.0.0.1','root','geofence-ci','geofence_ci',33306);
foreach ([
 "CREATE TABLE bd_prod_clubs (id BIGINT UNSIGNED PRIMARY KEY,slug VARCHAR(120)) ENGINE=InnoDB",
 "CREATE TABLE bd_prod_tournaments (id BIGINT UNSIGNED PRIMARY KEY,club_id BIGINT UNSIGNED NOT NULL) ENGINE=InnoDB",
 "CREATE TABLE bd_prod_kiosks (id BIGINT UNSIGNED PRIMARY KEY,club_id BIGINT UNSIGNED NOT NULL) ENGINE=InnoDB",
 "CREATE TABLE bd_prod_tournament_players (id BIGINT UNSIGNED PRIMARY KEY,checkin_source ENUM('player_code','admin_override','admin_guest','legacy') DEFAULT NULL) ENGINE=InnoDB",
 "INSERT INTO bd_prod_clubs VALUES (101,'blindleia-dartklubb')",
 "INSERT INTO bd_prod_tournaments VALUES (102,101)",
 "INSERT INTO bd_prod_kiosks VALUES (103,101)",
 "INSERT INTO bd_prod_tournament_players VALUES (104,'admin_guest')",
] as $sql) $db->query($sql);
function verify(bool $value,string $reason):void { if(!$value) throw new RuntimeException($reason); }
$migrate=require __DIR__.'/../migrations/0097_prod_runtime_feature_tables.php';
$migrate($db,'bd_test_');
verify($db->query("SHOW TABLES LIKE 'bd_prod_push_preferences'")->num_rows===0,'TEST must not create PROD tables');
$migrate($db,'bd_prod_');
verify($db->query("SELECT COUNT(*) AS n FROM bd_prod_push_subscriptions")->fetch_assoc()['n']==0,'No test subscriptions copied');
verify($db->query("SELECT COUNT(*) AS n FROM bd_prod_match_projection_jobs")->fetch_assoc()['n']==0,'No historical jobs scheduled');
verify($db->query("SELECT COUNT(*) AS n FROM bd_prod_tournament_geofence")->fetch_assoc()['n']==0,'No GPS auto-enable');
verify($db->query("SELECT latitude FROM bd_prod_venues WHERE default_club_id=101")->fetch_assoc()['latitude']===null,'No calibration copied');
$db->query("UPDATE bd_prod_tournament_players SET checkin_source='player_geolocation' WHERE id=104");
$db->query("INSERT INTO bd_prod_push_preferences(user_account_id,dues,registration) VALUES(109,1,0)");
$migrate($db,'bd_prod_');
verify($db->query("SELECT checkin_source FROM bd_prod_tournament_players WHERE id=104")->fetch_assoc()['checkin_source']==='player_geolocation','Existing GPS source must survive retry');
verify($db->query("SELECT dues FROM bd_prod_push_preferences WHERE user_account_id=109")->fetch_assoc()['dues']==1,'Preferences must survive retry');
verify($db->query("SELECT COUNT(*) AS n FROM bd_prod_venues")->fetch_assoc()['n']==1,'Venue initialization must be idempotent');
verify($db->query("SELECT COUNT(*) AS n FROM bd_prod_kiosk_home_venues")->fetch_assoc()['n']==1,'Board-home mapping missing');
echo "Production counterpart migration verified in disposable MySQL." . PHP_EOL;
