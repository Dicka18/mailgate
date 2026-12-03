#!/usr/bin/env node
/**
 * MailGate CLI (`npx mailgate-sdk <command>`).
 *
 * Commands:
 *   mcp                                Start the stdio MCP server (for Claude Code / Cursor)
 *   otp <email>                        Wait for the newest OTP code and print it to stdout
 *   link <email>                       Wait for a matching email and print its verification link
 *   messages <email>                   Print recent messages as JSON
 *   watch <email>                      Stream incoming OTPs and verification links in terminal
 *   simulate <email>                   Inject a simulated OTP email (requires MAILGATE_ADMIN_TOKEN)
 *   clear <email>                      Delete all messages for an inbox (requires MAILGATE_ADMIN_TOKEN)
 */

import { MailGateClient, MailGateError, MailGateTimeoutError } from './index.mjs';
import { startMcpServer } from './mcp.mjs';

function printHelp() {
  process.stdout.write(`mailgate-sdk CLI (v1.1.0)

Usage:
  mailgate mcp [--url <url>] [--admin-token <token>]
  mailgate otp <email> [--since <iso>] [--sender <str>] [--password <pw>] [--timeout <ms>] [--json]
  mailgate link <email> [--since <iso>] [--sender <str>] [--subject <str>] [--password <pw>] [--timeout <ms>] [--json]
  mailgate messages <email> [--limit <n>] [--password <pw>] [--json]
  mailgate watch <email> [--interval <ms>] [--sender <str>] [--password <pw>] [--since <iso>] [--json]
  mailgate simulate <email> [--from <addr>] [--subject <str>] [--body <str>] [--json]
  mailgate clear <email> [--json]

With --json, data commands write compact JSON to stdout and JSON errors to stderr.

Environment variables:
  MAILGATE_URL           Base URL of your MailGate Worker (or pass --url)
  MAILGATE_ADMIN_TOKEN   Admin token for simulate/clear (or pass --admin-token)
`);
}

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (key === 'json' || key === 'help' || !next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else if (arg === '-h') {
      flags.help = true;
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

const rawArgs = process.argv.slice(2);
const { positionals, flags } = parseArgs(rawArgs.slice(1));

function writeResult(value, plainText) {
  const output = flags.json
    ? JSON.stringify(value)
    : plainText ?? JSON.stringify(value, null, 2);
  process.stdout.write(`${output}\n`);
}

function writeError(error, prefix = '') {
  const message = error instanceof Error ? error.message : String(error);
  if (flags.json) {
    const code = error instanceof MailGateError
      ? error.code
      : error instanceof MailGateTimeoutError ? 'TIMEOUT' : 'CLI_ERROR';
    const details = { code, message };
    if (error instanceof MailGateError) details.status = error.status;
    process.stderr.write(`${JSON.stringify({ ok: false, error: details })}\n`);
  } else {
    process.stderr.write(`${prefix}${message}\n`);
  }
  process.exitCode = 1;
}

function sleepWithSignal(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function runWatch(client, email) {
  const intervalMs = flags.interval !== undefined ? Number(flags.interval) : 3_000;
  if (!Number.isFinite(intervalMs) || intervalMs < 1) {
    writeError('invalid --interval value; expected a positive number of milliseconds.', 'Error: ');
    return;
  }

  const password = typeof flags.password === 'string' ? flags.password : undefined;
  const sender = typeof flags.sender === 'string' ? flags.sender : undefined;
  const since = typeof flags.since === 'string' ? flags.since : undefined;

  const seenIds = new Set();
  const abortController = new AbortController();
  const stop = () => abortController.abort();

  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  if (!flags.json) {
    process.stdout.write(`Watching ${email} every ${intervalMs}ms (Ctrl+C to stop)...\n`);
  }

  try {
    while (!abortController.signal.aborted) {
      const summaries = await client.listMessages({
        email,
        password,
        since,
        sender,
        limit: 20,
        signal: abortController.signal,
      });

      const unseen = summaries.filter((msg) => msg?.id && !seenIds.has(msg.id)).reverse();
      for (const summary of unseen) {
        if (abortController.signal.aborted) break;
        seenIds.add(summary.id);
        const full = await client.getMessage(summary.id, { email, password });
        if (flags.json) {
          process.stdout.write(
            `${JSON.stringify({
              id: full.id,
              sender: full.sender,
              subject: full.subject,
              otp_code: full.otp_code ?? null,
              verification_link: full.verification_link ?? null,
              received_at: full.received_at,
            })}\n`
          );
        } else {
          const lines = [`[${full.received_at}] ${full.sender} — ${full.subject}`];
          if (full.otp_code) lines.push(`  OTP:  ${full.otp_code}`);
          if (full.verification_link) lines.push(`  Link: ${full.verification_link}`);
          process.stdout.write(`${lines.join('\n')}\n`);
        }
      }

      if (abortController.signal.aborted) break;
      await sleepWithSignal(intervalMs, abortController.signal);
    }
  } catch (err) {
    if (!(abortController.signal.aborted && err?.name === 'AbortError')) {
      throw err;
    }
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

async function main() {
  const cmd = rawArgs[0];

  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    printHelp();
    return;
  }

  if (cmd === 'mcp') {
    startMcpServer(rawArgs.slice(1));
    return;
  }

  if (flags.help) {
    printHelp();
    return;
  }

  const baseUrl = String(flags.url || process.env.MAILGATE_URL || '').trim();
  const adminToken = String(flags['admin-token'] || process.env.MAILGATE_ADMIN_TOKEN || '').trim() || undefined;
  if (!baseUrl) {
    writeError('set MAILGATE_URL or pass --url https://mailgate.example.com', 'Error: ');
    return;
  }

  const client = new MailGateClient({ baseUrl, adminToken });
  const email = positionals[0];
  if (!email) {
    writeError(`missing <email> argument for "${cmd}".`, 'Error: ');
    return;
  }

  const timeoutMs = flags.timeout ? Number(flags.timeout) : 30_000;
  const pollIntervalMs = flags.poll ? Number(flags.poll) : 1_000;

  if (cmd === 'otp') {
    const res = await client.waitForOtp({
      email,
      password: flags.password ? String(flags.password) : undefined,
      since: flags.since ? String(flags.since) : undefined,
      sender: flags.sender ? String(flags.sender) : undefined,
      timeoutMs,
      pollIntervalMs,
    });
    writeResult(res, res.otpCode);
    return;
  }

  if (cmd === 'link') {
    const msg = await client.waitForEmail({
      email,
      password: flags.password ? String(flags.password) : undefined,
      since: flags.since ? String(flags.since) : undefined,
      sender: flags.sender ? String(flags.sender) : undefined,
      subjectIncludes: flags.subject ? String(flags.subject) : undefined,
      timeoutMs,
      pollIntervalMs,
    });
    if (!msg.verification_link) {
      writeError('matching email arrived, but no verification link was detected.', 'Error: ');
      return;
    }
    writeResult(msg, msg.verification_link);
    return;
  }

  if (cmd === 'messages') {
    const list = await client.listMessages({
      email,
      password: flags.password ? String(flags.password) : undefined,
      limit: flags.limit ? Number(flags.limit) : 20,
    });
    writeResult(list);
    return;
  }

  if (cmd === 'watch') {
    await runWatch(client, email);
    return;
  }

  if (cmd === 'simulate') {
    const res = await client.simulateEmail({
      to: email,
      from: flags.from ? String(flags.from) : undefined,
      subject: flags.subject ? String(flags.subject) : undefined,
      body_text: flags.body ? String(flags.body) : undefined,
    });
    writeResult(res);
    return;
  }

  if (cmd === 'clear') {
    const res = await client.clearMessages(email);
    writeResult(res);
    return;
  }

  writeError(`Unknown command: ${cmd}\nRun "mailgate --help" for usage.`);
}

main().catch((err) => writeError(err));
