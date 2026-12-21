<?php

declare(strict_types=1);

namespace Blindleia\Dartkiosk\Api;

use Blindleia\Dartkiosk\Api\Http\JsonResponse;
use Blindleia\Dartkiosk\Api\Http\Request;
use Blindleia\Dartkiosk\Api\Repository\PlayerAvatarRepository;
use Blindleia\Dartkiosk\Api\Repository\UserAccountRepository;
use Blindleia\Dartkiosk\Api\Service\BackendV2ApiClient;
use Blindleia\Dartkiosk\Api\Support\Config;
use Blindleia\Dartkiosk\Api\Support\Database;
use Throwable;

final class PlayerAvatarApplication
{
    public function __construct(private readonly string $rootPath)
    {
    }

    public function run(): bool
    {
        $request = Request::fromGlobals();
        $method = $request->method();
        $path = trim($request->path(), '/');
        $read = $method === 'GET' && preg_match('#^v1/players/([1-9][0-9]*)/avatar$#', $path, $matches) === 1;
        $write = in_array($method, ['POST', 'DELETE'], true) && $path === 'v1/me/avatar';
        if (!$read && !$write) return false;

        try {
            $config = Config::load($this->rootPath);
            $database = new Database($config);
            $repository = new PlayerAvatarRepository($database);
            if ($read) {
                $image = $repository->find((int) $matches[1]);
                if ($image === null) {
                    JsonResponse::error(404, 'avatar_missing', 'Profilbildet finnes ikke.')->send();
                    return true;
                }
                $etag = '"' . $image['sha256'] . '"';
                header('X-Content-Type-Options: nosniff');
                header('Cache-Control: public, max-age=86400');
                header('ETag: ' . $etag);
                if (trim((string) ($_SERVER['HTTP_IF_NONE_MATCH'] ?? '')) === $etag) {
                    http_response_code(304);
                    return true;
                }
                header('Content-Type: ' . $image['mime_type']);
                echo $image['image_data'];
                return true;
            }

            $token = $request->bearerToken();
            if ($token === null) {
                JsonResponse::error(401, 'authentication_required', 'Logg inn for å endre profilbildet.')->send();
                return true;
            }

            // TEST logins use isolated Node sessions. Never try a canonical
            // PROD PHP session as a fallback when the Node session is selected.
            if ($config->backendV2AccountReadRoutingMode() === 'node') {
                $client = new BackendV2ApiClient(
                    $config->backendV2BaseUrl(),
                    $config->backendV2InternalToken()
                );
                $result = $client->request('GET', '/v1/me/profile', null, ['authorization' => 'Bearer ' . $token]);
                if ($result['status'] === 401 || $result['status'] === 403) {
                    JsonResponse::error(401, 'invalid_session', 'Innloggingen er utløpt.')->send();
                    return true;
                }
                if ($result['status'] !== 200 || ($result['payload']['ok'] ?? false) !== true) {
                    JsonResponse::error(503, 'avatar_auth_unavailable', 'Innloggingen kunne ikke kontrolleres.')->send();
                    return true;
                }
                $playerId = (int) ($result['payload']['profile']['player_id'] ?? 0);
            } else {
                $users = new UserAccountRepository($database);
                $user = $users->findBySessionToken($token);
                if ($user === null) {
                    JsonResponse::error(401, 'invalid_session', 'Innloggingen er utløpt.')->send();
                    return true;
                }
                $playerId = (int) ($user['player_id'] ?? 0);
            }
            if ($playerId <= 0) {
                JsonResponse::error(422, 'player_not_linked', 'Kontoen må være koblet til en spiller.')->send();
                return true;
            }

            if ($method === 'DELETE') {
                $repository->remove($playerId);
                JsonResponse::ok(['avatar_url' => null, 'message' => 'Profilbildet er fjernet.'])->send();
                return true;
            }

            $payload = $request->jsonBody();
            $dataUrl = $payload['image_data'] ?? null;
            if (!is_string($dataUrl) || strlen($dataUrl) > 450000
                || preg_match('#^data:(image/(?:webp|jpeg));base64,([A-Za-z0-9+/=]+)$#D', $dataUrl, $matches) !== 1) {
                JsonResponse::error(422, 'avatar_format_invalid', 'Velg et JPEG- eller WebP-bilde.')->send();
                return true;
            }
            $bytes = base64_decode($matches[2], true);
            if ($bytes === false || strlen($bytes) === 0 || strlen($bytes) > 220000) {
                JsonResponse::error(422, 'avatar_size_invalid', 'Profilbildet er for stort. Prøv et annet bilde.')->send();
                return true;
            }
            $dimensions = @getimagesizefromstring($bytes);
            if (!is_array($dimensions) || $dimensions[0] !== 512 || $dimensions[1] !== 512
                || ($dimensions['mime'] ?? '') !== $matches[1]) {
                JsonResponse::error(422, 'avatar_not_normalized', 'Bildet må normaliseres til 512 × 512 piksler.')->send();
                return true;
            }
            $url = $repository->save($playerId, $matches[1], $bytes);
            JsonResponse::ok(['avatar_url' => $url, 'message' => 'Profilbildet er lagret.'])->send();
            return true;
        } catch (Throwable $error) {
            error_log('avatar_api_failure ' . $error->getMessage());
            JsonResponse::error(503, 'avatar_unavailable', 'Profilbilder er midlertidig utilgjengelige.')->send();
            return true;
        }
    }
}
