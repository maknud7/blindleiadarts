import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, legacyApi } from "../shared/api";
import { clearKioskRuntime, ensureKioskToken, read, write } from "../shared/storage";
import type { Health, KioskMatch, KioskSnapshot, PlayerScore, TestBoard, Visit } from "../shared/types";
import { useScoliaRuntime, type ScoliaDart, type ScoliaLastVisit, type ScoliaRuntimeBoard } from "./useScoliaRuntime";
import { useScoliaRealtimeInput, type ScoliaRealtimeMessage } from "./useScoliaRealtimeInput";
import { useKioskViewportSafety } from "./useKioskViewportSafety";
import { scoliaCheckoutSuggestion } from "./scoliaCheckout";
import { gameShotCanRevealResult, remainingGameShotHoldMs } from "./scoliaGameShot";

type PairingCreateResponse = { request: { request_code: string; expires_at?: string | null } };
type PairingStatusResponse = { status: string; kiosk?: { code?: string; name?: string }; snapshot?: KioskSnapshot | null };
type TestChooserResponse = { items: TestBoard[] };
type TestActivationResponse = { kiosk: { code: string; name?: string; board_number?: number }; source_board?: { id?: number }; physical_board?: { id?: number } };
type InputMode = "sum" | "per_dart";
type InputModeMap = Record<string, InputMode>;
type Multiplier = "S" | "D" | "T";
type ManualDart = { multiplier: Multiplier; value: number | "BULL" };
type RemainingPreview = { remaining: number; state: "live" | "bust" | "checkout"; recordedScore: number };
type EditableVisit = Visit & { id?: number; player_id?: number; darts_used?: number };
type PendingManualVisit = {
  requestId: string;
  clientTimestampMs: number;
  sequence: number;
  endpoint: "manual" | "scolia";
  body: Record<string, unknown>;
  optimisticMode: InputMode;
  optimisticScore: number;
  optimisticDarts: ManualDart[];
};
type ScoliaRealtimeTurn = {
  matchId: number;
  playerId: number;
  playerName: string;
  startedRemaining: number;
  darts: ManualDart[];
  sourceTokens: string[];
  bridgeSequences: number[];
};
type CompletedMatchSummary = {
  id?: number | string;
  tournament_name?: string;
  round_label?: string | null;
  bracket_label?: string | null;
  player_a_name?: string;
  player_b_name?: string;
  winner_name?: string;
  legs_a?: number;
  legs_b?: number;
};
type MatchReservation = {
  match_id?: number | string;
  player_a_name?: string;
  player_b_name?: string;
  round_label?: string | null;
  bracket_label?: string | null;
  remaining_seconds?: number;
};
type PostMatchResponse = {
  active_match?: boolean;
  last_completed_match?: CompletedMatchSummary | null;
  reservation?: MatchReservation | null;
  remaining_seconds?: number;
  result_display_seconds?: number;
};
type NextMatchResponse = {
  assignment?: { assigned?: boolean; reason?: string | null; reservation?: MatchReservation | null };
  state: KioskSnapshot;
};
type CompletionState = {
  matchId: number;
  localMatch: KioskMatch;
  serverMatch: CompletedMatchSummary | null;
  reservation: MatchReservation | null;
  remainingSeconds: number;
  confirmed: boolean;
};

// Immediate Scolia checkout is a PREVIEW. Canonical scoring only advances after
// TAKEOUT_FINISHED, in event order. Keep the celebration visible for at least
// three seconds AND until the server has confirmed the leg/match result.
type ScoliaGameShot = {
  matchId: number;
  legNumber: number;
  playerId: number;
  playerName: string;
  isMatchShot: boolean;
  startedAt: number;
  takeoutSeen: boolean;
  canonicalConfirmed: boolean;
  holdElapsed: boolean;
};

function text(error: unknown): string { return error instanceof Error ? error.message : "Ukjent feil"; }
function matchIsAssigned(match: KioskMatch | null | undefined): boolean { return Boolean(match && ["assigned", "ready", "pending"].includes(String(match.status || "").toLowerCase())); }
function currentPlayer(match: KioskMatch | null | undefined): PlayerScore | null {
  if (!match) return null;
  return Number(match.current_player_id) === Number(match.player_a.id) ? match.player_a : match.player_b;
}
function pairingAdminUrl(code: string): string {
  const url = new URL("/v2/equipment/", window.location.origin);
  url.searchParams.set("pairing", code);
  return url.toString();
}
function qrUrl(code: string): string { return `https://quickchart.io/qr?size=360&margin=2&text=${encodeURIComponent(pairingAdminUrl(code))}`; }

function possibleVisitScores(): Set<number> {
  const singles = new Set<number>([0, 25, 50]);
  for (let i = 1; i <= 20; i += 1) { singles.add(i); singles.add(i * 2); singles.add(i * 3); }
  const values = [...singles];
  const totals = new Set<number>();
  for (const a of values) for (const b of values) for (const c of values) totals.add(a + b + c);
  return totals;
}
const POSSIBLE_VISIT_SCORES = possibleVisitScores();
function isCheckoutNumber(value: number): boolean { return value > 1 && value <= 170 && ![159, 162, 163, 165, 166, 168, 169].includes(value); }

/** Same physical-dart checkout bounds enforced by backend-v2/dart501. */
function minimumCheckoutDarts(score: number): number {
  if (!Number.isInteger(score) || score < 2 || score > 170) return 4;
  const finishes = new Set<number>([50]);
  const singles = new Set<number>([0, 25, 50]);
  for (let n = 1; n <= 20; n += 1) {
    finishes.add(n * 2);
    singles.add(n); singles.add(n * 2); singles.add(n * 3);
  }
  if (finishes.has(score)) return 1;
  for (const a of singles) if (finishes.has(score - a)) return 2;
  for (const a of singles) for (const b of singles) if (finishes.has(score - a - b)) return 3;
  return 4;
}
function manualDartScore(dart: ManualDart): number {
  if (dart.value === "BULL") return dart.multiplier === "D" ? 50 : 25;
  if (dart.value === 0) return 0;
  return dart.value * (dart.multiplier === "T" ? 3 : dart.multiplier === "D" ? 2 : 1);
}
function manualDartLabel(dart?: ManualDart | null): string {
  if (!dart) return "—";
  if (dart.value === 0) return "MISS";
  if (dart.value === "BULL") return dart.multiplier === "D" ? "BULL" : "25";
  return `${dart.multiplier === "S" ? "" : dart.multiplier}${dart.value}`;
}
function isDoubleOut(darts: ManualDart[]): boolean {
  const last = [...darts].reverse().find((dart) => dart.value !== 0);
  return Boolean(last && last.multiplier === "D");
}

function boolValue(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  return ["1", "true", "yes", "on"].includes(String(value ?? "").trim().toLowerCase());
}

function mapRealtimeScoliaDart(payload: Record<string, unknown>): ManualDart | null {
  const sector = String(payload.sector ?? "").trim();
  if (boolValue(payload.bounceout) || sector === "" || sector.toLowerCase() === "none") {
    return { multiplier: "S", value: 0 };
  }
  if (sector === "25") return { multiplier: "S", value: "BULL" };
  if (sector.toLowerCase() === "bull") return { multiplier: "D", value: "BULL" };
  const match = /^([sSdDtT])(\d{1,2})$/.exec(sector);
  if (!match) return null;
  const value = Number(match[2]);
  if (!Number.isInteger(value) || value < 1 || value > 20) return null;
  return { multiplier: match[1]!.toUpperCase() as Multiplier, value };
}

function optimisticManualSnapshot(
  snapshotValue: KioskSnapshot,
  inputMode: InputMode,
  visitScore: number,
  darts: ManualDart[],
): KioskSnapshot {
  const match = snapshotValue.match;
  const throwing = currentPlayer(match);
  if (!match || !throwing) return snapshotValue;

  const preview = manualRemainingPreview(
    throwing,
    inputMode,
    inputMode === "sum" ? String(visitScore) : "",
    darts,
  );
  if (!preview) return snapshotValue;

  const playerA = { ...match.player_a };
  const playerB = { ...match.player_b };
  const active = Number(throwing.id) === Number(playerA.id) ? playerA : playerB;
  const other = Number(active.id) === Number(playerA.id) ? playerB : playerA;
  const bust = preview.state === "bust";
  const checkout = preview.state === "checkout";

  active.remaining = preview.remaining;

  let status = match.status;
  let currentLeg = Number(match.current_leg || 1);
  let currentPlayerId = other.id;

  if (checkout) {
    active.legs_won = Number(active.legs_won || 0) + 1;
    const legsToWin = Math.floor(Number(match.best_of_legs || 1) / 2) + 1;
    if (active.legs_won >= legsToWin) {
      status = "completed";
      currentPlayerId = active.id;
    } else {
      currentLeg += 1;
      playerA.remaining = 501;
      playerB.remaining = 501;
      currentPlayerId = currentLeg % 2 === 1 ? playerA.id : playerB.id;
    }
  }

  const recent = ((match.recent_visits || []) as EditableVisit[]);
  const visitNumber = recent
    .filter((visit) => String(visit.player_name || "") === String(throwing.display_name || ""))
    .reduce((max, visit) => Math.max(max, Number(visit.visit_number || 0)), 0) + 1;
  const optimisticVisit: EditableVisit = {
    player_name: throwing.display_name,
    visit_number: visitNumber,
    score: preview.recordedScore,
    remaining_after: preview.remaining,
    is_bust: bust ? 1 : 0,
  };

  return {
    ...snapshotValue,
    match: {
      ...match,
      status,
      current_leg: currentLeg,
      current_player_id: currentPlayerId,
      player_a: playerA,
      player_b: playerB,
      recent_visits: [optimisticVisit, ...recent].slice(0, 4),
    },
  };
}

function scoliaSnapshotMatches(actual:KioskSnapshot, expected:KioskSnapshot):boolean {
  const a=actual.match,b=expected.match;
  if(!b)return false;
  if(b.status==="completed")return !a || String(a.id)!==String(b.id) || a.status==="completed";
  if(!a||String(a.id)!==String(b.id)||String(a.current_player_id)!==String(b.current_player_id)||Number(a.current_leg)!==Number(b.current_leg))return false;
  if(!(["player_a","player_b"] as const).every(key=>Number(a[key].remaining)===Number(b[key].remaining)&&Number(a[key].legs_won)===Number(b[key].legs_won)))return false;
  const av=a.recent_visits?.[0],bv=b.recent_visits?.[0];
  return Boolean(av&&bv&&av.player_name===bv.player_name&&Number(av.score)===Number(bv.score)&&Number(av.is_bust)===Number(bv.is_bust)&&Number(av.remaining_after)===Number(bv.remaining_after));
}

function readPlayerInputModes(): InputModeMap {
  const raw = read("kioskPlayerInputModes");
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const modes: InputModeMap = {};
    for (const [playerId, mode] of Object.entries(parsed)) {
      if ((mode === "sum" || mode === "per_dart") && /^\d+$/.test(playerId)) modes[playerId] = mode;
    }
    return modes;
  } catch {
    return {};
  }
}
function manualRemainingPreview(player: PlayerScore | null, inputMode: InputMode, score: string, darts: ManualDart[]): RemainingPreview | null {
  if (!player) return null;
  const startingRemaining = Number(player.remaining);
  if (inputMode === "per_dart") {
    if (darts.length === 0) return null;
    let remaining = startingRemaining;
    let recordedScore = 0;
    // Canonical dart501.evaluatePerDart stops at the FIRST bust. All darts
    // after it must be excluded from the optimistic visit, exactly as on server.
    for (const dart of darts) {
      const points = manualDartScore(dart);
      recordedScore += points;
      const nextRemaining = remaining - points;
      if (nextRemaining < 0 || nextRemaining === 1 || (nextRemaining === 0 && dart.multiplier !== "D")) {
        return { remaining: startingRemaining, state: "bust", recordedScore };
      }
      if (nextRemaining === 0) return { remaining: 0, state: "checkout", recordedScore };
      remaining = nextRemaining;
    }
    return { remaining, state: "live", recordedScore };
  }

  if (score === "") return null;
  const recordedScore = Number(score);
  if (!Number.isFinite(recordedScore) || recordedScore < 0) return null;
  const candidate = startingRemaining - recordedScore;
  if (candidate < 0 || candidate === 1) return { remaining: startingRemaining, state: "bust", recordedScore };
  if (candidate === 0) {
    if (!isCheckoutNumber(startingRemaining)) return { remaining: startingRemaining, state: "bust", recordedScore };
    return { remaining: 0, state: "checkout", recordedScore };
  }
  return { remaining: candidate, state: "live", recordedScore };
}

export function KioskWorkspace() {
  const [health, setHealth] = useState<Health | null>(null);
  const [kioskToken, setKioskToken] = useState(() => ensureKioskToken());
  const [kioskCode, setKioskCode] = useState(() => read("kioskCode"));
  const [pairingCode, setPairingCode] = useState(() => read("pairingRequest"));
  const [pairingExpires, setPairingExpires] = useState(() => read("pairingExpires"));
  const [snapshot, setSnapshot] = useState<KioskSnapshot | null>(null);
  const [testMode, setTestMode] = useState(() => read("testMode") === "1");
  const [testBoards, setTestBoards] = useState<TestBoard[]>([]);
  const [busy, setBusy] = useState(false);
  const [manualQueueDepth, setManualQueueDepth] = useState(0);
  const [manualQueueError, setManualQueueError] = useState("");
  const [error, setError] = useState("");
  const [score, setScore] = useState("");
  const [playerInputModes, setPlayerInputModes] = useState<InputModeMap>(readPlayerInputModes);
  const [darts, setDarts] = useState<ManualDart[]>([]);
  const [multiplier, setMultiplier] = useState<Multiplier>("S");
  const [checkoutScore, setCheckoutScore] = useState<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [safeLayout, setSafeLayout] = useState(() => read("kioskSafeLayout") === "1");
  const [completion, setCompletion] = useState<CompletionState | null>(null);
  const [visitEditIndex, setVisitEditIndex] = useState<number | null>(null);
  const [visitEditId, setVisitEditId] = useState<string | null>(null);
  const visitEditBaseline = useRef<{matchId:string;latestId:string;score:number}|null>(null);
  const statePollInFlight=useRef(false);
  const [visitEditValue, setVisitEditValue] = useState("");
  const [visitEditError, setVisitEditError] = useState("");
  const [scoliaTurnActive, setScoliaTurnActive] = useState(false);
  const [scoliaRealtimeDarts, setScoliaRealtimeDarts] = useState<ManualDart[]>([]);
  const [scoliaRealtimeSeen, setScoliaRealtimeSeen] = useState(false);
  const [gameShot, setGameShot] = useState<ScoliaGameShot | null>(null);
  const [gameShotUndoBusy, setGameShotUndoBusy] = useState(false);
  const mounted = useRef(true);
  const snapshotRef = useRef<KioskSnapshot | null>(null);
  const scoliaTurnRef = useRef<ScoliaRealtimeTurn | null>(null);
  const scoliaPendingRef = useRef<Array<{snapshot:KioskSnapshot; at:number}>>([]);
  const [scoliaPendingCount,setScoliaPendingCount] = useState(0);
  const [dartEdit,setDartEdit] = useState<{turn:ScoliaRealtimeTurn; index:number; sector:string}|null>(null);
  const [dartEditError,setDartEditError] = useState("");
  const [dartEditBusy,setDartEditBusy] = useState(false);
  const scoliaControlBusy = useRef(false);
  const scoliaLastSequenceRef = useRef(0);
  const manualQueueRef = useRef<PendingManualVisit[]>([]);
  const manualQueueRunning = useRef(false);
  const manualQueuePaused = useRef(false);
  const manualQueueSequence = useRef(0);
  // A read that started before an optimistic visit must never restore the
  // previous thrower after the local turn has already advanced.
  const stateMutationEpochRef = useRef(0);
  const stateReadSequenceRef = useRef(0);
  const skipNextThrowingReset = useRef(false);
  const lastActiveMatchRef = useRef<KioskMatch | null>(null);
  // Never resurrect a result screen that the user has deliberately left.
  const dismissedCompletedMatchRef = useRef<number | null>(null);
  const postMatchBusy = useRef(false);
  const nextMatchBusy = useRef(false);

  const kiosk = snapshot?.kiosk || null;
  const match = snapshot?.match || null;
  const throwing = currentPlayer(match);
  const throwingPlayerId = throwing?.id ?? null;
  const inputMode: InputMode = throwingPlayerId !== null ? (playerInputModes[String(throwingPlayerId)] || "sum") : "sum";
  const isTestEnvironment = health?.environment === "test";
  const effectiveTestMode = Boolean(isTestEnvironment && testMode);
  const physicalBoardId = Number(read("testPhysicalBoardId") || 0);
  const testBoardLabel = read("testBoardLabel");
  const scoliaConfigured = String(kiosk?.scoring_mode || "manual").toLowerCase() === "scolia";

  const scolia = useScoliaRuntime({ environment: health?.environment, kioskCode, kioskToken, testMode: effectiveTestMode, physicalBoardId, enabled: scoliaConfigured });
  const effectiveScoringMode = !scoliaConfigured ? "manual" : scolia.leasePending ? "scolia-pending" : scolia.leaseFallback ? "manual" : (scolia.effectiveScoringMode || "scolia");

  const handleScoliaRealtimeInput = useCallback((input: ScoliaRealtimeMessage) => {
    if (!scoliaConfigured || scoliaControlBusy.current) return;
    const message = input.message;
    if (!message || typeof message !== "object") return;
    const type = String(message.type || "").toUpperCase();
    if (type !== "THROW_DETECTED" && type !== "TAKEOUT_FINISHED") return;
    if (input.spooled_at && Date.now() - Date.parse(input.spooled_at) > 15000) return;
    const rawSequence = input.bridge_sequence ?? message.bridgeSequence ?? 0;
    const bridgeSequence = Number(rawSequence || 0);
    if (Number.isFinite(bridgeSequence) && bridgeSequence > 0) {
      if (bridgeSequence <= scoliaLastSequenceRef.current) return;
      scoliaLastSequenceRef.current = bridgeSequence;
    }
    const payload = message.payload && typeof message.payload === "object" && !Array.isArray(message.payload)
      ? message.payload
      : {};

    if (type === "THROW_DETECTED") {
      const current = snapshotRef.current;
      const activeMatch = current?.match;
      const player = currentPlayer(activeMatch);
      if (!activeMatch?.id || String(activeMatch.status || "") !== "in_progress" || !player) return;
      const dart = mapRealtimeScoliaDart(payload);
      if (!dart) return;

      let turn = scoliaTurnRef.current;
      if (!turn || turn.matchId !== Number(activeMatch.id) || turn.playerId !== Number(player.id)) {
        stateMutationEpochRef.current += 1;
        turn = {
          matchId: Number(activeMatch.id),
          playerId: Number(player.id),
          playerName: player.display_name,
          startedRemaining: Number(player.remaining),
          darts: [],
          sourceTokens: [],
          bridgeSequences: [],
        };
      }
      if (turn.darts.length >= 3) return;
      if (turn.darts.length && manualRemainingPreview(player, "per_dart", "", turn.darts)?.state !== "live") return;

      const sourceToken = bridgeSequence > 0
        ? `seq:${bridgeSequence}`
        : String(message.id || "").trim() ? `id:${String(message.id).trim()}` : "";
      const nextTurn: ScoliaRealtimeTurn = {
        ...turn,
        darts: [...turn.darts, dart],
        sourceTokens: sourceToken ? [...turn.sourceTokens, sourceToken] : [...turn.sourceTokens],
        bridgeSequences: bridgeSequence > 0 ? [...turn.bridgeSequences, bridgeSequence] : [...turn.bridgeSequences],
      };
      scoliaTurnRef.current = nextTurn;
      setScoliaRealtimeSeen(true);
      setScoliaTurnActive(true);
      setScoliaRealtimeDarts(nextTurn.darts);
      const preview = manualRemainingPreview(
        { ...player, remaining: nextTurn.startedRemaining },
        "per_dart", "", nextTurn.darts,
      );
      if (preview?.state === "checkout") {
        const legsToWin = Math.floor(Number(activeMatch.best_of_legs || 1) / 2) + 1;
        setGameShot({
          matchId: nextTurn.matchId,
          legNumber: Number(activeMatch.current_leg || 1),
          playerId: nextTurn.playerId,
          playerName: nextTurn.playerName,
          isMatchShot: Number(player.legs_won || 0) + 1 >= legsToWin,
          startedAt: Date.now(),
          takeoutSeen: false,
          canonicalConfirmed: false,
          holdElapsed: false,
        });
      } else {
        // A corrected throw may remove the checkout: do not celebrate stale state.
        setGameShot(current => current?.matchId === nextTurn.matchId
          && current.playerId === nextTurn.playerId && !current.takeoutSeen ? null : current);
      }
      return;
    }

    if (type !== "TAKEOUT_FINISHED" || boolValue(payload.falseTakeout ?? payload.false_takeout ?? false)) return;

    const turn = scoliaTurnRef.current;
    setScoliaRealtimeSeen(true);
    scoliaTurnRef.current = null;
    setScoliaTurnActive(false);
    setScoliaRealtimeDarts([]);
    if (!turn || turn.darts.length === 0) return;

    const current = snapshotRef.current;
    const activeMatch = current?.match;
    const player = currentPlayer(activeMatch);
    if (!current || !activeMatch?.id || Number(activeMatch.id) !== turn.matchId || !player || Number(player.id) !== turn.playerId) {
      setManualQueueError("Scolia-kastet må avstemmes. Oppdater status før dere fortsetter.");
      return;
    }

    const total = turn.darts.reduce((sum, dart) => sum + manualDartScore(dart), 0);
    stateMutationEpochRef.current += 1;
    const optimistic = optimisticManualSnapshot(current, "per_dart", total, turn.darts);
    const wasCheckout = manualRemainingPreview(
      { ...player, remaining: turn.startedRemaining }, "per_dart", "", turn.darts,
    )?.state === "checkout";
    if (wasCheckout) {
      const legsToWin = Math.floor(Number(activeMatch.best_of_legs || 1) / 2) + 1;
      setGameShot(previous => ({
        matchId: turn.matchId,
        legNumber: Number(activeMatch.current_leg || 1),
        playerId: turn.playerId,
        playerName: turn.playerName,
        isMatchShot: Number(player.legs_won || 0) + 1 >= legsToWin,
        startedAt: previous?.matchId === turn.matchId && previous.playerId === turn.playerId
          ? previous.startedAt : Date.now(),
        takeoutSeen: true,
        canonicalConfirmed: false,
        holdElapsed: false,
      }));
    }
    snapshotRef.current = optimistic;
    skipNextThrowingReset.current = true;
    setSnapshot(optimistic);

    if (optimistic.match?.status === "completed" && optimistic.match.id) {
      setCompletion({
        matchId: Number(optimistic.match.id),
        localMatch: optimistic.match,
        serverMatch: null,
        reservation: null,
        remainingSeconds: 30,
        confirmed: false,
      });
    }

    scoliaPendingRef.current.push({snapshot:optimistic,at:Date.now()});
    setScoliaPendingCount(scoliaPendingRef.current.length);
  }, [scoliaConfigured]);

  const { connected: scoliaRealtimeConnected } = useScoliaRealtimeInput({
    enabled: scoliaConfigured && !scolia.leaseFallback && !scolia.fallbackActive,
    kioskCode,
    onInput: handleScoliaRealtimeInput,
  });

  function resetInput(): void {
    setScore("");
    setDarts([]);
    setMultiplier("S");
    setCheckoutScore(null);
  }

  function recentEditableVisits(snapshotValue: KioskSnapshot | null = snapshot): EditableVisit[] {
    return ((snapshotValue?.match?.recent_visits || []) as EditableVisit[]).slice(0, 4);
  }

  const loadState = useCallback(async (code = kioskCode, token = kioskToken) => {
    if (!code) return;
    const mutationEpoch = stateMutationEpochRef.current;
    const readSequence = ++stateReadSequenceRef.current;
    const isCurrentRead = () =>
      mounted.current &&
      mutationEpoch === stateMutationEpochRef.current &&
      readSequence === stateReadSequenceRef.current &&
      manualQueueRef.current.length === 0 &&
      !manualQueueRunning.current &&
      !manualQueuePaused.current &&
      !scoliaTurnRef.current && !scoliaControlBusy.current;
    try {
      const data = await api<KioskSnapshot>(`/kiosks/${encodeURIComponent(code)}/state`, { kioskToken: token });
      if (isCurrentRead()) {
        const pending = scoliaPendingRef.current;
        if (pending.length) {
          let confirmed = -1;
          for (let i = pending.length - 1; i >= 0; i--) {
            if (scoliaSnapshotMatches(data, pending[i]!.snapshot)) { confirmed = i; break; }
          }
          if (confirmed >= 0) {
            // This is a *real GET /state* matching the optimistic post-takeout
            // result. Never treat the locally advanced snapshot as confirmation.
            setGameShot(shot => {
              if (!shot?.takeoutSeen || shot.canonicalConfirmed) return shot;
              const canonical = data.match;
              const legAdvanced = canonical && Number(canonical.id) === shot.matchId
                && Number(canonical.current_leg || 1) > shot.legNumber
                && Number((Number(canonical.player_a.id) === shot.playerId
                  ? canonical.player_a : canonical.player_b).legs_won || 0) > 0;
              const matchFinished = shot.isMatchShot &&
                (!canonical || (Number(canonical.id) === shot.matchId && canonical.status === "completed"));
              return legAdvanced || matchFinished ? { ...shot, canonicalConfirmed: true } : shot;
            });
            pending.splice(0,confirmed+1);
          }
          if (pending.length && Date.now()-pending[0]!.at < 30000) { setScoliaPendingCount(pending.length); return; }
          if (pending.length) { pending.length=0; setScoliaRealtimeSeen(false); if(data.match?.status==="in_progress") setCompletion(null); }
          setScoliaPendingCount(0);
        }
        const previous = lastActiveMatchRef.current;
        if (!data.match && previous?.id && String(previous.status || "") === "in_progress" && !completion && Number(previous.id) !== dismissedCompletedMatchRef.current) {
          setCompletion({
            matchId: Number(previous.id),
            localMatch: previous,
            serverMatch: null,
            reservation: null,
            remainingSeconds: 30,
            confirmed: false,
          });
        }
        if (data.match && ["assigned", "ready", "pending", "in_progress"].includes(String(data.match.status || ""))) {
          lastActiveMatchRef.current = data.match;
        }
        snapshotRef.current = data;
        setSnapshot(data);
        setError("");
      }
    } catch (cause) {
      if (!isCurrentRead()) return;
      if (cause instanceof ApiError && [401, 403, 404, 409].includes(cause.status)) {
        if (mounted.current) {
          setSnapshot(null);
          setKioskCode("");
          write("kioskCode", null);
          if (effectiveTestMode) { write("testPhysicalBoardId", null); write("testBoardLabel", null); }
        }
        return;
      }
      if (mounted.current) setError(text(cause));
    }
  }, [kioskCode, kioskToken, effectiveTestMode, completion]);

  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);

  useEffect(() => {
    scoliaTurnRef.current = null;
    scoliaLastSequenceRef.current = 0;
    setScoliaTurnActive(false);
    setScoliaRealtimeDarts([]);
    setScoliaRealtimeSeen(false);
  }, [kioskCode, match?.id, effectiveScoringMode]);

  useEffect(() => {
    setGameShot(null);
  }, [kioskCode, effectiveScoringMode]);
  useEffect(() => {
    if (match?.id) setGameShot(shot => shot && shot.matchId !== Number(match.id) ? null : shot);
  }, [match?.id]);

  // The animation never drives a score mutation. The canonical event processor
  // advances the leg, then the GET /state confirmation allows this view to leave.
  useEffect(() => {
    if (!gameShot || gameShot.holdElapsed) return;
    const remainingMs = remainingGameShotHoldMs(gameShot.startedAt, Date.now());
    const timer = window.setTimeout(() => setGameShot(current =>
      current?.matchId === gameShot.matchId
      && current.legNumber === gameShot.legNumber
      && current.startedAt === gameShot.startedAt
        ? { ...current, holdElapsed: true } : current), remainingMs);
    return () => window.clearTimeout(timer);
  }, [gameShot?.matchId, gameShot?.legNumber, gameShot?.startedAt, gameShot?.holdElapsed]);


  useEffect(() => {
    if (!scolia.fallbackActive || !kioskCode) return;
    let cancelled = false;
    scoliaControlBusy.current = true;
    setBusy(true);
    stateMutationEpochRef.current++;
    void api<KioskSnapshot>(`/kiosks/${encodeURIComponent(kioskCode)}/state`,{kioskToken}).then(data => {
      if(cancelled) return;
      scoliaTurnRef.current=null; scoliaPendingRef.current=[]; setScoliaPendingCount(0);
      snapshotRef.current=data; setSnapshot(data); setScoliaRealtimeDarts([]); setScoliaTurnActive(false); setScoliaRealtimeSeen(false);
      if(data.match?.status==="in_progress") setCompletion(null);
      resetInput();
    }).catch(cause=>{if(!cancelled) setManualQueueError("Kontroller score før manuell scoring: "+text(cause));}).finally(()=>{if(!cancelled){scoliaControlBusy.current=false;setBusy(false);}});
    return ()=>{cancelled=true;scoliaControlBusy.current=false;};
  }, [scolia.fallbackActive,kioskCode,kioskToken]);

  useEffect(() => {
    if (scoliaRealtimeConnected) return;
    scoliaTurnRef.current = null;
    setScoliaTurnActive(false);
    setScoliaRealtimeSeen(false);
    setScoliaRealtimeDarts([]);
  }, [scoliaRealtimeConnected]);

  const loadTestBoards = useCallback(async () => {
    try {
      const data = await legacyApi<TestChooserResponse>("kiosk-test-mode.php");
      if (mounted.current) { setTestBoards(Array.isArray(data.items) ? data.items : []); setError(""); }
    } catch (cause) { if (mounted.current) setError(text(cause)); }
  }, []);

  const createPairing = useCallback(async (force = false) => {
    if (effectiveTestMode || kioskCode) return;
    let token = kioskToken;
    if (force) {
      write("kioskToken", null);
      token = ensureKioskToken();
      setKioskToken(token);
      setPairingCode("");
      setPairingExpires("");
      write("pairingRequest", null);
      write("pairingExpires", null);
    }
    if (pairingCode && !force) return;
    try {
      const data = await legacyApi<PairingCreateResponse>("kiosk-pairing.php?action=create", {
        method: "POST",
        kioskToken: token,
        body: { device_name: `Kiosk v2 · ${navigator.platform || "nettbrett"}` },
      });
      const code = data.request.request_code;
      const expires = data.request.expires_at || "";
      if (!mounted.current) return;
      setPairingCode(code);
      setPairingExpires(expires);
      write("pairingRequest", code);
      write("pairingExpires", expires);
      setError("");
    } catch (cause) { if (mounted.current) setError(text(cause)); }
  }, [effectiveTestMode, kioskCode, kioskToken, pairingCode]);

  const checkPairing = useCallback(async () => {
    if (!pairingCode || effectiveTestMode || kioskCode) return;
    try {
      const data = await api<PairingStatusResponse>(`/kiosk-pairing-requests/${encodeURIComponent(pairingCode)}`, { kioskToken });
      if (data.status === "approved" && data.kiosk?.code) {
        const code = data.kiosk.code;
        write("kioskCode", code);
        write("pairingRequest", null);
        write("pairingExpires", null);
        if (!mounted.current) return;
        setKioskCode(code);
        setPairingCode("");
        setPairingExpires("");
        setSnapshot(data.snapshot || null);
        await loadState(code, kioskToken);
      }
    } catch (cause) {
      if (cause instanceof ApiError && [404, 409, 410].includes(cause.status)) {
        setPairingCode("");
        write("pairingRequest", null);
        write("pairingExpires", null);
        await createPairing(true);
        return;
      }
      if (mounted.current) setError(text(cause));
    }
  }, [pairingCode, effectiveTestMode, kioskCode, kioskToken, loadState, createPairing]);

  useEffect(() => {
    mounted.current = true;
    void api<Health>("/health").then((data) => {
      if (!mounted.current) return;
      setHealth(data);
      if (data.environment === "test" && testMode && !kioskCode) void loadTestBoards();
      else if (kioskCode) void loadState(kioskCode, kioskToken);
      else void createPairing();
    }).catch((cause) => setError(text(cause)));
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const handle = window.setInterval(() => {
      if (busy || manualQueueDepth > 0 || scoliaTurnActive || score !== "" || darts.length > 0 || checkoutScore !== null) return;
      if (kioskCode) {
        if ((completion && !scoliaPendingRef.current.length) || statePollInFlight.current) return;
        statePollInFlight.current=true;
        void loadState().finally(()=>{statePollInFlight.current=false;});
      }
      else if (effectiveTestMode) { if (!testBoards.length) void loadTestBoards(); }
      else if (pairingCode) void checkPairing();
      else void createPairing();
    }, 1500);
    return () => window.clearInterval(handle);
  }, [busy, completion, manualQueueDepth, scoliaTurnActive, score, darts.length, checkoutScore, kioskCode, effectiveTestMode, pairingCode, testBoards.length, loadState, loadTestBoards, checkPairing, createPairing]);

  useEffect(() => {
    if (skipNextThrowingReset.current) {
      skipNextThrowingReset.current = false;
      return;
    }
    resetInput();
  }, [throwingPlayerId]);

  useEffect(() => {
    if (match && ["assigned", "ready", "pending", "in_progress"].includes(String(match.status || ""))) {
      lastActiveMatchRef.current = match;
    }
  }, [match?.id, match?.status, match?.current_leg, match?.current_player_id, match?.player_a?.legs_won, match?.player_b?.legs_won]);

  useEffect(() => {
    if (!completion || manualQueueDepth > 0 || scoliaPendingRef.current.length || manualQueueError) return;
    void refreshPostMatchState();
  }, [completion?.matchId, manualQueueDepth, scoliaPendingCount, manualQueueError, kioskCode]);

  // Result verification is a server decision. Never count down or claim
  // another match while the last visit/result remains unconfirmed.
  useEffect(() => {
    if (!completion || completion.confirmed || manualQueueDepth > 0 || scoliaPendingRef.current.length || manualQueueError) return;
    const handle = window.setInterval(() => void refreshPostMatchState(), 2000);
    return () => window.clearInterval(handle);
  }, [completion?.matchId, completion?.confirmed, manualQueueDepth, scoliaPendingCount, manualQueueError, kioskCode]);

  useEffect(() => {
    if (!completion?.confirmed || manualQueueDepth > 0 || scoliaPendingRef.current.length || manualQueueError) return;
    if (completion.remainingSeconds <= 0) {
      void finishCompletion(false);
      return;
    }
    const handle = window.setTimeout(() => {
      setCompletion((current) => {
        if (!current?.confirmed) return current;
        return { ...current, remainingSeconds: Math.max(0, current.remainingSeconds - 1) };
      });
    }, 1000);
    return () => window.clearTimeout(handle);
  }, [completion?.matchId, completion?.confirmed, completion?.remainingSeconds, manualQueueDepth, scoliaPendingCount, manualQueueError]);

  useEffect(() => {
    // Do not issue a canonical next-match mutation before the initial
    // /state response proves the kiosk is actually idle. Otherwise boot
    // races with the first load and can claim a match unnecessarily.
    if (!kioskCode || !snapshot?.kiosk || completion || match || busy || manualQueueDepth > 0 || manualQueueError) return;
    const attempt = () => void claimNextMatch({ quiet: true });
    attempt();
    const handle = window.setInterval(attempt, 2500);
    return () => window.clearInterval(handle);
  }, [kioskCode, Boolean(snapshot?.kiosk), completion?.matchId, match?.id, busy, manualQueueDepth, scoliaPendingCount, manualQueueError]);

  async function selectTestBoard(board: TestBoard) {
    setBusy(true);
    setError("");
    resetInput();
    try {
      const data = await legacyApi<TestActivationResponse>("kiosk-test-mode.php", {
        method: "POST",
        kioskToken,
        body: { kiosk_id: Number(board.id), source: board.source || "physical" },
      });
      const code = String(data.kiosk?.code || "");
      if (!code) throw new Error("TEST-runtime mangler kiosk-kode.");
      const label = `${board.club_name} · Skive ${board.board_number}`;
      write("testMode", "1");
      write("kioskCode", code);
      write("testPhysicalBoardId", data.source_board?.id || data.physical_board?.id || board.id);
      write("testBoardLabel", label);
      setTestMode(true);
      setKioskCode(code);
      setPairingCode("");
      write("pairingRequest", null);
      write("pairingExpires", null);
      await loadState(code, kioskToken);
    } catch (cause) { setError(text(cause)); }
    finally { setBusy(false); }
  }

  async function mutate(action: () => Promise<KioskSnapshot>) {
    if (!kioskCode || busy) return;
    setBusy(true);
    setError("");
    // A GET started before start/undo must not overwrite the canonical
    // response and temporarily show the previous player or match status.
    stateMutationEpochRef.current += 1;
    try {
      const data = await action();
      snapshotRef.current = data;
      if (data.match) lastActiveMatchRef.current = data.match;
      setSnapshot(data);
      resetInput();
    } catch (cause) {
      setError(text(cause));
      await loadState().catch(() => undefined);
    } finally { setBusy(false); }
  }

  async function startMatch(starterId: string, expectedMatchId: string) {
    const current = snapshotRef.current?.match;
    if (!current?.id || String(current.id) !== expectedMatchId || !matchIsAssigned(current) ||
        ![String(current.player_a.id), String(current.player_b.id)].includes(starterId)) {
      setError("Kampen er endret. Velg startspiller på nytt.");
      return;
    }
    await mutate(() => api<KioskSnapshot>(`/kiosks/${encodeURIComponent(kioskCode)}/start-match`, {
      method: "POST", kioskToken,
      body: { starting_player_id: starterId, expected_match_id: expectedMatchId },
    }));
  }

  async function undoGameShot() {
    const shot = gameShot;
    if (!shot || !kioskCode || busy || gameShotUndoBusy || scoliaControlBusy.current) return;
    if (shot.takeoutSeen && (!shot.canonicalConfirmed || scoliaPendingRef.current.length)) {
      setError("Checkout-kastet må bekreftes av serveren før det kan angres.");
      return;
    }
    if (!shot.takeoutSeen) {
      const liveTurn = scoliaTurnRef.current;
      if (!liveTurn || liveTurn.matchId !== shot.matchId || liveTurn.playerId !== shot.playerId || !liveTurn.darts.length) {
        setError("Kastserien har endret seg. Oppdater status før du angrer.");
        return;
      }
    } else if (!window.confirm("Angre checkout? Siste Scolia-kast fjernes fra kampresultatet, og samme leg gjenåpnes.")) {
      return;
    }

    setGameShotUndoBusy(true);
    scoliaControlBusy.current = true;
    stateMutationEpochRef.current += 1;
    try {
      // The backend routes a non-finalized visit to DELETE_THROW, whereas a
      // confirmed checkout must be undone in the canonical scoring transaction.
      const undoRequest = () => api<{ action: string }>(
        `/kiosks/${encodeURIComponent(kioskCode)}/scolia/undo`,
        { method: "POST", kioskToken, body: { expected_match_id: shot.matchId } },
      );
      if (!shot.takeoutSeen) {
        for (let attempt = 0; ; attempt += 1) {
          try { await undoRequest(); break; }
          catch (cause) {
            if (attempt >= 5 || !(cause instanceof ApiError) || cause.status !== 409
              || !["scolia_no_buffered_throw", "scolia_buffer_not_ready"].includes(cause.code)) throw cause;
            await new Promise(resolve => window.setTimeout(resolve, 300));
          }
        }
        const live = scoliaTurnRef.current;
        if (live && live.matchId === shot.matchId && live.playerId === shot.playerId) {
          const next = { ...live, darts: live.darts.slice(0, -1),
            sourceTokens: live.sourceTokens.slice(0, -1), bridgeSequences: live.bridgeSequences.slice(0, -1) };
          scoliaTurnRef.current = next;
          setScoliaRealtimeDarts(next.darts);
          setScoliaTurnActive(next.darts.length > 0);
        }
      } else {
        await undoRequest();
        scoliaTurnRef.current = null;
        scoliaPendingRef.current = [];
        setScoliaPendingCount(0);
        setScoliaRealtimeSeen(false);
        setScoliaRealtimeDarts([]);
        setScoliaTurnActive(false);
        setCompletion(null);
        const fresh = await api<KioskSnapshot>(`/kiosks/${encodeURIComponent(kioskCode)}/state`, { kioskToken });
        snapshotRef.current = fresh;
        setSnapshot(fresh);
        resetInput();
      }
      setGameShot(null);
      setError("");
    } catch (cause) {
      setError(`Kunne ikke angre Game Shot: ${text(cause)}`);
    } finally {
      scoliaControlBusy.current = false;
      setGameShotUndoBusy(false);
    }
  }

  async function undo() {
    if (manualQueueDepth > 0 || scoliaPendingRef.current.length || scoliaTurnRef.current) return;
    if (scolia.automatic && !scolia.fallbackActive) {
      await scolia.undo();
      await loadState();
      return;
    }
    await mutate(() => api<KioskSnapshot>(`/kiosks/${encodeURIComponent(kioskCode)}/undo`, { method: "POST", kioskToken }));
  }

  async function claimNextMatch({ quiet = true }: { quiet?: boolean } = {}) {
    if (!kioskCode || nextMatchBusy.current || completion || manualQueueDepth > 0 || manualQueueError) return;
    nextMatchBusy.current = true;
    // An idle-state poll can finish after assignment. Fence those reads
    // before the POST, then keep the ref in sync with the returned match.
    stateMutationEpochRef.current += 1;
    try {
      const data = await api<NextMatchResponse>(`/kiosks/${encodeURIComponent(kioskCode)}/next-match`, {
        method: "POST",
        kioskToken,
      });
      if (data.assignment?.assigned) {
        if (mounted.current) {
          snapshotRef.current = data.state;
          lastActiveMatchRef.current = data.state?.match || null;
          setSnapshot(data.state);
          resetInput();
          setError("");
        }
      } else if (!quiet && data.assignment?.reason && !["no_ready_match", "no_active_tournament", "no_auto_tournament", "reservation_wait"].includes(String(data.assignment.reason))) {
        setError("Kunne ikke hente neste kamp akkurat nå.");
      }
    } catch (cause) {
      if (!quiet && mounted.current) setError(text(cause));
    } finally {
      nextMatchBusy.current = false;
    }
  }

  async function refreshPostMatchState() {
    if (!kioskCode || !completion || postMatchBusy.current || manualQueueDepth > 0 || scoliaPendingRef.current.length || manualQueueError) return;
    postMatchBusy.current = true;
    const requestedMatchId = completion.matchId;
    try {
      const data = await api<PostMatchResponse>(`/kiosks/${encodeURIComponent(kioskCode)}/post-match`, { kioskToken });
      if (!mounted.current) return;
      const remaining = Math.max(0, Number(data.remaining_seconds ?? data.result_display_seconds ?? 30));
      setCompletion((current) => {
        // The endpoint returns the kiosk's most recent completed match, which
        // may still be the PREVIOUS one while this checkout is being saved.
        // Never unlock "Vis neste kamp nå" for the wrong canonical match.
        if (!current || current.matchId !== requestedMatchId) return current;
        const confirmedMatch = data.last_completed_match
          && String(data.last_completed_match.id ?? "") === String(current.matchId)
          ? data.last_completed_match : null;
        if (!confirmedMatch) return current.confirmed ? current : {
          ...current,
          serverMatch: null,
          reservation: null,
          confirmed: false,
        };
        return {
          ...current,
          serverMatch: confirmedMatch,
          reservation: data.reservation ?? null,
          remainingSeconds: remaining,
          confirmed: true,
        };
      });
    } catch (cause) {
      if (mounted.current) setError(text(cause));
    } finally {
      postMatchBusy.current = false;
    }
  }

  async function finishCompletion(advanceNow = false) {
    if (!kioskCode || !completion?.confirmed || manualQueueDepth > 0 || scoliaPendingRef.current.length || manualQueueError || nextMatchBusy.current) return;
    nextMatchBusy.current = true;
    setBusy(true);
    // Fence already-started polling responses while this canonical mutation
    // decides whether to assign the next reserved match.
    stateMutationEpochRef.current += 1;
    const finishedId = completion.matchId;
    try {
      const data = await api<NextMatchResponse>(`/kiosks/${encodeURIComponent(kioskCode)}/next-match`, {
        method: "POST",
        kioskToken,
        body: { advance_now: advanceNow },
      });
      if (!mounted.current) return;
      if (data.assignment?.reason === "reservation_wait") {
        // Keep the confirmed winner display and retry when the hold ends,
        // rather than flashing an empty board with a pending reservation.
        setError("Neste kamp er reservert, men ikke frigitt ennå. Prøv igjen.");
        return;
      }
      // Clear the previous match before exposing the new snapshot. A poll
      // returning "no active match" must not revive this old winner screen.
      dismissedCompletedMatchRef.current = finishedId;
      lastActiveMatchRef.current = data.state?.match || null;
      snapshotRef.current = data.state;
      setCompletion(null);
      setSnapshot(data.state);
      resetInput();
      setError(data.assignment?.assigned === false && data.assignment?.reason === "no_ready_match"
        ? "Ingen kamp er klar på denne skiven ennå. Vi følger kampkøen."
        : "");
    } catch (cause) {
      if (mounted.current) setError(text(cause));
    } finally {
      nextMatchBusy.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function drainManualVisitQueue() {
    if (!kioskCode || manualQueueRunning.current || manualQueuePaused.current) return;
    manualQueueRunning.current = true;
    try {
      while (manualQueueRef.current.length > 0 && !manualQueuePaused.current) {
        const next = manualQueueRef.current[0];
        if (!next) break;
        try {
          const visitPath = next.endpoint === "scolia"
            ? `/kiosks/${encodeURIComponent(kioskCode)}/scolia/visit`
            : `/kiosks/${encodeURIComponent(kioskCode)}/visit`;
          await api<Record<string, unknown>>(visitPath, {
            method: "POST",
            kioskToken,
            body: next.body,
          });
          manualQueueRef.current = manualQueueRef.current.filter((item) => item.requestId !== next.requestId);
          if (mounted.current) {
            setManualQueueDepth(manualQueueRef.current.length);
            setManualQueueError("");
          }
        } catch (cause) {
          manualQueuePaused.current = true;
          if (mounted.current) {
            setManualQueueError("Kunne ikke bekrefte siste kast. Oppdater status før dere fortsetter.");
          }
        }
      }
    } finally {
      manualQueueRunning.current = false;
    }
  }

  async function refreshManualStatus() {
    if (!kioskCode || busy) return;
    setBusy(true);
    setManualQueueError("");
    manualQueuePaused.current = false;
    try {
      await drainManualVisitQueue();
      if (manualQueueRef.current.length > 0 || manualQueuePaused.current) {
        setManualQueueError("Kunne ikke bekrefte siste kast. Oppdater status og prøv igjen.");
        return;
      }
      const fresh = await api<KioskSnapshot>(`/kiosks/${encodeURIComponent(kioskCode)}/state`, { kioskToken });
      if (mounted.current) {
        setSnapshot(fresh);
        resetInput();
        setError("");
      }
    } catch (cause) {
      if (mounted.current) {
        setManualQueueError(`Kunne ikke hente oppdatert kampstatus: ${text(cause)}`);
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function enqueueManualVisit(
    body: Record<string, unknown>,
    optimisticMode: InputMode,
    optimisticScore: number,
    optimisticDarts: ManualDart[],
  ) {
    if (!kioskCode || !snapshot?.match) return;
    const clientTimestampMs = Date.now();
    const sequence = ++manualQueueSequence.current;
    const requestId = `manual:${clientTimestampMs}:${sequence}:${crypto.randomUUID().slice(0, 8)}`;
    const pending: PendingManualVisit = {
      requestId,
      clientTimestampMs,
      sequence,
      endpoint: "manual",
      body: {
        ...body,
        ack_only:true,expected_match_id:String(snapshot.match.id),
        request_id: requestId,
        client_timestamp_ms: clientTimestampMs,
        client_sequence: sequence,
      },
      optimisticMode,
      optimisticScore,
      optimisticDarts: [...optimisticDarts],
    };

    manualQueueRef.current = [...manualQueueRef.current, pending].sort((a, b) =>
      a.clientTimestampMs === b.clientTimestampMs
        ? a.sequence - b.sequence
        : a.clientTimestampMs - b.clientTimestampMs
    );
    setManualQueueDepth(manualQueueRef.current.length);
    setError("");
    stateMutationEpochRef.current += 1;
    const optimistic = optimisticManualSnapshot(snapshotRef.current || snapshot, optimisticMode, optimisticScore, optimisticDarts);
    snapshotRef.current = optimistic;
    skipNextThrowingReset.current = true;
    setSnapshot(optimistic);
    if (optimistic.match?.status === "completed" && optimistic.match.id) {
      setCompletion({
        matchId: Number(optimistic.match.id),
        localMatch: optimistic.match,
        serverMatch: null,
        reservation: null,
        remainingSeconds: 30,
        confirmed: false,
      });
    }
    resetInput();

    if (!manualQueuePaused.current) {
      void drainManualVisitQueue();
    }
  }


  function submitSumVisit(value: number, dartsUsed = 3) {
    if (Number(throwing?.remaining || 0) === value && dartsUsed < minimumCheckoutDarts(value)) {
      setError(`Checkout på ${value} kan ikke gjøres med ${dartsUsed} ${dartsUsed === 1 ? "pil" : "piler"}.`);
      return;
    }
    enqueueManualVisit(
      { score: value, darts_used: dartsUsed, input_mode: "sum" },
      "sum",
      value,
      [],
    );
  }

  function submitScore() {
    const value = Number(score || 0);
    if (!Number.isInteger(value) || value < 0 || !POSSIBLE_VISIT_SCORES.has(value)) {
      setError("Ugyldig score for tre piler.");
      return;
    }
    const remaining = Number(throwing?.remaining || 0);
    if (remaining - value === 0 && isCheckoutNumber(remaining)) {
      setCheckoutScore(value);
      return;
    }
    void submitSumVisit(value, 3);
  }

  function submitDartVisit() {
    if (!darts.length) {
      setError("Registrer minst én pil.");
      return;
    }
    const total = darts.reduce((sum, dart) => sum + manualDartScore(dart), 0);
    const remaining = Number(throwing?.remaining || 0);
    const checkout = remaining - total === 0 && isDoubleOut(darts);
    const payloadDarts = [...darts];
    while (!checkout && payloadDarts.length < 3) payloadDarts.push({ multiplier: "S", value: 0 });
    enqueueManualVisit(
      { input_mode: "per_dart", darts_used: checkout ? darts.length : 3, darts: payloadDarts },
      "per_dart",
      total,
      darts,
    );
  }

  function setManualMode(mode: InputMode) {
    if (!throwingPlayerId) return;
    setPlayerInputModes((current) => {
      const next = { ...current, [String(throwingPlayerId)]: mode };
      write("kioskPlayerInputModes", JSON.stringify(next));
      return next;
    });
    resetInput();
  }

  function addDart(value: number | "BULL", forcedMultiplier?: Multiplier) {
    if (busy || darts.length >= 3) return;
    const nextMultiplier = forcedMultiplier || multiplier;
    setDarts((current) => [...current, { multiplier: nextMultiplier, value }]);
  }

  function openDartEditor(index:number) {
    const turn=scoliaTurnRef.current, dart=turn?.darts[index];
    if(!turn || !dart || turn.bridgeSequences[index]==null) {setError("Vent på live-kastet, eller korriger kastsummen etter takeout.");return;}
    const sector=dart.value==="BULL" ? (dart.multiplier==="D"?"Bull":"25") : dart.value===0?"None":dart.multiplier+String(dart.value);
    setDartEdit({turn,index,sector});setDartEditError("");
  }
  async function saveDartEdit() {
    if(!dartEdit || dartEditBusy) return;
    const {turn,index,sector}=dartEdit, seq=turn.bridgeSequences[index];
    const isCurrent=()=>{const live=scoliaTurnRef.current;return live?.matchId===turn.matchId && live.playerId===turn.playerId && live.bridgeSequences[index]===seq;};
    if(!isCurrent()){setDartEditError("Kastserien er avsluttet. Rediger siste kast.");return;}
    setDartEditBusy(true);setDartEditError("Lagrer korrigering …");
    try{
      let result:{dart:ManualDart}|undefined;
      for(let attempt=0;attempt<6;attempt++){
        if(!isCurrent())throw Error("Kastserien er avsluttet. Kontroller siste kast.");
        try {result=await api<{dart:ManualDart}>(`/kiosks/${encodeURIComponent(kioskCode)}/scolia/correct-throw`,{method:"POST",kioskToken,body:{throw_index:index,sector,expected_match_id:turn.matchId,expected_player_id:turn.playerId,expected_bridge_sequence:seq}});break;}
        catch(cause){if(attempt===5 || !(cause instanceof ApiError) || cause.status!==409 || !["scolia_no_buffered_throw","scolia_buffer_not_ready"].includes(cause.code))throw cause;setDartEditError("Venter på registrering av pilen …");await new Promise(resolve=>setTimeout(resolve,1000));}
      }
      const live=scoliaTurnRef.current;
      if(!result || !live || !isCurrent())throw Error("Kontroller det sist registrerte kastet.");
      const next={...live,darts:live.darts.map((dart,i)=>i===index?result!.dart:dart)};
      scoliaTurnRef.current=next;setScoliaRealtimeDarts(next.darts);setDartEdit(null);
    }catch(cause){setDartEditError(text(cause));}finally{setDartEditBusy(false);}
  }
  async function changeScoliaMode() {
    if (busy || manualQueueDepth || scoliaControlBusy.current) return;
    const resume=scolia.fallbackActive;
    if (!window.confirm(resume ? "Er score kontrollert og skiva tom? Scolia overtar automatisk." : "Bytte til manuell scoring? Bekreftede kast beholdes. Kontroller og registrer eventuell uferdig kastserie manuelt. Ta ut pilene.")) return;
    setBusy(true);scoliaControlBusy.current=true;stateMutationEpochRef.current++;
    try {
      if(resume) await scolia.forceResume(); else await scolia.forceFallback();
      const data=await api<KioskSnapshot>(`/kiosks/${encodeURIComponent(kioskCode)}/state`,{kioskToken});
      scoliaTurnRef.current=null;scoliaPendingRef.current=[];setScoliaPendingCount(0);
      snapshotRef.current=data;setSnapshot(data);setScoliaRealtimeDarts([]);setScoliaRealtimeSeen(false);setScoliaTurnActive(false);
      resetInput();setSettingsOpen(false);
    }catch(cause){setError(text(cause));}finally{scoliaControlBusy.current=false;setBusy(false);}
  }

  async function overrideScoliaPendingQueue() {
    if (!kioskCode || busy || scoliaControlBusy.current || !scolia.fallbackActive) return;
    const expectedMatchId = String(snapshotRef.current?.match?.id || "");
    if (!/^\d+$/.test(expectedMatchId) || expectedMatchId === "0") {
      setError("Oppdater kampen før du overstyrer Scolia-køen.");
      return;
    }
    const queue = scolia.board?.queue;
    const count = Number(queue?.queued || 0) + Number(queue?.processing || 0)
      + Number(queue?.failed || 0) + Number(queue?.dead_letter || 0);
    if (count <= 0) { await scolia.refresh(); return; }
    if (!window.confirm(
      `Overstyre ${count} ventende Scolia-hendelser på denne skiva?\n\n`
      + "Dette kan inkludere kast som IKKE er registrert i kampen. De blir bevart i hendelsesloggen, "
      + "men blir IKKE automatisk regnet med.\n\n"
      + "Kontroller poengstillingen og ta ut pilene. Manglende kast må legges inn manuelt. "
      + "Skiva forblir i manuell scoring til du selv velger «Score avstemt · bruk Scolia».\n\n"
      + "Bekrefter du at scoren er kontrollert og skiva er tom?"
    )) return;
    setBusy(true);
    scoliaControlBusy.current = true;
    stateMutationEpochRef.current += 1;
    try {
      const result = await api<{ignored:number}>(`/kiosks/${encodeURIComponent(kioskCode)}/scolia/fallback`, {
        method: "POST", kioskToken,
        body: { expected_match_id: expectedMatchId, override_pending: true, reconciled: true, acknowledge_skip_pending: true },
      });
      scoliaTurnRef.current = null;
      scoliaPendingRef.current = [];
      setScoliaPendingCount(0);
      setScoliaTurnActive(false);
      setScoliaRealtimeDarts([]);
      setScoliaRealtimeSeen(false);
      const fresh = await api<KioskSnapshot>(`/kiosks/${encodeURIComponent(kioskCode)}/state`, { kioskToken });
      snapshotRef.current = fresh;
      setSnapshot(fresh);
      resetInput();
      setError(`${Number(result.ignored || 0)} Scolia-hendelser er overstyrt. Fortsett manuelt, og avstem scoren før Scolia startes igjen.`);
      setSettingsOpen(false);
      await scolia.refresh();
    } catch (cause) {
      setError(`Kunne ikke overstyre Scolia-køen: ${text(cause)}`);
    } finally {
      scoliaControlBusy.current = false;
      setBusy(false);
    }
  }

  function openVisitEditor(index: number) {
    if (busy || manualQueueDepth > 0 || scoliaTurnRef.current || scoliaPendingRef.current.length) return;
    const visit = recentEditableVisits()[index];
    if (!visit?.id) return;
    setVisitEditIndex(index);
    setVisitEditId(String(visit.id));
    visitEditBaseline.current={matchId:String(snapshot?.match?.id),latestId:String(recentEditableVisits()[0]?.id),score:Number(visit.score||0)};
    setVisitEditValue(String(Number(visit.score || 0)));
    setVisitEditError("");
  }

  function editVisitKey(key: string) {
    if (busy) return;
    setVisitEditError("");
    if (key === "del") {
      setVisitEditValue((current) => current.slice(0, -1));
      return;
    }
    setVisitEditValue((current) => current.length >= 3 ? current : (current === "0" ? key : `${current}${key}`));
  }

  function closeVisitEditor() {
    if (busy) return;
    setVisitEditIndex(null);
    setVisitEditId(null);
    setVisitEditValue("");
    setVisitEditError("");
  }

  async function saveVisitEdit() {
    if (busy || manualQueueDepth > 0 || scoliaTurnRef.current || scoliaPendingRef.current.length || visitEditIndex === null || visitEditId === null || !kioskCode) return;
    const correctedScore = Number(visitEditValue || 0);
    if (!POSSIBLE_VISIT_SCORES.has(correctedScore)) {
      setVisitEditError("Denne summen kan ikke oppnås med tre piler.");
      return;
    }

    setBusy(true);
    setVisitEditError("Oppdaterer kast …");
    try {
      if (isTestEnvironment || health?.environment === "prod") {
        const baseline=visitEditBaseline.current;
        if (!baseline) throw new Error("Åpne kastet på nytt.");
        stateMutationEpochRef.current+=1;
        const next=await api<KioskSnapshot>(`/kiosks/${encodeURIComponent(kioskCode)}/correct-visit`,{
          method:"POST",kioskToken,body:{match_id:baseline.matchId,visit_id:visitEditId,expected_latest_visit_id:baseline.latestId,expected_score:baseline.score,score:correctedScore},
        });
        snapshotRef.current=next;
        setSnapshot(next);
        resetInput();
        setVisitEditIndex(null);
        setVisitEditId(null);
        setVisitEditValue("");
        setVisitEditError("");
        return;
      }
      const fresh = await api<KioskSnapshot>(`/kiosks/${encodeURIComponent(kioskCode)}/state`, { kioskToken });
      const freshVisits = recentEditableVisits(fresh);
      const selected = freshVisits[visitEditIndex];
      if (!selected || String(selected.id || 0) !== visitEditId) {
        setVisitEditError("Kampen har endret seg. Lukk og åpne kastet på nytt.");
        return;
      }

      const affected = freshVisits.slice(0, visitEditIndex + 1);
      const newerChronological = affected.slice(0, visitEditIndex).reverse();
      let next = fresh;

      for (let index = 0; index <= visitEditIndex; index += 1) {
        next = await api<KioskSnapshot>(`/kiosks/${encodeURIComponent(kioskCode)}/undo`, { method: "POST", kioskToken });
      }

      next = await api<KioskSnapshot>(`/kiosks/${encodeURIComponent(kioskCode)}/visit`, {
        method: "POST",
        kioskToken,
        body: { input_mode: "sum", score: correctedScore, darts_used: Number(selected.darts_used || 3) },
      });

      for (const visit of newerChronological) {
        next = await api<KioskSnapshot>(`/kiosks/${encodeURIComponent(kioskCode)}/visit`, {
          method: "POST",
          kioskToken,
          body: { input_mode: "sum", score: Number(visit.score || 0), darts_used: Number(visit.darts_used || 3) },
        });
      }

      snapshotRef.current=next;
      setSnapshot(next);
      resetInput();
      setVisitEditIndex(null);
      setVisitEditId(null);
      setVisitEditValue("");
      setVisitEditError("");
    } catch (cause) {
      setVisitEditError(text(cause));
      await loadState().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  async function resetTerminal() {
    setBusy(true);
    setError("");
    try {
      await scolia.releaseLease();
      if (kioskCode) await api(`/kiosks/${encodeURIComponent(kioskCode)}/unpair`, { method: "POST", kioskToken }).catch(() => undefined);
      clearKioskRuntime();
      resetInput();
      setKioskCode("");
      setSnapshot(null);
      setPairingCode("");
      setPairingExpires("");
      setSettingsOpen(false);
      if (effectiveTestMode) await loadTestBoards();
      else {
        write("kioskToken", null);
        const token = ensureKioskToken();
        setKioskToken(token);
      }
    } finally { setBusy(false); }
  }

  async function leaveTestMode() {
    setBusy(true);
    setError("");
    try {
      await scolia.releaseLease();
      clearKioskRuntime();
      resetInput();
      write("testMode", null);
      setTestMode(false);
      setKioskCode("");
      setSnapshot(null);
      setTestBoards([]);
      setPairingCode("");
      setSettingsOpen(false);
    } finally { setBusy(false); }
  }

  const view = useMemo(() => {
    if (!health) return "loading";
    if (effectiveTestMode && !kioskCode) return "test-chooser";
    if (!kioskCode) return "pairing";
    if (!snapshot?.kiosk) return "loading";
    if (completion) return "completed";
    if (!match) return "idle";
    if (matchIsAssigned(match)) return "assigned";
    return "match";
  }, [health, effectiveTestMode, kioskCode, snapshot, match, completion]);

  // Recheck visible content changes from React state, never by watching DOM
  // mutations. This avoids an observer loop during frequent score refreshes.
  const viewportContentKey = [
    view, match?.id, match?.status, completion?.matchId, completion?.confirmed,
    manualQueueDepth, manualQueueError, error, scolia.runtimeError,
    scolia.leasePending, scolia.leaseFallback, scolia.fallbackActive, scolia.available, inputMode,
    throwing?.remaining, scoliaRealtimeDarts.length, scolia.board?.buffer?.darts?.length,
  ].join("|");
  const kioskViewportRef = useKioskViewportSafety(viewportContentKey);

  const headerTitle = kiosk?.name || (effectiveTestMode ? "Testterminal" : "Skiveterminal");
  const headerSubtitle = kiosk?.club?.name || (effectiveTestMode ? "Isolert TEST-runtime" : "Blindleia Darts");
  const connectionLabel = kiosk ? `Skive ${kiosk.board_number}` : effectiveTestMode ? "TEST" : "Ikke paret";

  return <div ref={kioskViewportRef} className="kiosk-shell" data-kiosk-layout="fit">
    {effectiveTestMode && <div className="test-banner">TESTMODUS · isolert fra PROD{testBoardLabel ? ` · ${testBoardLabel}` : " · velg skive"}</div>}

    <header className="kiosk-topbar">
      <div className="v2-brand">
        <img className="v2-logo" src={kiosk?.club?.logo_url || "/static/club-logos/blindleia-dartklubb-logo.png"} alt="" />
        <div><strong>{headerTitle}</strong><span>{headerSubtitle}</span></div>
      </div>
      <div className="v2-top-actions">
        <span className={`pill ${kiosk ? "good" : effectiveTestMode ? "warn" : ""}`}><span className="dot" />{connectionLabel}</span>
        <button className="kiosk-settings-button" type="button" aria-label="Innstillinger" onClick={() => setSettingsOpen(true)}>⚙</button>
      </div>
    </header>

    <main className="kiosk-main"><section className="kiosk-card">
      {error && <div className="notice bad">{error}</div>}
      {/* The optimistic visit queue persists in the background. Its depth remains in Settings,
          but never inserts a status row that displaces the keypad while a throw is saved. */}
      {manualQueueError && <div className="notice bad" role="alert"><span>{manualQueueError}</span><button className="button secondary small" disabled={busy} onClick={() => void refreshManualStatus()}>Oppdater status</button></div>}
      {kioskCode && scoliaConfigured && <ScoliaRuntimePanel hideHealthy={view === "match"} snapshotMode={kiosk?.scoring_mode || "manual"} board={scolia.board} leasePending={scolia.leasePending} leaseFallback={scolia.leaseFallback} leaseError={scolia.leaseError} runtimeError={scolia.runtimeError} available={scolia.available} fallbackActive={scolia.fallbackActive} automatic={scolia.automatic} remaining={scolia.fallbackRemainingSeconds} awaitingConfirmation={scolia.fallbackAwaitingConfirmation} busy={scolia.busy} onRetryLease={scolia.retryLease} onFallback={changeScoliaMode} onResume={changeScoliaMode} onOverrideQueue={overrideScoliaPendingQueue} onResetPhase={scolia.resetPhase} />}

      {view === "loading" && <div className="kiosk-hero"><span className="pill">Skiveterminal</span><h2>Starter terminalen …</h2><p>Henter skive og kampstatus.</p></div>}
      {view === "test-chooser" && <TestChooser boards={testBoards} busy={busy} onChoose={selectTestBoard} onExit={() => void leaveTestMode()} />}
      {view === "pairing" && <PairingView code={pairingCode} expires={pairingExpires} busy={busy} onNew={() => void createPairing(true)} />}
      {view === "idle" && kiosk && <div className="kiosk-hero"><span className="pill good"><span className="dot" />Klar</span><p>{kiosk.club?.name || "Blindleia Dartklubb"}</p><h1>Skive {kiosk.board_number}</h1>{snapshot?.active_tournament?.name ? <><span className="pill">{snapshot.active_tournament.name}</span><p>Venter på kamp i aktiv turnering</p></> : <><span className="pill">Ingen aktiv turnering</span><p>Skiva er klar, men er ikke med i en aktiv turnering akkurat nå.</p></>}</div>}
      {view === "completed" && completion && kiosk && <CompletionView completion={completion} board={kiosk.board_number} busy={busy || nextMatchBusy.current}
        onNext={() => void finishCompletion(true)}
        onUndo={gameShot?.matchId === completion.matchId && gameShot.canonicalConfirmed ? () => void undoGameShot() : undefined} />}
      {view === "assigned" && match && kiosk && <AssignedView key={String(match.id)} match={match} board={kiosk.board_number} busy={busy} onStart={startMatch} />}
      {view === "match" && match && kiosk && <MatchView match={match} board={kiosk.board_number} scoringMode={effectiveScoringMode} scoliaConnected={Boolean(scolia.automatic && scolia.available)} scoliaBoard={scoliaRealtimeSeen ? { ...(scolia.board || {}), buffer: scoliaTurnRef.current ? { match_id: scoliaTurnRef.current.matchId, player_id: scoliaTurnRef.current.playerId, darts: scoliaRealtimeDarts } : null } as ScoliaRuntimeBoard : scolia.board} scoliaLiveTurn={scoliaTurnRef.current} lastScoliaVisit={null} inputMode={inputMode} multiplier={multiplier} darts={darts} score={score} busy={busy || Boolean(scolia.busy) || Boolean(manualQueueError)} manualQueueDepth={manualQueueDepth+scoliaPendingCount} onMode={setManualMode} onMultiplier={setMultiplier} onDart={addDart} onDartBack={() => setDarts((current) => current.slice(0, -1))} onDartSubmit={() => void submitDartVisit()} onScore={setScore} onSubmit={submitScore} onUndo={() => void undo()} onEditVisit={openVisitEditor} visitEditingAllowed={!scoliaTurnActive && !scoliaPendingCount} onCorrectDart={openDartEditor} />}
    </section></main>

    {settingsOpen && <SettingsDialog onChangeScoliaMode={scoliaConfigured && !scolia.leasePending ? () => void changeScoliaMode() : undefined} fallbackActive={scolia.fallbackActive} scoliaAvailable={scolia.available} onResetScoliaPhase={view === "match" && scolia.automatic && scolia.available ? () => void scolia.resetPhase() : undefined} scoliaBusy={Boolean(scolia.busy)} scoliaStatus={scoliaConfigured ? (scolia.available ? (scolia.board?.physical_board_status || scolia.board?.board_status || "Online") : "Ikke tilkoblet") : undefined} isTest={effectiveTestMode} hasKiosk={Boolean(kioskCode)} busy={busy} safeLayout={safeLayout} onToggleSafeLayout={() => { const next = !safeLayout; setSafeLayout(next); write("kioskSafeLayout", next ? "1" : null); }} manualQueueDepth={manualQueueDepth} manualQueueError={manualQueueError} onRefreshStatus={() => void refreshManualStatus()} onClose={() => setSettingsOpen(false)} onReload={() => window.location.reload()} onReset={() => void resetTerminal()} onExitTest={() => void leaveTestMode()} />}

    {gameShot && !gameShotCanRevealResult(gameShot)
      && !dartEdit && (view === "match" || view === "completed") && !scolia.fallbackActive && <GameShotOverlay
      shot={gameShot}
      busy={gameShotUndoBusy || busy}
      onUndo={() => void undoGameShot()}
    />}

    {checkoutScore !== null && <div className="login-shell kiosk-dialog-overlay"><div className="login-card kiosk-dialog-card" role="dialog" aria-modal="true" aria-label="Antall checkout-piler"><span className="pill good">Checkout · {checkoutScore}</span><h1>Hvor mange piler?</h1><p>Velg antall piler som faktisk ble kastet. Denne summen krever minst {minimumCheckoutDarts(checkoutScore)} {minimumCheckoutDarts(checkoutScore) === 1 ? "pil" : "piler"}. Ved «Per pil» registreres antallet automatisk.</p><div className="grid three">{[1, 2, 3].map((used) => <button key={used} className="button" disabled={busy || used < minimumCheckoutDarts(checkoutScore)} title={used < minimumCheckoutDarts(checkoutScore) ? "Umulig checkout med så få piler" : undefined} onClick={() => submitSumVisit(checkoutScore, used)}>{used} pil{used > 1 ? "er" : ""}</button>)}</div><button className="button secondary" onClick={() => setCheckoutScore(null)}>Avbryt</button></div></div>}

    {dartEdit && <div className="visit-edit-overlay-v2"><section className="visit-edit-dialog-v2" role="dialog" aria-modal="true" aria-label="Korriger pil"><h2>Korriger pil {dartEdit.index+1}</h2><p>Ikke ta ut pilene før korrigeringen er lagret.</p><label>Riktig felt <select className="scolia-sector-select" disabled={dartEditBusy} value={dartEdit.sector} onChange={event=>setDartEdit({...dartEdit,sector:event.target.value})}>{["None","25","Bull",...["S","D","T"].flatMap(m=>Array.from({length:20},(_,i)=>m+(i+1)))].map(value=><option key={value} value={value}>{value==="None"?"Bom (0)":value==="Bull"?"Bull (50)":value}</option>)}</select></label><p aria-live="polite">{dartEditError}</p><div className="row-actions"><button className="button secondary" disabled={dartEditBusy} onClick={()=>setDartEdit(null)}>Avbryt</button><button className="button" disabled={dartEditBusy} onClick={()=>void saveDartEdit()}>Lagre</button></div></section></div>}
    {visitEditIndex !== null && (() => {
      const selected = recentEditableVisits().find((visit) => String(visit.id || 0) === visitEditId);
      if (!selected) return null;
      return <div className="visit-edit-overlay-v2" role="presentation"><section className="visit-edit-dialog-v2" role="dialog" aria-modal="true" aria-label="Rediger kast"><div className="visit-edit-head-v2"><div><span>Rediger kast</span><h2>{selected.player_name || "Spiller"}</h2></div><button type="button" className="kiosk-settings-button" disabled={busy} onClick={closeVisitEditor}>×</button></div><p>Kast #{Number(selected.visit_number || 0)} · {Number(selected.score || 0)} poeng · gjenstod {Number(selected.remaining_after ?? 0)}</p><div className="visit-edit-display-v2">{visitEditValue || "0"}</div><div className="visit-edit-keypad-v2">{["1", "2", "3", "4", "5", "6", "7", "8", "9", "del", "0", "save"].map((key) => <button type="button" key={key} className={key === "save" ? "primary" : ""} disabled={busy} onClick={() => key === "save" ? void saveVisitEdit() : editVisitKey(key)}>{key === "del" ? "⌫" : key === "save" ? "✓" : key}</button>)}</div><p className={visitEditError && visitEditError !== "Oppdaterer kast …" ? "visit-edit-error-v2" : "visit-edit-note-v2"}>{visitEditError || "Kastene etter dette regnes om automatisk."}</p></section></div>;
    })()}
  </div>;
}

function SettingsDialog({ onChangeScoliaMode, fallbackActive, scoliaAvailable, onResetScoliaPhase, scoliaBusy, scoliaStatus, isTest, hasKiosk, busy, safeLayout, onToggleSafeLayout, manualQueueDepth, manualQueueError, onRefreshStatus, onClose, onReload, onReset, onExitTest }: {
  onChangeScoliaMode?:()=>void;
  fallbackActive:boolean;
  scoliaAvailable:boolean;
  onResetScoliaPhase?: () => void;
  scoliaBusy: boolean;
  scoliaStatus?: string;
  isTest: boolean;
  hasKiosk: boolean;
  busy: boolean;
  safeLayout: boolean;
  onToggleSafeLayout: () => void;
  manualQueueDepth: number;
  manualQueueError: string;
  onRefreshStatus: () => void;
  onClose: () => void;
  onReload: () => void;
  onReset: () => void;
  onExitTest: () => void;
}) {
  return <div className="kiosk-dialog-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="kiosk-settings-dialog" role="dialog" aria-modal="true" aria-label="Skiveterminal innstillinger">
      <div className="kiosk-settings-head"><div><span>Skiveterminal</span><h2>Innstillinger</h2></div><button className="kiosk-settings-button" type="button" aria-label="Lukk" onClick={onClose}>×</button></div>
      <div className="kiosk-settings-actions">
        <div className="notice"><strong>Lagringsstatus</strong><span>{manualQueueError ? "Krever avstemming" : manualQueueDepth > 0 ? `${manualQueueDepth} kast venter på bekreftelse` : "Alle kast er bekreftet"}</span>{(manualQueueDepth > 0 || manualQueueError) && <button className="button secondary small" disabled={busy} onClick={onRefreshStatus}>Oppdater status</button>}</div>
        {scoliaStatus && <div className="notice"><strong>Scolia</strong><span>{scoliaStatus}</span>{onChangeScoliaMode && <button className="button secondary" disabled={busy || scoliaBusy || manualQueueDepth>0 || (fallbackActive && !scoliaAvailable)} onClick={onChangeScoliaMode}>{fallbackActive?"Bruk Scolia igjen":"Tving manuell scoring"}</button>}{onResetScoliaPhase && <button className="button secondary small" disabled={busy || scoliaBusy} onClick={onResetScoliaPhase}>Reset fase</button>}</div>}
        <button className="button secondary" type="button" onClick={onToggleSafeLayout}>{safeLayout ? "Bruk automatisk visning" : "Vis alle knapper (sikker visning)"}</button>
        <button className="button secondary" disabled={busy} onClick={onReload}>Last inn terminalen på nytt</button>
        {hasKiosk && <button className="button secondary" disabled={busy} onClick={onReset}>{isTest ? "Bytt testskive" : "Fjern pairing"}</button>}
        {isTest && <button className="button danger" disabled={busy} onClick={onExitTest}>Avslutt testmodus</button>}
      </div>
    </section>
  </div>;
}

function ScoliaRuntimePanel({ hideHealthy, snapshotMode, board, leasePending, leaseFallback, leaseError, runtimeError, available, fallbackActive, automatic, remaining, awaitingConfirmation, busy, onRetryLease, onFallback, onResume, onOverrideQueue, onResetPhase }: {
  hideHealthy: boolean;
  snapshotMode: string;
  board: ScoliaRuntimeBoard | null;
  leasePending: boolean;
  leaseFallback: boolean;
  leaseError: string;
  runtimeError: string;
  available: boolean;
  fallbackActive: boolean;
  automatic: boolean;
  remaining: number;
  awaitingConfirmation: boolean;
  busy: string;
  onRetryLease: () => Promise<void>;
  onFallback: () => Promise<void>;
  onResume: () => Promise<void>;
  onOverrideQueue: () => Promise<void>;
  onResetPhase: () => Promise<void>;
}) {
  const relevant = snapshotMode === "scolia" || leasePending || leaseFallback || board?.mode === "live" || fallbackActive || Boolean(board?.serial_number);
  if (!relevant) return null;
  if (leasePending) return <div className="scolia-kiosk-strip warn"><div><strong>TEST kobler til fysisk Scolia …</strong><span>{leaseError || "Oppretter midlertidig lease. Manuell scoring er sperret mens tilkoblingen etableres."}</span></div><span className="pill warn">TEST · Scolia</span></div>;
  if (leaseFallback) return <div className="scolia-kiosk-strip warn"><div><strong>Scolia kunne ikke kobles til · manuell scoring aktiv</strong><span>{leaseError || "TEST-leasen kunne ikke etableres. Kampen kan fortsette manuelt."}</span></div><button className="button secondary small" disabled={Boolean(busy)} onClick={() => void onRetryLease()}>Prøv Scolia igjen</button></div>;
  const queuePending = Number(board?.queue?.queued || 0) + Number(board?.queue?.processing || 0)
    + Number(board?.queue?.failed || 0) + Number(board?.queue?.dead_letter || 0);
  if (fallbackActive) return <div className="scolia-kiosk-strip warn"><div><strong>{available ? "Scolia er tilbake – score må avstemmes" : "Scolia offline · manuell fallback"}</strong><span>{queuePending > 0 ? `${queuePending} Scolia-hendelser venter. Du kan fortsette manuelt eller overstyre køen etter kontroll av score.` : available ? "Fortsett manuelt til scoren er kontrollert." : "Kampen kan fortsette manuelt mens kiosken følger forbindelsen."}</span>{runtimeError && <span className="error-copy">{runtimeError}</span>}</div><div className="row-actions">{queuePending > 0 && <button className="button secondary small" disabled={Boolean(busy)} onClick={() => void onOverrideQueue()}>Overstyr ventende kast ({queuePending})</button>}{available && <button className="button small" disabled={Boolean(busy)} onClick={() => void onResume()}>Score avstemt · bruk Scolia</button>}<button className="button secondary small" disabled={Boolean(busy)} onClick={() => void onResetPhase()}>Reset fase</button></div></div>;
  if (automatic && !available) return <div className="scolia-kiosk-strip warn"><div><strong>Scolia-forbindelsen er brutt</strong><span>Prøver igjen. Manuell fallback {awaitingConfirmation ? "avventer bekreftelse fra serveren" : remaining > 0 ? `om ca. ${remaining} sek` : "aktiveres nå"}.</span>{runtimeError && <span className="error-copy">{runtimeError}</span>}</div><button className="button secondary small" disabled={Boolean(busy)} onClick={() => void onFallback()}>Bruk manuell nå</button></div>;
  if (automatic && available && hideHealthy) return null;
  if (automatic && available) return <div className="scolia-kiosk-strip good"><div><strong>Scolia tilkoblet · automatisk scoring</strong><span>{board?.physical_board_status || board?.board_status || "Online"}{board?.board_phase ? ` · ${board.board_phase}` : ""}</span></div><div className="row-actions"><span className="pill good"><span className="dot" />Live</span><button className="button secondary small" disabled={Boolean(busy)} onClick={() => void onResetPhase()}>Reset fase</button></div></div>;
  return <div className="scolia-kiosk-strip"><div><strong>Scolia er ikke aktiv</strong><span>{runtimeError || "Kiosken bruker manuell scoring."}</span></div><span className="pill">Manuell</span></div>;
}

function TestChooser({ boards, busy, onChoose, onExit }: { boards: TestBoard[]; busy: boolean; onChoose: (board: TestBoard) => Promise<void>; onExit: () => void }) {
  return <div className="kiosk-hero test-chooser"><span className="pill warn">TEST</span><h2>Velg skiva du vil teste</h2><p>Ingen pairing. Velg den fysiske skiva du vil simulere; kamp og scoring går kun til TEST.</p><div className="test-board-grid">{boards.map((board) => <button key={`${board.source || "physical"}-${board.id}`} className="test-board" disabled={busy} onClick={() => void onChoose(board)}><strong>Skive {board.board_number}</strong><span>{board.club_name}{board.scoring_mode === "scolia" ? " · Scolia" : " · Manuell"}</span></button>)}</div>{!boards.length && <div className="empty">Laster skiver …</div>}<button className="button secondary test-exit" disabled={busy} onClick={onExit}>Tilbake til PROD</button></div>;
}

function PairingView({ code, expires, busy, onNew }: { code: string; expires: string; busy: boolean; onNew: () => void }) {
  return <div className="kiosk-hero pairing-view"><span className="pill">Førstegangsoppsett</span><h2>Koble nettbrettet til riktig skive</h2>{code ? <><img src={qrUrl(code)} width="230" height="230" alt="QR-kode til Utstyr" /><div className="pair-code">{code}</div><p>Scan QR-koden med adminmobilen, eller skriv koden inne på skiva i Utstyr. Terminalen går videre automatisk.{expires ? ` Koden utløper ${new Date(String(expires).replace(" ", "T")).toLocaleTimeString("nb-NO", { hour: "2-digit", minute: "2-digit" })}.` : ""}</p></> : <p>Lager pairingkode …</p>}<button className="button secondary" disabled={busy} onClick={onNew}>Lag ny kode</button></div>;
}

function CompletionView({ completion, board, busy, onNext, onUndo }: {
  completion: CompletionState;
  board: number;
  busy: boolean;
  onNext: () => void;
  onUndo?: () => void;
}) {
  const local = completion.localMatch;
  const server = completion.serverMatch;
  const aName = server?.player_a_name || local.player_a.display_name;
  const bName = server?.player_b_name || local.player_b.display_name;
  const aLegs = Number(server?.legs_a ?? local.player_a.legs_won ?? 0);
  const bLegs = Number(server?.legs_b ?? local.player_b.legs_won ?? 0);
  const winner = server?.winner_name || (aLegs > bLegs ? aName : bName);
  const next = completion.reservation;
  return <div className="assigned-view">
    <div className="match-tools"><span className="pill good" title={`Skive ${board} · resultat registrert`}>Resultat registrert</span><span className="pill">{server?.round_label || server?.bracket_label || local.round_label || local.bracket_label || "Kamp"}</span></div>
    <div className="kiosk-hero">
      <span className={`pill ${completion.confirmed ? "good" : "warn"}`}>{completion.confirmed ? "KAMP FERDIG" : "AVVENTER RESULTAT"}</span>
      <h1 title={completion.confirmed ? `${winner} vinner` : undefined}>{completion.confirmed ? `${compactKioskPlayerName(winner)} vinner` : "Bekrefter kampen …"}</h1>
      <div className="versus assigned-versus">
        <div className="player-tile"><p title={aName} aria-label={aName}>{compactKioskPlayerName(aName)}</p><div className="remaining">{aLegs}</div></div>
        <div className="vs-mark">–</div>
        <div className="player-tile"><p title={bName} aria-label={bName}>{compactKioskPlayerName(bName)}</p><div className="remaining">{bLegs}</div></div>
      </div>
      {next ? <div className="notice"><strong>Neste kamp</strong><span>{next.player_a_name || "Spiller"} – {next.player_b_name || "Spiller"} · {next.round_label || next.bracket_label || "Kamp"}</span></div> : <p>Skiva følger kampkøen og klargjør neste kvalifiserte kamp.</p>}
      <p role="status" aria-live="polite">{completion.confirmed ? `Neste kamp vises om ${completion.remainingSeconds} sek` : "Resultatet er ikke bekreftet av serveren. Skiva blir på denne kampen til lagringen er kontrollert."}</p>
      {onUndo && <button className="button secondary" disabled={busy || !completion.confirmed} onClick={onUndo}>Angre Game Shot · gjenåpne kampen</button>}
      <button className="button start-match-button" disabled={busy || !completion.confirmed} onClick={onNext}>Vis neste kamp nå</button>
    </div>
  </div>;
}

/**
 * Kiosk cards must remain readable at 500–820 CSS px, also for several
 * middle names. This only changes presentation; IDs and canonical names
 * remain untouched. The entire name stays on title/accessible labels.
 */
function compactKioskPlayerName(value: string): string {
  const name = String(value || "").trim().replace(/\s+/g, " ");
  if (!name) return "Spiller";
  const words = name.split(" ");
  if (name.length <= 22 && words.length <= 3) return name;
  if (words.length === 1) return name.length > 24 ? `${Array.from(name).slice(0, 23).join("")}…` : name;
  const first = words[0]!;
  const last = words[words.length - 1]!;
  const firstLast = `${first} ${last}`;
  if (firstLast.length <= 24) return firstLast;
  const initial = Array.from(first)[0] || "";
  const abbreviated = `${initial}. ${last}`;
  if (abbreviated.length <= 24) return abbreviated;
  return `${initial}. ${Array.from(last).slice(0, 20).join("")}…`;
}

function AssignedView({ match, board, busy, onStart }: {
  match: KioskMatch; board: number; busy: boolean;
  onStart: (starterId: string, expectedMatchId: string) => Promise<void>;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [angle, setAngle] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [starting, setStarting] = useState(false);
  const locked = useRef(false);
  const timer = useRef<number | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  const blocked = busy || spinning || starting;
  const selectedPlayer = [match.player_a, match.player_b].find(player => String(player.id) === selected);
  const start = async (playerId: string) => {
    setStarting(true);
    try {
      await onStart(playerId, String(match.id));
    } finally {
      locked.current = false;
      if (alive.current) setStarting(false);
    }
  };
  const spin = () => {
    if (blocked || locked.current || !match.id) return;
    locked.current = true;
    const random = globalThis.crypto?.getRandomValues
      ? globalThis.crypto.getRandomValues(new Uint32Array(1))[0]!
      : Math.floor(Math.random() * 2 ** 32);
    const chooseA = random % 2 === 0;
    const player = chooseA ? match.player_a : match.player_b;
    const target = chooseA ? 270 : 90;
    setSelected(null);
    setSpinning(true);
    setAngle(previous => previous + 720 + ((target - previous % 360 + 360) % 360));
    timer.current = window.setTimeout(() => {
      timer.current = null;
      if (!alive.current) return;
      setSpinning(false);
      setSelected(String(player.id));
      void start(String(player.id));
    }, window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 400 : 2450);
  };
  return <div className="assigned-view">
    <div className="match-tools"><span className="pill good" title={`Skive ${board} · kamp klar`}>Kamp klar</span><span className="pill">{match.round_label || match.bracket_label || "Kamp"} · Best av {match.best_of_legs}</span></div>
    <div className="versus assigned-versus">
      {[match.player_a, match.player_b].map((player, index) => <div key={player.id} className={`starter-player-slot-v2 starter-player-slot-${index + 1}`}><button type="button" className={`player-tile starter-player-v2 ${selected === String(player.id) ? "selected" : ""}`} disabled={blocked} aria-pressed={selected === String(player.id)} onClick={() => setSelected(String(player.id))}>
        <span className="starter-player-label-v2">Spiller {index + 1}</span><span className="starter-player-name-v2" title={player.display_name} aria-label={player.display_name}>{compactKioskPlayerName(player.display_name)}</span>
      </button></div>)}
      <div className="vs-mark starter-vs-v2">VS</div>
    </div>
    <div className="starter-selection-v2">
      <div className="starter-wheel-frame-v2" aria-hidden="true"><div className="starter-wheel-v2" style={{transform: `rotate(${angle}deg)`}}><span>2</span><span>1</span></div></div>
      <div className="starter-controls-v2">
        <button className="button starter-spin-v2" type="button" disabled={blocked} onClick={spin}>{spinning ? "Spinner …" : "Spin the wheel"}</button>
        <p className="starter-result-v2" aria-live="polite">{spinning ? "Trekker startspiller …" : selectedPlayer ? `${selectedPlayer.display_name} starter` : "Eller velg startspilleren ovenfor, f.eks. etter bull-up."}</p>
      </div>
    </div>
    <button className="button secondary start-match-button" disabled={blocked || !selected} onClick={() => {
      if (!selected || blocked || locked.current) return;
      locked.current = true;
      void start(selected);
    }}>{starting || busy ? "Starter …" : "Start kamp"}</button>
  </div>;
}

function GameShotOverlay({ shot, busy, onUndo }: {
  shot: ScoliaGameShot;
  busy: boolean;
  onUndo: () => void;
}) {
  const confirmed = shot.takeoutSeen && shot.canonicalConfirmed;
  const isPending = shot.takeoutSeen && !shot.canonicalConfirmed;
  const detail = !shot.takeoutSeen
    ? "Checkout registrert · ta ut pilene for å bekrefte"
    : isPending
      ? "Pilene er tatt ut · venter på bekreftelse fra serveren"
      : shot.isMatchShot
        ? "Kampen er avgjort · viser sluttresultatet"
        : "Leg vunnet · neste leg starter automatisk";
  return <div className="scolia-game-shot-overlay" role="status" aria-live="assertive">
    <section className="scolia-game-shot-card">
      <span className="scolia-game-shot-kicker">{shot.isMatchShot ? "MATCH SHOT" : `LEG ${shot.legNumber}`}</span>
      <h1>GAME SHOT</h1>
      <h2>{compactKioskPlayerName(shot.playerName)}</h2>
      <p>{detail}</p>
      <div className="scolia-game-shot-actions">
        <button type="button" className="button secondary" onClick={onUndo}
          disabled={busy || isPending}>
          {shot.takeoutSeen ? "Angre Game Shot" : "Angre siste pil"}
        </button>
        {isPending && <span className="scolia-game-shot-pending">Angre åpnes når kastet er bekreftet.</span>}
      </div>
      <span className="scolia-game-shot-progress" aria-hidden="true" />
    </section>
  </div>;
}

function MatchView({ match, board, scoringMode, scoliaConnected, scoliaBoard, scoliaLiveTurn, lastScoliaVisit, inputMode, multiplier, darts, score, busy, manualQueueDepth, onMode, onMultiplier, onDart, onDartBack, onDartSubmit, onScore, onSubmit, onUndo, onEditVisit, visitEditingAllowed, onCorrectDart }: {
  match: KioskMatch;
  board: number;
  scoringMode: string;
  scoliaConnected: boolean;
  scoliaBoard: ScoliaRuntimeBoard | null;
  scoliaLiveTurn: ScoliaRealtimeTurn | null;
  lastScoliaVisit: ScoliaLastVisit | null;
  inputMode: InputMode;
  multiplier: Multiplier;
  darts: ManualDart[];
  score: string;
  busy: boolean;
  manualQueueDepth: number;
  onMode: (mode: InputMode) => void;
  onMultiplier: (value: Multiplier) => void;
  onDart: (value: number | "BULL", forcedMultiplier?: Multiplier) => void;
  onDartBack: () => void;
  onDartSubmit: () => void;
  onScore: (value: string) => void;
  onSubmit: () => void;
  onUndo: () => void;
  onEditVisit: (index: number) => void;
  visitEditingAllowed: boolean;
  onCorrectDart:(index:number)=>void;
}) {
  const throwing = currentPlayer(match);
  const automatic = scoringMode === "scolia" || scoringMode === "scolia-pending";
  const preview = automatic ? null : manualRemainingPreview(throwing, inputMode, score, darts);
  // The local WebSocket turn is the authoritative *preview*, until takeout.
  // Read the same dart list for both the large player score and checkout.
  // Never attribute a buffered dart to a newer match or a different player.
  const buffered = scoliaBoard?.buffer;
  const matchingBuffer = Number(buffered?.match_id) === Number(match.id) && Number(buffered?.player_id) === Number(throwing?.id);
  const liveTurn = automatic && scoliaLiveTurn?.matchId === Number(match.id) && scoliaLiveTurn?.playerId === Number(throwing?.id) ? scoliaLiveTurn : null;
  const turnDarts: ManualDart[] = liveTurn?.darts ?? (matchingBuffer ? (buffered?.darts || []).map(dart => ({
    multiplier: String(dart.multiplier || dart.m || "S").toUpperCase() as Multiplier,
    value: String(dart.value ?? dart.v ?? 0).toUpperCase() === "BULL" ? "BULL" : Number(dart.value ?? dart.v ?? 0),
  })) : []);
  const turnStartRemaining = liveTurn ? liveTurn.startedRemaining : Number(throwing?.remaining ?? 0);
  const livePreview = automatic && throwing && turnDarts.length > 0
    ? manualRemainingPreview({ ...throwing, remaining: turnStartRemaining }, "per_dart", "", turnDarts) : null;
  const playerAActive = Number(match.current_player_id) === Number(match.player_a.id);
  const playerBActive = Number(match.current_player_id) === Number(match.player_b.id);
  const recentVisits = ((match.recent_visits || []) as EditableVisit[]).slice(0, 4);
  const bestOf = Math.max(1, Number(match.best_of_legs || 1));
  const showLegScores = bestOf > 1;
  return <div className="match-view" aria-busy={manualQueueDepth > 0 ? "true" : undefined}><div className="match-tools"><span className="pill good" title={`Skive ${board} · live`}>{automatic && scoliaConnected ? "Scolia live" : "Live"}</span><span className="pill">{match.round_label || match.bracket_label || "Kamp"}</span><button className="button secondary small" disabled={busy || manualQueueDepth > 0 || Boolean(buffered?.darts?.length)} onClick={onUndo}>Angre siste kast</button></div><div className="versus"><PlayerTile player={playerAActive && livePreview ? { ...match.player_a, remaining: livePreview.remaining } : match.player_a} active={playerAActive} bust={playerAActive && livePreview?.state==="bust"} showLegScores={showLegScores} /><div className="vs-mark match-leg-context"><strong className="match-best-of">Best av {bestOf}</strong>{showLegScores && <><span className="match-current-leg">Leg {match.current_leg || 1}</span><span className="match-leg-score">{Number(match.player_a.legs_won || 0)} – {Number(match.player_b.legs_won || 0)}</span></>}</div><PlayerTile player={playerBActive && livePreview ? { ...match.player_b, remaining: livePreview.remaining } : match.player_b} active={playerBActive} bust={playerBActive && livePreview?.state==="bust"} showLegScores={showLegScores} /></div>{automatic ? <ScoliaScoreSurface pending={scoringMode === "scolia-pending"} matchId={match.id} board={scoliaBoard} lastVisit={lastScoliaVisit} throwing={throwing} startRemaining={turnStartRemaining} bust={livePreview?.state==="bust"} onCorrectDart={onCorrectDart} /> : <ManualScoreSurface inputMode={inputMode} multiplier={multiplier} darts={darts} score={score} preview={preview} busy={busy} onMode={onMode} onMultiplier={onMultiplier} onDart={onDart} onDartBack={onDartBack} onDartSubmit={onDartSubmit} onScore={onScore} onSubmit={onSubmit} />}<div className="visits"><div className="editable-visits-v2" aria-label="Siste fire kast">{recentVisits.length ? recentVisits.map((visit, index) => { const bust = Number(visit.is_bust) === 1; const editable = visitEditingAllowed && Boolean(visit.id); return <button type="button" className="visit visit-editable-v2" key={`${visit.id || visit.visit_number || index}-${index}`} disabled={!editable || busy || manualQueueDepth > 0} onClick={() => onEditVisit(index)} aria-label={editable ? `Rediger kast ${Number(visit.score || 0)} av ${visit.player_name || "spiller"}` : undefined}><span><strong>{visit.player_name || "Spiller"}</strong><small>#{Number(visit.visit_number || 0)}</small></span><span><strong>{Number(visit.score || 0)}</strong><small>{bust ? "Bust" : `→ ${Number(visit.remaining_after ?? 0)}`}</small></span>{editable && <span className="visit-edit-icon-v2" aria-hidden="true">✎</span>}</button>; }) : <div className="empty">Ingen kast registrert ennå.</div>}</div></div></div>;
}

function ManualScoreSurface({ inputMode, multiplier, darts, score, preview, busy, onMode, onMultiplier, onDart, onDartBack, onDartSubmit, onScore, onSubmit }: {
  inputMode: InputMode;
  multiplier: Multiplier;
  darts: ManualDart[];
  score: string;
  preview: RemainingPreview | null;
  busy: boolean;
  onMode: (mode: InputMode) => void;
  onMultiplier: (value: Multiplier) => void;
  onDart: (value: number | "BULL", forcedMultiplier?: Multiplier) => void;
  onDartBack: () => void;
  onDartSubmit: () => void;
  onScore: (value: string) => void;
  onSubmit: () => void;
}) {
  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "del", "0", "ok"];
  const dartTotal = darts.reduce((sum, dart) => sum + manualDartScore(dart), 0);
  const previewText = preview
    ? preview.state === "bust"
      ? ` · Bust · ${preview.remaining} står`
      : preview.state === "checkout"
        ? " · Checkout"
        : ` · Etter kast ${preview.remaining}`
    : "";
  return <div className={`score-entry ${inputMode === "per_dart" ? "dart-entry-active" : ""}`}>
    <div className="panel-head scoring-head"><div><h3>Registrer kast</h3><p>{inputMode === "sum" ? "Sum for tre piler" : `Per pil · sum ${dartTotal}`}{previewText}</p></div><div className="manual-mode-switch"><button className={inputMode === "sum" ? "active" : ""} disabled={busy} onClick={() => onMode("sum")}>Sum</button><button className={inputMode === "per_dart" ? "active" : ""} disabled={busy} onClick={() => onMode("per_dart")}>Per pil</button></div></div>
    {inputMode === "sum" ? <><div className="score-display">{score || "0"}</div><div className="keypad">{keys.map((key) => <button key={key} className={key === "ok" ? "primary" : key === "del" ? "" : "numeric-key-v2"} disabled={busy} onClick={() => { if (key === "del") onScore(score.slice(0, -1)); else if (key === "ok") onSubmit(); else if (score.length < 3) onScore(score + key); }}>{key === "del" ? "⌫" : key === "ok" ? "Lagre" : key}</button>)}</div></> : <PerDartEntry darts={darts} multiplier={multiplier} total={dartTotal} busy={busy} onMultiplier={onMultiplier} onDart={onDart} onBack={onDartBack} onSubmit={onDartSubmit} />}
  </div>;
}

function PerDartEntry({ darts, multiplier, total, busy, onMultiplier, onDart, onBack, onSubmit }: {
  darts: ManualDart[];
  multiplier: Multiplier;
  total: number;
  busy: boolean;
  onMultiplier: (value: Multiplier) => void;
  onDart: (value: number | "BULL", forcedMultiplier?: Multiplier) => void;
  onBack: () => void;
  onSubmit: () => void;
}) {
  return <div className="manual-dart-entry"><div className="dart-summary-v2">{[0, 1, 2].map((index) => <div key={index}><span>Pil {index + 1}</span><strong>{manualDartLabel(darts[index])}</strong></div>)}<div className="dart-total-v2"><span>Sum</span><strong>{total}</strong></div></div><div className="dart-pick-area"><div className="multiplier-column">{(["S", "D", "T"] as Multiplier[]).map((value) => <button key={value} className={multiplier === value ? "active" : ""} disabled={busy} onClick={() => onMultiplier(value)}>{value}</button>)}</div><div className="number-grid-v2">{Array.from({ length: 20 }, (_, index) => index + 1).map((value) => <button className="numeric-key-v2" key={value} disabled={busy || darts.length >= 3} onClick={() => onDart(value)}>{value}</button>)}<button className="numeric-key-v2" disabled={busy || darts.length >= 3} onClick={() => onDart("BULL", "S")}>25</button><button disabled={busy || darts.length >= 3} onClick={() => onDart("BULL", "D")}>Bull</button><button disabled={busy || darts.length >= 3} onClick={() => onDart(0, "S")}>Miss</button></div></div><div className="dart-entry-actions"><button className="button secondary" disabled={busy || !darts.length} onClick={onBack}>⌫ Siste pil</button><button className="button save-visit-button" disabled={busy || !darts.length} onClick={onSubmit}>Lagre kast · {total}</button></div></div>;
}

function dartLabel(dart?: ScoliaDart | null): string {
  if (!dart) return "—";
  const multiplier = String(dart.multiplier || dart.m || "S").toUpperCase();
  const raw = dart.value ?? dart.v ?? 0;
  if (String(raw).toUpperCase() === "BULL") return multiplier === "D" ? "BULL" : "25";
  const value = Number(raw || 0);
  if (!Number.isFinite(value) || value <= 0) return "MISS";
  return `${multiplier === "S" ? "" : multiplier}${value}`;
}
function dartScore(dart?: ScoliaDart | null): number {
  if (!dart) return 0;
  const multiplier = String(dart.multiplier || dart.m || "S").toUpperCase();
  const raw = dart.value ?? dart.v ?? 0;
  if (String(raw).toUpperCase() === "BULL") return multiplier === "D" ? 50 : 25;
  const value = Number(raw || 0);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return multiplier === "T" ? value * 3 : multiplier === "D" ? value * 2 : value;
}
function ScoliaScoreSurface({ pending, matchId, board, lastVisit, throwing, startRemaining, bust, onCorrectDart }: { bust:boolean; onCorrectDart:(index:number)=>void; pending: boolean; matchId?: number; board: ScoliaRuntimeBoard | null; lastVisit: ScoliaLastVisit | null; throwing: PlayerScore | null; startRemaining: number }) {
  if (pending) return <div className="kiosk-hero scolia-wait"><span className="pill warn">Scolia</span><h2>Kobler til skiva …</h2><p>TEST-leasen etableres før automatisk scoring starter.</p></div>;
  const buffered = board?.buffer;
  // Ignore a stale runtime buffer from the previous match/player. Realtime
  // buffers are stamped with the identity of the turn at detection.
  const staleBuffer = Boolean(buffered && (
    (buffered.match_id != null && Number(buffered.match_id) !== Number(matchId)) ||
    (buffered.player_id != null && Number(buffered.player_id) !== Number(throwing?.id))
  ));
  const buffer = staleBuffer ? [] : (buffered?.darts || []);
  const showingBuffer = buffer.length > 0;
  // Do not infer an in-progress checkout from an unidentifiable buffer.
  const identified = !showingBuffer || (Number(buffered?.match_id) === Number(matchId) && Number(buffered?.player_id) === Number(throwing?.id));
  // Checkout is a local read-only calculation: stale physical connection status
  // must never hide the suggested route when the active match score is known.
  const checkout = !bust && throwing && identified ? scoliaCheckoutSuggestion(startRemaining, buffer.map(dartScore)) : null;
  const darts = buffer;
  const total = showingBuffer ? darts.reduce((sum, dart) => sum + dartScore(dart), 0) : null;
  const title = bust ? "BUST" : showingBuffer ? "Kaster" : "Klar for kast";
  const player = throwing?.display_name;
  return <div className={`scolia-score-v2${checkout ? " has-checkout" : ""}${bust?" is-bust":""}`}>{checkout && <div className="scolia-checkout-v2" aria-label={`Utgang ${checkout.remaining}: ${checkout.route.join(", ")}`}><div><span>UTGANG</span><strong>{checkout.remaining}</strong></div><div className="scolia-checkout-route">{checkout.route.map((target, index) => <strong key={index}>{target}</strong>)}</div></div>}<div className="scolia-score-head"><div><h3>{title}</h3><p>{bust ? "Ta ut pilene · trykk på en pil for å korrigere" : showingBuffer ? `${darts.length}/3 piler${player ? ` · ${player}` : ""}` : (player || "Kast når du er klar")}</p></div><div className={`scolia-score-total ${(bust || lastVisit?.is_bust && !showingBuffer) ? "bust" : ""}`}><span>{(bust || lastVisit?.is_bust && !showingBuffer) ? "Bust" : "Sum"}</span><strong>{total === null ? "—" : total}</strong></div></div><div className="scolia-darts-v2">{[0, 1, 2].map((index) => darts[index] ? <button type="button" className="has-dart" key={index} onClick={()=>onCorrectDart(index)} aria-label={`Korriger pil ${index+1}`}><span>Pil {index+1} · ✎</span><strong>{dartLabel(darts[index])}</strong></button> : <div key={index}><span>Pil {index+1}</span><strong>—</strong></div>)}</div></div>;
}

function PlayerTile({ player, active, showLegScores, bust=false }: { player: PlayerScore; active: boolean; showLegScores: boolean; bust?:boolean }) {
  return <article className={`player-tile ${active ? "active" : ""}${bust?" scolia-bust":""}`} aria-current={active ? "true" : undefined}>
    <h2 title={player.display_name} aria-label={player.display_name}>{compactKioskPlayerName(player.display_name)}</h2>
    <div className="remaining" aria-live="polite" aria-atomic="true">{player.remaining}</div>
    {showLegScores && <p className="player-leg-score">{Number(player.legs_won || 0)} {Number(player.legs_won || 0) === 1 ? "leg" : "legs"}</p>}
  </article>;
}

