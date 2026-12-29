<?php
declare(strict_types=1);

/**
 * New production-only counterpart to migrations 0090–0092, 0095–0096.
 * Existing TEST migration history is unchanged. No TEST data or subscription
 * keys are copied; all enabling preferences default off.
 */
return static function (mysqli $db, string $prefix): void {
    if ($prefix !== 'bd_prod_') return;
    // Production counterpart to 0090_test_match_projection_jobs.php
    $db->query("CREATE TABLE IF NOT EXISTS bd_prod_match_projection_jobs (
        match_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
        tournament_id BIGINT UNSIGNED NOT NULL,
        revision BIGINT UNSIGNED NOT NULL DEFAULT 1,
        status ENUM('pending','completed','failed') NOT NULL DEFAULT 'pending',
        attempts INT UNSIGNED NOT NULL DEFAULT 0,
        next_attempt_at DATETIME(6) NOT NULL,
        updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
        last_error VARCHAR(255) NULL,
        KEY idx_projection_due (status,next_attempt_at,match_id),
        KEY idx_projection_tournament (tournament_id)
    ) ENGINE=InnoDB");
    $db->query("CREATE TABLE IF NOT EXISTS bd_prod_maintenance_runs (
        run_day DATE NOT NULL PRIMARY KEY,
        completed_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
        audit_json JSON NOT NULL
    ) ENGINE=InnoDB");

    // Production counterpart to 0091_test_push_preferences.php
    $db->query("CREATE TABLE IF NOT EXISTS bd_prod_push_preferences (
        user_account_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
        dues TINYINT(1) NOT NULL DEFAULT 0,
        registration TINYINT(1) NOT NULL DEFAULT 0,
        last_test_at DATETIME NULL
    ) ENGINE=InnoDB");
    $db->query("CREATE TABLE IF NOT EXISTS bd_prod_push_subscriptions (
        endpoint_hash CHAR(64) NOT NULL PRIMARY KEY,
        user_account_id BIGINT UNSIGNED NOT NULL,
        subscription_json JSON NOT NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_push_user (user_account_id)
    ) ENGINE=InnoDB");
    $db->query("CREATE TABLE IF NOT EXISTS bd_prod_push_vapid (
        id TINYINT UNSIGNED PRIMARY KEY, public_key VARCHAR(128) NOT NULL, private_key VARCHAR(128) NOT NULL
    ) ENGINE=InnoDB");

    // Production counterpart to 0092_test_push_delivery_log.php
    $db->query("CREATE TABLE IF NOT EXISTS bd_prod_push_delivery_log (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        user_account_id BIGINT UNSIGNED NOT NULL,
        notification_type ENUM('dues','registration') NOT NULL,
        status ENUM('pending','accepted','failed','unknown') NOT NULL DEFAULT 'pending',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        finished_at DATETIME NULL,
        KEY idx_push_log_user_type (user_account_id,notification_type,status)
    ) ENGINE=InnoDB");

    // Production counterpart to 0095_test_geofence.php
    $db->query("CREATE TABLE IF NOT EXISTS bd_prod_geofence_venues (club_id BIGINT UNSIGNED PRIMARY KEY,latitude DECIMAL(10,7) NOT NULL,longitude DECIMAL(10,7) NOT NULL,radius_meters SMALLINT UNSIGNED NOT NULL DEFAULT 100) ENGINE=InnoDB");
 $db->query("CREATE TABLE IF NOT EXISTS bd_prod_tournament_geofence (tournament_id BIGINT UNSIGNED PRIMARY KEY,enabled TINYINT(1) NOT NULL DEFAULT 0,CONSTRAINT fk_bd_prod_geofence_tournament FOREIGN KEY(tournament_id) REFERENCES bd_prod_tournaments(id) ON DELETE CASCADE) ENGINE=InnoDB");
 // Preserve the existing production enum and data.
 $column=$db->query("SHOW COLUMNS FROM bd_prod_tournament_players LIKE 'checkin_source'")->fetch_assoc();
 $type=strtolower((string)($column['Type']??''));
 if(!str_contains($type,"'player_geolocation'")){
   if(!preg_match("/^enum\\('[a-z_]+(?:','[a-z_]+)*'\\)$/D",$type))throw new RuntimeException('Unexpected checkin_source schema');
   $newType=substr($type,0,-1).",'player_geolocation')";
   $db->query("ALTER TABLE bd_prod_tournament_players MODIFY COLUMN checkin_source {$newType} DEFAULT NULL");
 }

    // Production counterpart to 0096_test_venues.php
    $db->query("CREATE TABLE IF NOT EXISTS bd_prod_venues (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,club_id BIGINT UNSIGNED NOT NULL,name VARCHAR(120) NOT NULL,address VARCHAR(255) NOT NULL,kind ENUM('permanent','temporary') NOT NULL DEFAULT 'permanent',default_club_id BIGINT UNSIGNED DEFAULT NULL UNIQUE,latitude DECIMAL(10,7) DEFAULT NULL,longitude DECIMAL(10,7) DEFAULT NULL,radius_meters SMALLINT UNSIGNED NOT NULL DEFAULT 100,archived TINYINT(1) NOT NULL DEFAULT 0,KEY idx_venue_club(club_id),FOREIGN KEY(club_id) REFERENCES bd_prod_clubs(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
 $db->query("INSERT IGNORE INTO bd_prod_venues(club_id,name,address,kind,default_club_id,latitude,longitude,radius_meters) SELECT c.id,'Blindleia klubblokaler','Storgata 18B, 4790 Lillesand','permanent',c.id,g.latitude,g.longitude,COALESCE(g.radius_meters,100) FROM bd_prod_clubs c LEFT JOIN bd_prod_geofence_venues g ON g.club_id=c.id WHERE c.slug='blindleia-dartklubb' OR g.club_id IS NOT NULL");
 $db->query("CREATE TABLE IF NOT EXISTS bd_prod_tournament_venues (tournament_id BIGINT UNSIGNED PRIMARY KEY,venue_id BIGINT UNSIGNED NOT NULL,FOREIGN KEY(tournament_id) REFERENCES bd_prod_tournaments(id) ON DELETE CASCADE,FOREIGN KEY(venue_id) REFERENCES bd_prod_venues(id)) ENGINE=InnoDB");
 $db->query("INSERT IGNORE INTO bd_prod_tournament_venues(tournament_id,venue_id) SELECT t.id,v.id FROM bd_prod_tournaments t JOIN bd_prod_venues v ON v.default_club_id=t.club_id JOIN bd_prod_tournament_geofence g ON g.tournament_id=t.id");
 $db->query("CREATE TABLE IF NOT EXISTS bd_prod_kiosk_home_venues (kiosk_id BIGINT UNSIGNED PRIMARY KEY,venue_id BIGINT UNSIGNED NOT NULL,FOREIGN KEY(kiosk_id) REFERENCES bd_prod_kiosks(id) ON DELETE CASCADE,FOREIGN KEY(venue_id) REFERENCES bd_prod_venues(id)) ENGINE=InnoDB");
 $db->query("INSERT IGNORE INTO bd_prod_kiosk_home_venues(kiosk_id,venue_id) SELECT k.id,v.id FROM bd_prod_kiosks k JOIN bd_prod_venues v ON v.default_club_id=k.club_id");
};
