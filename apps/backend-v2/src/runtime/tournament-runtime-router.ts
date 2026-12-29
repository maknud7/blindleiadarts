import type { IncomingMessage } from "node:http";

import type { MatchProjectionJobs } from "../mysql/match-projection-jobs.js";
import { DomainValidationError } from "../domain/errors.js";
import type { MySqlAccountProfileRepository } from "../mysql/account-profile-repository.js";
import type { MySqlIdentityAuthRepository, IdentityUser } from "../mysql/identity-auth-repository.js";
import type { MySqlMembershipEligibilityRepository } from "../mysql/membership-eligibility-repository.js";
import type { MySqlTournamentBoardAdminRepository } from "../mysql/tournament-board-admin-repository.js";
import type { MySqlTournamentRuntimeRepository } from "../mysql/tournament-runtime-repository.js";
import type { MySqlTournamentSummaryRepository } from "../mysql/tournament-summary-repository.js";
import type { MySqlTournamentWizardRepository } from "../mysql/tournament-wizard-repository.js";
import {
  assertMutationAllowed,
  mutationsAllowed,
  RuntimeAccessError,
  type BackendRuntimeConfig,
} from "./config.js";
import { TournamentRealtimePublisher } from "./tournament-realtime-publisher.js";

export interface TournamentRouteResult {
  statusCode: number;
  payload: Record<string, unknown>;
}

export class TournamentRuntimeRouter {
  private readonly realtime: TournamentRealtimePublisher;
  private summaries: MySqlTournamentSummaryRepository | null = null;
  private wizard: MySqlTournamentWizardRepository | null = null;
  private boardAdmin: MySqlTournamentBoardAdminRepository | null = null;

  constructor(
    private readonly config: BackendRuntimeConfig,
    private readonly identityRepository: MySqlIdentityAuthRepository,
    private readonly accountProfiles: MySqlAccountProfileRepository,
    private readonly membership: MySqlMembershipEligibilityRepository,
    private readonly tournaments: MySqlTournamentRuntimeRepository,
    private readonly projectionJobs?: Pick<MatchProjectionJobs,"statusForTournament">,
  ) {
    this.realtime = new TournamentRealtimePublisher({
      publishUrl: config.realtime.publishUrl,
      publishSecret: config.realtime.publishSecret,
      timeoutMs: config.realtime.timeoutMs,
    });
  }

  async handle(method: string, path: string, request: IncomingMessage): Promise<TournamentRouteResult | null> {
    const projectionMatch = /^\/v1\/tournaments\/([1-9][0-9]*)\/projection-status$/.exec(path);
    if (method === "GET" && projectionMatch) {
      if (this.config.environment !== "test" || this.config.prefixes.runtime !== "bd_test_" || !this.projectionJobs || !mutationsAllowed(this.config)) {
        throw new RuntimeAccessError(404,"not_found","Etterberegning er foreløpig kun tilgjengelig i TEST.");
      }
      const tournamentId = requiredCapture(projectionMatch,1);
      const user = await this.requireUser(request);
      this.requireAnyAdmin(user);
      const snapshot = await this.projectionJobs.statusForTournament(tournamentId);
      if (!snapshot) throw new DomainValidationError("tournament_not_found","Turneringen ble ikke funnet.",404);
      this.requireAdmin(user,snapshot.club_id);
      const { club_id: _clubId, ...projection } = snapshot;
      return ok({projection});
    }
    const wizardPlanMatch = /^\/v1\/tournaments\/([1-9][0-9]*)\/wizard-plan$/.exec(path);
    if (["GET", "PUT", "PATCH", "DELETE"].includes(method) && wizardPlanMatch) {
      const tournamentId = requiredCapture(wizardPlanMatch, 1);
      if (method !== "GET") assertMutationAllowed(this.config);
      const wizard = this.wizardRepository();
      const plan = await wizard.getPlan(tournamentId);
      if (plan === null) {
        throw new DomainValidationError("tournament_not_found", "Turneringen ble ikke funnet.", 404);
      }
      if (method === "GET") return ok({ plan });

      const user = await this.requireUser(request);
      this.requireAdmin(user, requiredId(plan.club_id, "club_id"));
      if (method === "DELETE") {
        return ok(await wizard.deleteDraftTournament(tournamentId));
      }
      const body = await readJsonObject(request);
      return ok({ plan: await wizard.updatePlan(tournamentId, body) });
    }

    const summaryAdminMatch = /^\/v1\/tournaments\/([1-9][0-9]*)\/summary\/admin$/.exec(path);
    if ((method === "GET" || method === "PUT" || method === "PATCH") && summaryAdminMatch) {
      const tournamentId = requiredCapture(summaryAdminMatch, 1);
      if (method !== "GET") assertMutationAllowed(this.config);
      const tournament = await this.requireTournament(tournamentId);
      const user = await this.requireUser(request);
      this.requireAdmin(user, requiredId(tournament.club_id, "club_id"));
      const summaries = this.summaryRepository();
      if (method === "GET") {
        return ok({ summary: await summaries.getTournamentSummary(tournamentId, true) });
      }
      const body = await readJsonObject(request);
      return ok({
        summary: await summaries.saveTournamentSummary(
          tournamentId,
          body,
          requiredId(user.id, "user_account_id"),
        ),
      });
    }

    const boardAssignmentsMatch = /^\/v1\/tournaments\/([1-9][0-9]*)\/board-assignments$/.exec(path);
    if ((method === "GET" || method === "PUT") && boardAssignmentsMatch) {
      const tournamentId = requiredCapture(boardAssignmentsMatch, 1);
      if (method === "PUT") assertMutationAllowed(this.config);
      const user = await this.requireUser(request);
      this.requireAnyAdmin(user);
      const boards = this.boardAdminRepository();
      const tournament = await boards.findTournament(tournamentId);
      if (tournament === null) {
        throw new DomainValidationError("tournament_not_found", "Tournament was not found.", 404);
      }
      const clubId = requiredId(tournament.club_id, "club_id");
      this.requireAdmin(user, clubId);
      if (method === "GET") return ok(await boards.boardAssignmentOverview(tournamentId));

      const body = await readJsonObject(request);
      const overview = await boards.replaceBoardAssignments(
        tournamentId,
        Array.isArray(body.kiosk_ids) ? body.kiosk_ids : [],
      );
      await this.realtime.publishClubRefresh(clubId, "tournament_board_assignments_updated");
      return ok(overview);
    }

    const autoAssignMatch = /^\/v1\/tournaments\/([1-9][0-9]*)\/auto-assign$/.exec(path);
    if (method === "POST" && autoAssignMatch) {
      const tournamentId = requiredCapture(autoAssignMatch, 1);
      assertMutationAllowed(this.config);
      const user = await this.requireUser(request);
      this.requireAnyAdmin(user);
      const boards = this.boardAdminRepository();
      const tournament = await boards.findTournament(tournamentId);
      if (tournament === null) {
        throw new DomainValidationError("tournament_not_found", "Tournament was not found.", 404);
      }
      const clubId = requiredId(tournament.club_id, "club_id");
      this.requireAdmin(user, clubId);
      const result = await boards.autoAssignPendingMatches(tournamentId);
      await this.realtime.publishClubRefresh(clubId, "tournament_matches_auto_assigned");
      return ok(result);
    }

    const manualMatchCreate = /^\/v1\/tournaments\/([1-9][0-9]*)\/matches$/.exec(path);
    if (method === "POST" && manualMatchCreate) {
      const tournamentId = requiredCapture(manualMatchCreate, 1);
      assertMutationAllowed(this.config);
      const user = await this.requireUser(request);
      this.requireAnyAdmin(user);
      const body = await readJsonObject(request);
      const playerAId = decimalId(body.player_a_id);
      const playerBId = decimalId(body.player_b_id);
      if (playerAId === null || playerBId === null || playerAId === playerBId) {
        throw new DomainValidationError(
          "invalid_match_players",
          "Two distinct players are required to create a match.",
          422,
        );
      }
      const boards = this.boardAdminRepository();
      const match = await boards.createMatch(tournamentId, {
        ...body,
        player_a_id: playerAId,
        player_b_id: playerBId,
      });
      const tournament = await boards.findTournament(tournamentId);
      if (tournament !== null && tournament.club_id != null) {
        await this.realtime.publishClubRefresh(
          requiredId(tournament.club_id, "club_id"),
          "tournament_match_created",
        );
      }
      return ok({ match }, 201);
    }

    const assignKioskMatch = /^\/v1\/matches\/([1-9][0-9]*)\/assign-kiosk$/.exec(path);
    if (method === "POST" && assignKioskMatch) {
      const matchId = requiredCapture(assignKioskMatch, 1);
      assertMutationAllowed(this.config);
      const user = await this.requireUser(request);
      this.requireAnyAdmin(user);
      const body = await readJsonObject(request);
      const kioskId = decimalId(body.kiosk_id);
      if (kioskId === null) {
        throw new DomainValidationError("kiosk_required", "kiosk_id is required.", 422);
      }
      const boards = this.boardAdminRepository();
      const match = await boards.assignMatchToKiosk(matchId, kioskId);
      const tournamentId = decimalId(match.tournament_id);
      if (tournamentId !== null) {
        const tournament = await boards.findTournament(tournamentId);
        if (tournament !== null && tournament.club_id != null) {
          await this.realtime.publishClubRefresh(
            requiredId(tournament.club_id, "club_id"),
            "tournament_match_board_assigned",
          );
        }
      }
      return ok({ match });
    }

    const createMatch = /^\/v1\/clubs\/([1-9][0-9]*)\/tournaments$/.exec(path);
    if (method === "POST" && createMatch) {
      const clubId = requiredCapture(createMatch, 1);
      assertMutationAllowed(this.config);
      const user = await this.requireUser(request);
      this.requireAdmin(user, clubId);
      const body = await readJsonObject(request);
      const name = String(body.name ?? "").trim();
      if (name === "") {
        throw new DomainValidationError("tournament_name_required", "Tournament name is required.", 422);
      }
      const tournament = await this.tournaments.createTournament(clubId, { ...body, name });
      await this.realtime.publishClubRefresh(clubId, "tournament_created");
      return ok({ tournament }, 201);
    }

    const listMatch = /^\/v1\/clubs\/([1-9][0-9]*)\/registration-tournaments$/.exec(path);
    if (method === "GET" && listMatch) {
      const clubId = requiredCapture(listMatch, 1);
      return ok({
        club_id: publicId(clubId),
        items: await this.tournaments.listRegistrationTournamentsByClubId(clubId),
      });
    }

    const groupsMatch = /^\/v1\/tournaments\/([1-9][0-9]*)\/groups$/.exec(path);
    if (method === "GET" && groupsMatch) {
      return ok(await this.tournaments.getGroups(requiredCapture(groupsMatch, 1)));
    }

    const settingsMatch = /^\/v1\/tournaments\/([1-9][0-9]*)\/registration-settings$/.exec(path);
    if ((method === "PUT" || method === "PATCH") && settingsMatch) {
      const tournamentId = requiredCapture(settingsMatch, 1);
      assertMutationAllowed(this.config);
      const tournament = await this.requireTournament(tournamentId);
      const user = await this.requireUser(request);
      this.requireAdmin(user, requiredId(tournament.club_id, "club_id"));
      const body = await readJsonObject(request);
      return ok({ tournament: await this.tournaments.updateRegistrationSettings(tournamentId, body) });
    }

    const seasonSettingsMatch = /^\/v1\/tournaments\/([1-9][0-9]*)\/season-settings$/.exec(path);
    if (["GET","PUT","PATCH"].includes(method) && seasonSettingsMatch) {
      const tournamentId=requiredCapture(seasonSettingsMatch,1);
      const tournament=await this.requireTournament(tournamentId);
      const user=await this.requireUser(request);
      this.requireAdmin(user,requiredId(tournament.club_id,"club_id"));
      if(method==="GET") return ok({tournament:await this.tournaments.tournamentSeasonSetting(tournamentId)});
      assertMutationAllowed(this.config);
      const body=await readJsonObject(request);
      if(!Object.prototype.hasOwnProperty.call(body,"season_id") || !Object.prototype.hasOwnProperty.call(body,"expected_season_id"))
        throw new DomainValidationError("season_required","Sesong og gjeldende sesong må oppgis.",422);
      return ok({tournament:await this.tournaments.updateTournamentSeason(tournamentId,body.season_id,body.expected_season_id)});
    }

    const eloSettingsMatch = /^\/v1\/tournaments\/([1-9][0-9]*)\/elo-settings$/.exec(path);
    if ((method === "PUT" || method === "PATCH") && eloSettingsMatch) {
      const tournamentId = requiredCapture(eloSettingsMatch, 1);
      assertMutationAllowed(this.config);
      const tournament = await this.requireTournament(tournamentId);
      const user = await this.requireUser(request);
      this.requireAdmin(user, requiredId(tournament.club_id, "club_id"));
      const body = await readJsonObject(request);
      if (!Object.prototype.hasOwnProperty.call(body, "elo_enabled")) {
        throw new DomainValidationError("elo_enabled_required", "elo_enabled is required.", 422);
      }
      return ok({
        tournament: await this.tournaments.updateTournamentEloSetting(tournamentId, body.elo_enabled),
      });
    }

    const drawMatch = /^\/v1\/tournaments\/([1-9][0-9]*)\/groups\/draw$/.exec(path);
    if (method === "POST" && drawMatch) {
      const tournamentId = requiredCapture(drawMatch, 1);
      assertMutationAllowed(this.config);
      const tournament = await this.requireTournament(tournamentId);
      const user = await this.requireUser(request);
      this.requireAdmin(user, requiredId(tournament.club_id, "club_id"));
      const body = await readJsonObject(request);
      const result = await this.tournaments.drawGroups(
        tournamentId,
        body.group_count,
        typeof body.mode === "string" ? body.mode : "elo_snake",
        Object.prototype.hasOwnProperty.call(body, "draw_seed") ? body.draw_seed : null,
      );
      return ok(result);
    }

    const roundRobinMatch = /^\/v1\/tournaments\/([1-9][0-9]*)\/groups\/round-robin$/.exec(path);
    if (method === "POST" && roundRobinMatch) {
      const tournamentId = requiredCapture(roundRobinMatch, 1);
      assertMutationAllowed(this.config);
      const tournament = await this.requireTournament(tournamentId);
      const user = await this.requireUser(request);
      this.requireAdmin(user, requiredId(tournament.club_id, "club_id"));
      const body = await readJsonObject(request);
      return ok(await this.tournaments.generateRoundRobin(tournamentId, body.best_of_legs), 201);
    }

    const selfRegistrationMatch = /^\/v1\/tournaments\/([1-9][0-9]*)\/register$/.exec(path);
    if (method === "POST" && selfRegistrationMatch) {
      const tournamentId = requiredCapture(selfRegistrationMatch, 1);
      assertMutationAllowed(this.config);
      const user = await this.requireUser(request);
      const playerId = requiredPlayerId(user);
      const eligibility = await this.membership.forPlayer(playerId);
      eligibility.payment_options = await this.accountProfiles.publicPaymentOptions(
        eligibility.club_id,
        eligibility.member_id,
      );
      if (eligibility.can_register !== true) {
        throw new DomainValidationError(
          "membership_payment_required",
          typeof eligibility.message === "string"
            ? eligibility.message
            : "Kontingenten må ordnes før du kan melde deg på nye turneringer.",
          403,
        );
      }
      const registration = await this.tournaments.registerPlayer(tournamentId, playerId, "player");
      return ok({ registration, eligibility }, 201);
    }

    if (method === "DELETE" && selfRegistrationMatch) {
      const tournamentId = requiredCapture(selfRegistrationMatch, 1);
      assertMutationAllowed(this.config);
      const user = await this.requireUser(request);
      const playerId = requiredPlayerId(user);
      return ok({ registration: await this.tournaments.withdrawPlayer(tournamentId, playerId) });
    }

    const checkInMatch = /^\/v1\/tournaments\/([1-9][0-9]*)\/check-in$/.exec(path);
    if (method === "POST" && checkInMatch) {
      const tournamentId = requiredCapture(checkInMatch, 1);
      assertMutationAllowed(this.config);
      const user = await this.requireUser(request);
      const playerId = requiredPlayerId(user);
      return ok({ registration: await this.tournaments.checkInPlayer(tournamentId, playerId) });
    }

    const adminRegistrationsMatch = /^\/v1\/tournaments\/([1-9][0-9]*)\/registrations$/.exec(path);
    if (method === "POST" && adminRegistrationsMatch) {
      const tournamentId = requiredCapture(adminRegistrationsMatch, 1);
      assertMutationAllowed(this.config);
      const tournament = await this.requireTournament(tournamentId);
      const user = await this.requireUser(request);
      this.requireAdmin(user, requiredId(tournament.club_id, "club_id"));
      const body = await readJsonObject(request);
      const playerId = requiredId(body.player_id, "player_id");
      return ok(
        { registration: await this.tournaments.registerPlayer(tournamentId, playerId, "admin") },
        201,
      );
    }

    const adminWithdrawMatch = /^\/v1\/tournaments\/([1-9][0-9]*)\/registrations\/([1-9][0-9]*)$/.exec(path);
    if (method === "DELETE" && adminWithdrawMatch) {
      const tournamentId = requiredCapture(adminWithdrawMatch, 1);
      const playerId = requiredCapture(adminWithdrawMatch, 2);
      assertMutationAllowed(this.config);
      const tournament = await this.requireTournament(tournamentId);
      const user = await this.requireUser(request);
      this.requireAdmin(user, requiredId(tournament.club_id, "club_id"));
      return ok({
        registration: await this.tournaments.withdrawPlayer(tournamentId, playerId),
      });
    }

    return null;
  }

  private summaryRepository(): MySqlTournamentSummaryRepository {
    if (this.summaries === null) {
      this.summaries = this.identityRepository.tournamentSummaryRepository();
    }
    return this.summaries;
  }

  private wizardRepository(): MySqlTournamentWizardRepository {
    if (this.wizard === null) {
      this.wizard = this.identityRepository.tournamentWizardRepository();
    }
    return this.wizard;
  }

  private boardAdminRepository(): MySqlTournamentBoardAdminRepository {
    if (this.boardAdmin === null) {
      this.boardAdmin = this.identityRepository.tournamentBoardAdminRepository();
    }
    return this.boardAdmin;
  }

  private async requireTournament(tournamentId: string): Promise<Record<string, unknown>> {
    const tournament = await this.tournaments.findTournament(tournamentId);
    if (tournament === null) {
      throw new DomainValidationError("tournament_not_found", "Tournament was not found.", 404);
    }
    return tournament;
  }

  private async requireUser(request: IncomingMessage): Promise<IdentityUser> {
    const token = bearerToken(request);
    if (token === null) throw new RuntimeAccessError(401, "authentication_required", "Authentication is required.");
    const user = await this.identityRepository.findBySessionToken(token, this.identityTouchAllowed());
    if (user === null) throw new RuntimeAccessError(401, "invalid_session", "Session is invalid or expired.");
    return user;
  }

  private requireAnyAdmin(user: IdentityUser): void {
    const role = String(user.role ?? "");
    if (role === "super_admin" || role === "club_admin") return;
    throw new RuntimeAccessError(403, "admin_required", "Administrator access is required.");
  }

  private requireAdmin(user: IdentityUser, clubId: string): void {
    const role = String(user.role ?? "");
    if (role === "super_admin") return;
    if (role !== "club_admin") {
      throw new RuntimeAccessError(403, "admin_required", "Club administrator access is required.");
    }
    const clubIds = new Set(
      String(user.admin_club_ids ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter((value) => /^[1-9][0-9]*$/.test(value)),
    );
    if (!clubIds.has(clubId)) {
      throw new RuntimeAccessError(403, "club_access_denied", "You cannot manage this club.");
    }
  }

  private identityTouchAllowed(): boolean {
    return (
      (this.config.environment === "prod" && this.config.prefixes.identity === "bd_prod_" && mutationsAllowed(this.config)) ||
      (this.config.environment === "test" && this.config.prefixes.identity === "bd_test_" && mutationsAllowed(this.config))
    );
  }
}

function requiredPlayerId(user: IdentityUser): string {
  const playerId = decimalId(user.player_id);
  if (playerId === null) {
    throw new DomainValidationError(
      "player_profile_missing",
      "This account is not linked to a player profile.",
    );
  }
  return playerId;
}

function requiredCapture(match: RegExpExecArray, index: number): string {
  const value = match[index];
  if (value === undefined) throw new RuntimeAccessError(400, "invalid_route", "Route parameter is missing.");
  return value;
}

function requiredId(value: unknown, name: string): string {
  const id = decimalId(value);
  if (id === null) throw new DomainValidationError("invalid_id", `${name} must be a positive decimal id.`, 400);
  return id;
}

function decimalId(value: unknown): string | null {
  const normalized = String(value ?? "").trim();
  return /^[1-9][0-9]*$/.test(normalized) ? normalized : null;
}

function publicId(value: string): number | string {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : value;
}

function bearerToken(request: IncomingMessage): string | null {
  const authorization = header(request, "authorization")?.trim() ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  const token = match?.[1]?.trim() ?? "";
  return token === "" ? null : token;
}

function header(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  if (Array.isArray(value)) return value[0];
  return value;
}

async function readJsonObject(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > 65_536) {
      throw new RuntimeAccessError(413, "request_too_large", "Backend v2 request body exceeds 64 KiB.");
    }
    chunks.push(buffer);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new RuntimeAccessError(400, "invalid_json", "Request body must contain valid JSON.");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new RuntimeAccessError(400, "invalid_json_object", "Request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function ok(payload: Record<string, unknown>, statusCode = 200): TournamentRouteResult {
  return { statusCode, payload: { ok: true, ...payload } };
}
