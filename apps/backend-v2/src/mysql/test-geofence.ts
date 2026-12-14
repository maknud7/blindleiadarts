import { DomainValidationError } from "../domain/errors.js";
import type { SqlExecutor, QueryResultRow } from "./contracts.js";
const ADDRESS="Storgata 18B, 4790 Lillesand";
type Fence={enabled:number;configured:boolean;address:string;radius:number;latitude:number|null;longitude:number|null;clubId:string;status:string;slug:string};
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
  if(!fence||!fence.enabled||!fence.configured||fence.status!=="draft"||fence.slug!=="blindleia-dartklubb"||fence.latitude===null||fence.longitude===null)return fail("geofence_disabled","GPS-innsjekk er ikke aktivert for denne turneringen.",409);
  const p=parsePosition(raw);
  if(distanceMeters({latitude:fence.latitude,longitude:fence.longitude},p)+p.accuracy>fence.radius)return fail("outside_geofence","Posisjonen er utenfor sonen eller for usikker. Prøv på nytt eller bruk innsjekk-kode.",409);
}
export async function getGeofence(db:SqlExecutor,id:string):Promise<Fence|null>{
  const row=(await db.query<QueryResultRow>("SELECT t.club_id,t.status,c.slug,v.latitude,v.longitude,v.radius_meters,COALESCE(g.enabled,0) AS enabled FROM bd_test_tournaments t JOIN bd_test_clubs c ON c.id=t.club_id LEFT JOIN bd_test_geofence_venues v ON v.club_id=t.club_id LEFT JOIN bd_test_tournament_geofence g ON g.tournament_id=t.id WHERE t.id=?",[id]))[0];
  if(!row)return null;
  const latitude=row.latitude===null||row.latitude===undefined?null:Number(row.latitude),longitude=row.longitude===null||row.longitude===undefined?null:Number(row.longitude);
  return {clubId:String(row.club_id),status:String(row.status),slug:String(row.slug),enabled:Number(row.enabled),configured:latitude!==null&&longitude!==null&&Number.isFinite(latitude)&&Number.isFinite(longitude),address:ADDRESS,radius:Number(row.radius_meters??100),latitude,longitude};
}
export function geofenceSummary(f:Fence|null){return {address:ADDRESS,configured:!!f?.configured,enabled:f?.enabled===1,radius_meters:f?.radius??100,available:f?.slug==="blindleia-dartklubb"&&f.status==="draft"};}
export async function saveGeofence(db:SqlExecutor,id:string,clubId:string,body:Record<string,unknown>):Promise<Fence|null>{
  const f=await getGeofence(db,id);
  if(!f||f.clubId!==clubId||f.slug!=="blindleia-dartklubb"||f.status!=="draft")return fail("geofence_unavailable","Kun åpne TEST-turneringer i Blindleia kan konfigureres.",409);
  if(typeof body.enabled!=="boolean")return fail("invalid_setting","Velg om GPS-innsjekk skal være aktiv.");
  if(body.venue_position!==undefined){
    if(body.confirm_at_venue!==true)return fail("venue_confirmation_required","Bekreft at du står i klubblokalene.");
    const p=parsePosition(body.venue_position);
    const radius=body.radius_meters??100;
    if(typeof radius!=="number"||!Number.isInteger(radius)||radius<50||radius>250)return fail("invalid_radius","Radius må være mellom 50 og 250 meter.");
    await db.execute("INSERT INTO bd_test_geofence_venues(club_id,latitude,longitude,radius_meters) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE latitude=VALUES(latitude),longitude=VALUES(longitude),radius_meters=VALUES(radius_meters)",[clubId,p.latitude,p.longitude,radius]);
  }else if(body.enabled&&!f.configured)return fail("venue_not_configured","Bekreft først posisjonen i klubblokalene.");
  await db.execute("INSERT INTO bd_test_tournament_geofence(tournament_id,enabled) VALUES (?,?) ON DUPLICATE KEY UPDATE enabled=VALUES(enabled)",[id,body.enabled?1:0]);
  return getGeofence(db,id);
}
