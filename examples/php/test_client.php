<?php

declare(strict_types=1);

/**
 * Offline self-test for MailGateClient.php. Run with plain PHP:
 *
 *   php examples/php/test_client.php
 *
 * No network, MailGate server, or Composer install is needed: a mock HTTP
 * handler (passed as the third MailGateClient argument) plays back the same
 * JSON shapes as the real /api/inbox/* and /api/admin/messages endpoints.
 * Prints one "ok" line per check and exits 0 when every check passes.
 */

require_once __DIR__ . '/MailGateClient.php';

function check(bool $condition, string $label): void
{
    if (!$condition) {
        fwrite(STDERR, "FAIL: {$label}\n");
        exit(1);
    }
    echo "ok - {$label}\n";
}

/**
 * @param callable(): mixed $fn
 */
function checkThrows(callable $fn, string $exceptionClass, string $label): Throwable
{
    try {
        $fn();
    } catch (Throwable $e) {
        check($e instanceof $exceptionClass, $label . ' (threw ' . $e::class . ')');
        return $e;
    }
    check(false, $label . ' (no exception thrown)');
    throw new LogicException('unreachable');
}

/**
 * @param list<string> $headerLines
 */
function headerValue(array $headerLines, string $name): ?string
{
    foreach ($headerLines as $line) {
        if (str_starts_with(strtolower($line), strtolower($name . ':'))) {
            return trim(substr($line, strlen($name) + 1));
        }
    }
    return null;
}

$state = new class {
    public int $openCalls = 0;
    public int $otpPolls = 0;
    public ?string $lastInboxToken = null;
    public ?string $lastAdminToken = null;
    public ?string $lastListQuery = null;
    public bool $cleared = false;
};

// Mock transport: signature matches the callable MailGateClient expects.
$mockHttp = static function (string $method, string $url, array $headerLines, ?string $body) use ($state): array {
    $path = (string) parse_url($url, PHP_URL_PATH);
    $query = [];
    parse_str((string) parse_url($url, PHP_URL_QUERY), $query);
    $json = static fn (array $payload): string => (string) json_encode($payload);

    if ($path === '/api/inbox/open' && $method === 'POST') {
        $state->openCalls++;
        $credentials = json_decode($body ?? '', true);
        if (!is_array($credentials) || ($credentials['password'] ?? '') !== 'secret123') {
            return [401, $json(['ok' => false, 'error' => ['code' => 'INVALID_PASSWORD', 'message' => 'Wrong password']])];
        }
        return [200, $json([
            'ok' => true,
            'inbox' => ['email' => $credentials['email'] ?? '', 'label' => 'Locked QA', 'requiresPassword' => true],
            'inboxToken' => 'signed-inbox-token-xyz',
            'messages' => [],
        ])];
    }

    if ($path === '/api/inbox/latest-otp' && $method === 'GET') {
        $state->lastInboxToken = headerValue($headerLines, 'X-Inbox-Token');
        if (($query['email'] ?? '') === 'timeout@example.com') {
            return [200, $json(['ok' => true, 'found' => false, 'otpCode' => null, 'verificationLink' => null, 'message' => null])];
        }
        $state->otpPolls++;
        if ($state->otpPolls < 3) {
            return [200, $json(['ok' => true, 'found' => false, 'otpCode' => null, 'verificationLink' => null, 'message' => null])];
        }
        return [200, $json([
            'ok' => true,
            'found' => true,
            'otpCode' => '741852',
            'verificationLink' => 'https://app.example.com/verify?token=t1',
            'message' => [
                'id' => 'msg-101',
                'recipient_email' => $query['email'] ?? '',
                'sender' => 'auth@example.com',
                'sender_name' => 'Auth Bot',
                'subject' => 'Code 741852',
                'received_at' => '2026-12-01T00:00:00Z',
            ],
        ])];
    }

    if ($path === '/api/inbox/messages' && $method === 'GET') {
        $state->lastInboxToken = headerValue($headerLines, 'X-Inbox-Token');
        $state->lastListQuery = (string) parse_url($url, PHP_URL_QUERY);
        if ($state->cleared) {
            return [200, $json(['ok' => true, 'email' => $query['email'] ?? '', 'messages' => []])];
        }
        return [200, $json([
            'ok' => true,
            'email' => $query['email'] ?? '',
            'messages' => [[
                'id' => 'msg-101',
                'recipient_email' => $query['email'] ?? '',
                'sender' => 'auth@example.com',
                'sender_name' => 'Auth Bot',
                'subject' => 'Code 741852',
                'preview' => 'Your code is 741852',
                'otp_code' => '741852',
                'is_read' => false,
                'received_at' => '2026-12-01T00:00:00Z',
            ]],
        ])];
    }

    if ($path === '/api/admin/messages' && $method === 'DELETE') {
        $state->lastAdminToken = headerValue($headerLines, 'X-Admin-Token');
        if ($state->lastAdminToken !== 'test-admin-token') {
            return [401, $json(['ok' => false, 'error' => ['code' => 'UNAUTHORIZED', 'message' => 'Admin token required']])];
        }
        $state->cleared = true;
        return [200, $json(['ok' => true, 'email' => $query['email'] ?? '', 'deletedCount' => 2])];
    }

    return [404, $json(['ok' => false, 'error' => ['code' => 'NOT_FOUND', 'message' => 'Not found']])];
};

$client = new MailGateClient('https://mailgate.example.com', 'test-admin-token', $mockHttp);

// getToken(): wrong password surfaces the API error, right password is cached.
$error = checkThrows(
    static fn () => $client->getToken('locked@example.com', 'bad-pass'),
    MailGateError::class,
    'getToken rejects a wrong password'
);
check($error instanceof MailGateError && $error->status === 401 && $error->errorCode === 'INVALID_PASSWORD', 'getToken error carries status and code');

$token = $client->getToken('locked@example.com', 'secret123');
check($token === 'signed-inbox-token-xyz', 'getToken returns the signed inbox token');

// listMessages(): reuses the cached token and forwards query filters.
$messages = $client->listMessages(email: 'locked@example.com', password: 'secret123', sender: 'auth@example.com', limit: 5);
check(count($messages) === 1 && ($messages[0]['subject'] ?? '') === 'Code 741852', 'listMessages returns message summaries');
check($state->openCalls === 2, 'listMessages reuses the cached token instead of re-opening');
check($state->lastInboxToken === 'signed-inbox-token-xyz', 'listMessages sends the X-Inbox-Token header');
check(str_contains((string) $state->lastListQuery, 'sender=auth%40example.com') && str_contains((string) $state->lastListQuery, 'limit=5'), 'listMessages forwards limit and filters');

// waitForOtp(): polls the mock until the third response carries a code.
$otp = $client->waitForOtp(email: 'locked@example.com', password: 'secret123', timeoutSeconds: 5, pollIntervalMs: 10);
check($otp === '741852', 'waitForOtp returns the OTP code');
check($state->otpPolls === 3, 'waitForOtp polled until the code arrived');
check($state->lastInboxToken === 'signed-inbox-token-xyz', 'waitForOtp sends the X-Inbox-Token header');

// getLatestOtp(): full payload, including the verification link.
$latest = $client->getLatestOtp(email: 'locked@example.com', password: 'secret123');
check(($latest['found'] ?? false) === true && ($latest['otpCode'] ?? '') === '741852', 'getLatestOtp returns the found OTP payload');
check(($latest['verificationLink'] ?? '') === 'https://app.example.com/verify?token=t1', 'getLatestOtp returns the verification link');

// waitForOtp() timeout: a zero-second wait makes one attempt, then throws.
checkThrows(
    static fn () => $client->waitForOtp(email: 'timeout@example.com', timeoutSeconds: 0, pollIntervalMs: 10),
    MailGateTimeoutError::class,
    'waitForOtp throws MailGateTimeoutError on timeout'
);

// clearInbox(): sends the admin token and reports the deleted count.
$deleted = $client->clearInbox('locked@example.com');
check($deleted === 2, 'clearInbox returns the deleted count');
check($state->lastAdminToken === 'test-admin-token', 'clearInbox sends the X-Admin-Token header');
check($client->listMessages('locked@example.com', 'secret123') === [], 'inbox is empty after clearInbox');

$noAdmin = new MailGateClient('https://mailgate.example.com', null, $mockHttp);
checkThrows(
    static fn () => $noAdmin->clearInbox('locked@example.com'),
    LogicException::class,
    'clearInbox without an admin token fails before any request'
);
checkThrows(
    static fn () => new MailGateClient(''),
    InvalidArgumentException::class,
    'constructor rejects an empty base URL'
);

echo "All tests passed.\n";
