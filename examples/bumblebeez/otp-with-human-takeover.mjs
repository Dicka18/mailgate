#!/usr/bin/env node
/**
 * MailGate + Bumblebeez MCP example:
 * Automated email OTP via MailGate paired with same-session human takeover
 * in a hosted Bumblebeez browser when a live site hits a CAPTCHA, passkey, or hardware 2FA gate.
 *
 * Run the built-in self-test (no credentials or network required):
 *   node examples/bumblebeez/otp-with-human-takeover.mjs --self-test
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { MailGateClient } from '../../sdk/index.mjs';

const DEFAULT_MCP_URL = 'https://agents.browserbox.io/oauth/mcp';
const HUMAN_CHECKPOINT_RE =
  /\b(captcha|turnstile|passkey|security key|webauthn|hardware 2fa|verify you are human)\b/i;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseToolPayload(rpcJson) {
  const result = rpcJson?.result;
  if (!result) return {};
  if (result.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent;
  }
  const textBlock = Array.isArray(result.content)
    ? result.content.find((item) => item?.type === 'text' && typeof item.text === 'string')
    : null;
  if (!textBlock) return { text: '' };
  try {
    return { ...JSON.parse(textBlock.text), text: textBlock.text };
  } catch {
    return { text: textBlock.text };
  }
}

export class BumblebeezMcpClient {
  /**
   * @param {{ accessToken: string; mcpUrl?: string; fetch?: typeof globalThis.fetch }} options
   */
  constructor(options) {
    if (!options?.accessToken) {
      throw new Error('BumblebeezMcpClient requires a non-empty `accessToken`.');
    }
    this.accessToken = options.accessToken;
    this.mcpUrl = options.mcpUrl || DEFAULT_MCP_URL;
    this._fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this._nextId = 1;
  }

  /**
   * @param {string} name
   * @param {Record<string, unknown>} args
   */
  async callTool(name, args = {}) {
    const id = this._nextId++;
    const res = await this._fetch(this.mcpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    });

    const rawText = await res.text();
    let rpcJson = null;
    try {
      rpcJson = JSON.parse(rawText);
    } catch {
      const dataLine = rawText.split('\n').find((line) => line.startsWith('data:'));
      if (dataLine) rpcJson = JSON.parse(dataLine.slice(5).trim());
    }

    if (!res.ok || rpcJson?.error || rpcJson?.result?.isError) {
      const detail =
        rpcJson?.error?.message ||
        parseToolPayload(rpcJson).text ||
        `HTTP ${res.status}`;
      throw new Error(`Bumblebeez MCP tool ${name} failed: ${detail}`);
    }

    return parseToolPayload(rpcJson);
  }

  /**
   * Creates a hosted browser session (`tier: "live"` returns a viewer_url for human takeover).
   * @param {{ requestId?: string; tier?: 'live' | 'instant' | 'anywhere-fargate' | 'anywhere-cloudrun' | 'batch'; ttlMinutes?: number; pollIntervalMs?: number }} [options]
   */
  async createBrowser(options = {}) {
    const requestId = options.requestId || `mailgate-${Date.now()}`;
    const tier = options.tier || 'live';
    const ttlMinutes = options.ttlMinutes ?? 10;
    const pollIntervalMs = options.pollIntervalMs ?? 2_000;

    for (let attempt = 1; attempt <= 30; attempt++) {
      const payload = await this.callTool('browser_create', {
        request_id: requestId,
        tier,
        ttl_minutes: ttlMinutes,
      });

      const status = String(payload.status || '').toUpperCase();
      if (status === 'STARTING' || /still starting/i.test(payload.text || '')) {
        await sleep(pollIntervalMs);
        continue;
      }

      const sessionId = payload.session_id;
      if (!sessionId) {
        throw new Error('Bumblebeez browser_create returned no session_id.');
      }

      let viewerUrl = payload.viewer_url || payload.login_url || null;
      if (!viewerUrl && tier !== 'batch') {
        const access = await this.callTool('browser_access', { session_id: sessionId });
        viewerUrl = access.viewer_url || access.login_url || null;
      }

      return { sessionId, viewerUrl, tier };
    }

    throw new Error('Timed out waiting for Bumblebeez browser_create to reach RUNNING.');
  }

  async go(sessionId, url) {
    return this.callTool('bee_go', { session_id: sessionId, arg_target: url });
  }

  async type(sessionId, query, text) {
    return this.callTool('bee_type', {
      session_id: sessionId,
      arg_query: query,
      arg_text: text,
    });
  }

  async click(sessionId, query) {
    return this.callTool('bee_click', { session_id: sessionId, arg_query: query });
  }

  async read(sessionId) {
    const payload = await this.callTool('bee_read', { session_id: sessionId });
    return String(payload.text || JSON.stringify(payload));
  }

  async endBrowser(sessionId) {
    return this.callTool('browser_end', { session_id: sessionId });
  }
}

/**
 * Runs an end-to-end sign-in where MailGate handles the email OTP automatically
 * and Bumblebeez provides a live viewer link if the site presents a human checkpoint.
 *
 * @param {{
 *   mailgate: MailGateClient;
 *   bumblebeez: BumblebeezMcpClient;
 *   email: string;
 *   inboxPassword?: string;
 *   loginUrl: string;
 *   sender?: string;
 *   otpTimeoutMs?: number;
 *   takeoverPollMs?: number;
 *   maxTakeoverPolls?: number;
 *   onHumanTakeover?: (info: { sessionId: string; viewerUrl: string | null; pageText: string }) => Promise<void> | void;
 * }} options
 */
export async function runBumblebeezMailGateSignIn(options) {
  const {
    mailgate,
    bumblebeez,
    email,
    inboxPassword,
    loginUrl,
    sender,
    otpTimeoutMs = 30_000,
    takeoverPollMs = 2_000,
    maxTakeoverPolls = 30,
    onHumanTakeover,
  } = options;

  const since = new Date();
  const { sessionId, viewerUrl } = await bumblebeez.createBrowser({
    tier: 'live',
    ttlMinutes: 10,
  });

  try {
    // 1. Open the login page and request the email verification code.
    await bumblebeez.go(sessionId, loginUrl);
    await bumblebeez.type(sessionId, 'Email', email);
    await bumblebeez.click(sessionId, 'Send verification code');

    // 2. Poll MailGate for the fresh one-time code and submit it in the hosted browser.
    const { otpCode } = await mailgate.waitForOtp({
      email,
      password: inboxPassword,
      since,
      sender,
      timeoutMs: otpTimeoutMs,
    });

    await bumblebeez.type(sessionId, 'Verification code', otpCode);
    await bumblebeez.click(sessionId, 'Verify');

    // 3. Check whether the site completed sign-in or paused at an interactive human gate
    //    (CAPTCHA, passkey, or hardware 2FA). If paused, hand the operator the live viewer URL
    //    for the same hosted browser tab—no storageState export or IP/device re-binding.
    let pageText = await bumblebeez.read(sessionId);
    let humanTakeoverUsed = false;

    if (HUMAN_CHECKPOINT_RE.test(pageText)) {
      humanTakeoverUsed = true;
      if (onHumanTakeover) {
        await onHumanTakeover({ sessionId, viewerUrl, pageText });
      } else {
        console.log(
          `[Human checkpoint] Open the live browser tab to complete verification: ${viewerUrl}`
        );
      }

      for (let poll = 0; poll < maxTakeoverPolls; poll++) {
        await sleep(takeoverPollMs);
        pageText = await bumblebeez.read(sessionId);
        if (!HUMAN_CHECKPOINT_RE.test(pageText)) break;
      }

      if (HUMAN_CHECKPOINT_RE.test(pageText)) {
        throw new Error('Timed out waiting for human checkpoint completion in live browser tab.');
      }
    }

    return {
      sessionId,
      viewerUrl,
      otpCode,
      humanTakeoverUsed,
      finalPageText: pageText,
    };
  } finally {
    await bumblebeez.endBrowser(sessionId);
  }
}

async function runSelfTest() {
  const calls = [];
  let checkpointCleared = false;

  const mockFetch = async (url, init = {}) => {
    const urlStr = String(url);

    // Mock MailGate `/api/inbox/latest-otp`
    if (urlStr.startsWith('https://mailgate.example.com/api/inbox/latest-otp')) {
      calls.push('mailgate:latest-otp');
      return new Response(
        JSON.stringify({
          ok: true,
          found: true,
          otpCode: '482910',
          verificationLink: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Mock Bumblebeez MCP endpoint
    const body = JSON.parse(String(init.body || '{}'));
    const toolName = body?.params?.name;
    const toolArgs = body?.params?.arguments || {};
    calls.push(`mcp:${toolName}`);

    let resultPayload = { ok: true };
    if (toolName === 'browser_create') {
      resultPayload = {
        session_id: 'bbz_live_session_01',
        status: 'RUNNING',
        viewer_url: 'https://live.example.com/login?token=demo-session-token',
      };
    } else if (toolName === 'bee_read') {
      resultPayload = {
        text: checkpointCleared
          ? 'Dashboard — Signed in as agent-auth@example.com'
          : 'Security checkpoint: complete passkey or Turnstile challenge to continue',
      };
    } else if (toolName === 'bee_type' && toolArgs.arg_query === 'Verification code') {
      assert.equal(toolArgs.arg_text, '482910');
    }

    return new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        id: body.id ?? 1,
        result: {
          content: [{ type: 'text', text: JSON.stringify(resultPayload) }],
          structuredContent: resultPayload,
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const mailgate = new MailGateClient({
    baseUrl: 'https://mailgate.example.com',
    fetch: mockFetch,
  });
  const bumblebeez = new BumblebeezMcpClient({
    accessToken: 'bbz-test-token',
    fetch: mockFetch,
  });

  const outcome = await runBumblebeezMailGateSignIn({
    mailgate,
    bumblebeez,
    email: 'agent-auth@example.com',
    loginUrl: 'https://app.example.com/login',
    sender: 'no-reply@example.com',
    takeoverPollMs: 5,
    onHumanTakeover: ({ viewerUrl }) => {
      assert.equal(viewerUrl, 'https://live.example.com/login?token=demo-session-token');
      checkpointCleared = true;
    },
  });

  assert.equal(outcome.otpCode, '482910');
  assert.equal(outcome.humanTakeoverUsed, true);
  assert.match(outcome.finalPageText, /Dashboard — Signed in/);
  assert.deepEqual(calls, [
    'mcp:browser_create',
    'mcp:bee_go',
    'mcp:bee_type',
    'mcp:bee_click',
    'mailgate:latest-otp',
    'mcp:bee_type',
    'mcp:bee_click',
    'mcp:bee_read',
    'mcp:bee_read',
    'mcp:browser_end',
  ]);
  console.log('Self-test passed: MailGate OTP + Bumblebeez same-session takeover verified.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--self-test')) {
    await runSelfTest();
  } else {
    const mailgate = new MailGateClient({
      baseUrl: process.env.MAILGATE_URL || '',
    });
    const bumblebeez = new BumblebeezMcpClient({
      accessToken: process.env.BUMBLEBEEZ_ACCESS_TOKEN || '',
      mcpUrl: process.env.BUMBLEBEEZ_MCP_URL || DEFAULT_MCP_URL,
    });

    const result = await runBumblebeezMailGateSignIn({
      mailgate,
      bumblebeez,
      email: process.env.MAILGATE_EMAIL || 'e2e-auth@example.com',
      inboxPassword: process.env.MAILGATE_INBOX_PASSWORD,
      loginUrl: process.env.LOGIN_URL || 'https://example.com/login',
      sender: process.env.OTP_SENDER,
    });
    console.log(JSON.stringify(result, null, 2));
  }
}
