import assert from 'node:assert/strict';
import test from 'node:test';
import { handleAdminApi } from '../src/routes/admin.ts';
import type { Env, MessageRow } from '../src/types.ts';

/**
 * Edge cases for GET /api/admin/messages ?limit= query parameter (issue #39).
 *
 * The mock D1 mirrors SQLite's LIMIT semantics: a non-integer or non-finite LIMIT raises
 * "datatype mismatch", and a negative LIMIT acts as "no limit".
 */
const INBOX = 'qa@example.com';
const ADMIN_TOKEN = 'test-admin-token';

function createEnv(messageCount: number): Env {
  const base = Date.parse('2026-11-01T00:00:00.000Z');
  const messages: MessageRow[] = Array.from({ length: messageCount }, (_, i) => ({
    id: `msg-${i}`,
    recipient_email: i % 2 === 0 ? INBOX : 'other@example.com',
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
          return null as T;
        },
        async all<T>() {
          if (!normSql.includes('FROM messages')) {
            return { results: [] as T[] };
          }
          const hasEmailFilter = normSql.includes('WHERE recipient_email = ?1');
          let rows = hasEmailFilter
            ? messages.filter((m) => m.recipient_email === String(bindings[0]))
            : [...messages];
          rows.sort((a, b) => b.received_at.localeCompare(a.received_at));
          const limit = hasEmailFilter ? bindings[1] : bindings[0];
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
    ADMIN_TOKEN,
    SESSION_SECRET: 'test-session-secret',
  };
}

async function listAdmin(env: Env, query: string): Promise<{ status: number; ids: string[] }> {
  const url = `https://mail.example.com/api/admin/messages${query}`;
  const response = await handleAdminApi(
    new Request(url, { headers: { 'X-Admin-Token': ADMIN_TOKEN } }),
    env,
    '/api/admin/messages'
  );
  assert.ok(response, 'the admin route should handle the request');
  const body = (await response.json()) as { messages?: { id: string }[] };
  return { status: response.status, ids: (body.messages ?? []).map((m) => m.id) };
}

test('limit=0 and negative limits clamp to 1', async () => {
  const env = createEnv(5);
  for (const limit of ['0', '-5']) {
    const { status, ids } = await listAdmin(env, `?limit=${limit}`);
    assert.equal(status, 200, `limit=${limit}`);
    assert.deepEqual(ids, ['msg-4'], `limit=${limit}`);
  }
});

test('non-numeric, whitespace, or missing limit falls back to 50', async () => {
  const env = createEnv(60);
  for (const query of ['?limit=abc', '?limit=%20', '?limit=', '?limit=NaN', '?limit=Infinity', '']) {
    const { status, ids } = await listAdmin(env, query);
    assert.equal(status, 200, query);
    assert.equal(ids.length, 50, query);
    assert.equal(ids[0], 'msg-59', query);
  }
});

test('fractional limit is truncated instead of reaching SQLite as a REAL', async () => {
  const env = createEnv(5);
  const { status, ids } = await listAdmin(env, '?limit=2.5');
  assert.equal(status, 200);
  assert.deepEqual(ids, ['msg-4', 'msg-3']);
});

test('oversized limit is capped at 100 and works with email filter', async () => {
  const env = createEnv(120);
  const { status, ids } = await listAdmin(env, '?limit=150');
  assert.equal(status, 200);
  assert.equal(ids.length, 100);

  const filtered = await listAdmin(env, `?email=${encodeURIComponent(INBOX)}&limit=2.5`);
  assert.equal(filtered.status, 200);
  assert.deepEqual(filtered.ids, ['msg-118', 'msg-116']);
});
