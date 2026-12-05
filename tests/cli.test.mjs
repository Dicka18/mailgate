import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '../sdk/cli.mjs');

function startCliMockServer({ apiError = false, missingLink = false, noOtp = false } = {}) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (apiError) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: { code: 'INBOX_LOCKED', message: 'Inbox is locked.' } }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });

    if (url.pathname === '/api/health') {
      return res.end(
        JSON.stringify({ ok: true, service: 'mailgate', version: '1.1.0', timestamp: new Date().toISOString() })
      );
    }
    if (url.pathname === '/api/admin/session') {
      const token = String(req.headers['x-admin-token'] || '');
      return res.end(
        JSON.stringify({
          ok: true,
          authenticated: token === 'super-secret-admin-token-9876',
          configured: true,
        })
      );
    }
    if (url.pathname === '/api/inbox/latest-otp') {
      return res.end(
        JSON.stringify({
          ok: true,
          found: !noOtp,
          otpCode: '918273',
          verificationLink: 'https://app.example.com/magic?t=cli',
          message: { id: 'c1', sender: 'auth@example.com', subject: 'Code 918273', received_at: new Date().toISOString() },
        })
      );
    }
    if (url.pathname === '/api/inbox/messages') {
      return res.end(
        JSON.stringify({
          ok: true,
          email: url.searchParams.get('email'),
          messages: [{ id: 'c1', subject: 'Sign in', sender: 'auth@example.com', received_at: new Date().toISOString() }],
        })
      );
    }
    if (url.pathname === '/api/inbox/messages/c1') {
      return res.end(
        JSON.stringify({
          ok: true,
          message: {
            id: 'c1',
            subject: 'Sign in',
            body_text: 'https://app.example.com/magic?t=cli',
            body_html: '',
            otp_code: '918273',
            verification_link: missingLink ? null : 'https://app.example.com/magic?t=cli',
            received_at: new Date().toISOString(),
          },
        })
      );
    }
    return res.end(JSON.stringify({ ok: true }));
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

test('CLI `otp` and `link` commands output raw OTP and magic link cleanly to stdout', async () => {
  const srv = await startCliMockServer();
  try {
    const otpOut = await execFileAsync(process.execPath, [
      CLI_PATH,
      'otp',
      'qa@example.com',
      '--url',
      srv.baseUrl,
      '--timeout',
      '2000',
    ]);
    assert.equal(otpOut.stdout.trim(), '918273');

    const linkOut = await execFileAsync(process.execPath, [
      CLI_PATH,
      'link',
      'qa@example.com',
      '--url',
      srv.baseUrl,
      '--subject',
      'Sign in',
      '--timeout',
      '2000',
    ]);
    assert.equal(linkOut.stdout.trim(), 'https://app.example.com/magic?t=cli');
  } finally {
    await srv.close();
  }
});

function runCli(args, extraEnv = {}) {
  return execFileAsync(process.execPath, [CLI_PATH, ...args], {
    env: { ...process.env, MAILGATE_URL: '', MAILGATE_ADMIN_TOKEN: '', MAILGATE_API_KEY: '', ...extraEnv },
    timeout: 5000,
  });
}

function parseCompactJson(output) {
  const data = JSON.parse(output);
  assert.equal(output, `${JSON.stringify(data)}\n`);
  return data;
}

for (const command of ['otp', 'link', 'messages', 'simulate', 'clear']) {
  test(`CLI ${command} --json returns compact JSON without consuming the email argument`, async () => {
    const srv = await startCliMockServer();
    try {
      const { stdout, stderr } = await runCli([
        command, '--json', 'qa@example.com', '--url', srv.baseUrl, '--admin-token', 'placeholder-admin-token',
      ]);
      const data = parseCompactJson(stdout);
      assert.equal(stderr, '');
      if (command === 'otp') assert.equal(data.otpCode, '918273');
      else if (command === 'link') assert.equal(data.verification_link, 'https://app.example.com/magic?t=cli');
      else if (command === 'messages') assert.equal(data[0].id, 'c1');
      else assert.deepEqual(data, { ok: true });
    } finally {
      await srv.close();
    }
  });
}

for (const command of ['messages', 'simulate', 'clear']) {
  test(`CLI ${command} keeps its default pretty-printed JSON`, async () => {
    const srv = await startCliMockServer();
    try {
      const { stdout, stderr } = await runCli([
        command, 'qa@example.com', '--url', srv.baseUrl, '--admin-token', 'placeholder-admin-token',
      ]);
      assert.equal(stdout, `${JSON.stringify(JSON.parse(stdout), null, 2)}\n`);
      assert.equal(stderr, '');
    } finally {
      await srv.close();
    }
  });
}

for (const [name, args, message] of [
  ['missing URL', ['otp', 'qa@example.com'], /set MAILGATE_URL/],
  ['missing email', ['messages', '--url', 'http://127.0.0.1'], /missing <email>/],
  ['unknown command', ['unknown', 'qa@example.com', '--url', 'http://127.0.0.1'], /Unknown command: unknown/],
  ['missing admin token', ['clear', 'qa@example.com', '--url', 'http://127.0.0.1'], /requires `adminToken`/],
]) {
  test(`CLI --json reports ${name} on stderr with a failing exit code`, async () => {
    await assert.rejects(runCli([...args, '--json']), (error) => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, '');
      const data = parseCompactJson(error.stderr);
      assert.equal(data.ok, false);
      assert.equal(data.error.code, 'CLI_ERROR');
      assert.match(data.error.message, message);
      return true;
    });
  });
}

for (const [name, options, command, code, message, status] of [
  ['API failure', { apiError: true }, 'messages', 'INBOX_LOCKED', /Inbox is locked/, 401],
  ['missing verification link', { missingLink: true }, 'link', 'CLI_ERROR', /no verification link/, undefined],
  ['OTP timeout', { noOtp: true }, 'otp', 'TIMEOUT', /Timed out/, undefined],
]) {
  test(`CLI --json reports ${name} as structured JSON`, async () => {
    const srv = await startCliMockServer(options);
    try {
      await assert.rejects(runCli([
        command, 'qa@example.com', '--url', srv.baseUrl, '--timeout', '0', '--json',
      ]), (error) => {
        assert.equal(error.code, 1);
        assert.equal(error.stdout, '');
        const data = parseCompactJson(error.stderr);
        assert.equal(data.ok, false);
        assert.equal(data.error.code, code);
        assert.equal(data.error.status, status);
        assert.match(data.error.message, message);
        return true;
      });
    } finally {
      await srv.close();
    }
  });
}

test('CLI preserves default validation error text', async () => {
  await assert.rejects(runCli(['otp', 'qa@example.com']), (error) => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, '');
    assert.equal(error.stderr, 'Error: set MAILGATE_URL or pass --url https://mailgate.example.com\n');
    return true;
  });
});

test('CLI doctor passes when server is healthy without admin token', async () => {
  const srv = await startCliMockServer();
  try {
    const { stdout, stderr } = await runCli(['doctor', '--url', srv.baseUrl]);
    assert.equal(stderr, '');
    assert.match(stdout, /Server: PASS/);
    assert.match(stdout, /Auth:\s+SKIPPED/);
  } finally {
    await srv.close();
  }
});

test('CLI doctor verifies valid token and masks secret to last 4 chars', async () => {
  const srv = await startCliMockServer();
  const secret = 'super-secret-admin-token-9876';
  try {
    const { stdout, stderr } = await runCli(['doctor', '--url', srv.baseUrl, '--admin-token', secret]);
    assert.equal(stderr, '');
    assert.match(stdout, /Server: PASS/);
    assert.match(stdout, /Auth:\s+PASS \(token \*\*\*\*9876\)/);
    assert.ok(!stdout.includes(secret));
    assert.ok(!stderr.includes(secret));

    const jsonOut = await runCli(['doctor', '--json'], {
      MAILGATE_URL: srv.baseUrl,
      MAILGATE_API_KEY: secret,
    });
    const report = parseCompactJson(jsonOut.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.health.ok, true);
    assert.equal(typeof report.health.latencyMs, 'number');
    assert.equal(report.auth.status, 'pass');
    assert.equal(report.auth.maskedToken, '****9876');
    assert.ok(!jsonOut.stdout.includes(secret));
  } finally {
    await srv.close();
  }
});

test('CLI doctor exits with code 1 on invalid token or unreachable server without leaking token', async () => {
  const srv = await startCliMockServer();
  const badSecret = 'wrong-secret-token-4321';
  try {
    await assert.rejects(
      runCli(['doctor', '--url', srv.baseUrl, '--api-key', badSecret, '--json']),
      (error) => {
        assert.equal(error.code, 1);
        const report = parseCompactJson(error.stdout);
        assert.equal(report.ok, false);
        assert.equal(report.health.ok, true);
        assert.equal(report.auth.status, 'fail');
        assert.equal(report.auth.maskedToken, '****4321');
        assert.ok(!error.stdout.includes(badSecret));
        assert.ok(!error.stderr.includes(badSecret));
        return true;
      }
    );
  } finally {
    await srv.close();
  }

  await assert.rejects(
    runCli(['doctor', '--url', srv.baseUrl, '--json']),
    (error) => {
      assert.equal(error.code, 1);
      const report = parseCompactJson(error.stdout);
      assert.equal(report.ok, false);
      assert.equal(report.health.ok, false);
      return true;
    }
  );
});
