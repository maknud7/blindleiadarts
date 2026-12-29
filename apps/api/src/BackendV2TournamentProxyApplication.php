<?php

declare(strict_types=1);

namespace Blindleia\Dartkiosk\Api;

use Blindleia\Dartkiosk\Api\Http\JsonResponse;
use Blindleia\Dartkiosk\Api\Http\Request;
use Blindleia\Dartkiosk\Api\Service\BackendV2ApiAttemptException;
use Blindleia\Dartkiosk\Api\Service\BackendV2ApiClient;
use Blindleia\Dartkiosk\Api\Support\Config;
use InvalidArgumentException;
use Throwable;

/**
 * Same-origin front door for the tournament runtime already implemented in
 * backend-v2. Routing is selected before mutation. Once Node has been attempted
 * the request fails closed and never falls through to a legacy PHP writer.
 */
final class BackendV2TournamentProxyApplication
{
    public function __construct(private readonly string $rootPath)
    {
    }

    public function run(): bool
    {
        $request = Request::fromGlobals();
        $method = $request->method();
        $path = '/' . trim($request->path(), '/');
        if (!$this->handles($method, $path)) return false;

        $config = Config::load($this->rootPath);
        // These runtime surfaces now share the canonical Node scoring owner in
        // PROD too. Other legacy tournament administration retains its existing route.
        $scopedRuntime = preg_match('#^/v1/tournaments/\d+/(?:projection-status|geofence(?:/(?:settings|check-in))?|operations(?:/.*)?|playoffs(?:/.*)?)$#', $path) === 1
            || preg_match('#^/v1/kiosks/[^/]+/(?:post-match|next-match|release-next-match)$#', $path) === 1;
        if ($scopedRuntime && $config->appEnv() === 'test' && $config->backendV2TournamentRoutingMode() !== 'node') {
            if (preg_match('#^/v1/tournaments/\d+/(?:projection-status|geofence(?:/.*)?)$#', $path) === 1) {
                JsonResponse::error(503, 'backend_v2_tournament_unconfigured', 'TEST requires the canonical tournament backend.')->send();
                return true;
            }
            return false;
        }
        if ($scopedRuntime) {
            $validRuntime = ($config->appEnv() === 'test' && $config->dbTablePrefix() === 'bd_test_')
                || ($config->appEnv() === 'prod' && $config->dbTablePrefix() === 'bd_prod_');
            if (!$validRuntime) {
                JsonResponse::error(404, 'not_found', 'Turneringsfunksjonen er ikke tilgjengelig her.')->send();
                return true;
            }
        } elseif ($config->backendV2TournamentRoutingMode() !== 'node') {
            return false;
        }

        try {
            $client = new BackendV2ApiClient(
                $config->backendV2BaseUrl(),
                $config->backendV2InternalToken()
            );
            $body = in_array($method, ['POST', 'PUT', 'PATCH', 'DELETE'], true)
                ? $request->jsonBody()
                : null;
            $headers = [];
            $authorization = $request->header('authorization');
            if ($authorization !== null) $headers['authorization'] = $authorization;
            $pairingToken = $request->header('x-kiosk-pairing-token');
            if ($pairingToken !== null) $headers['x-kiosk-pairing-token'] = $pairingToken;

            $result = $client->request($method, $path, $body, $headers);
            $status = $result['status'];
            $payload = $result['payload'];
            header('X-BD-Backend-V2: tournament');

            if ($status >= 200 && $status < 300 && ($payload['ok'] ?? null) === true) {
                unset($payload['ok']);
                // The same public projection must be safe during rolling backend
                // deployments, including when an older Node image still responds.
                if ($method === 'GET' && preg_match('#^/v1/tournaments/\d+$#', $path) === 1
                    && is_array($payload['tournament']['registrations'] ?? null)) {
                    foreach ($payload['tournament']['registrations'] as &$registration) {
                        if (is_array($registration)) {
                            unset($registration['contact_email'], $registration['contact_phone']);
                        }
                    }
                    unset($registration);
                }
                JsonResponse::ok($payload, $status)->send();
                return true;
            }

            $error = is_array($payload['error'] ?? null) ? $payload['error'] : [];
            $code = trim((string) ($error['code'] ?? '')) ?: 'backend_v2_tournament_failed';
            $message = trim((string) ($error['message'] ?? '')) ?: 'Backend-v2 rejected the tournament request.';
            $meta = is_array($error['meta'] ?? null) ? $error['meta'] : [];
            JsonResponse::error($status > 0 ? $status : 502, $code, $message, $meta)->send();
            return true;
        } catch (BackendV2ApiAttemptException $error) {
            header('X-BD-Backend-V2: tournament');
            JsonResponse::error(
                502,
                $error->errorCode,
                'Backend-v2 tournament request failed after dispatch; PHP fallback is disabled.'
            )->send();
            return true;
        } catch (InvalidArgumentException $error) {
            header('X-BD-Backend-V2: tournament');
            JsonResponse::error(503, 'backend_v2_tournament_unconfigured', $error->getMessage())->send();
            return true;
        } catch (Throwable) {
            header('X-BD-Backend-V2: tournament');
            JsonResponse::error(500, 'backend_v2_tournament_proxy_failed', 'Tournament proxy failed before a safe response was produced.')->send();
            return true;
        }
    }

    public function handles(string $method, string $path): bool
    {
        $method = strtoupper($method);
        if ($method === 'GET' && preg_match('#^/v1/tournaments/\d+/projection-status$#', $path) === 1) return true;
        if ($method === 'GET' && preg_match('#^/v1/tournaments/\d+/geofence(?:/settings)?$#', $path) === 1) return true;
        if ($method === 'PUT' && preg_match('#^/v1/tournaments/\d+/geofence/settings$#', $path) === 1) return true;
        if ($method === 'POST' && preg_match('#^/v1/tournaments/\d+/geofence/check-in$#', $path) === 1) return true;

        if (in_array($method, ['GET', 'POST'], true) && preg_match('#^/v1/clubs/\d+/tournaments$#', $path) === 1) return true;
        if ($method === 'GET' && preg_match('#^/v1/tournaments/\d+$#', $path) === 1) return true;
        if (in_array($method, ['GET', 'PUT', 'PATCH'], true) && preg_match('#^/v1/tournaments/\d+/(?:elo-settings|season-settings)$#', $path) === 1) return true;
        if (in_array($method, ['GET', 'PUT', 'PATCH'], true) && preg_match('#^/v1/tournaments/\d+/summary/admin$#', $path) === 1) return true;
        if (in_array($method, ['GET', 'POST'], true) && preg_match('#^/v1/tournaments/\d+/matches$#', $path) === 1) return true;
        if ($method === 'GET' && preg_match('#^/v1/clubs/\d+/registration-tournaments$#', $path) === 1) return true;
        if ($method === 'GET' && preg_match('#^/v1/tournaments/\d+/groups$#', $path) === 1) return true;
        if (in_array($method, ['PUT', 'PATCH'], true) && preg_match('#^/v1/tournaments/\d+/registration-settings$#', $path) === 1) return true;
        if ($method === 'POST' && preg_match('#^/v1/tournaments/\d+/groups/(?:draw|round-robin)$#', $path) === 1) return true;
        if (in_array($method, ['POST', 'DELETE'], true) && preg_match('#^/v1/tournaments/\d+/register$#', $path) === 1) return true;
        if ($method === 'POST' && preg_match('#^/v1/tournaments/\d+/registrations$#', $path) === 1) return true;
        if ($method === 'POST' && preg_match('#^/v1/tournaments/\d+/registrations/guest$#', $path) === 1) return true;
        if ($method === 'DELETE' && preg_match('#^/v1/tournaments/\d+/registrations/\d+$#', $path) === 1) return true;

        // Season reads remain owned by the player/live read frontdoor. Only
        // TEST-only admin mutations follow the tournament routing gate here.
        if ($method === 'POST' && preg_match('#^/v1/clubs/\d+/seasons$#', $path) === 1) return true;
        if (in_array($method, ['PUT', 'PATCH'], true) && preg_match('#^/v1/seasons/\d+$#', $path) === 1) return true;
        if ($method === 'POST' && preg_match('#^/v1/seasons/\d+/(?:activate|complete)$#', $path) === 1) return true;

        if (in_array($method, ['GET', 'PUT'], true) && preg_match('#^/v1/tournaments/\d+/board-assignments$#', $path) === 1) return true;
        if ($method === 'POST' && preg_match('#^/v1/tournaments/\d+/auto-assign$#', $path) === 1) return true;
        if ($method === 'POST' && preg_match('#^/v1/matches/\d+/assign-kiosk$#', $path) === 1) return true;

        if (in_array($method, ['GET', 'PUT', 'PATCH', 'DELETE'], true) && preg_match('#^/v1/tournaments/\d+/wizard-plan$#', $path) === 1) return true;
        if ($method === 'POST' && preg_match('#^/v1/tournaments/\d+/(?:check-in|finish-checkin|start)$#', $path) === 1) return true;
        if ($method === 'GET' && preg_match('#^/v1/tournaments/\d+/check-in-status$#', $path) === 1) return true;
        if (in_array($method, ['GET', 'PUT', 'PATCH'], true) && preg_match('#^/v1/clubs/\d+/checkin-settings$#', $path) === 1) return true;
        if (in_array($method, ['GET', 'PUT', 'PATCH'], true) && preg_match('#^/v1/tournaments/\d+/checkin-settings$#', $path) === 1) return true;
        if ($method === 'POST' && preg_match('#^/v1/tournaments/\d+/checkin-code/rotate$#', $path) === 1) return true;
        if (in_array($method, ['POST', 'DELETE'], true) && preg_match('#^/v1/tournaments/\d+/admin-check-in/\d+$#', $path) === 1) return true;
        if (in_array($method, ['GET', 'POST'], true) && preg_match('#^/v1/tournaments/\d+/me/break$#', $path) === 1) return true;
        if ($method === 'GET' && $path === '/v1/me/break-context') return true;

        if ($method === 'GET' && preg_match('#^/v1/tournaments/\d+/operations$#', $path) === 1) return true;
        if (in_array($method, ['PUT', 'PATCH'], true) && preg_match('#^/v1/tournaments/\d+/operations/settings$#', $path) === 1) return true;
        if (in_array($method, ['GET', 'PUT', 'PATCH'], true) && preg_match('#^/v1/tournaments/\d+/operations/boards$#', $path) === 1) return true;
        if ($method === 'POST' && preg_match('#^/v1/tournaments/\d+/operations/reconcile$#', $path) === 1) return true;
        if ($method === 'POST' && preg_match('#^/v1/tournaments/\d+/operations/matches/\d+/(?:move|replace)$#', $path) === 1) return true;
        if ($method === 'DELETE' && preg_match('#^/v1/tournaments/\d+/hard-delete$#', $path) === 1) return true;

        if ($method === 'GET' && preg_match('#^/v1/kiosks/[^/]+/post-match$#', $path) === 1) return true;
        if ($method === 'POST' && preg_match('#^/v1/kiosks/[^/]+/(?:next-match|release-next-match)$#', $path) === 1) return true;

        if ($method === 'GET' && preg_match('#^/v1/tournaments/\d+/playoffs$#', $path) === 1) return true;
        if ($method === 'POST' && preg_match('#^/v1/tournaments/\d+/playoffs/(?:generate|reconcile)$#', $path) === 1) return true;

        return false;
    }
}



