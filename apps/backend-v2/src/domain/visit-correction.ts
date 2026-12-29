import { evaluateVisit } from "./dart501.js";
import { DomainValidationError } from "./errors.js";
import type { EvaluatedVisit } from "../contracts/scoring.js";

type Row = Record<string,unknown>;
/** Replay only the affected player's visits in this leg. Keep visit IDs,
 * other players, timestamps and checkout boundaries unchanged. */
export function planVisitCorrection(startScore:number, rows:readonly Row[], targetId:string, score:number): {id:string;evaluation:EvaluatedVisit}[] {
  const target=rows.find(row=>String(row.id)===targetId);
  if (!target) throw new DomainValidationError("correction_stale","Kastet finnes ikke lenger.",409);
  const player=String(target.player_id);
  let remaining=startScore;
  let selected=false;
  const changes:{id:string;evaluation:EvaluatedVisit}[]=[];
  const boundary=()=>new DomainValidationError("correction_changes_checkout","Korrigeringen endrer avslutningen av legget. Angre avslutningen først, og registrer kastet på nytt.",409);
  for (const row of rows) {
    if (String(row.player_id)!==player) continue;
    const isTarget=String(row.id)===targetId;
    if (isTarget) selected=true;
    if (!selected) {remaining=Number(row.remaining_after);continue;}
    const oldCheckout=Number(row.is_bust)===0 && Number(row.remaining_after)===0;
    const dartsUsed=Number(row.darts_used);
    let evaluation:EvaluatedVisit;
    if (!isTarget && row.input_mode==="per_dart") {
      const darts=typeof row.darts_json==="string"?JSON.parse(row.darts_json):row.darts_json;
      if (!Array.isArray(darts)||darts.length!==dartsUsed) throw new DomainValidationError("correction_incomplete_darts","En senere registrering mangler fullstendige piler. Angre kastene først.",409);
      evaluation=evaluateVisit(remaining,{input_mode:"per_dart",darts,darts_used:dartsUsed});
    } else {
      evaluation=evaluateVisit(remaining,{input_mode:"sum",score:isTarget?score:Number(row.score),darts_used:dartsUsed});
    }
    if (evaluation.is_checkout!==oldCheckout) throw boundary();
    changes.push({id:String(row.id),evaluation});
    remaining=evaluation.remaining_after;
  }
  return changes;
}
