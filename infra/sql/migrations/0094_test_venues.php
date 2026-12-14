<?php
declare(strict_types=1);
return static function(mysqli $db,string $prefix):void{
 if($prefix!=='bd_test_')return;
 $db->query("CREATE TABLE IF NOT EXISTS bd_test_venues (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,club_id BIGINT UNSIGNED NOT NULL,name VARCHAR(120) NOT NULL,address VARCHAR(255) NOT NULL,kind ENUM('permanent','temporary') NOT NULL DEFAULT 'permanent',default_club_id BIGINT UNSIGNED DEFAULT NULL UNIQUE,latitude DECIMAL(10,7) DEFAULT NULL,longitude DECIMAL(10,7) DEFAULT NULL,radius_meters SMALLINT UNSIGNED NOT NULL DEFAULT 100,archived TINYINT(1) NOT NULL DEFAULT 0,KEY idx_venue_club(club_id),FOREIGN KEY(club_id) REFERENCES bd_test_clubs(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
 $db->query("INSERT IGNORE INTO bd_test_venues(club_id,name,address,kind,default_club_id,latitude,longitude,radius_meters) SELECT c.id,'Blindleia klubblokaler','Storgata 18B, 4790 Lillesand','permanent',c.id,g.latitude,g.longitude,COALESCE(g.radius_meters,100) FROM bd_test_clubs c LEFT JOIN bd_test_geofence_venues g ON g.club_id=c.id WHERE c.slug='blindleia-dartklubb' OR g.club_id IS NOT NULL");
 $db->query("CREATE TABLE IF NOT EXISTS bd_test_tournament_venues (tournament_id BIGINT UNSIGNED PRIMARY KEY,venue_id BIGINT UNSIGNED NOT NULL,FOREIGN KEY(tournament_id) REFERENCES bd_test_tournaments(id) ON DELETE CASCADE,FOREIGN KEY(venue_id) REFERENCES bd_test_venues(id)) ENGINE=InnoDB");
 $db->query("INSERT IGNORE INTO bd_test_tournament_venues(tournament_id,venue_id) SELECT t.id,v.id FROM bd_test_tournaments t JOIN bd_test_venues v ON v.default_club_id=t.club_id JOIN bd_test_tournament_geofence g ON g.tournament_id=t.id");
 $db->query("CREATE TABLE IF NOT EXISTS bd_test_kiosk_home_venues (kiosk_id BIGINT UNSIGNED PRIMARY KEY,venue_id BIGINT UNSIGNED NOT NULL,FOREIGN KEY(kiosk_id) REFERENCES bd_test_kiosks(id) ON DELETE CASCADE,FOREIGN KEY(venue_id) REFERENCES bd_test_venues(id)) ENGINE=InnoDB");
 $db->query("INSERT IGNORE INTO bd_test_kiosk_home_venues(kiosk_id,venue_id) SELECT k.id,v.id FROM bd_test_kiosks k JOIN bd_test_venues v ON v.default_club_id=k.club_id");
};
