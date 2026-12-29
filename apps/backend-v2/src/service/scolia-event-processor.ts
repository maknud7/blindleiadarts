import { createHash } from "node:crypto";

import type { CanonicalScoringPort } from "../contracts/canonical-scoring.js";
import { asDbId, type VisitInput } from "../contracts/scoring.js";
import { evaluateVisit } from "../domain/dart501.js";
import { DomainValidationError } from "../domain/errors.js";
import { boolValue, mapScoliaSector } from "../domain/scolia.js";
import type {
  MySqlScoliaBridgeRepository,
  ScoliaEventRow,
  ScoliaVisitBuffer,
} from "../mysql/scolia-bridge-repository.js";

interface ScoliaDisconnectPort {
  markDisconnected(kioskIdInput: unknown, reasonInput: unknown): Promise<void>;
}

interface ScoliaCommandPort {
  queueCommand(
    clubIdInput: unknown,
    kioskIdInput: unknown,
    typeInput: unknown,
    payloadInput: unknown,
    userIdInput: unknown,
  ): Promise<Record<string, unknown>>;
}

export class ScoliaEventProcessor {
  private readonly boardTails = new Map<string, Promise<void>>();

  async withBoardOperation<T>(kioskId: unknown, work: () => Promise<T>): Promise<T> {
    const key = String(kioskId);
    const next = (this.boardTails.get(key) ?? Promise.resolve()).then(work);
    const tail = next.then(() => {}, () => {});
    this.boardTails.set(key, tail);
    try { return await next; } finally { if (this.boardTails.get(key) === tail) this.boardTails.delete(key); }
  }
  constructor(
    private readonly bridge: MySqlScoliaBridgeRepository,
    private readonly scoring: CanonicalScoringPort,
    private readonly disconnects: ScoliaDisconnectPort = bridge,
    private readonly commands: ScoliaCommandPort = bridge as unknown as ScoliaCommandPort,
  ) {}

  async drain(limitInput: unknown = 25, maxProcessingMs = 4000): Promise<Record<string, unknown>> {
    const limit = clampInt(limitInput, 1, 8, 8);
    const budgetMs = Math.min(5000, Math.max(100, maxProcessingMs));
    const events = await this.bridge.claimEvents(limit);
    if (events.length === 0) return { claimed: 0, processed: 0, failed: 0 };
    const startedAt = Date.now();

    const groups = new Map<string, ScoliaEventRow[]>();
    for (const event of events) {
      const group = groups.get(event.kiosk_id) ?? [];
      group.push(event);
      groups.set(event.kiosk_id, group);
    }

    let processed = 0;
    let failed = 0;
    const release: string[] = [];
    let budgetExhausted = false;
    for (const boardEvents of groups.values()) {
      let blocked = false;
      for (const event of boardEvents) {
        if (!budgetExhausted && Date.now() - startedAt >= budgetMs) budgetExhausted = true;
        if (blocked || budgetExhausted) {
          release.push(event.id);
          continue;
        }
        try {
          const result = await this.processEvent(event);
          await this.bridge.markEventProcessed(event.id, result.status, result.visit_id ?? null, result.meta ?? null);
          processed += 1;
        } catch (error) {
          console.error("scolia_event_processing_failed", {
            event_id: event.id,
            kiosk_id: event.kiosk_id,
            event_type: event.event_type,
            error: error instanceof Error ? error.message : String(error),
          });
          await this.bridge.markEventFailed(event, error);
          failed += 1;
          blocked = true;
        }
      }
    }
    if (release.length > 0) await this.bridge.releaseClaims(release);
    return { claimed: events.length, processed, failed };
  }

  async processEvent(event: ScoliaEventRow): Promise<{ status: string; visit_id?: string; meta?: Record<string, unknown> }> {
    return this.withBoardOperation(event.kiosk_id, () => this.processBoardEvent(event));
  }

  private async processBoardEvent(event: ScoliaEventRow): Promise<{ status: string; visit_id?: string; meta?: Record<string, unknown> }> {
    const type = event.event_type.toUpperCase();
    // Only real throws need the combined hot-path read; legacy queued events keep
    // their ordered behavior. New observational events are finalized at ingress.
    let throwState = type === "THROW_DETECTED" ? await this.bridge.readThrowState(event.kiosk_id) : null;
    const board = throwState ? throwState.board : await this.bridge.boardContext(event.kiosk_id);
    if (!board) throw new DomainValidationError("scolia_board_not_found", "Scolia-boardet finnes ikke lenger.", 404);
    const message = event.payload;
    const payload = recordOrEmpty(message.payload);

    if (type === "BRIDGE_CONNECTED") {
      await this.bridge.bridgeHeartbeat(event.kiosk_id, "connected");
      return { status: "processed", meta: { connection: "connected" } };
    }
    if (type === "BRIDGE_DISCONNECTED") {
      const reason = stringValue(payload.reason ?? message.reason) || "Scolia WebSocket disconnected";
      await this.disconnects.markDisconnected(event.kiosk_id, reason);
      return { status: "processed", meta: { connection: "disconnected" } };
    }
    if (type === "BRIDGE_ERROR") {
      const reason = stringValue(payload.error ?? message.error) || "Ukjent bridge-feil";
      await this.disconnects.markDisconnected(event.kiosk_id, reason);
      await this.bridge.recordIncident(event.club_id, event.kiosk_id, event.match_id, "error", "bridge_error", "Scolia Bridge rapporterte en feil", reason);
      return { status: "processed", meta: { bridge_error: reason } };
    }

    if (board.mode === "off") return { status: "ignored", meta: { reason: "scolia_disabled_for_board" } };

    if (type === "HELLO_CLIENT") {
      await this.bridge.updateRuntimeStatus(event.kiosk_id, payload);
      return { status: "processed", meta: { hello: true } };
    }
    if (["SBC_STATUS", "SBC_STATUS_CHANGED", "SBC_BOARD_AVAILABILITY_CHANGED"].includes(type)) {
      await this.bridge.updateRuntimeStatus(event.kiosk_id, payload);
      return { status: "processed", meta: { status_update: true, status_type: type } };
    }
    if (type === "TAKEOUT_STARTED") {
      await this.bridge.updateRuntimeStatus(event.kiosk_id, { ...payload, boardPhase: "Takeout" });
      return { status: "processed", meta: { takeout_started: true } };
    }
    if (type === "TAKEOUT_FINISHED") {
      const falseTakeout = boolValue(payload.falseTakeout ?? payload.false_takeout ?? false);
      await this.bridge.updateRuntimeStatus(event.kiosk_id, { ...payload, boardPhase: falseTakeout ? "Takeout" : "Throw" });
      if (falseTakeout) return { status: "processed", meta: { false_takeout: true } };
      if (board.fallback_active === 1 || board.needs_reconciliation === 1) return { status: "ignored", meta: { reason: "manual_fallback_or_reconciliation" } };
      const buffer = await this.bridge.getVisitBuffer(event.kiosk_id);
      const result = buffer && buffer.darts.length > 0 ? await this.finalizeBuffer(event.kiosk_id, buffer) : null;
      await this.bridge.setTurnLocked(event.kiosk_id, false);
      return result ?? { status: "processed", meta: { takeout_finished: true } };
    }
    if (type !== "THROW_DETECTED") return { status: "ignored", meta: { reason: "unsupported_event_type" } };

    if (board.fallback_active === 1 || board.needs_reconciliation === 1) {
      return { status: "ignored", meta: { reason: "manual_fallback_or_reconciliation" } };
    }
    if (board.turn_locked_until_takeout === 1) {
      return { status: "ignored", meta: { reason: "turn_complete_waiting_for_takeout" } };
    }

    if (!throwState) throw new Error("Missing Scolia throw state");
    if (!throwState.context) {
      await this.scoring.startMatch({ kiosk_id: asDbId(event.kiosk_id), source: "scolia" });
      throwState = await this.bridge.readThrowState(event.kiosk_id);
      if (!throwState.board || throwState.board.mode === "off" || throwState.board.fallback_active === 1 || throwState.board.needs_reconciliation === 1 || throwState.board.turn_locked_until_takeout === 1) {
        return { status: "ignored", meta: { reason: "board_state_changed" } };
      }
    }
    const context = throwState.context;
    if (!context) return { status: "ignored", meta: { reason: "no_active_match" } };

    let buffer = throwState.buffer;
    if (buffer && (buffer.match_id !== context.match_id || buffer.player_id !== context.player_id)) {
      await this.disconnects.markDisconnected(event.kiosk_id, "Scolia-bufferen samsvarer ikke med aktiv kamp/spiller. Manuell avstemming kreves.");
      throw new DomainValidationError("scolia_buffer_context_mismatch", "Scolia-bufferen samsvarer ikke med canonical kampstate.", 409);
    }

    const mapped = mapScoliaSector(payload.sector ?? "None", payload.bounceout ?? false);
    buffer ??= {
      kiosk_id: event.kiosk_id,
      match_id: context.match_id,
      player_id: context.player_id,
      darts: [],
      event_ids: [],
      provider_event_ids: [],
    };
    if (buffer.darts.length > 0) {
      const previous = evaluateVisit(context.remaining, { input_mode: "per_dart", darts: buffer.darts, darts_used: buffer.darts.length });
      if (buffer.darts.length >= 3 || previous.is_bust || previous.is_checkout) {
        return { status: "ignored", meta: { reason: "turn_complete_waiting_for_takeout" } };
      }
    }

    buffer.darts.push(mapped.dart);
    buffer.event_ids.push(event.id);
    const bridgeSequence = stringValue(message.bridgeSequence);
    const sourceToken = bridgeSequence !== ""
      ? `seq:${bridgeSequence}`
      : event.provider_event_id ? `id:${event.provider_event_id}` : "";
    if (sourceToken !== "") buffer.provider_event_ids.push(sourceToken);
    await this.bridge.saveVisitBuffer(buffer);
    const evaluation = evaluateVisit(context.remaining, {
      input_mode: "per_dart",
      darts: buffer.darts,
      darts_used: buffer.darts.length,
    });

    return {
      status: "processed",
      meta: {
        buffered: true,
        is_bust: evaluation.is_bust,
        is_checkout: evaluation.is_checkout,
        awaiting_takeout: buffer.darts.length === 3 || evaluation.is_bust || evaluation.is_checkout,
        dart_index: buffer.darts.length - 1,
        dart: { ...mapped.dart, label: mapped.label, score: mapped.score },
        remaining_if_visit_ended_now: evaluation.remaining_after,
      },
    };
  }

  async startManualMatch(kioskIdInput: unknown, payload: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const kioskId = requiredId(kioskIdInput, "kiosk_id");
    const starter = { ...(payload.starting_player_id == null ? {} : { starting_player_id: asDbId(requiredId(payload.starting_player_id, "starting_player_id")) }), ...(payload.expected_match_id == null && payload.starting_player_id == null ? {} : { expected_match_id: asDbId(requiredId(payload.expected_match_id, "expected_match_id")) }) };
    return await this.scoring.startMatch({ kiosk_id: asDbId(kioskId), source: "manual", ...starter }) as unknown as Record<string, unknown>;
  }

  async recordManualVisit(kioskIdInput: unknown, payloadInput: unknown): Promise<Record<string, unknown>> {
    const kioskId = requiredId(kioskIdInput, "kiosk_id");
    if (payloadInput === null || typeof payloadInput !== "object" || Array.isArray(payloadInput)) {
      throw new DomainValidationError("invalid_visit_payload", "Scoring payload must be a JSON object.", 422);
    }
    return await this.scoring.recordVisit({
      kiosk_id: asDbId(kioskId),
      source: "manual",
      ...((payloadInput as Record<string,unknown>).expected_match_id==null?{}:{expected_match_id:asDbId(requiredId((payloadInput as Record<string,unknown>).expected_match_id,"expected_match_id"))}),
      payload: payloadInput as VisitInput,
    }) as unknown as Record<string, unknown>;
  }

  async correctManualVisit(kioskIdInput:unknown, payload:Record<string,unknown>):Promise<Record<string,unknown>> {
    if (!this.scoring.correctVisit) throw new DomainValidationError("correction_unavailable","Korrigering er ikke tilgjengelig.",503);
    const score=payload.score, expected=payload.expected_score;
    if (typeof score!=="number" || typeof expected!=="number" || !Number.isInteger(score) || !Number.isInteger(expected) || score<0 || score>180 || expected<0 || expected>180) throw new DomainValidationError("invalid_visit_score","Ugyldig score.",422);
    const kioskId=requiredId(kioskIdInput,"kiosk_id");
    return this.withBoardOperation(kioskId, async () => {
    const board=await this.bridge.boardContext(kioskId);
    if(board?.mode==="live" && board.fallback_active!==1 && board.needs_reconciliation!==1 && (await this.bridge.getVisitBuffer(kioskId))?.darts.length) {
      throw new DomainValidationError("scolia_turn_active","Avslutt den pågående kastserien før du korrigerer historikken.",409);
    }
    return await this.scoring.correctVisit!({
      kiosk_id:asDbId(kioskId),
      match_id:asDbId(requiredId(payload.match_id,"match_id")),
      visit_id:asDbId(requiredId(payload.visit_id,"visit_id")),
      expected_latest_visit_id:asDbId(requiredId(payload.expected_latest_visit_id,"expected_latest_visit_id")),
      expected_score:expected,score,
    }) as unknown as Record<string,unknown>;
    });
  }

  async recordScoliaVisit(kioskIdInput: unknown, payloadInput: unknown): Promise<Record<string, unknown>> {
    const kioskId = requiredId(kioskIdInput, "kiosk_id");
    if (payloadInput === null || typeof payloadInput !== "object" || Array.isArray(payloadInput)) {
      throw new DomainValidationError("invalid_visit_payload", "Scoring payload must be a JSON object.", 422);
    }
    // Cached kiosk builds may still submit the realtime preview. The bridge
    // owns these visits and commits only on genuine takeout.
    if (/^scolia-seq-\d+(?:-\d+){0,2}$/.test(String((payloadInput as Record<string, unknown>).request_id ?? ""))) {
      return { kind: "queued", source: "scolia" };
    }
    return await this.scoring.recordVisit({
      kiosk_id: asDbId(kioskId),
      source: "scolia",
      payload: payloadInput as VisitInput,
    }) as unknown as Record<string, unknown>;
  }

  async undoManualVisit(kioskIdInput: unknown): Promise<Record<string, unknown>> {
    const kioskId = requiredId(kioskIdInput, "kiosk_id");
    return await this.scoring.undoLastVisit({ kiosk_id: asDbId(kioskId), source: "manual" }) as unknown as Record<string, unknown>;
  }

  async deleteBufferedThrow(clubIdInput: unknown, kioskIdInput: unknown, indexInput: unknown, userIdInput: unknown): Promise<Record<string, unknown>> {
    const clubId = requiredId(clubIdInput, "club_id");
    const kioskId = requiredId(kioskIdInput, "kiosk_id");
    return this.withBoardOperation(kioskId, async () => {
    const userId = optionalId(userIdInput);
    const buffer = await this.bridge.getVisitBuffer(kioskId);
    if (!buffer || buffer.darts.length === 0) {
      throw new DomainValidationError("scolia_no_buffered_throw", "Det finnes ingen uferdig Scolia-pil å slette.", 409);
    }
    const index = indexInput == null ? buffer.darts.length - 1 : integerIndex(indexInput);
    if (index < 0 || index >= buffer.darts.length) throw new DomainValidationError("invalid_throw_index", "Ugyldig Scolia throwIndex.");
    buffer.darts.splice(index, 1);
    buffer.event_ids.splice(index, 1);
    if (index < buffer.provider_event_ids.length) buffer.provider_event_ids.splice(index, 1);
    if (buffer.darts.length === 0) await this.bridge.clearVisitBuffer(kioskId);
    else await this.bridge.saveVisitBuffer(buffer);
    const command = await this.commands.queueCommand(clubId, kioskId, "DELETE_THROW", { throwIndex: index }, userId);
    return { buffer: await this.bridge.getVisitBuffer(kioskId), command };
    });
  }

  async correctBufferedThrow(clubIdInput: unknown, kioskIdInput: unknown, indexInput: unknown, sectorInput: unknown, userIdInput: unknown, expected: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const clubId = requiredId(clubIdInput, "club_id");
    const kioskId = requiredId(kioskIdInput, "kiosk_id");
    return this.withBoardOperation(kioskId, async () => {
    const userId = optionalId(userIdInput);
    const index = integerIndex(indexInput);
    const sector = stringValue(sectorInput);
    const buffer = await this.bridge.getVisitBuffer(kioskId);
    if (!buffer || buffer.darts.length === 0) {
      throw new DomainValidationError("scolia_no_buffered_throw", "Det finnes ingen uferdig Scolia-pil å korrigere.", 409);
    }
    if ((expected.expected_match_id != null && String(expected.expected_match_id) !== buffer.match_id) ||
        (expected.expected_player_id != null && String(expected.expected_player_id) !== buffer.player_id)) {
      throw new DomainValidationError("scolia_correction_stale", "Kastserien er endret. Kontroller siste registrerte kast.", 409);
    }
    if (expected.expected_bridge_sequence != null && buffer.provider_event_ids[index] !== `seq:${String(expected.expected_bridge_sequence)}`) {
      throw new DomainValidationError("scolia_buffer_not_ready", "Venter på at pilen registreres.", 409);
    }
    if (index < 0 || index >= buffer.darts.length) throw new DomainValidationError("invalid_throw_index", "Ugyldig Scolia throwIndex.");
    const mapped = mapScoliaSector(sector, false);
    buffer.darts[index] = mapped.dart;
    if (expected.expected_match_id != null) {
      const context = await this.bridge.scoringContext(kioskId);
      if (!context || context.match_id !== buffer.match_id || context.player_id !== buffer.player_id) throw new DomainValidationError("scolia_correction_stale", "Kastserien er avsluttet.", 409);
      // Validate before modifying storage; an impossible early checkout must not poison the queue.
      evaluateVisit(context.remaining, {input_mode:"per_dart",darts:buffer.darts,darts_used:buffer.darts.length});
    }
    await this.bridge.saveVisitBuffer(buffer);
    const command = await this.commands.queueCommand(clubId, kioskId, "CORRECT_THROW", { throwIndex: index, sector }, userId);
    return { buffer, command, dart: { ...mapped.dart, label: mapped.label, score: mapped.score } };
    });
  }

  async undoCanonicalVisit(kioskIdInput: unknown, expectedMatchIdInput?: unknown): Promise<Record<string, unknown>> {
    const kioskId = requiredId(kioskIdInput, "kiosk_id");
    const expectedMatchId = expectedMatchIdInput == null ? null : requiredId(expectedMatchIdInput, "expected_match_id");
    const result = await this.scoring.undoLastVisit({
      kiosk_id: asDbId(kioskId),
      source: "scolia",
      ...(expectedMatchId ? { expected_match_id: asDbId(expectedMatchId) } : {}),
    });
    if (result.kind === "no_visit") {
      throw new DomainValidationError("visit_not_found", "Det finnes ikke noe kast å angre.", 409);
    }
    return result;
  }

  private async finalizeBuffer(kioskId: string, buffer: ScoliaVisitBuffer): Promise<{ status: string; visit_id?: string; meta: Record<string, unknown> }> {
    const context = await this.bridge.scoringContext(kioskId);
    if (!context) throw new DomainValidationError("scolia_no_scoring_context", "Ingen aktiv canonical kamp finnes for Scolia-visiten.", 409);
    if (buffer.match_id !== context.match_id || buffer.player_id !== context.player_id) {
      await this.disconnects.markDisconnected(kioskId, "Scolia-visiten kunne ikke avstemmes mot canonical spiller.");
      throw new DomainValidationError("scolia_visit_context_changed", "Canonical turrekkefølge endret seg før Scolia-visiten ble ferdig.", 409);
    }
    const darts = buffer.darts.slice();
    if (darts.length === 0) {
      await this.bridge.clearVisitBuffer(kioskId);
      return { status: "processed", meta: { empty_buffer: true } };
    }
    const evaluation = evaluateVisit(context.remaining, { input_mode: "per_dart", darts, darts_used: darts.length });
    const sequenceTokens = buffer.provider_event_ids.filter((value) => value.startsWith("seq:"));
    const requestKey = sequenceTokens.length === buffer.darts.length && sequenceTokens.length > 0
      ? `scolia-seq-${sequenceTokens.map((value) => value.slice(4)).join("-")}`
      : buffer.provider_event_ids.length === buffer.darts.length && buffer.provider_event_ids.length > 0
        ? `scolia-source-${hashIds(buffer.provider_event_ids)}`
        : `scolia-${hashIds(buffer.event_ids)}`;
    const result = await this.scoring.recordVisit({
      kiosk_id: asDbId(kioskId),
      source: "scolia",
      payload: { input_mode: "per_dart", darts, darts_used: darts.length, request_id: requestKey },
    });
    const visitId = result.kind === "recorded" && result.live_score?.score.visit_id
      ? String(result.live_score.score.visit_id) : await this.bridge.findVisitByRequestKey(requestKey);
    await this.bridge.clearVisitBuffer(kioskId);
    return {
      status: "processed",
      ...(visitId ? { visit_id: visitId } : {}),
      meta: {
        canonical: result.kind !== "duplicate",
        duplicate: result.kind === "duplicate",
        source: "scolia",
        request_id: requestKey,
        score: evaluation.score,
        darts_used: evaluation.darts_used,
        is_bust: evaluation.is_bust,
        is_checkout: evaluation.is_checkout,
      },
    };
  }
}

function recordOrEmpty(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function stringValue(value: unknown): string { return String(value ?? "").trim(); }
function optionalId(value: unknown): string | null { const v = String(value ?? "").trim(); return /^[1-9][0-9]*$/.test(v) ? v : null; }
function requiredId(value: unknown, name: string): string { const v = optionalId(value); if (!v) throw new DomainValidationError(`invalid_${name}`, `${name} must be a positive decimal id.`); return v; }
function integerIndex(value: unknown): number { const n = Number(value); return Number.isInteger(n) ? n : -1; }
function clampInt(value: unknown, min: number, max: number, fallback: number): number { const n = Number(value); return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback; }
function hashIds(ids: readonly string[]): string {
  return createHash("sha256").update(ids.join(","), "utf8").digest("hex");
}


