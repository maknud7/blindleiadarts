<?php
declare(strict_types=1);
use Blindleia\Dartkiosk\Api\Support\Config;
use Blindleia\Dartkiosk\Api\Http\Request;
use Blindleia\Dartkiosk\Api\Http\JsonResponse;
use Blindleia\Dartkiosk\Api\Service\BackendV2ApiClient;
require __DIR__ . '/bootstrap.php';
header('Cache-Control: no-store');
try {
    $config=Config::load(__DIR__);
    if (!(($config->appEnv() === 'test' && $config->dbTablePrefix() === 'bd_test_') || ($config->appEnv() === 'prod' && $config->dbTablePrefix() === 'bd_prod_'))) { JsonResponse::error(404,'not_found','Varsler er ikke tilgjengelig her.')->send(); exit; }
    $request=Request::fromGlobals();
    $method=$request->method();
    if (!in_array($method,['GET','POST'],true)) { JsonResponse::error(405,'method_not_allowed','Metoden støttes ikke.')->send(); exit; }
    $token=$request->bearerToken();
    if (!$token) { JsonResponse::error(401,'login_required','Innlogging kreves.')->send(); exit; }
    $client=new BackendV2ApiClient($config->backendV2BaseUrl(),$config->backendV2InternalToken(),null,1500,12000);
    $result=$client->request($method,'/v1/me/test-push',$method==='POST'?$request->jsonBody():null,['authorization'=>'Bearer '.$token]);
    $data=$result['payload']; $status=$result['status'];
    if (($data['ok']??false)===true) { unset($data['ok']); JsonResponse::ok($data)->send(); }
    else { JsonResponse::error($status>=400&&$status<=599?$status:502,(string)($data['error']['code']??'push_error'),(string)($data['error']['message']??'Varsling er utilgjengelig.'))->send(); }
} catch (Throwable) { JsonResponse::error(503,'push_unavailable','Push-test er midlertidig utilgjengelig.')->send(); }

