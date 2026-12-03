import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '../sdk/cli.mjs');

/**
 * Starts an HTTP mock for the MailGate MCP integration test.
 */
function startMockServer({ messages, locked = false, apiError = false } = {}) {
  let lastAdminToken = '';
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    requests.push({ path: url.pathname, query: url.searchParams, token: req.headers['x-inbox-token'] });
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (url.pathname === '/api/health') {
      return send(200, { ok: true, service: 'mailgate', version: '1.1.0', timestamp: new Date().toISOString() });
    }
    if (url.pathname === '/api/inbox/latest-otp') {
      return send(200, {
        ok: true,
        found: true,
        otpCode: '551209',
        verificationLink: 'https://app.example.com/verify?t=mcp123',
        message: {
          id: 'm1',
          recipient_email: url.searchParams.get('email'),
          sender: 'auth@example.com',
          sender_name: 'Auth',
          subject: 'Your code is 551209',
          received_at: new Date().toISOString(),
        },
      });
    }
    if (url.pathname === '/api/inbox/open') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const credentials = JSON.parse(body);
      if (credentials.email !== 'qa@example.com' || credentials.password !== 'placeholder-password') {
        return send(401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'Invalid inbox password.' } });
      }
      return send(200, { ok: true, inboxToken: 'placeholder-inbox-token' });
    }
    if (url.pathname === '/api/inbox/messages') {
      if (apiError || (locked && req.headers['x-inbox-token'] !== 'placeholder-inbox-token')) {
        return send(403, { ok: false, error: { code: 'FORBIDDEN', message: 'Inbox access denied.' } });
      }
      return send(200, {
        ok: true,
        email: url.searchParams.get('email'),
        messages: messages ? messages.slice(0, Number(url.searchParams.get('limit') || 20)) : [
          {
            id: 'm2',
            recipient_email: url.searchParams.get('email'),
            sender: 'auth@example.com',
            sender_name: 'Auth',
            subject: 'Sign in link',
            preview: 'Open link',
            otp_code: null,
            is_read: false,
            received_at: new Date().toISOString(),
          },
        ],
      });
    }
    if (url.pathname === '/api/inbox/messages/m2') {
      return send(200, {
        ok: true,
        message: {
          id: 'm2',
          recipient_email: 'qa@example.com',
          sender: 'auth@example.com',
          sender_name: 'Auth',
          subject: 'Sign in link',
          body_text: 'Open https://app.example.com/magic?tok=abc',
          body_html: '',
          otp_code: null,
          verification_link: 'https://app.example.com/magic?tok=abc',
          attachments: [{ filename: 'invoice.pdf', mimeType: 'application/pdf', size: 1024 }],
          is_read: true,
          received_at: new Date().toISOString(),
        },
      });
    }
    if (url.pathname === '/api/admin/simulate' && req.method === 'POST') {
      lastAdminToken = String(req.headers['x-admin-token'] || '');
      return send(201, {
        ok: true,
        result: { stored: true, id: 'sim-1', recipientEmail: 'qa@example.com', otpCode: '334455' },
      });
    }
    const adminDeleteMatch = url.pathname.match(/^\/api\/admin\/messages\/([a-zA-Z0-9_-]+)$/);
    if (adminDeleteMatch && req.method === 'DELETE') {
      lastAdminToken = String(req.headers['x-admin-token'] || '');
      if (lastAdminToken !== 'adm-secret-token') {
        return send(401, { ok: false, error: { code: 'ADMIN_UNAUTHORIZED', message: 'Invalid admin token.' } });
      }
      return send(200, { ok: true, deletedId: adminDeleteMatch[1] });
    }
    return send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        getLastAdminToken: () => lastAdminToken,
        requests,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

/**
 * Starts an MCP subprocess and exposes JSON-RPC calls for integration tests.
 * @param {string} baseUrl Local mock server URL.
 */
function startMcpClient(baseUrl, adminToken = 'adm-secret-token') {
  const env = {
    ...process.env,
    MAILGATE_URL: baseUrl,
    MAILGATE_ADMIN_TOKEN: adminToken,
  };
  const child = spawn(process.execPath, [CLI_PATH, 'mcp'], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();

  rl.on('line', (line) => {
    const msg = JSON.parse(line);
    const waiter = pending.get(msg.id);
    if (waiter) {
      pending.delete(msg.id);
      waiter(msg);
    }
  });

  const rpc = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`MCP timeout for ${method}`)), 4000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  return {
    child,
    rpc,
    close() {
      child.stdin.end();
      child.kill();
      rl.close();
    },
  };
}

async function testMcpStdioServer() {
  const srv = await startMockServer();
  const client = startMcpClient(srv.baseUrl);
  const { child, rpc } = client;

  try {
    const init = await rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } });
    assert.equal(init.result.serverInfo.name, 'mailgate-mcp');
    assert.ok(init.result.capabilities.tools);

    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    const list = await rpc(2, 'tools/list');
    const names = list.result.tools.map((t) => t.name);
    assert.equal(names.length, 10);
    assert.ok(names.includes('mailgate_wait_for_otp'));
    assert.ok(names.includes('mailgate_wait_for_email'));
    assert.ok(names.includes('mailgate_delete_message'));
    const deleteTool = list.result.tools.find((t) => t.name === 'mailgate_delete_message');
    assert.deepEqual(deleteTool.inputSchema.required, ['messageId']);
    assert.equal(deleteTool.inputSchema.additionalProperties, false);
    const getMessageTool = list.result.tools.find((t) => t.name === 'mailgate_get_message');
    assert.deepEqual(getMessageTool.inputSchema.required, ['email', 'messageId']);
    const searchTool = list.result.tools.find((t) => t.name === 'mailgate_search_messages');
    assert.deepEqual(searchTool.inputSchema.required, ['email']);
    assert.equal(searchTool.inputSchema.additionalProperties, false);
    assert.equal(searchTool.inputSchema.properties.hasOtp.type, 'boolean');
    assert.equal(searchTool.inputSchema.properties.limit.type, 'integer');
    assert.equal(searchTool.inputSchema.properties.limit.minimum, 1);
    assert.equal(searchTool.inputSchema.properties.limit.maximum, 100);

    const otpCall = await rpc(3, 'tools/call', {
      name: 'mailgate_wait_for_otp',
      arguments: { email: 'qa@example.com', timeoutMs: 2000, pollIntervalMs: 20 },
    });
    assert.equal(otpCall.result.isError, undefined);
    const otpData = JSON.parse(otpCall.result.content[0].text);
    assert.equal(otpData.otpCode, '551209');
    assert.equal(otpData.verificationLink, 'https://app.example.com/verify?t=mcp123');

    const emailCall = await rpc(4, 'tools/call', {
      name: 'mailgate_wait_for_email',
      arguments: { email: 'qa@example.com', subjectIncludes: 'sign in', timeoutMs: 2000, pollIntervalMs: 20 },
    });
    const emailData = JSON.parse(emailCall.result.content[0].text);
    assert.equal(emailData.verification_link, 'https://app.example.com/magic?tok=abc');

    const messageCall = await rpc(5, 'tools/call', {
      name: 'mailgate_get_message',
      arguments: { email: 'qa@example.com', messageId: 'm2' },
    });
    assert.equal(messageCall.result.isError, undefined);
    const messageData = JSON.parse(messageCall.result.content[0].text);
    assert.equal(messageData.subject, 'Sign in link');
    assert.equal(messageData.sender, 'auth@example.com');
    assert.equal(messageData.otp_code, null);
    assert.equal(messageData.body_text, 'Open https://app.example.com/magic?tok=abc');
    assert.equal(messageData.verification_link, 'https://app.example.com/magic?tok=abc');
    assert.equal(typeof messageData.received_at, 'string');
    assert.deepEqual(messageData.attachments, [
      { filename: 'invoice.pdf', mimeType: 'application/pdf', size: 1024 },
    ]);

    const simCall = await rpc(6, 'tools/call', {
      name: 'mailgate_simulate_email',
      arguments: { to: 'qa@example.com' },
    });
    assert.equal(srv.getLastAdminToken(), 'adm-secret-token');
    assert.equal(JSON.parse(simCall.result.content[0].text).result.otpCode, '334455');

    const badCall = await rpc(7, 'tools/call', {
      name: 'mailgate_wait_for_otp',
      arguments: {},
    });
    assert.equal(badCall.result.isError, true);

    const missingMessageIdCall = await rpc(8, 'tools/call', {
      name: 'mailgate_get_message',
      arguments: { email: 'qa@example.com' },
    });
    assert.equal(missingMessageIdCall.result.isError, true);
  } finally {
    client.close();
    await srv.close();
  }
}

test('MailGate MCP stdio server handles initialize, tools/list, and tools/call end-to-end', testMcpStdioServer);

const SEARCH_MESSAGES = [
  { id: 's1', sender: 'news@example.com', subject: 'Weekly updates', otp_code: null },
  { id: 's2', sender: 'auth@example.com', subject: 'Sign in link', otp_code: null },
  { id: 's3', sender: 'AUTH@example.com', subject: 'Verify account', otp_code: '551209' },
  { id: 's4', sender: 'billing@example.com', subject: 'Invoice: verify payment', otp_code: '112233' },
  { id: 's5', sender: 'auth@example.com', subject: 'VERIFY backup account', otp_code: '778899' },
  { id: 's6', sender: 'auth@example.com', subject: 'Verify email link', otp_code: '' },
];

for (const [name, filters, ids] of [
  ['no filters', {}, ['s1', 's2', 's3', 's4', 's5', 's6']],
  ['sender substring', { from: 'AUTH@' }, ['s2', 's3', 's5', 's6']],
  ['subject substring', { subject: 'VERIFY' }, ['s3', 's4', 's5', 's6']],
  ['OTP present', { hasOtp: true }, ['s3', 's4', 's5']],
  ['OTP absent', { hasOtp: false }, ['s1', 's2', 's6']],
  ['combined filters before limit', { from: 'auth', subject: 'verify', hasOtp: true, limit: 1 }, ['s3']],
  ['result limit', { limit: 2 }, ['s1', 's2']],
  ['no matches', { subject: 'unmatched' }, []],
]) {
  test(`MCP search supports ${name} and keeps newest-first order`, async () => {
    const srv = await startMockServer({ messages: SEARCH_MESSAGES });
    const client = startMcpClient(srv.baseUrl);
    try {
      const response = await client.rpc(1, 'tools/call', {
        name: 'mailgate_search_messages',
        arguments: { email: 'qa@example.com', ...filters },
      });
      assert.equal(response.result.isError, undefined);
      const data = JSON.parse(response.result.content[0].text);
      assert.equal(data.count, ids.length);
      assert.deepEqual(data.messages.map((message) => message.id), ids);
      assert.equal(srv.requests.length, 1);
      assert.equal(srv.requests[0].path, '/api/inbox/messages');
      assert.equal(srv.requests[0].query.get('limit'), '100');
      assert.equal(srv.requests[0].query.get('email'), 'qa@example.com');
    } finally {
      client.close();
      await srv.close();
    }
  });
}

test('MCP search defaults to 20 matches and accepts the maximum limit', async () => {
  const messages = Array.from({ length: 100 }, (_, i) => ({ ...SEARCH_MESSAGES[0], id: `message-${i}` }));
  const srv = await startMockServer({ messages });
  const client = startMcpClient(srv.baseUrl);
  try {
    const defaults = await client.rpc(1, 'tools/call', {
      name: 'mailgate_search_messages', arguments: { email: 'qa@example.com' },
    });
    const defaultData = JSON.parse(defaults.result.content[0].text);
    assert.equal(defaultData.count, 20);
    assert.equal(defaultData.messages[19].id, 'message-19');
    const maximum = await client.rpc(2, 'tools/call', {
      name: 'mailgate_search_messages', arguments: { email: 'qa@example.com', limit: 100 },
    });
    assert.equal(JSON.parse(maximum.result.content[0].text).count, 100);
  } finally {
    client.close();
    await srv.close();
  }
});

test('MCP search unlocks password-protected inboxes through the SDK', async () => {
  const srv = await startMockServer({ messages: SEARCH_MESSAGES, locked: true });
  const client = startMcpClient(srv.baseUrl);
  try {
    const response = await client.rpc(1, 'tools/call', {
      name: 'mailgate_search_messages',
      arguments: { email: ' qa@example.com ', password: 'placeholder-password', hasOtp: true },
    });
    assert.equal(response.result.isError, undefined);
    assert.equal(JSON.parse(response.result.content[0].text).count, 3);
    assert.deepEqual(srv.requests.map((request) => request.path), ['/api/inbox/open', '/api/inbox/messages']);
    assert.equal(srv.requests[1].token, 'placeholder-inbox-token');
  } finally {
    client.close();
    await srv.close();
  }
});

test('MCP search surfaces API errors as tool errors', async () => {
  const srv = await startMockServer({ apiError: true });
  const client = startMcpClient(srv.baseUrl);
  try {
    const response = await client.rpc(1, 'tools/call', {
      name: 'mailgate_search_messages', arguments: { email: 'qa@example.com' },
    });
    assert.equal(response.result.isError, true);
    assert.match(response.result.content[0].text, /Inbox access denied/);
  } finally {
    client.close();
    await srv.close();
  }
});

test('MCP search rejects invalid filters before making HTTP requests', async (t) => {
  const srv = await startMockServer();
  const client = startMcpClient(srv.baseUrl);
  let id = 0;
  try {
    for (const [name, args] of [
      ['missing email', {}],
      ['blank email', { email: ' ' }],
      ['non-string email', { email: 42 }],
      ['non-string sender', { email: 'qa@example.com', from: 42 }],
      ['non-string subject', { email: 'qa@example.com', subject: [] }],
      ['non-string password', { email: 'qa@example.com', password: false }],
      ['non-boolean OTP filter', { email: 'qa@example.com', hasOtp: 'false' }],
      ...[0, -1, 1.5, 101, '2', null].map((limit) => [`invalid limit ${JSON.stringify(limit)}`, { email: 'qa@example.com', limit }]),
    ]) {
      await t.test(name, async () => {
        const response = await client.rpc(++id, 'tools/call', { name: 'mailgate_search_messages', arguments: args });
        assert.equal(response.result.isError, true);
      });
    }
    assert.equal(srv.requests.length, 0);
  } finally {
    client.close();
    await srv.close();
  }
});

test('MCP mailgate_delete_message deletes a message by ID and validates inputs', async (t) => {
  const srv = await startMockServer();
  const client = startMcpClient(srv.baseUrl);
  let id = 0;
  try {
    const okCall = await client.rpc(++id, 'tools/call', {
      name: 'mailgate_delete_message',
      arguments: { email: 'qa@example.com', messageId: 'm2' },
    });
    assert.equal(okCall.result.isError, undefined);
    assert.deepEqual(JSON.parse(okCall.result.content[0].text), { ok: true, deletedId: 'm2' });
    assert.equal(srv.getLastAdminToken(), 'adm-secret-token');

    for (const [label, args] of [
      ['missing messageId', {}],
      ['blank messageId', { messageId: '   ' }],
      ['non-string messageId', { messageId: 123 }],
      ['path traversal messageId', { messageId: '../other' }],
      ['blank email', { messageId: 'm2', email: ' ' }],
    ]) {
      await t.test(label, async () => {
        const res = await client.rpc(++id, 'tools/call', {
          name: 'mailgate_delete_message',
          arguments: args,
        });
        assert.equal(res.result.isError, true);
      });
    }
    assert.equal(srv.requests.length, 1);
  } finally {
    client.close();
    await srv.close();
  }
});

test('MCP mailgate_delete_message surfaces missing admin token as a tool error', async () => {
  const srv = await startMockServer();
  const client = startMcpClient(srv.baseUrl, '');
  try {
    const res = await client.rpc(1, 'tools/call', {
      name: 'mailgate_delete_message',
      arguments: { messageId: 'm2' },
    });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /adminToken/);
    assert.equal(srv.requests.length, 0);
  } finally {
    client.close();
    await srv.close();
  }
});
