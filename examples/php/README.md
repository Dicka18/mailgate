# PHP 8.1+ example

`MailGateClient.php` is a zero-dependency client for MailGate's inbox OTP API. It uses only PHP's built-in HTTP stream wrapper (`stream_context_create`), so there is nothing to install with Composer and the `curl` extension is not required. Requires PHP 8.1 or newer.

It provides:

- `getToken($email, $password)` - `POST /api/inbox/open`; caches the signed `X-Inbox-Token` for password-protected inboxes and returns it (or `null` for open inboxes).
- `listMessages($email, ...)` - `GET /api/inbox/messages`; returns message summaries, newest first.
- `waitForOtp($email, ...)` - polls `GET /api/inbox/latest-otp` and returns the OTP code. `getLatestOtp()` returns the full payload when you also need the verification link.
- `clearInbox($email)` - `DELETE /api/admin/messages?email=...`; requires an admin token and returns the number of deleted messages.

Open inboxes need no token. For a protected inbox pass its password to any method; the client opens the inbox once and reuses the cached token. Tokens expire after two hours, so call `getToken()` again if a later request reports an invalid token.

## Usage

```php
<?php
require_once __DIR__ . '/MailGateClient.php';

$baseUrl = getenv('MAILGATE_URL') ?: 'https://mailgate.example.com';
$email = getenv('MAILGATE_EMAIL') ?: 'otp@example.com';
$password = getenv('MAILGATE_INBOX_PASSWORD') ?: '';

$client = new MailGateClient($baseUrl);

// Optional for password-protected inboxes; harmless for open inboxes.
$client->getToken($email, $password);

// Wait up to 30 seconds for the next code (e.g. after your app sends a login email).
$otp = $client->waitForOtp(
    email: $email,
    password: $password,
    sender: 'no-reply@yourapp.com',
    timeoutSeconds: 30,
);
echo "OTP: {$otp}\n";

// Or inspect recent mail and the magic-link payload.
$messages = $client->listMessages(email: $email, password: $password, limit: 5);
foreach ($messages as $message) {
    echo "{$message['received_at']} {$message['subject']}\n";
}
$latest = $client->getLatestOtp(email: $email, password: $password);
echo ($latest['verificationLink'] ?? ''), "\n";

// Between tests, purge the inbox (needs the admin token as 2nd argument, never committed).
$admin = new MailGateClient($baseUrl, getenv('MAILGATE_ADMIN_TOKEN') ?: '');
$deleted = $admin->clearInbox($email);
echo "Deleted {$deleted} messages\n";
```

Errors throw `MailGateError` (with `status`, `errorCode`, and `details` properties) for API failures, and `MailGateTimeoutError` when `waitForOtp()` reaches its deadline.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `MAILGATE_URL` | Base URL, e.g. `https://mailgate.example.com` |
| `MAILGATE_EMAIL` | Target inbox address |
| `MAILGATE_INBOX_PASSWORD` | Only for a password-protected inbox |
| `MAILGATE_ADMIN_TOKEN` | Only for `clearInbox()` |

## Offline self-test

No server or network needed. The mock handler in `test_client.php` plays back the real API response shapes:

```bash
php examples/php/test_client.php
# ok - getToken returns the signed inbox token
# ...
# All tests passed.
```
