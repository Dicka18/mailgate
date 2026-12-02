#!/usr/bin/env bash
set -euo pipefail

# wait-for-otp.sh — Poll MailGate /api/inbox/latest-otp and print the raw OTP code.
# Designed for CI pipelines and Makefiles; requires only curl and jq.

usage() {
  cat <<'EOF'
Usage: wait-for-otp.sh [OPTIONS]

Polls MailGate for the latest OTP code and prints it to stdout.

Options:
  --url URL         MailGate base URL (or set MAILGATE_URL)
  --token TOKEN     X-Inbox-Token (or set MAILGATE_API_KEY)
  --email ADDR      Inbox address (or set MAILGATE_EMAIL)
  --sender FILTER   Sender substring filter (e.g. "github.com")
  --since TIMESTAMP ISO 8601 timestamp; ignore older messages
  --timeout SECS    Max seconds to wait (default: 30)
  --link            Print verificationLink instead of otpCode
  -h, --help        Show this help

Environment variables:
  MAILGATE_URL      Base URL, e.g. https://mailgate.example.com
  MAILGATE_API_KEY  X-Inbox-Token obtained via POST /api/inbox/open
  MAILGATE_EMAIL    Target inbox address

Obtaining a token:
  curl -sf -X POST "${MAILGATE_URL}/api/inbox/open" \
    -H "Content-Type: application/json" \
    -d '{"email":"'"${MAILGATE_EMAIL}"'","password":"..."}'
  # → { "token": "..." }

Exit codes:
  0   OTP/link found (printed to stdout)
  1   Timeout or authentication error
EOF
}

# ── Parse CLI arguments ──────────────────────────────────────────────────────
TIMEOUT=30
EMAIL="${MAILGATE_EMAIL:-}"
URL="${MAILGATE_URL:-}"
TOKEN="${MAILGATE_API_KEY:-}"
SENDER=""
SINCE=""
MODE="otp"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --url)       URL="$2";       shift 2 ;;
    --token)     TOKEN="$2";     shift 2 ;;
    --email)     EMAIL="$2";     shift 2 ;;
    --sender)    SENDER="$2";    shift 2 ;;
    --since)     SINCE="$2";     shift 2 ;;
    --timeout)   TIMEOUT="$2";   shift 2 ;;
    --link)      MODE="link";    shift ;;
    -h|--help)   usage; exit 0 ;;
    *)
      echo "ERROR: Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

# ── Validate required configuration ─────────────────────────────────────────
[[ -n "$URL" ]]   || { echo "ERROR: MAILGATE_URL is not set" >&2; exit 1; }
[[ -n "$TOKEN" ]] || { echo "ERROR: MAILGATE_API_KEY is not set" >&2; exit 1; }
[[ -n "$EMAIL" ]] || { echo "ERROR: MAILGATE_EMAIL is not set" >&2; exit 1; }

# ── Check dependencies ──────────────────────────────────────────────────────
command -v curl >/dev/null 2>&1 || { echo "ERROR: curl is required but not found" >&2; exit 1; }
command -v jq   >/dev/null 2>&1 || { echo "ERROR: jq is required but not found"   >&2; exit 1; }

# ── Build query string ──────────────────────────────────────────────────────
QS="email=${EMAIL}"
if [[ -n "$SENDER" ]]; then
  QS="${QS}&sender=${SENDER}"
fi
if [[ -n "$SINCE" ]]; then
  QS="${QS}&since=${SINCE}"
fi

# ── Poll loop ───────────────────────────────────────────────────────────────
INTERVAL=2
ELAPSED=0
TMPFILE=""

cleanup() {
  [[ -n "$TMPFILE" && -f "$TMPFILE" ]] && rm -f "$TMPFILE"
}
trap cleanup EXIT

TMPFILE=$(mktemp)

while (( ELAPSED < TIMEOUT )); do
  HTTP_CODE=$(curl -sS -o "$TMPFILE" -w '%{http_code}' \
    --connect-timeout 5 \
    --max-time 10 \
    -H "X-Inbox-Token: ${TOKEN}" \
    "${URL}/api/inbox/latest-otp?${QS}" 2>/dev/null) || HTTP_CODE="000"

  case "$HTTP_CODE" in
    401|403)
      echo "ERROR: Authentication failed (HTTP ${HTTP_CODE})" >&2
      exit 1
      ;;
    200)
      if [[ "$MODE" == "link" ]]; then
        RESULT=$(jq -r '.verificationLink // empty' "$TMPFILE" 2>/dev/null) || RESULT=""
      else
        RESULT=$(jq -r '.otpCode // empty' "$TMPFILE" 2>/dev/null) || RESULT=""
      fi
      if [[ -n "$RESULT" && "$RESULT" != "null" ]]; then
        printf '%s\n' "$RESULT"
        exit 0
      fi
      ;;
    *)
      # Network error or server error — keep polling until timeout
      ;;
  esac

  sleep "$INTERVAL"
  ELAPSED=$(( ELAPSED + INTERVAL ))
done

echo "ERROR: Timed out after ${TIMEOUT}s waiting for OTP at ${EMAIL}" >&2
exit 1   
