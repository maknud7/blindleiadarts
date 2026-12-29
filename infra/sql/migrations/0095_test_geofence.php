<?php
declare(strict_types=1);
return static function(mysqli $db,string $prefix):void{
 if($prefix!=='bd_test_')return;
 $db->query("CREATE TABLE IF NOT EXISTS bd_test_geofence_venues (club_id BIGINT UNSIGNED PRIMARY KEY,latitude DECIMAL(10,7) NOT NULL,longitude DECIMAL(10,7) NOT NULL,radius_meters SMALLINT UNSIGNED NOT NULL DEFAULT 100) ENGINE=InnoDB");
 $db->query("CREATE TABLE IF NOT EXISTS bd_test_tournament_geofence (tournament_id BIGINT UNSIGNED PRIMARY KEY,enabled TINYINT(1) NOT NULL DEFAULT 0,CONSTRAINT fk_bd_test_geofence_tournament FOREIGN KEY(tournament_id) REFERENCES bd_test_tournaments(id) ON DELETE CASCADE) ENGINE=InnoDB");
 // This version also runs on TEST databases where the original feature migration
 // was applied under a different number. Preserve the existing enum and data.
 $column=$db->query("SHOW COLUMNS FROM bd_test_tournament_players LIKE 'checkin_source'")->fetch_assoc();
 $type=strtolower((string)($column['Type']??''));
 if(!str_contains($type,"'player_geolocation'")){
   if(!preg_match("/^enum\\('[a-z_]+(?:','[a-z_]+)*'\\)$/D",$type))throw new RuntimeException('Unexpected checkin_source schema');
   $newType=substr($type,0,-1).",'player_geolocation')";
   $db->query("ALTER TABLE bd_test_tournament_players MODIFY COLUMN checkin_source {$newType} DEFAULT NULL");
 }
};
