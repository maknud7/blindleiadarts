import { DomainValidationError } from "../domain/errors.js";
import type { SqlExecutor, QueryResultRow } from "./contracts.js";
type RuntimePrefix = "bd_test_" | "bd_prod_";
function runtimePrefix(prefix: string): RuntimePrefix {
  if (prefix !== "bd_test_" && prefix !== "bd_prod_") throw new Error("Invalid geofence runtime prefix");
  return prefix;
}
type Fence={enabled:number;configured:boolean;address:string;radius:number;latitude:number|null;longitude:number|null;clubId:string;status:string;slug:string;venueId:string|null;venueName:string};
function fail(code:string,message:string,status=422):never{throw new DomainValidationError(code,message,status);}
export function parsePosition(raw:unknown):{latitude:number;longitude:number;accuracy:number}{
  if(!raw||typeof raw!=="object")return fail("location_required","Posisjon mangler.");
  const p=raw as Record<string,unknown>;
  const {latitude,longitude,accuracy}=p;
  if(typeof latitude!=="number"||!Number.isFinite(latitude)||Math.abs(latitude)>90||typeof longitude!=="number"||!Number.isFinite(longitude)||Math.abs(longitude)>180||typeof accuracy!=="number"||!Number.isFinite(accuracy)||accuracy<=0||accuracy>50)return fail("location_inaccurate","GPS-posisjonen er for unøyaktig. Prøv på nytt eller bruk innsjekk-kode.");
  return {latitude,longitude,accuracy};
}
export function distanceMeters(a:{latitude:number;longitude:number},b:{latitude:number;longitude:number}):number{
  const rad=Math.PI/180;
  const h=Math.sin((b.latitude-a.latitude)*rad/2)**2+Math.cos(a.latitude*rad)*Math.cos(b.latitude*rad)*Math.sin((b.longitude-a.longitude)*rad/2)**2;
  return 2*6371000*Math.asin(Math.sqrt(Math.max(0,Math.min(1,h))));
}
export function verifyGeofence(fence:Fence|null,raw:unknown):void{
  if(!fence||!fence.enabled||!fence.configured||fence.status!=="draft"||fence.latitude===null||fence.longitude===null)return fail("geofence_disabled","GPS-innsjekk er ikke aktivert for denne turneringen.",409);
  const p=parsePosition(raw);
  if(distanceMeters({latitude:fence.latitude,longitude:fence.longitude},p)+p.accuracy>fence.radius)return fail("outside_geofence","Posisjonen er utenfor sonen eller for usikker. Prøv på nytt eller bruk innsjekk-kode.",409);
}
export async function getGeofence(db:SqlExecutor,id:string,scope: string = "bd_test_"):Promise<Fence|null>{
  const prefix=runtimePrefix(scope);
  const row=(await db.query<QueryResultRow>(`SELECT t.club_id,t.status,c.slug,v.id AS venue_id,v.name AS venue_name,v.address,v.latitude,v.longitude,v.radius_meters,COALESCE(g.enabled,0) AS enabled FROM ${prefix}tournaments t JOIN ${prefix}clubs c ON c.id=t.club_id LEFT JOIN ${prefix}tournament_venues tv ON tv.tournament_id=t.id LEFT JOIN ${prefix}venues dv ON dv.default_club_id=t.club_id AND dv.archived=0 LEFT JOIN ${prefix}venues v ON v.id=COALESCE(tv.venue_id,dv.id) AND v.club_id=t.club_id AND v.archived=0 LEFT JOIN ${prefix}tournament_geofence g ON g.tournament_id=t.id WHERE t.id=?`,[id]))[0];
  if(!row)return null;
  const latitude=row.latitude==null?null:Number(row.latitude),longitude=row.longitude==null?null:Number(row.longitude);
  return {clubId:String(row.club_id),status:String(row.status),slug:String(row.slug),enabled:Number(row.enabled),configured:latitude!==null&&longitude!==null&&Number.isFinite(latitude)&&Number.isFinite(longitude),address:String(row.address??""),radius:Number(row.radius_meters??100),latitude,longitude,venueId:row.venue_id==null?null:String(row.venue_id),venueName:String(row.venue_name??"")};
}
export function geofenceSummary(f:Fence|null){return {address:f?.address??"",venue_id:f?.venueId??null,venue_name:f?.venueName??"",configured:!!f?.configured,enabled:f?.enabled===1,radius_meters:f?.radius??100,available:f?.status==="draft"};}
export async function venueSettings(db:SqlExecutor,id:string,scope: string = "bd_test_"){
  const prefix=runtimePrefix(scope);
  const f=await getGeofence(db,id,prefix);if(!f)return null;
  const venues=await db.query<QueryResultRow>(`SELECT id,name,address,kind,(default_club_id IS NOT NULL) AS is_default,latitude IS NOT NULL AND longitude IS NOT NULL AS configured,radius_meters FROM ${prefix}venues WHERE club_id=? AND archived=0 ORDER BY default_club_id IS NULL,name`,[f.clubId]);
  const equipment=await db.query<QueryResultRow>(`SELECT k.id,k.name,k.board_number,hv.name AS home_venue,CASE WHEN tk.kiosk_id IS NOT NULL THEN 1 ELSE 0 END AS selected FROM ${prefix}kiosks k LEFT JOIN ${prefix}kiosk_home_venues kh ON kh.kiosk_id=k.id LEFT JOIN ${prefix}venues hv ON hv.id=kh.venue_id AND hv.club_id=k.club_id LEFT JOIN ${prefix}tournament_kiosks tk ON tk.kiosk_id=k.id AND tk.tournament_id=? WHERE k.club_id=? AND k.is_active=1 ORDER BY k.board_number`,[id,f.clubId]);
  return {...geofenceSummary(f),venues,equipment};
}
function boundedText(v:unknown,max:number,label:string){if(typeof v!=="string"||!v.trim()||v.trim().length>max)return fail("invalid_venue",label+" mangler eller er for langt.");return v.trim();}
export async function saveGeofence(db:SqlExecutor,id:string,clubId:string,body:Record<string,unknown>,scope: string = "bd_test_"):Promise<Fence|null>{
  const prefix=runtimePrefix(scope);
  const f=await getGeofence(db,id,prefix);
  if(!f||f.clubId!==clubId||f.status!=="draft")return fail("geofence_unavailable","Kun åpne turneringer kan konfigureres.",409);
  if(typeof body.enabled!=="boolean")return fail("invalid_setting","Velg om GPS-innsjekk skal være aktiv.");
  const radius=body.radius_meters;
  if(radius!==undefined&&(typeof radius!=="number"||!Number.isInteger(radius)||radius<50||radius>250))return fail("invalid_radius","Radius må være mellom 50 og 250 meter.");
  let venueId=body.venue_id===undefined?f.venueId:String(body.venue_id);
  if(body.new_venue!==undefined){
    if(!body.new_venue||typeof body.new_venue!=="object"||Array.isArray(body.new_venue))return fail("invalid_venue","Ugyldig spillested.");
    const v=body.new_venue as Record<string,unknown>;
    const name=boundedText(v.name,120,"Navn"),address=boundedText(v.address,255,"Adresse");
    if(v.kind!=="permanent"&&v.kind!=="temporary")return fail("invalid_venue","Velg type spillested.");
    const result=await db.execute(`INSERT INTO ${prefix}venues(club_id,name,address,kind) VALUES (?,?,?,?)`,[clubId,name,address,v.kind]);
    venueId=String(result.insertId??"");
  }
  if(!venueId||!/^[1-9][0-9]*$/.test(venueId))return fail("invalid_venue","Velg spillested.");
  const venue=(await db.query<QueryResultRow>(`SELECT id,latitude,longitude FROM ${prefix}venues WHERE id=? AND club_id=? AND archived=0`,[venueId,clubId]))[0];
  if(!venue)return fail("invalid_venue","Spillestedet tilhører ikke klubben.",404);
  if(body.venue_position!==undefined){
    if(body.confirm_at_venue!==true)return fail("venue_confirmation_required","Bekreft at du står på valgt spillested.");
    const p=parsePosition(body.venue_position);
    const capturedRadius=radius??100;
    await db.execute(`UPDATE ${prefix}venues SET latitude=?,longitude=?,radius_meters=? WHERE id=? AND club_id=?`,[p.latitude,p.longitude,capturedRadius,venueId,clubId]);
  }else{
    if(body.enabled&&(venue.latitude==null||venue.longitude==null))return fail("venue_not_configured","Bekreft først posisjonen på valgt spillested.");
    if(radius!==undefined)await db.execute(`UPDATE ${prefix}venues SET radius_meters=? WHERE id=? AND club_id=?`,[radius,venueId,clubId]);
  }
  await db.execute(`INSERT INTO ${prefix}tournament_venues(tournament_id,venue_id) VALUES (?,?) ON DUPLICATE KEY UPDATE venue_id=VALUES(venue_id)`,[id,venueId]);
  await db.execute(`INSERT INTO ${prefix}tournament_geofence(tournament_id,enabled) VALUES (?,?) ON DUPLICATE KEY UPDATE enabled=VALUES(enabled)`,[id,body.enabled?1:0]);
  return getGeofence(db,id,prefix);
}

