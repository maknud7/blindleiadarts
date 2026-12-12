<?php
declare(strict_types=1);
use Blindleia\Dartkiosk\Api\Support\Config;
use Blindleia\Dartkiosk\Api\Support\DatabaseConnectionGate;
require __DIR__ . '/../../apps/api/src/Support/Config.php';
require __DIR__ . '/../../apps/api/src/Support/DatabaseConnectionGate.php';

function check(bool $ok, string $message): void {
    if (!$ok) throw new RuntimeException($message);
}
$root = sys_get_temp_dir() . '/bd-priority-test-' . bin2hex(random_bytes(8));
mkdir($root);
$host = basename($root);
$dir = sys_get_temp_dir() . '/blindleiadarts-db-gate-' . hash('sha256', $host . '|3306|test|test');
foreach (['prod' => 0, 'test' => 6] as $env => $start) {
    mkdir($root . '/' . $env);
    $config = ['app_env'=>$env, 'db'=>['host'=>$host,'port'=>3306,'database'=>'test','username'=>'test','max_concurrent_connections'=>1,'connection_slot_start'=>$start,'connection_wait_ms'=>120]];
    file_put_contents($root . '/' . $env . '/config.php', '<?php return ' . var_export($config, true) . ';');
}
$prod = Config::load($root . '/prod');
$test = Config::load($root . '/test');
try {
    $activeTest = DatabaseConnectionGate::acquire($test);
    $activeProd = DatabaseConnectionGate::acquire($prod);
    check($activeTest !== null && $activeProd !== null, 'Reserved ranges must be independent');
    $activeTest->release();
    // Simulate a registered PROD waiter while its own reserved slot is busy.
    $waiter = fopen($dir . '/prod-waiting.lock', 'c+');
    check($waiter !== false && flock($waiter, LOCK_SH | LOCK_NB), 'register PROD waiter');
    $blocked = false;
    try { DatabaseConnectionGate::acquire($test); }
    catch (RuntimeException $e) { $blocked = str_contains($e->getMessage(), 'capacity remained busy'); }
    check($blocked, 'TEST must wait while PROD is queued, even with free TEST slot');
    flock($waiter, LOCK_UN);
    fclose($waiter);
    $resumed = DatabaseConnectionGate::acquire($test);
    check($resumed !== null, 'TEST resumes after PROD waiter leaves');
    $resumed->release();
    $activeProd->release();
    echo "Database priority gate OK\n";
} finally {
    foreach (glob($dir . '/*') ?: [] as $file) unlink($file);
    if (is_dir($dir)) rmdir($dir);
    foreach (['prod','test'] as $env) { unlink($root . '/' . $env . '/config.php'); rmdir($root . '/' . $env); }
    rmdir($root);
}
