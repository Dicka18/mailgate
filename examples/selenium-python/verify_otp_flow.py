
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait


# MailGate configuration
MAILGATE_URL = os.getenv(
    "MAILGATE_BASE_URL",
    os.getenv("MAILGATE_URL", "http://localhost:8787")
).rstrip("/")
MAILGATE_EMAIL = os.getenv("MAILGATE_EMAIL")
MAILGATE_PASSWORD = os.getenv("MAILGATE_PASSWORD", "")
MAILGATE_API_KEY = os.getenv("MAILGATE_API_KEY", "")

# Target application configuration
APP_URL = os.getenv("APP_URL")
EMAIL_INPUT = os.getenv("EMAIL_INPUT", "input[type='email']")
SEND_OTP_BUTTON = os.getenv("SEND_OTP_BUTTON", "button[type='submit']")
OTP_INPUT = os.getenv("OTP_INPUT", "input[name='otp']")
VERIFY_BUTTON = os.getenv("VERIFY_BUTTON", "button[type='submit']")

# Polling and browser configuration
BROWSER = os.getenv("BROWSER", "chrome").lower()
TIMEOUT = int(os.getenv("OTP_TIMEOUT", "60"))
POLL_INTERVAL = 2


def get_inbox_token():
    """Obtain an inbox token when the inbox is password-protected."""

    if MAILGATE_API_KEY:
        return MAILGATE_API_KEY

    if not MAILGATE_PASSWORD:
        return None

    url = f"{MAILGATE_URL}/api/inbox/open"

    payload = {
        "email": MAILGATE_EMAIL,
        "password": MAILGATE_PASSWORD
    }

    data = json.dumps(payload).encode("utf-8")

    request = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST"
    )

    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            result = json.loads(response.read().decode("utf-8"))

        if not result.get("ok"):
            raise RuntimeError("MailGate authentication failed.")

        return result.get("inboxToken")

    except urllib.error.HTTPError as error:
        raise RuntimeError(
            f"MailGate authentication failed: HTTP {error.code}"
        ) from error
    except urllib.error.URLError as error:
        raise RuntimeError(
            f"Could not connect to MailGate: {error.reason}"
        ) from error


def poll_for_otp(token, since):
    """Poll MailGate until a new OTP is received or timeout occurs."""

    params = {
        "email": MAILGATE_EMAIL,
        "since": since
    }

    query_string = urllib.parse.urlencode(params)

    url = f"{MAILGATE_URL}/api/inbox/latest-otp?{query_string}"

    headers = {}
    if token:
        headers["X-Inbox-Token"] = token

    request = urllib.request.Request(url, headers=headers, method="GET")

    deadline = time.monotonic() + TIMEOUT

    while time.monotonic() < deadline:
        try:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            with urllib.request.urlopen(
                request,
                timeout=min(10, remaining)
            ) as response:
                result = json.loads(response.read().decode("utf-8"))

            if result.get("found") and result.get("otpCode"):
                print("OTP received successfully.")
                return result["otpCode"]

        except urllib.error.HTTPError as error:
            if error.code in (401, 403):
                raise RuntimeError(
                    f"MailGate authentication failed: HTTP {error.code}"
                ) from error

            print(f"MailGate returned HTTP {error.code}. Retrying...")

        except TimeoutError:
            print("MailGate request timed out. Retrying...")

        except urllib.error.URLError as error:
            print(f"MailGate connection error: {error.reason}")

        time.sleep(min(POLL_INTERVAL, max(0, deadline - time.monotonic())))

    raise TimeoutError(
        f"No OTP received within {TIMEOUT} seconds."
    )


def create_driver():
    """Create a headless Chrome or Firefox WebDriver."""

    if BROWSER == "chrome":
        options = webdriver.ChromeOptions()
        options.add_argument("--headless")
        options.add_argument("--no-sandbox")
        options.add_argument("--disable-dev-shm-usage")

        return webdriver.Chrome(options=options)

    elif BROWSER == "firefox":
        options = webdriver.FirefoxOptions()
        options.add_argument("--headless")

        return webdriver.Firefox(options=options)

    else:
        raise ValueError(
            "Unsupported browser. Choose 'chrome' or 'firefox'."
        )


def main():
    """Run the complete Selenium email verification workflow."""

    if not MAILGATE_EMAIL:
        raise ValueError("Set the MAILGATE_EMAIL environment variable.")

    if not APP_URL:
        raise ValueError("Set the APP_URL environment variable.")

    token = get_inbox_token()
    driver = create_driver()

    try:
        wait = WebDriverWait(driver, 20)

        # 1. Open the target application
        driver.get(APP_URL)

        # 2. Enter the email address
        email_field = wait.until(
            EC.visibility_of_element_located(
                (By.CSS_SELECTOR, EMAIL_INPUT)
            )
        )
        email_field.send_keys(MAILGATE_EMAIL)

        # 3. Record the time immediately before triggering the OTP
        since = datetime.now(timezone.utc).isoformat()

        # 4. Click the button to request an OTP
        send_button = wait.until(
            EC.element_to_be_clickable(
                (By.CSS_SELECTOR, SEND_OTP_BUTTON)
            )
        )
        send_button.click()

        print("Verification email requested. Waiting for OTP...")

        # 5. Retrieve the OTP from MailGate
        otp = poll_for_otp(token, since)

        # 6. Enter the OTP into the application
        otp_field = wait.until(
            EC.visibility_of_element_located(
                (By.CSS_SELECTOR, OTP_INPUT)
            )
        )
        otp_field.send_keys(otp)

        # 7. Submit the verification form
        verify_button = wait.until(
            EC.element_to_be_clickable(
                (By.CSS_SELECTOR, VERIFY_BUTTON)
            )
        )
        verify_button.click()

        print("OTP submitted successfully.")

    finally:
        # Always close the browser
        driver.quit()


if __name__ == "__main__":
    main()
