import assert from 'node:assert/strict';
import test from 'node:test';
import { handlePublicApi } from '../src/routes/public.ts';
import type { Env, MessageRow } from '../src/types.ts';

/**
 * Edge cases for GET /api/inbox/messages query parameters (issue #37).
 *
 * The mock D1 follows SQLite where the route depends on it: `received_at >= ?` filters by `since`, and LIMIT takes
 * an integer, where a negative value means "no limit" and a fractional one fails with "datatype mismatch", as D1 does.
 */
const INBOX = 'qa@example.com';

function createEnv(messageCount: number): Env {
  const base = Date.parse('2026-11-01T00:00:00.000Z');
  const messages: MessageRow[] = Array.from({ length: messageCount }, (_, i) => ({
    id: `msg-${i}`,
    recipient_email: INBOX,
    sender: 'no-reply@example.com',
    sender_name: 'Example',
    subject: `Message ${i}`,
    body_text: `Body ${i}`,
    body_html: '',
    otp_code: null,
    is_read: 0,
    received_at: new Date(base + i * 60_000).toISOString(),
    attachments_json: null,
  }));

  const db = {
    prepare(sql: string) {
      const normSql = sql.replace(/\s+/g, ' ').trim();
      let bindings: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          bindings = args;
          return stmt;
        },
        async first<T>() {
          if (normSql.includes('FROM allowed_inboxes WHERE email_address = ?1')) {
            if (String(bindings[0]).toLowerCase() !== INBOX) return null;
            return {
              id: 1,
              email_address: INBOX,
              label: '',
              password_hash: null,
              is_active: 1,
              created_at: '2026-11-01T00:00:00.000Z',
              updated_at: '2026-11-01T00:00:00.000Z',
            } as T;
          }
          return null;
        },
        async all<T>() {
          if (!normSql.includes('FROM messages') || !normSql.includes('recipient_email = ?1')) {
            return { results: [] as T[] };
          }
          let idx = 1;
          let rows = messages.filter((m) => m.recipient_email === String(bindings[0]));
          if (normSql.includes('received_at >=')) {
            const since = String(bindings[idx++]);
            rows = rows.filter((m) => m.received_at >= since);
          }
          if (normSql.includes('LOWER(sender) LIKE')) idx++;
          rows.sort((a, b) => b.received_at.localeCompare(a.received_at));
          const limit = bindings[idx];
          if (typeof limit !== 'number' || !Number.isInteger(limit)) {
            throw new Error('D1_ERROR: datatype mismatch: SQLITE_MISMATCH');
          }
          return { results: (limit < 0 ? rows : rows.slice(0, limit)) as unknown as T[] };
        },
      };
      return stmt;
    },
  };

  return {
    DB: db as unknown as D1Database,
    ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
    MAIL_DOMAIN: 'example.com',
    STRICT_ALLOWLIST: 'true',
    RETENTION_DAYS: '14',
    ALLOW_SIMULATE: 'true',
    ADMIN_TOKEN: 'test-admin-token',
    SESSION_SECRET: 'test-session-secret',
  };
}

async function list(env: Env, query: string): Promise<{ status: number; ids: string[] }> {
  const url = `https://mail.example.com/api/inbox/messages?email=${encodeURIComponent(INBOX)}${query}`;
  const response = await handlePublicApi(new Request(url), env, '/api/inbox/messages');
  assert.ok(response, 'the route should handle the request');
  const body = (await response.json()) as { messages?: { id: string }[] };
  return { status: response.status, ids: (body.messages ?? []).map((m) => m.id) };
}

test('limit=0 and negative limits return one message, not every message', async () => {
  const env = createEnv(5);
  for (const limit of ['0', '-1', '-50']) {
    const { status, ids } = await list(env, `&limit=${limit}`);
    assert.equal(status, 200, `limit=${limit}`);
    assert.deepEqual(ids, ['msg-4'], `limit=${limit}`);
  }
});

test('a non-numeric or empty limit falls back to the default of 50', async () => {
  const env = createEnv(60);
  for (const query of ['&limit=abc', '&limit=', '&limit=%20', '&limit=NaN', '&limit=Infinity', '']) {
    const { status, ids } = await list(env, query);
    assert.equal(status, 200, query);
    assert.equal(ids.length, 50, query);
    assert.equal(ids[0], 'msg-59', query);
  }
});

test('an oversized limit is capped at 100', async () => {
  const env = createEnv(120);
  for (const limit of ['101', '9999', '1e9']) {
    const { status, ids } = await list(env, `&limit=${limit}`);
    assert.equal(status, 200, `limit=${limit}`);
    assert.equal(ids.length, 100, `limit=${limit}`);
  }
});

test('a fractional limit is truncated instead of reaching SQLite as a REAL (500)', async () => {
  const env = createEnv(5);
  assert.deepEqual((await list(env, '&limit=2.5')).ids, ['msg-4', 'msg-3']);
  assert.deepEqual((await list(env, '&limit=0.9')).ids, ['msg-4']);
  assert.equal((await list(env, '&limit=150.7')).ids.length, 5);
});

test('offset is not a supported parameter, so even one past the end is ignored', async () => {
  const env = createEnv(3);
  const { status, ids } = await list(env, '&offset=1000&limit=2');
  assert.equal(status, 200);
  assert.deepEqual(ids, ['msg-2', 'msg-1']);
});

test('an unparseable since is ignored and a future since returns no messages', async () => {
  const env = createEnv(3);
  for (const since of ['not-a-date', '2026-13-45', '12345', '%20']) {
    const { status, ids } = await list(env, `&since=${since}`);
    assert.equal(status, 200, `since=${since}`);
    assert.equal(ids.length, 3, `since=${since}`);
  }
  const future = await list(env, '&since=2999-01-01T00:00:00Z');
  assert.equal(future.status, 200);
  assert.deepEqual(future.ids, []);
});

test('since accepts ISO dates and Unix seconds or milliseconds', async () => {
  const env = createEnv(3);
  const second = Date.parse('2026-11-01T00:01:00.000Z');
  assert.deepEqual((await list(env, '&since=2026-11-01T00:01:00Z')).ids, ['msg-2', 'msg-1']);
  assert.deepEqual((await list(env, `&since=${second / 1000}`)).ids, ['msg-2', 'msg-1']);
  assert.deepEqual((await list(env, `&since=${second}`)).ids, ['msg-2', 'msg-1']);
});
