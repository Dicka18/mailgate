# Run Playwright E2E tests with MailGate in GitHub Actions

This example shows a copy-pasteable workflow that runs Playwright tests and
reads signup OTP codes from a self-hosted MailGate instance. It keeps MailGate
credentials in repository secrets, uses a read-only token, and pins every
action to a full commit SHA.

The workflow itself is
[`playwright-mailgate.yml`](./playwright-mailgate.yml). Copy it to
`.github/workflows/playwright-mailgate.yml` in your project.

## Requirements

- A deployed MailGate instance, for example `https://mailgate.example.com`.
- Playwright tests in the repository that read MailGate configuration from the
  environment.
- `MAILGATE_API_KEY` only for tests that call the REST API directly against a
  password-protected inbox. The Playwright fixture below opens the inbox and
  caches its `X-Inbox-Token`, so it needs only `MAILGATE_URL`. The key is the
  token returned by `POST /api/inbox/open`; see
  [`examples/shell/README.md`](../shell/README.md#obtaining-a-token).

## 1. Add repository secrets

In the project's GitHub repository, open **Settings → Secrets and variables →
Actions** and add:

| Secret | Value |
| --- | --- |
| `MAILGATE_URL` | Base URL of the MailGate instance, e.g. `https://mailgate.example.com` |
| `MAILGATE_API_KEY` | Inbox token for a password-protected inbox. Omit it for an open inbox. |

Use a test inbox and placeholder domains such as `example.com`. Never commit a
real token or domain, and never add these values to the workflow file.

## 2. Copy the workflow

```bash
mkdir -p .github/workflows
cp examples/github-actions/playwright-mailgate.yml .github/workflows/
```

Then adjust the parts that depend on your project:

- **Triggers:** the example runs on pushes to `main`, on pull requests, and on
  manual dispatch. Change the branch or add paths as needed.
- **Node.js version:** the example uses Node.js 22. Match the version your
  project uses.
- **Dependencies:** `npm ci` needs a committed `package-lock.json`. Use the
  install command your project already uses if it is not npm.
- **Browsers:** `npx playwright install --with-deps chromium` installs only
  Chromium. Add other browsers if your Playwright project needs them.
- **Test command:** `npx playwright test` runs the full suite. Add a project
  name or `--grep` filter to run only the auth tests.

## 3. Read the secrets in the tests

The step passes both secrets as environment variables. The Playwright fixture
opens the inbox itself and caches its `X-Inbox-Token`, so it needs only the URL:

```ts
import { test as base, expect } from '@playwright/test';
import { createMailGateTest } from 'mailgate-sdk/playwright';

const test = createMailGateTest(base, {
  baseUrl: process.env.MAILGATE_URL!,
  defaultEmail: 'e2e-auth@example.com',
});
```

If your tests call the REST API directly, send the inbox token from
`MAILGATE_API_KEY` in the `X-Inbox-Token` header:

```ts
const res = await fetch(`${process.env.MAILGATE_URL}/api/inbox/latest-otp`, {
  headers: { 'X-Inbox-Token': process.env.MAILGATE_API_KEY! },
});
```

For admin operations such as `clearBeforeEach`, pass
`adminToken: process.env.MAILGATE_ADMIN_TOKEN` and add that secret instead.
See the [SDK README](../../sdk/README.md) and the
[Playwright and CI section](../../README.md#playwright--ci-usage-mailgate-sdk)
for the full fixture API.

## Security notes

- `permissions: contents: read` gives the job the minimum token access it
  needs. Add permissions only when a step requires them.
- Every action is pinned to a full commit SHA, with the release in a comment.
  Dependabot or Renovate can keep the pins current.
- Secrets are not passed to pull requests from forks. This workflow is for
  branches and pull requests from the same repository. Do not switch to
  `pull_request_target` to work around that: it runs untrusted code with the
  base repository's secrets.
- The workflow never prints the variables. Keep it that way: do not add
  `env`, `set -x`, or debug steps that dump the environment.
- MailGate inbox tokens expire after two hours. When a run fails with an
  authentication error, obtain a new token and update `MAILGATE_API_KEY`.
- The `GET /api/health` endpoint is available for a readiness check before the
  tests start.

## What this example does not cover

- Starting the application under test. If Playwright needs a dev server, add a
  `webServer` block to `playwright.config.ts` or a start step before the tests.
- Running against a live MailGate instance from GitHub-hosted runners when the
  instance is on a private network. Use a self-hosted runner in that case.
