<?php
declare(strict_types=1);
// Disposable local fixture only; cannot be pointed at a deployed database.
$db=new mysqli('127.0.0.1','root','geofence-ci','geofence_ci',33306);
mysqli_report(MYSQLI_REPORT_ERROR|MYSQLI_REPORT_STRICT);
function check(bool $ok,string $message):void {if(!$ok)throw new RuntimeException($message);}
foreach([
 "CREATE TABLE bd_test_clubs (id BIGINT UNSIGNED PRIMARY KEY,slug VARCHAR(120)) ENGINE=InnoDB",
 "CREATE TABLE bd_test_tournaments (id BIGINT UNSIGNED PRIMARY KEY,club_id BIGINT UNSIGNED NOT NULL) ENGINE=InnoDB",
 "CREATE TABLE bd_test_kiosks (id BIGINT UNSIGNED PRIMARY KEY,club_id BIGINT UNSIGNED NOT NULL) ENGINE=InnoDB",
 "CREATE TABLE bd_test_tournament_players (id BIGINT UNSIGNED PRIMARY KEY,checkin_source ENUM('player_code','admin_override','admin_guest','legacy') DEFAULT NULL) ENGINE=InnoDB",
 "INSERT INTO bd_test_clubs VALUES (1,'blindleia-dartklubb')",
 "INSERT INTO bd_test_tournaments VALUES (2,1)",
 "INSERT INTO bd_test_kiosks VALUES (3,1)",
 "INSERT INTO bd_test_tournament_players VALUES (4,'admin_guest')"
] as $sql)$db->query($sql);
$geo=require __DIR__.'/../migrations/0095_test_geofence.php';
$venues=require __DIR__.'/../migrations/0096_test_venues.php';
$geo($db,'bd_prod_');$venues($db,'bd_prod_');
check($db->query("SHOW TABLES LIKE 'bd_test_venues'")->num_rows===0,'PROD no-op failed');
$geo($db,'bd_test_');$venues($db,'bd_test_');
$db->query("UPDATE bd_test_tournament_players SET checkin_source='player_geolocation' WHERE id=4");
$db->query("UPDATE bd_test_venues SET latitude=58,longitude=8,radius_meters=75 WHERE default_club_id=1");
$db->query("INSERT INTO bd_test_tournament_geofence VALUES (2,1)");
$geo($db,'bd_test_');$venues($db,'bd_test_');
$row=$db->query("SELECT latitude,radius_meters FROM bd_test_venues WHERE default_club_id=1")->fetch_assoc();
check((float)$row['latitude']===58.0&&(int)$row['radius_meters']===75,'Existing venue was overwritten');
check($db->query("SELECT checkin_source FROM bd_test_tournament_players WHERE id=4")->fetch_assoc()['checkin_source']==='player_geolocation','Check-in source lost');
check($db->query("SELECT venue_id FROM bd_test_tournament_venues WHERE tournament_id=2")->num_rows===1,'Tournament mapping missing');
check($db->query("SELECT venue_id FROM bd_test_kiosk_home_venues WHERE kiosk_id=3")->num_rows===1,'Equipment mapping missing');
check((int)$db->query("SELECT COUNT(*) AS n FROM bd_test_venues")->fetch_assoc()['n']===1,'Duplicate venue');
echo "Geofence migrations: TEST-only, repeatable, preserve existing data and mappings.\n";
