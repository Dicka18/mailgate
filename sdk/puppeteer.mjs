/**
 * Puppeteer helper for MailGate (`mailgate-sdk/puppeteer`).
 * Works with any Puppeteer-compatible `Page` without adding Puppeteer as a runtime dependency.
 */

import { MailGateClient } from './index.mjs';

/**
 * @param {object} [opts]
 * @returns {MailGateClient}
 */
function resolveClient(opts = {}) {
  if (opts.client && typeof opts.client.waitForOtp === 'function') {
    return opts.client;
  }
  const baseUrl = opts.baseUrl || process.env.MAILGATE_URL;
  const adminToken = opts.adminToken || process.env.MAILGATE_ADMIN_TOKEN;
  if (!baseUrl) {
    throw new Error('MailGate Puppeteer helper requires `client`, `baseUrl`, or process.env.MAILGATE_URL.');
  }
  return new MailGateClient({ baseUrl, adminToken });
}

/**
 * Waits for the newest OTP code for an inbox.
 *
 * @param {{ client?: MailGateClient; baseUrl?: string; adminToken?: string; email: string; password?: string; since?: Date | string | number; sender?: string; timeoutMs?: number; pollIntervalMs?: number; signal?: AbortSignal }} opts
 */
export async function waitForOtp(opts) {
  if (!opts?.email) {
    throw new Error('waitForOtp requires `email`.');
  }
  const client = resolveClient(opts);
  return client.waitForOtp({
    email: opts.email,
    password: opts.password,
    since: opts.since,
    sender: opts.sender,
    timeoutMs: opts.timeoutMs,
    pollIntervalMs: opts.pollIntervalMs,
    signal: opts.signal,
  });
}

/**
 * Waits for a matching email with a detected verification / magic link and returns the URL.
 *
 * @param {{ client?: MailGateClient; baseUrl?: string; adminToken?: string; email: string; password?: string; since?: Date | string | number; sender?: string; subjectIncludes?: string; timeoutMs?: number; pollIntervalMs?: number; signal?: AbortSignal }} opts
 * @returns {Promise<string>}
 */
export async function waitForMagicLink(opts) {
  if (!opts?.email) {
    throw new Error('waitForMagicLink requires `email`.');
  }
  const client = resolveClient(opts);
  const message = await client.waitForEmail({
    email: opts.email,
    password: opts.password,
    since: opts.since,
    sender: opts.sender,
    subjectIncludes: opts.subjectIncludes,
    timeoutMs: opts.timeoutMs,
    pollIntervalMs: opts.pollIntervalMs,
    signal: opts.signal,
  });
  if (!message.verification_link) {
    throw new Error(`Email arrived in ${opts.email}, but no verification link was detected.`);
  }
  return message.verification_link;
}

/**
 * Polls MailGate for an OTP code and types it into a Puppeteer `page` selector.
 *
 * @param {{ waitForSelector?: (selector: string) => Promise<unknown>; type?: (selector: string, text: string) => Promise<void>; fill?: (selector: string, text: string) => Promise<void> }} page
 * @param {string} selector
 * @param {{ client?: MailGateClient; baseUrl?: string; adminToken?: string; email: string; password?: string; since?: Date | string | number; sender?: string; timeoutMs?: number; pollIntervalMs?: number; signal?: AbortSignal }} opts
 */
export async function fillOtp(page, selector, opts) {
  if (!page || (typeof page.type !== 'function' && typeof page.fill !== 'function')) {
    throw new Error('fillOtp requires a Puppeteer-compatible `page` with `.type()` or `.fill()`.');
  }
  if (!selector || typeof selector !== 'string') {
    throw new Error('fillOtp requires a non-empty CSS `selector`.');
  }

  const result = await waitForOtp(opts);
  if (typeof page.waitForSelector === 'function') {
    await page.waitForSelector(selector);
  }
  if (typeof page.type === 'function') {
    await page.type(selector, result.otpCode);
  } else {
    await page.fill(selector, result.otpCode);
  }
  return result;
}

/**
 * Alias for `fillOtp(page, selector, opts)` that waits for an OTP and fills the target input.
 */
export const waitForOtpAndFill = fillOtp;

/**
 * Creates a scoped Puppeteer inbox helper that defaults `email`, `password`, and `since`.
 *
 * @param {MailGateClient} client
 * @param {{ defaultEmail?: string; defaultPassword?: string; startedAt?: Date }} [defaults]
 */
export function createPuppeteerInbox(client, defaults = {}) {
  if (!client || typeof client.waitForOtp !== 'function') {
    throw new Error('createPuppeteerInbox requires a MailGateClient instance.');
  }
  const startedAt = defaults.startedAt ?? new Date();

  const withDefaults = (opts = {}) => {
    const email = opts.email ?? defaults.defaultEmail;
    if (!email) {
      throw new Error('Puppeteer inbox helper requires `email` (or set `defaultEmail`).');
    }
    return {
      ...opts,
      client,
      email,
      password: opts.password ?? defaults.defaultPassword,
      since: opts.since ?? startedAt,
    };
  };

  return {
    client,
    startedAt,
    waitForOtp(opts = {}) {
      return waitForOtp(withDefaults(opts));
    },
    waitForMagicLink(opts = {}) {
      return waitForMagicLink(withDefaults(opts));
    },
    fillOtp(page, selector, opts = {}) {
      return fillOtp(page, selector, withDefaults(opts));
    },
    waitForOtpAndFill(page, selector, opts = {}) {
      return waitForOtpAndFill(page, selector, withDefaults(opts));
    },
  };
}
