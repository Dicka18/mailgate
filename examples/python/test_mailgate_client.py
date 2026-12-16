"""Offline tests for mailgate_client: a local http.server mock answers the API."""

from __future__ import annotations

import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import mailgate_client
from mailgate_client import MailGateClient, MailGateError


class MockMailGate(BaseHTTPRequestHandler):
    """Answer the two read routes and /api/inbox/open from class-level state."""

    otp = {"ok": True, "found": True, "otpCode": "482913", "verificationLink": None, "message": None}
    link = {"ok": True, "found": True, "otpCode": None, "verificationLink": "https://app.example/sign-in?t=1"}
    messages = {"ok": True, "messages": [{"id": "m1", "subject": "Your code"}]}
    seen: list[tuple[str, dict[str, list[str]], dict[str, str]]] = []

    def log_message(self, *_args):  # keep the test output quiet
        return

    def _send(self, payload, status=200):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802 - http.server name
        parsed = urlparse(self.path)
        MockMailGate.seen.append((parsed.path, parse_qs(parsed.query), dict(self.headers)))
        if parsed.path == "/api/inbox/messages":
            self._send(MockMailGate.messages)
        elif parsed.path == "/api/inbox/latest-otp":
            sender = parse_qs(parsed.query).get("sender", [None])[0]
            if sender == "otp@example.com":
                self._send(MockMailGate.otp)
            elif sender == "login@example.com":
                self._send(MockMailGate.link)
            else:
                self._send({"ok": True, "found": False, "otpCode": None, "verificationLink": None, "message": None})
        else:
            self._send({"ok": False, "error": "not found"}, status=404)

    def do_POST(self):  # noqa: N802 - http.server name
        length = int(self.headers.get("Content-Length") or 0)
        payload = json.loads(self.rfile.read(length) or b"{}")
        MockMailGate.seen.append((self.path, {}, dict(self.headers)))
        if self.path == "/api/inbox/open" and payload.get("password") == "secret":
            self._send({"ok": True, "token": "tok-1"})
        else:
            self._send({"ok": False, "error": "wrong password"}, status=401)


class MailGateClientTest(unittest.TestCase):
    def setUp(self):
        MockMailGate.seen = []
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), MockMailGate)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.client = MailGateClient(self.base, "e2e@example.com", timeout=5)

    def test_list_messages_sends_the_inbox_and_returns_the_list(self):
        messages = self.client.list_messages(limit=5, since=1700000000)
        self.assertEqual([{"id": "m1", "subject": "Your code"}], messages)
        path, query, _headers = MockMailGate.seen[-1]
        self.assertEqual("/api/inbox/messages", path)
        self.assertEqual(["e2e@example.com"], query["email"])
        self.assertEqual(["5"], query["limit"])
        self.assertEqual(["1700000000"], query["since"])

    def test_wait_for_otp_returns_the_code(self):
        self.assertEqual("482913", self.client.wait_for_otp(sender="otp@example.com", timeout=5, interval=0.05))

    def test_wait_for_magic_link_returns_the_link(self):
        link = self.client.wait_for_magic_link(sender="login@example.com", timeout=5, interval=0.05)
        self.assertEqual("https://app.example/sign-in?t=1", link)

    def test_wait_gives_up_with_the_reason(self):
        with self.assertRaises(MailGateError) as caught:
            self.client.wait_for_otp(sender="nobody@example.com", timeout=0.2, interval=0.05)
        self.assertIn("no otp", str(caught.exception))

    def test_a_password_opens_the_inbox_and_the_token_goes_on_the_read(self):
        client = MailGateClient(self.base, "e2e@example.com", password="secret", timeout=5)
        self.assertEqual([{"id": "m1", "subject": "Your code"}], client.list_messages())
        paths = [path for path, _q, _h in MockMailGate.seen]
        self.assertEqual(["/api/inbox/open", "/api/inbox/messages"], paths)
        self.assertEqual("tok-1", MockMailGate.seen[-1][2].get("X-Inbox-Token"))

    def test_a_wrong_password_is_an_error_not_a_silent_empty_inbox(self):
        client = MailGateClient(self.base, "e2e@example.com", password="nope", timeout=5)
        with self.assertRaises(MailGateError):
            client.list_messages()

    def test_a_refusal_status_raises_with_the_status(self):
        with self.assertRaises(MailGateError) as caught:
            client = MailGateClient(self.base, "e2e@example.com", timeout=5)
            client._get("/api/nothing", {"email": "e2e@example.com"})
        self.assertIn("404", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
