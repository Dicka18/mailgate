"""Minimal zero-dependency MailGate client, for Python QA scripts.

Only the standard library is used: ``urllib.request``, ``json`` and ``time``.
The OTP and magic-link helpers read ``GET /api/inbox/latest-otp``; the message
listing reads ``GET /api/inbox/messages``.

    from mailgate_client import MailGateClient

    client = MailGateClient("http://localhost:8787", "e2e@example.com")
    otp = client.wait_for_otp(timeout=60)
    print(otp.code)

Set ``password`` (or pass an ``X-Inbox-Token`` as ``token``) when the inbox is
password protected.
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any


class MailGateError(RuntimeError):
    """A MailGate answer that cannot be used: a status code or no JSON body."""


@dataclass(frozen=True)
class Otp:
    """The newest OTP or magic link in an inbox."""

    code: str | None
    link: str | None
    message: dict[str, Any] | None
    received_at: str | None

    @property
    def found(self) -> bool:
        return bool(self.code or self.link)


class MailGateClient:
    """Talk to one MailGate inbox. Every call is a plain HTTP GET."""

    def __init__(
        self,
        base_url: str,
        email: str,
        *,
        password: str | None = None,
        token: str | None = None,
        timeout: float = 30.0,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.email = email
        self.password = password
        self._token = token
        self.timeout = timeout

    # -- plumbing ---------------------------------------------------------

    def _headers(self) -> dict[str, str]:
        token = self._token
        if token is None and self.password:
            token = self.open_inbox(self.password)
        headers = {"Accept": "application/json"}
        if token:
            headers["X-Inbox-Token"] = token
        return headers

    def _get(self, path: str, params: dict[str, Any]) -> dict[str, Any]:
        query = {k: v for k, v in params.items() if v is not None}
        url = f"{self.base_url}{path}?{urllib.parse.urlencode(query)}"
        request = urllib.request.Request(url, headers=self._headers())
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                body = response.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", "replace")[:200]
            raise MailGateError(f"{path} answered {error.code}: {detail}") from error
        except urllib.error.URLError as error:
            raise MailGateError(f"{path} failed: {error.reason}") from error
        try:
            payload = json.loads(body)
        except ValueError as error:
            raise MailGateError(f"{path} did not answer JSON: {body[:100]!r}") from error
        if not isinstance(payload, dict):
            raise MailGateError(f"{path} answered {type(payload).__name__}, not an object")
        if payload.get("ok") is False:
            raise MailGateError(f"{path} refused: {payload.get('error') or payload}")
        return payload

    # -- inbox ------------------------------------------------------------

    def open_inbox(self, password: str) -> str:
        """Exchange the inbox password for a token (``POST /api/inbox/open``)."""
        data = json.dumps({"email": self.email, "password": password}).encode("utf-8")
        request = urllib.request.Request(
            f"{self.base_url}/api/inbox/open",
            data=data,
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                payload = json.loads(response.read().decode("utf-8", "replace"))
        except (urllib.error.URLError, ValueError) as error:
            raise MailGateError(f"/api/inbox/open failed: {error}") from error
        token = payload.get("token") or payload.get("inboxToken")
        if not token:
            raise MailGateError("/api/inbox/open answered no token")
        self._token = token
        return token

    def list_messages(
        self,
        *,
        since: str | int | None = None,
        sender: str | None = None,
        limit: int | None = None,
    ) -> list[dict[str, Any]]:
        """Newest first messages for this inbox (``GET /api/inbox/messages``)."""
        payload = self._get(
            "/api/inbox/messages", {"email": self.email, "since": since, "sender": sender, "limit": limit}
        )
        messages = payload.get("messages")
        if not isinstance(messages, list):
            raise MailGateError("/api/inbox/messages answered no list of messages")
        return messages

    def latest(self, *, since: str | int | None = None, sender: str | None = None) -> Otp:
        """The newest message that carries an OTP or a magic link."""
        payload = self._get("/api/inbox/latest-otp", {"email": self.email, "since": since, "sender": sender})
        message = payload.get("message") if isinstance(payload.get("message"), dict) else None
        return Otp(
            code=payload.get("otpCode"),
            link=payload.get("verificationLink"),
            message=message,
            received_at=(message or {}).get("received_at"),
        )

    # -- waiting ----------------------------------------------------------

    def _wait_for(self, kind: str, *, since: str | int | None, sender: str | None, timeout: float,
                  interval: float) -> str:
        deadline = time.monotonic() + timeout
        last_error: MailGateError | None = None
        while True:
            try:
                answer = self.latest(since=since, sender=sender)
                value = answer.code if kind == "otp" else answer.link
                if value:
                    return value
            except MailGateError as error:
                last_error = error
            if time.monotonic() >= deadline:
                reason = f" (last error: {last_error})" if last_error else ""
                raise MailGateError(f"no {kind} arrived in this inbox within {timeout:g}s{reason}")
            time.sleep(interval)

    def wait_for_otp(
        self, *, since: str | int | None = None, sender: str | None = None,
        timeout: float = 60.0, interval: float = 2.0,
    ) -> str:
        """Block until an OTP arrives; return the code, or raise after ``timeout``."""
        return self._wait_for("otp", since=since, sender=sender, timeout=timeout, interval=interval)

    def wait_for_magic_link(
        self, *, since: str | int | None = None, sender: str | None = None,
        timeout: float = 60.0, interval: float = 2.0,
    ) -> str:
        """Block until a sign-in link arrives; return the link, or raise after ``timeout``."""
        return self._wait_for("magic link", since=since, sender=sender, timeout=timeout, interval=interval)
