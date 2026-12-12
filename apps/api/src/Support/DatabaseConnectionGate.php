<?php

declare(strict_types=1);

namespace Blindleia\Dartkiosk\Api\Support;

use RuntimeException;

/**
 * Cross-process admission control for hosted MySQL connections.
 *
 * The lock is acquired before mysqli connects, so queued PHP requests consume
 * no database connection while waiting. flock() is scoped to the local PHP
 * host/filesystem and is released automatically when the request/process ends.
 *
 * Slot ranges let production and test share one DB user without sharing the
 * same local admission slots. Example: PROD 0-5, TEST 6-7, leaving 8-9 outside
 * the web-host gate for Node/maintenance headroom. On a shared PHP host,
 * a waiting PROD request also prevents new TEST admissions. No active work
 * is interrupted; the gate does not coordinate with remote Node processes.
 */
final class DatabaseConnectionGate
{
    /** @var resource|null */
    private $handle;
    private bool $released = false;

    /** @param resource $handle */
    private function __construct($handle, private readonly float $waitMs)
    {
        $this->handle = $handle;
    }

    public static function acquire(Config $config): ?self
    {
        $limit = $config->dbMaxConcurrentConnections();
        if ($limit <= 0) {
            return null;
        }

        $slotStart = $config->dbConnectionSlotStart();
        if ($slotStart + $limit > 32) {
            throw new RuntimeException('Invalid database connection gate slot range.');
        }

        $key = hash('sha256', implode('|', [
            $config->dbHost(),
            (string) $config->dbPort(),
            $config->dbName(),
            $config->dbUsername(),
        ]));
        $directory = rtrim(sys_get_temp_dir(), '/\\') . DIRECTORY_SEPARATOR . 'blindleiadarts-db-gate-' . $key;
        if (!is_dir($directory) && !@mkdir($directory, 0770, true) && !is_dir($directory)) {
            throw new RuntimeException('Could not initialize database connection gate.');
        }

        $started = microtime(true);
        $deadline = $started + ($config->dbConnectionWaitMs() / 1000);
        $offset = random_int(0, max(0, $limit - 1));

        // A shared lock registers every waiting PROD request. TEST takes an
        // exclusive lock only for the nonblocking slot scan. OS process exit
        // releases both kinds of locks; no persistent waiter counters or TTLs.
        $environment = strtolower($config->appEnv());
        $isProd = in_array($environment, ['prod', 'production'], true);
        $isTest = $environment === 'test';
        $priorityHandle = ($isProd || $isTest)
            ? @fopen($directory . DIRECTORY_SEPARATOR . 'prod-waiting.lock', 'c+')
            : null;
        if (($isProd || $isTest) && $priorityHandle === false) {
            throw new RuntimeException('Could not initialize database priority gate.');
        }

        try {
            do {
                if ($isProd && !@flock($priorityHandle, LOCK_SH | LOCK_NB)) {
                    // TEST may be completing its short admission scan.
                } elseif ($isTest && !@flock($priorityHandle, LOCK_EX | LOCK_NB)) {
                    // A PROD request is waiting. TEST must not admit new work.
                } else {
                    try {
                        $admitted = self::trySlots($directory, $slotStart, $limit, $offset, $started);
                        if ($admitted !== null) {
                            return $admitted;
                        }
                    } finally {
                        // PROD retains its shared waiter lock while queued.
                        if ($isTest) @flock($priorityHandle, LOCK_UN);
                    }
                }

                if (microtime(true) >= $deadline) break;
                usleep(random_int(15000, 40000));
            } while (true);

            throw new RuntimeException(sprintf(
                'Database connection capacity remained busy for %d ms.',
                $config->dbConnectionWaitMs()
            ));
        } finally {
            if (is_resource($priorityHandle)) {
                @flock($priorityHandle, LOCK_UN);
                fclose($priorityHandle);
            }
        }
    }

    private static function trySlots(string $directory, int $slotStart, int $limit, int $offset, float $started): ?self
    {
            for ($step = 0; $step < $limit; $step++) {
                $slot = $slotStart + (($offset + $step) % $limit);
                $path = $directory . DIRECTORY_SEPARATOR . 'slot-' . $slot . '.lock';
                $handle = @fopen($path, 'c+');
                if ($handle === false) {
                    continue;
                }

                if (@flock($handle, LOCK_EX | LOCK_NB)) {
                    return new self($handle, (microtime(true) - $started) * 1000);
                }
                fclose($handle);
            }

            return null;
    }

    public function waitMs(): float
    {
        return $this->waitMs;
    }

    public function release(): void
    {
        if ($this->released) {
            return;
        }
        $this->released = true;
        if (is_resource($this->handle)) {
            @flock($this->handle, LOCK_UN);
            @fclose($this->handle);
        }
        $this->handle = null;
    }

    public function __destruct()
    {
        $this->release();
    }
}
