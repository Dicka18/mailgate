# MailGate Shell Helpers

Lightweight `curl` + `jq` scripts for fetching OTPs from MailGate in CI
pipelines and Makefiles, with no Node.js required.

## Requirements

- `bash` (4+)
- `curl`
- `jq`

## Configuration

| Variable | Description |
|---|---|
| `MAILGATE_URL` | Base URL, e.g. `https://mailgate.example.com` |
| `MAILGATE_API_KEY` | Optional `X-Inbox-Token` obtained via `POST /api/inbox/open` (needed only for password-protected inboxes) |
| `MAILGATE_EMAIL` | Target inbox address, e.g. `e2e-auth@example.com` |

CLI flags (`--url`, `--token`, `--email`, `--sender`, `--since`,
`--timeout`, `--link`) override the corresponding environment variable.

### Obtaining a Token

Inboxes can be password-protected. Exchange credentials for a token once:

```bash
TOKEN=$(curl -sf -X POST "${MAILGATE_URL}/api/inbox/open" \
  -H "Content-Type: application/json" \
  -d '{"email":"'"${MAILGATE_EMAIL}"'","password":"'"${MAILGATE_PASSWORD}"'"}' \
  | jq -r '.inboxToken // empty')
```

Store the resulting token as `MAILGATE_API_KEY` in your CI secrets. For open
(unlocked) inboxes, omit `MAILGATE_API_KEY`.

## Usage

```bash
# Basic: wait up to 30 s for an OTP
OTP=$(./wait-for-otp.sh)

# Filter by sender and start time
OTP=$(./wait-for-otp.sh --sender "github.com" --since "2026-12-01T00:00:00Z")

# Fetch the verification link instead of the OTP code
LINK=$(./wait-for-otp.sh --link)

# Custom timeout (60 s)
OTP=$(./wait-for-otp.sh --timeout 60)

# Show help
./wait-for-otp.sh --help
```

The script prints **only** the raw OTP code (or link) to stdout.
Diagnostics go to stderr. Exit code is `0` on success, `1` on timeout
or auth failure.

## GitHub Actions

```yaml
name: e2e-auth
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    env:
      MAILGATE_URL: ${{ secrets.MAILGATE_URL }}
      MAILGATE_API_KEY: ${{ secrets.MAILGATE_API_KEY }}
      MAILGATE_EMAIL: e2e-auth@example.com
    steps:
      - uses: actions/checkout@v4

      - name: Install jq
        run: sudo apt-get update -qq && sudo apt-get install -y -qq jq

      - name: Run E2E auth test
        run: |
          # Trigger OTP send from your app
          curl -sf -X POST "https://staging.example.com/api/send-otp" \
            -H "Content-Type: application/json" \
            -d "{\"email\":\"${MAILGATE_EMAIL}\"}"

          # Wait for and capture the OTP
          OTP=$(bash examples/shell/wait-for-otp.sh --timeout 30)
          echo "OTP received: ${OTP}"

          # Submit the OTP
          curl -sf -X POST "https://staging.example.com/api/verify-otp" \
            -H "Content-Type: application/json" \
            -d "{\"email\":\"${MAILGATE_EMAIL}\",\"code\":\"${OTP}\"}"
```

## Makefile

```makefile
MAILGATE_URL     ?= https://mailgate.example.com
MAILGATE_API_KEY ?= $(shell cat .mailgate-token)
MAILGATE_EMAIL   ?= e2e-auth@example.com

OTP := $(shell MAILGATE_URL=$(MAILGATE_URL) \
             MAILGATE_API_KEY=$(MAILGATE_API_KEY) \
             MAILGATE_EMAIL=$(MAILGATE_EMAIL) \
             bash examples/shell/wait-for-otp.sh --timeout 30)

.PHONY: verify
verify:
	@echo "OTP: $(OTP)"
	curl -sf -X POST https://staging.example.com/api/verify-otp \
	  -H "Content-Type: application/json" \
	  -d '{"email":"$(MAILGATE_EMAIL)","code":"$(OTP)"}'
```

## Local curl workflow

```bash
export MAILGATE_URL="https://mailgate.example.com"
export MAILGATE_EMAIL="qa-login@example.com"

# 1. Obtain a token (only if the inbox is password-protected)
export MAILGATE_API_KEY=$(curl -sf -X POST "${MAILGATE_URL}/api/inbox/open" \
  -H "Content-Type: application/json" \
  -d '{"email":"'"${MAILGATE_EMAIL}"'","password":"s3cret"}' \
  | jq -r '.inboxToken // empty')

# 2. Trigger OTP from your app
curl -sf -X POST "https://staging.example.com/api/send-otp" \
  -H "Content-Type: application/json" \
  -d "{\"email\":\"${MAILGATE_EMAIL}\"}"

# 3. Poll for the code
OTP=$(bash examples/shell/wait-for-otp.sh)
echo "Got OTP: ${OTP}"

# 4. Verify
curl -sf -X POST "https://staging.example.com/api/verify-otp" \
  -H "Content-Type: application/json" \
  -d "{\"email\":\"${MAILGATE_EMAIL}\",\"code\":\"${OTP}\"}"
```
