# `mailgate-sdk`

Zero-dependency JavaScript/TypeScript client SDK, CLI, Playwright fixture, and stdio **MCP server** for [MailGate](https://github.com/Dicka18/mailgate) (self-hosted OTP and magic-link inbox on Cloudflare Workers + D1).

## Install

```bash
npm install -D mailgate-sdk
```

---

## 1. MCP Server for Claude Code, Cursor, & AI Agents

When an AI coding agent tests a web app login or signup screen, it usually gets stuck at "Enter the 6-digit code sent to your email." `mailgate-mcp` gives the agent direct access to your self-hosted MailGate inbox over stdio JSON-RPC (zero extra dependencies).

### Claude Code (1 command)

```bash
claude mcp add mailgate \
  -e MAILGATE_URL=https://mailgate.example.com \
  -e MAILGATE_ADMIN_TOKEN=your-optional-admin-token \
  -- npx -y mailgate-sdk mcp
```

### Cursor / Windsurf / Claude Desktop (`mcp.json`)

```json
{
  "mcpServers": {
    "mailgate": {
      "command": "npx",
      "args": ["-y", "mailgate-sdk", "mcp"],
      "env": {
        "MAILGATE_URL": "https://mailgate.example.com",
        "MAILGATE_ADMIN_TOKEN": "optional-admin-token"
      }
    }
  }
}
```

### Exposed MCP Tools

- `mailgate_health`: verify Worker availability
- `mailgate_wait_for_otp`: poll until a fresh OTP code arrives (`email`, optional `since`, `sender`, `password`, `timeoutMs`)
- `mailgate_wait_for_email`: wait for a full email and return `body_text`, `otp_code`, and `verification_link`
- `mailgate_list_messages`: list recent messages in an inbox
- `mailgate_search_messages`: search the newest 100 messages by case-insensitive `from`/`subject` substrings and `hasOtp` (`true` or `false`); combines filters and returns up to `limit` matches (1–100, default 20) as `{count, messages}`. Accepts an optional inbox `password`.
- `mailgate_get_message`: read a message by ID, including its full text body and attachment metadata
- `mailgate_create_inbox`: allowlist a new inbox (`MAILGATE_ADMIN_TOKEN` required)
- `mailgate_clear_messages`: purge stored messages before a fresh test (`MAILGATE_ADMIN_TOKEN` required)
- `mailgate_delete_message`: delete a single stored message by `messageId` (`MAILGATE_ADMIN_TOKEN` required)
- `mailgate_simulate_email`: inject a simulated RFC822 message (`MAILGATE_ADMIN_TOKEN` required)

---

## 2. Playwright Fixture (`mailgate-sdk/playwright`)

`createMailGateTest` wraps Playwright's `test` and automatically scopes `since` to each test's start time so stale OTPs from earlier runs are ignored:

```ts
import { test as base, expect } from '@playwright/test';
import { createMailGateTest } from 'mailgate-sdk/playwright';

const test = createMailGateTest(base, {
  baseUrl: process.env.MAILGATE_URL!,
  defaultEmail: 'e2e-login@example.com',
});

test('sign in with email OTP', async ({ page, mailgate }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill('e2e-login@example.com');
  await page.getByRole('button', { name: 'Send code' }).click();

  const { otpCode } = await mailgate.waitForOtp({ sender: 'no-reply@yourapp.com' });

  await page.getByLabel('Verification code').fill(otpCode);
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page).toHaveURL('/dashboard');
});
```

---

## 3. Cypress Commands (`mailgate-sdk/cypress`)

Register `cy.waitForOtp()` and `cy.waitForEmail()` in your Cypress support file. Set the MailGate URL in Cypress config or pass it directly:

```js
import { addMailGateCommands } from 'mailgate-sdk/cypress';

addMailGateCommands(Cypress, {
  baseUrl: Cypress.env('MAILGATE_URL'),
  adminToken: Cypress.env('MAILGATE_ADMIN_TOKEN'),
  defaultEmail: 'e2e-login@example.com',
});
```

Use the command in a test and pass the same filters supported by `MailGateClient`:

```js
cy.get('[aria-label="Email"]').type('e2e-login@example.com');
cy.get('button[type="submit"]').click();

cy.waitForOtp({
  since: new Date(Date.now() - 60_000),
  sender: 'no-reply@example.com',
  timeoutMs: 30_000,
}).then(({ otpCode }) => {
  cy.get('[aria-label="Verification code"]').type(otpCode);
  cy.get('button[type="submit"]').click();
});
```

Pass `email` to each command or set it once as `defaultEmail`. The `since`, `sender`, timeout and other inbox options are passed to the client. Cypress is provided by your test suite; this helper adds no SDK dependency.

---

## 4. Puppeteer Helper (`mailgate-sdk/puppeteer`)

Use `createPuppeteerInbox` or `waitForOtpAndFill` with any Puppeteer `page` instance (zero runtime dependency on `puppeteer`):

```js
import { MailGateClient } from 'mailgate-sdk';
import { createPuppeteerInbox } from 'mailgate-sdk/puppeteer';

const client = new MailGateClient({ baseUrl: process.env.MAILGATE_URL });
const inbox = createPuppeteerInbox(client, { defaultEmail: 'e2e@example.com' });

await page.click('button[type="submit"]');
await inbox.waitForOtpAndFill(page, 'input[name="otp"]', { sender: 'no-reply@example.com' });
```

## 5. Vitest / Jest Custom Matchers (`mailgate-sdk/matchers`)

Extend `expect` in Vitest or Jest with `toReceiveOtp` and `toReceiveMagicLink`:

```ts
import { expect, test } from 'vitest';
import { MailGateClient } from 'mailgate-sdk';
import { mailgateMatchers } from 'mailgate-sdk/matchers';

expect.extend(mailgateMatchers);

const mailgate = new MailGateClient({ baseUrl: process.env.MAILGATE_URL! });

test('delivers login OTP and magic link', async () => {
  const since = new Date();
  // trigger email delivery here...
  await expect(mailgate).toReceiveOtp({ email: 'e2e@example.com', since, code: /^\d{6}$/ });
  await expect(mailgate).toReceiveMagicLink('e2e@example.com', { since, url: '/auth/verify' });
});
```

## 6. Direct Client API (`MailGateClient`)

```ts
import { MailGateClient } from 'mailgate-sdk';

const mailgate = new MailGateClient({
  baseUrl: process.env.MAILGATE_URL!,
  adminToken: process.env.MAILGATE_ADMIN_TOKEN,
});

const { otpCode } = await mailgate.waitForOtp({
  email: 'e2e@example.com',
  since: new Date(),
  timeoutMs: 30_000,
});

const msg = await mailgate.waitForEmail({
  email: 'e2e@example.com',
  subjectIncludes: 'Sign in',
});
console.log(msg.verification_link);
```

For a flow that sends several emails, use `waitForMessages(email, count, options)`:

```ts
const since = new Date(); // Capture before triggering the signup flow.
const abortController = new AbortController();
// Trigger signup here, then wait for both the welcome and verification emails.
const messages = await mailgate.waitForMessages('e2e@example.com', 2, {
  since,
  timeoutMs: 30_000,
  pollIntervalMs: 1_500,
  signal: abortController.signal, // Optional AbortController owned by your test.
});
```

The method returns the newest `count` message summaries from a single poll, in server order.
`count` must be an integer from 1 to 100, matching the API's list limit. `password`, `since`,
and `sender` work as they do in `listMessages`; omit `since` to include existing messages.
A timeout throws `MailGateTimeoutError` with the number received versus expected. Cancellation
and the timeout also stop in-flight inbox authentication and list requests. Defaults are 30 seconds
and a 1.5-second polling interval; `timeoutMs` must be nonnegative and `pollIntervalMs` at least 1,
with both finite and at most 2,147,483,647 milliseconds.

---

## 5. Webhook Signature Verification

Verify the exact raw request body before parsing its JSON. The default replay window is 300 seconds.

```js
import { verifyMailGateWebhook } from 'mailgate-sdk';

const rawBody = await request.text();
const isValid = await verifyMailGateWebhook({
  rawBody,
  signature: request.headers.get('X-Ingest-Signature') ?? '',
  timestamp: request.headers.get('X-Ingest-Timestamp') ?? '',
  secret: process.env.MAILGATE_INGEST_SECRET,
});

if (!isValid) throw new Error('Invalid MailGate webhook signature');
const payload = JSON.parse(rawBody);
```

Pass `maxDriftSeconds` to use a different replay window.

---

## 6. CLI Usage (CI Shell Scripts)

```bash
export MAILGATE_URL=https://mailgate.example.com

# Check server connectivity, latency, and admin token configuration
npx mailgate-sdk doctor --url https://mailgate.example.com

# Wait for the newest OTP and print only the code to stdout
OTP=$(npx mailgate-sdk otp e2e@example.com --timeout 30000)

# Wait for a magic verification link
LINK=$(npx mailgate-sdk link e2e@example.com --subject "Sign in")

# List messages as JSON
npx mailgate-sdk messages e2e@example.com

# Stream incoming OTPs and verification links in real time
npx mailgate-sdk watch e2e@example.com --interval 2000 --sender no-reply@example.com

# Watch with newline-delimited JSON output (NDJSON)
npx mailgate-sdk watch e2e@example.com --json

# Use compact JSON for shell pipelines
npx mailgate-sdk otp e2e@example.com --json | jq -r '.otpCode'
npx mailgate-sdk link e2e@example.com --json | jq -r '.verification_link'
```

`otp`, `link`, `messages`, `simulate`, and `clear` accept `--json`. Successful
commands print one compact JSON value followed by a newline to stdout. `otp`
returns the OTP result, `link` returns the full matching message, `messages`
returns an array, and the admin commands return their API response objects.
Without `--json`, OTPs and links remain plain text and other results remain
pretty-printed JSON. Help output and the MCP transport use their existing formats.

In JSON mode, failures leave stdout empty, exit with a non-zero status, and write
one compact error object to stderr:

```json
{"ok":false,"error":{"code":"INBOX_LOCKED","message":"Inbox is locked.","status":401}}
```

API errors retain their code and HTTP status. Polling timeouts use `TIMEOUT`;
other CLI failures use `CLI_ERROR` and omit `status`.
