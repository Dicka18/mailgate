# Bumblebeez MCP + MailGate example (OTP + same-session human takeover)

In live agent runs against third-party sites, email verification and interactive anti-bot or hardware-backed gates split cleanly across two layers:

- **MailGate** (`MailGateClient` from [`../../sdk/index.mjs`](../../sdk/index.mjs)) automates the email OTP and magic-link step (`waitForOtp()`).
- **[Bumblebeez](https://bumblebeez.ai/go/gh-mailgate-example?to=billing)** runs the agent's browser in a hosted session over MCP (`https://agents.browserbox.io/oauth/mcp`) and returns a live `viewer_url`. When a page pauses at an interactive human checkpoint (CAPTCHA, Turnstile, passkey, or hardware 2FA), an operator opens `viewer_url` to complete the challenge inside that same remote browser tab, and the agent continues without exporting `storageState` or breaking IP/device-bound sessions.

## Quick Verification (Self-Test)

Run the built-in self-test from the repository root with Node.js 22+ (zero external dependencies, no credentials or network access required):

```bash
node examples/bumblebeez/otp-with-human-takeover.mjs --self-test
```

The self-test walks the full sequence against an in-memory mock `fetch`:

1. Starts a `live` hosted browser (`browser_create`) and records its `viewer_url`.
2. Navigates to the login page (`bee_go`), fills the MailGate inbox address (`bee_type`), and requests the one-time code (`bee_click`).
3. Polls MailGate (`GET /api/inbox/latest-otp` via `mailgate.waitForOtp({ email, since, sender })`) and enters the extracted 6-digit code.
4. Detects a post-OTP passkey/Turnstile prompt (`bee_read`), surfaces `viewer_url` to the operator callback, waits for the challenge to clear in the same session, and closes the hosted browser (`browser_end`) in `finally`.

## Live Usage

Set your MailGate Worker URL, target inbox, and Bumblebeez OAuth access token:

```bash
export MAILGATE_URL="https://mailgate.example.com"
export MAILGATE_EMAIL="e2e-auth@example.com"
export MAILGATE_INBOX_PASSWORD="" # optional, only for password-locked inboxes
export BUMBLEBEEZ_ACCESS_TOKEN="your-bumblebeez-mcp-access-token"
export LOGIN_URL="https://app.example.com/login"

node examples/bumblebeez/otp-with-human-takeover.mjs
```

Use a test inbox and never commit real domains, tokens, or `.dev.vars`.
