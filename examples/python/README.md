# MailGate Python client example

`mailgate_client.py` is a zero-dependency client for a MailGate inbox: only
`urllib.request`, `json` and `time` from the standard library. Use it in
pytest or Playwright Python tests that need the code a real email carries.

## Requirements

- Python 3.10 or newer
- A running MailGate instance (the quickstart in the repository README)

No `pip install` is needed.

## Use

```python
from mailgate_client import MailGateClient

client = MailGateClient("http://localhost:8787", "e2e-auth@example.com")

# After your app sends the sign-up email:
otp = client.wait_for_otp(sender="no-reply@your-app.com", timeout=60)
page.fill("input[name='otp']", otp)

# After your app sends a sign-in email:
link = client.wait_for_magic_link(timeout=60)
page.goto(link)
```

`list_messages()` returns the newest messages (`since`, `sender`, `limit`).
`latest()` returns an `Otp` with `code`, `link`, `message` and `received_at`.
`wait_for_otp()` and `wait_for_magic_link()` poll `latest()` until the value
arrives, then return it; when the timeout passes they raise `MailGateError`
with the last error in the message.

An inbox with a password takes `password="..."`, and the client then calls
`POST /api/inbox/open` once and sends the returned token as `X-Inbox-Token`.
Pass `token="..."` to use an existing token instead.

## Test

```bash
python -m unittest discover examples/python
```

The test starts a local `http.server` and answers the three routes itself, so
it needs no MailGate instance, no network and no key.

## Contract

- `GET /api/inbox/messages?email=&since=&sender=&limit=` → `{ ok, messages }`
- `GET /api/inbox/latest-otp?email=&since=&sender=` → `{ ok, found, otpCode, verificationLink, message }`
- `POST /api/inbox/open` with `{ email, password }` → `{ ok, token }`

The machine-readable description is in `docs/openapi.yaml`.
