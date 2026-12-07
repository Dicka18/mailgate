
# MailGate Selenium Python Example

A minimal Selenium example demonstrating automated email OTP verification using MailGate.

## Requirements

- Python 3.9+
- Selenium
- Google Chrome or Mozilla Firefox
- A running MailGate instance
- A target application with an email verification flow

## Installation

Install Selenium:

```bash
pip install selenium
```

Selenium Manager automatically manages browser drivers in supported environments.

## Configuration

Configure the following environment variables before running the example.

| Variable | Description |
|---|---|
| `MAILGATE_BASE_URL` | MailGate server URL |
| `MAILGATE_EMAIL` | Target MailGate inbox address |
| `MAILGATE_PASSWORD` | Optional password for a protected inbox |
| `MAILGATE_API_KEY` | Optional existing inbox token |
| `APP_URL` | Target application's verification page |
| `BROWSER` | Browser to use: `chrome` or `firefox` |
| `OTP_TIMEOUT` | Maximum time to wait for an OTP (default: 60 seconds) |
| `EMAIL_INPUT` | CSS selector for the email input |
| `SEND_OTP_BUTTON` | CSS selector for the send OTP button |
| `OTP_INPUT` | CSS selector for the OTP input |
| `VERIFY_BUTTON` | CSS selector for the verification button |

If both `MAILGATE_API_KEY` and `MAILGATE_PASSWORD` are set, `MAILGATE_API_KEY` takes precedence.

If `MAILGATE_API_KEY` is not provided and `MAILGATE_PASSWORD` is set, the example obtains an inbox token using `POST /api/inbox/open`.

For unlocked inboxes, both variables can be omitted.

## Example Configuration

### PowerShell

```powershell
$env:MAILGATE_BASE_URL = "https://mailgate.example.com"
$env:MAILGATE_EMAIL = "e2e-auth@example.com"
$env:MAILGATE_PASSWORD = "your-inbox-password"

# Optional: use an existing token instead of MAILGATE_PASSWORD
# $env:MAILGATE_API_KEY = "your-inbox-token"

$env:APP_URL = "https://staging.example.com/login"
$env:BROWSER = "chrome"
$env:OTP_TIMEOUT = "60"

$env:EMAIL_INPUT = "input[type='email']"
$env:SEND_OTP_BUTTON = "button.send-otp"
$env:OTP_INPUT = "input[name='otp']"
$env:VERIFY_BUTTON = "button.verify"
```

Replace the example URLs and CSS selectors with values from your application.

### Linux / macOS

```bash
export MAILGATE_BASE_URL="https://mailgate.example.com"
export MAILGATE_EMAIL="e2e-auth@example.com"
export MAILGATE_PASSWORD="your-inbox-password"

# Optional: use an existing token instead of MAILGATE_PASSWORD
# export MAILGATE_API_KEY="your-inbox-token"

export APP_URL="https://staging.example.com/login"
export BROWSER="chrome"
export OTP_TIMEOUT="60"

export EMAIL_INPUT="input[type='email']"
export SEND_OTP_BUTTON="button.send-otp"
export OTP_INPUT="input[name='otp']"
export VERIFY_BUTTON="button.verify"
```

## Run the Example

From the repository root:

```bash
python examples/selenium-python/verify_otp_flow.py
```

The example performs the following steps:

1. Launches a headless Chrome or Firefox browser.
2. Opens the configured application.
3. Enters the email address and requests a verification OTP.
4. Records the request timestamp to avoid retrieving older OTP messages.
5. Polls MailGate's `/api/inbox/latest-otp` endpoint.
6. Enters the retrieved OTP into the application.
7. Submits the verification form.
8. Closes the browser using `driver.quit()`.

## Browser Selection

Chrome is used by default.

To use Firefox:

```powershell
$env:BROWSER = "firefox"
```

## Notes

- The example uses Python standard-library modules for MailGate API communication.
- Selenium is used only for browser automation.
- The inbox must be registered and active in MailGate.
- The target application must provide the configured email and OTP form elements.
- Never commit passwords, API tokens, or other credentials to source control.
