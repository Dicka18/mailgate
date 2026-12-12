<?php

declare(strict_types=1);

/**
 * Zero-dependency PHP 8.1+ client for MailGate's inbox OTP API.
 *
 * Uses only the built-in HTTP stream wrapper (stream_context_create), so no
 * Composer packages and no curl extension are required. Open inboxes need no
 * authentication. For a password-protected inbox, pass the password to any
 * method (or call getToken() once); the returned short-lived X-Inbox-Token is
 * cached per email address and sent on later requests. Tokens expire after
 * two hours server-side, so call getToken() again if a request reports an
 * expired or invalid token.
 *
 * This file intentionally has no namespace so it can be dropped into a
 * Laravel, Symfony, or WordPress project with a single require_once.
 */
final class MailGateError extends RuntimeException
{
    /**
     * @param mixed $details Structured error details from the API, if any.
     */
    public function __construct(
        string $message,
        public readonly int $status,
        // Named errorCode because Exception::$code is inherited and cannot be readonly.
        public readonly string $errorCode,
        public readonly mixed $details = null,
    ) {
        parent::__construct($message);
    }
}

final class MailGateTimeoutError extends RuntimeException
{
}

final class MailGateClient
{
    private const REQUEST_TIMEOUT_SECONDS = 10;

    public readonly string $baseUrl;

    /** @var array<string, string> Signed inbox tokens, keyed by lowercase email. */
    private array $inboxTokens = [];

    /** @var null|callable(string, string, list<string>, ?string): array */
    private $httpHandler;

    /**
     * @param string      $baseUrl     MailGate base URL, e.g. https://mailgate.example.com
     * @param string|null $adminToken  ADMIN_TOKEN value; required only for clearInbox().
     * @param null|callable(string $method, string $url, array $headers, ?string $body): array{0:int,1:string} $httpHandler
     *                                 Optional transport override used by the offline self-test.
     *                                 It receives the HTTP method, full URL, header lines such as
     *                                 "X-Inbox-Token: ...", and the JSON body (or null), and must
     *                                 return [status, body]. When null, stream_context_create is used.
     */
    public function __construct(
        string $baseUrl,
        private readonly ?string $adminToken = null,
        ?callable $httpHandler = null,
    ) {
        $normalized = rtrim(trim($baseUrl), '/');
        $parts = parse_url($normalized);
        $scheme = is_array($parts) ? strtolower((string) ($parts['scheme'] ?? '')) : '';
        $host = is_array($parts) ? (string) ($parts['host'] ?? '') : '';
        if ($normalized === '' || !in_array($scheme, ['http', 'https'], true) || $host === '') {
            throw new InvalidArgumentException('baseUrl must be a non-empty http(s) URL with a host');
        }

        $this->baseUrl = $normalized;
        $this->httpHandler = $httpHandler;
    }

    /**
     * Authenticates a password-protected inbox (POST /api/inbox/open) and caches
     * its signed X-Inbox-Token. For an open inbox the API returns no token and
     * this method returns null.
     */
    public function getToken(string $email, string $password = ''): ?string
    {
        self::requireEmail($email);

        $result = $this->request('POST', '/api/inbox/open', [
            'email' => trim($email),
            'password' => $password,
        ]);

        $token = $result['inboxToken'] ?? null;
        $key = self::normalizeEmail($email);
        if (is_string($token) && $token !== '') {
            $this->inboxTokens[$key] = $token;
            return $token;
        }

        unset($this->inboxTokens[$key]);
        return null;
    }

    /**
     * Lists messages for an inbox (GET /api/inbox/messages), newest first.
     *
     * @param string|null $since  ISO 8601 timestamp; ignore older messages.
     * @param int         $limit  1 to 100 (values outside are clamped, like the API).
     * @return list<array<string, mixed>> Message summaries.
     */
    public function listMessages(
        string $email,
        ?string $password = null,
        ?string $since = null,
        ?string $sender = null,
        int $limit = 50,
    ): array {
        self::requireEmail($email);

        $query = ['email' => trim($email)];
        if ($since !== null && trim($since) !== '') {
            $query['since'] = trim($since);
        }
        if ($sender !== null && trim($sender) !== '') {
            $query['sender'] = trim($sender);
        }
        $query['limit'] = max(1, min(100, $limit));

        $result = $this->request(
            'GET',
            '/api/inbox/messages?' . http_build_query($query, '', '&', PHP_QUERY_RFC3986),
            null,
            $this->inboxHeaders($email, $password),
        );

        $messages = $result['messages'] ?? [];
        return is_array($messages) ? array_values($messages) : [];
    }

    /**
     * Fetches the newest extracted OTP without polling (GET /api/inbox/latest-otp).
     *
     * @return array<string, mixed> Payload with found, otpCode, verificationLink, message.
     */
    public function getLatestOtp(
        string $email,
        ?string $password = null,
        ?string $since = null,
        ?string $sender = null,
    ): array {
        self::requireEmail($email);

        $query = ['email' => trim($email)];
        if ($since !== null && trim($since) !== '') {
            $query['since'] = trim($since);
        }
        if ($sender !== null && trim($sender) !== '') {
            $query['sender'] = trim($sender);
        }

        return $this->request(
            'GET',
            '/api/inbox/latest-otp?' . http_build_query($query, '', '&', PHP_QUERY_RFC3986),
            null,
            $this->inboxHeaders($email, $password),
        );
    }

    /**
     * Polls until an OTP arrives for the inbox and returns the code.
     *
     * @param string|null $since           ISO 8601 timestamp; ignore older messages.
     * @param int         $timeoutSeconds  Max seconds to wait (0 = one attempt).
     * @param int         $pollIntervalMs  Delay between polls, at least 1.
     * @throws MailGateTimeoutError When no OTP arrives before the deadline.
     */
    public function waitForOtp(
        string $email,
        ?string $password = null,
        ?string $since = null,
        ?string $sender = null,
        int $timeoutSeconds = 30,
        int $pollIntervalMs = 1500,
    ): string {
        self::requireEmail($email);
        if ($timeoutSeconds < 0) {
            throw new InvalidArgumentException('timeoutSeconds must not be negative');
        }
        if ($pollIntervalMs < 1) {
            throw new InvalidArgumentException('pollIntervalMs must be at least 1');
        }

        $deadline = microtime(true) + $timeoutSeconds;
        while (true) {
            $result = $this->getLatestOtp($email, $password, $since, $sender);
            $otpCode = $result['otpCode'] ?? null;
            if (($result['found'] ?? false) === true && is_string($otpCode) && $otpCode !== '') {
                return $otpCode;
            }

            $remaining = $deadline - microtime(true);
            if ($remaining <= 0) {
                throw new MailGateTimeoutError(
                    "Timed out after {$timeoutSeconds}s waiting for an OTP in {$email}"
                );
            }

            $sleepMs = (int) min($pollIntervalMs, max(1, (int) floor($remaining * 1000)));
            usleep($sleepMs * 1000);
        }
    }

    /**
     * Purges all stored messages for an inbox (DELETE /api/admin/messages?email=...).
     * Useful before each test for deterministic runs. Requires the admin token
     * passed as the second constructor argument.
     *
     * @return int Number of deleted messages.
     */
    public function clearInbox(string $email): int
    {
        self::requireEmail($email);
        if ($this->adminToken === null || trim($this->adminToken) === '') {
            throw new LogicException('clearInbox() requires an admin token as the second MailGateClient argument');
        }

        $result = $this->request(
            'DELETE',
            '/api/admin/messages?' . http_build_query(['email' => trim($email)], '', '&', PHP_QUERY_RFC3986),
            null,
            ['X-Admin-Token' => trim($this->adminToken)],
        );

        $deleted = $result['deletedCount'] ?? 0;
        return is_int($deleted) ? $deleted : 0;
    }

    /**
     * @param array<string, string> $headers
     * @return array<string, mixed>
     */
    private function request(string $method, string $path, ?array $jsonBody, array $headers = []): array
    {
        $headerLines = ['Accept: application/json'];
        foreach ($headers as $name => $value) {
            $headerLines[] = $name . ': ' . $value;
        }

        $body = null;
        if ($jsonBody !== null) {
            $headerLines[] = 'Content-Type: application/json';
            $body = json_encode($jsonBody, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
            if ($body === false) {
                throw new InvalidArgumentException('Request body could not be encoded as JSON');
            }
        }

        [$status, $rawBody] = $this->send($method, $this->baseUrl . $path, $headerLines, $body);

        $payload = json_decode($rawBody, true);
        if (!is_array($payload)) {
            $payload = [
                'ok' => false,
                'error' => ['code' => 'INVALID_JSON', 'message' => 'HTTP ' . $status],
            ];
        }

        if ($status < 200 || $status >= 300 || ($payload['ok'] ?? true) === false) {
            $error = isset($payload['error']) && is_array($payload['error']) ? $payload['error'] : [];
            $code = isset($error['code']) && is_string($error['code']) && $error['code'] !== ''
                ? $error['code']
                : 'HTTP_ERROR';
            $message = isset($error['message']) && is_string($error['message']) && $error['message'] !== ''
                ? $error['message']
                : 'MailGate request failed with HTTP ' . $status;
            throw new MailGateError($message, $status, $code, $error !== [] ? $error : null);
        }

        return $payload;
    }

    /**
     * @param list<string> $headerLines
     * @return array{0:int, 1:string}
     */
    private function send(string $method, string $url, array $headerLines, ?string $body): array
    {
        if ($this->httpHandler !== null) {
            $result = ($this->httpHandler)($method, $url, $headerLines, $body);
            if (is_array($result) && isset($result['status'], $result['body'])) {
                return [(int) $result['status'], (string) $result['body']];
            }
            if (is_array($result) && isset($result[0], $result[1])) {
                return [(int) $result[0], (string) $result[1]];
            }
            throw new LogicException('httpHandler must return [status, body] or [status => int, body => string]');
        }

        $context = stream_context_create([
            'http' => [
                'method' => $method,
                'header' => implode("\r\n", $headerLines),
                'content' => $body ?? '',
                'ignore_errors' => true,
                'timeout' => self::REQUEST_TIMEOUT_SECONDS,
            ],
        ]);

        $rawBody = @file_get_contents($url, false, $context);
        if ($rawBody === false) {
            throw new MailGateError('MailGate request failed: ' . $url, 0, 'NETWORK_ERROR');
        }

        $status = 0;
        foreach ($http_response_header ?? [] as $line) {
            if (preg_match('#^HTTP/\S+\s+(\d{3})#', (string) $line, $matches) === 1) {
                $status = (int) $matches[1];
            }
        }

        return [$status, $rawBody];
    }

    /**
     * @return array<string, string>
     */
    private function inboxHeaders(string $email, ?string $password): array
    {
        $key = self::normalizeEmail($email);
        $token = $this->inboxTokens[$key] ?? null;
        if ($token === null && $password !== null && $password !== '') {
            $token = $this->getToken($email, $password);
        }

        return $token !== null && $token !== '' ? ['X-Inbox-Token' => $token] : [];
    }

    private static function requireEmail(string $email): void
    {
        if (trim($email) === '') {
            throw new InvalidArgumentException('email must not be blank');
        }
    }

    private static function normalizeEmail(string $email): string
    {
        return strtolower(trim($email));
    }
}
