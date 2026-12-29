import type { IncomingMessage } from "node:http";

import type { IdentityUser, MySqlIdentityAuthRepository } from "../mysql/identity-auth-repository.js";
import type { MySqlClubAdminRepository } from "../mysql/club-admin-repository.js";
import {
  assertMutationAllowed,
  mutationsAllowed,
  RuntimeAccessError,
  type BackendRuntimeConfig,
} from "./config.js";

export interface ClubAdminRouteResult {
  statusCode: number;
  payload: Record<string, unknown>;
}

export class ClubAdminRouter {
  constructor(
    private readonly config: BackendRuntimeConfig,
    private readonly identityRepository: MySqlIdentityAuthRepository,
    private readonly clubs: MySqlClubAdminRepository,
  ) {}

  async handle(method: string, path: string, request: IncomingMessage): Promise<ClubAdminRouteResult | null> {
    if (method === "GET" && path === "/v1/clubs") {
      return {
        statusCode: 200,
        payload: { ok: true, items: await this.clubs.list() },
      };
    }

    const matchCalls = /^\/v1\/clubs\/([1-9][0-9]*)\/match-calls$/.exec(path);
    if (method === "GET" && matchCalls) {
      const clubId = matchCalls[1]!;
      return {
        statusCode: 200,
        payload: { ok: true, club_id: clubId, items: await this.clubs.listMatchCallsByClubId(clubId) },
      };
    }

    const liveProfile = /^\/v1\/clubs\/([1-9][0-9]*)\/live-display-profile$/.exec(path);
    if (method === "PATCH" && liveProfile) {
      if (this.config.environment !== "test" || this.config.prefixes.runtime !== "bd_test_") {
        return error(404, "not_found", "This endpoint is only available in TEST.");
      }
      assertMutationAllowed(this.config);
      const clubId = liveProfile[1]!;
      const user = await this.requireUser(request);
      this.requireClubManager(user, clubId);
      const body = await readJsonObject(request);
      return {
        statusCode: 200,
        payload: { ok: true, club: await this.clubs.updateLiveDisplayProfile(clubId, body.live_display_profile) },
      };
    }

    const createPlayerMatch = /^\/v1\/clubs\/([1-9][0-9]*)\/players$/.exec(path);
    if (method === "POST" && createPlayerMatch) {
      assertMutationAllowed(this.config);
      const clubId = createPlayerMatch[1]!;
      const user = await this.requireUser(request);
      this.requireClubManager(user, clubId);
      const body = await readJsonObject(request);
      return {
        statusCode: 201,
        payload: { ok: true, player: await this.clubs.createLocalPlayer(clubId, body) },
      };
    }

    if (method === "POST" && path === "/v1/public/kiosk/connect") {
      const body = await readJsonObject(request);
      const code = String(body.code ?? "").trim().toUpperCase();
      if (code === "") {
        return error(422, "kiosk_club_code_required", "A kiosk club code is required.");
      }

      const club = await this.clubs.findByKioskPairingCode(code);
      if (club === null) {
        return error(404, "kiosk_club_code_invalid", "Club code was not found.");
      }

      return { statusCode: 200, payload: { ok: true, club } };
    }

    if (method !== "POST" || path !== "/v1/clubs") return null;

    assertMutationAllowed(this.config);
    const user = await this.requireUser(request);
    this.requireSuperAdmin(user);
    const body = await readJsonObject(request);
    return {
      statusCode: 201,
      payload: { ok: true, club: await this.clubs.create(body) },
    };
  }

  private async requireUser(request: IncomingMessage): Promise<IdentityUser> {
    const token = bearerToken(request);
    if (token === null) {
      throw new RuntimeAccessError(
        401,
        "missing_bearer_token",
        "Authorization header with Bearer token is required.",
      );
    }
    const user = await this.identityRepository.findBySessionToken(token, this.identityTouchAllowed());
    if (user === null) {
      throw new RuntimeAccessError(401, "invalid_session", "Session token is invalid or expired.");
    }
    return user;
  }

  private requireClubManager(user: IdentityUser, clubId: string): void {
    const role = String(user.role ?? "player");
    if (role === "super_admin") return;
    if (role !== "club_admin") {
      throw new RuntimeAccessError(403, "admin_required", "Admin role is required for this endpoint.");
    }
    const ids = String(user.admin_club_ids ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter((value) => /^[1-9][0-9]*$/.test(value));
    if (ids.includes(clubId)) return;
    throw new RuntimeAccessError(403, "club_access_denied", "This admin account does not manage the selected club.");
  }

  private requireSuperAdmin(user: IdentityUser): void {
    const role = String(user.role ?? "player");
    if (role === "super_admin") return;
    if (role !== "club_admin") {
      throw new RuntimeAccessError(403, "admin_required", "Admin role is required for this endpoint.");
    }
    throw new RuntimeAccessError(
      403,
      "super_admin_required",
      "Super admin role is required for this endpoint.",
    );
  }

  private identityTouchAllowed(): boolean {
    return (
      (this.config.environment === "prod" && this.config.prefixes.identity === "bd_prod_" && mutationsAllowed(this.config)) ||
      (this.config.environment === "test" && this.config.prefixes.identity === "bd_test_" && mutationsAllowed(this.config))
    );
  }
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

function error(statusCode: number, code: string, message: string): ClubAdminRouteResult {
  return {
    statusCode,
    payload: {
      ok: false,
      error: { code, message },
    },
  };
}
