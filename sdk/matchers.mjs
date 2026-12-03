/**
 * Vitest / Jest custom matchers for MailGate (`mailgate-sdk/matchers`).
 * Zero runtime dependencies; compatible with `expect.extend(mailgateMatchers)`.
 */

import { MailGateTimeoutError } from './index.mjs';

/**
 * @param {unknown} received
 * @param {string | Record<string, unknown>} [emailOrOpts]
 * @param {Record<string, unknown>} [extraOpts]
 */
function normalizeMatcherArgs(received, emailOrOpts, extraOpts = {}) {
  if (!received || typeof received !== 'object' || typeof received.waitForOtp !== 'function') {
    throw new TypeError(
      'MailGate matchers expect a MailGateClient or scoped MailGate inbox helper as the received value.'
    );
  }
  const opts =
    typeof emailOrOpts === 'string'
      ? { ...extraOpts, email: emailOrOpts }
      : { ...(emailOrOpts && typeof emailOrOpts === 'object' ? emailOrOpts : {}) };
  return { clientLike: received, opts };
}

/**
 * @param {string | null | undefined} actual
 * @param {string | RegExp | undefined} expected
 * @param {{ substring?: boolean }} [mode]
 */
function matchesExpected(actual, expected, mode = {}) {
  if (expected === undefined) return Boolean(actual);
  if (typeof actual !== 'string' || actual.length === 0) return false;
  if (expected instanceof RegExp) {
    const flags = expected.flags.replace('g', '');
    return new RegExp(expected.source, flags).test(actual);
  }
  if (mode.substring) {
    return actual.includes(String(expected));
  }
  return actual === String(expected);
}

/**
 * @param {string | RegExp} expected
 */
function formatExpected(expected) {
  return expected instanceof RegExp ? expected.toString() : JSON.stringify(expected);
}

/**
 * @param {number} ms
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const mailgateMatchers = {
  /**
   * Asserts that a MailGate inbox receives an OTP code within the configured timeout.
   * @this {{ isNot?: boolean }}
   * @param {import('./index.mjs').MailGateClient | { waitForOtp: Function }} received
   * @param {string | Record<string, unknown>} [emailOrOpts]
   * @param {Record<string, unknown>} [extraOpts]
   */
  async toReceiveOtp(received, emailOrOpts, extraOpts) {
    const { clientLike, opts } = normalizeMatcherArgs(received, emailOrOpts, extraOpts);
    const timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : 30_000;
    const pollIntervalMs = typeof opts.pollIntervalMs === 'number' ? opts.pollIntervalMs : 500;
    const expected = opts.expected ?? opts.code ?? opts.match;
    const targetLabel = opts.email ? String(opts.email) : 'default inbox';

    let lastOtp = null;
    const deadline = Date.now() + timeoutMs;

    while (true) {
      const remaining = Math.max(0, deadline - Date.now());
      try {
        const res = await clientLike.waitForOtp({
          ...opts,
          timeoutMs: expected === undefined ? timeoutMs : Math.min(remaining, timeoutMs),
          pollIntervalMs,
        });
        lastOtp = res.otpCode;

        if (matchesExpected(res.otpCode, expected)) {
          return {
            pass: true,
            message: () =>
              expected !== undefined
                ? `Expected ${targetLabel} not to receive OTP matching ${formatExpected(expected)}, but received ${JSON.stringify(res.otpCode)}.`
                : `Expected ${targetLabel} not to receive an OTP, but received ${JSON.stringify(res.otpCode)}.`,
          };
        }
      } catch (err) {
        if (!(err instanceof MailGateTimeoutError)) {
          throw err;
        }
        return {
          pass: false,
          message: () => {
            if (expected !== undefined && lastOtp !== null) {
              return `Expected ${targetLabel} to receive OTP matching ${formatExpected(expected)} within ${timeoutMs}ms, but last received ${JSON.stringify(lastOtp)}.`;
            }
            if (expected !== undefined) {
              return `Expected ${targetLabel} to receive OTP matching ${formatExpected(expected)} within ${timeoutMs}ms, but timed out with no OTP received.`;
            }
            return `Expected ${targetLabel} to receive an OTP within ${timeoutMs}ms, but timed out.`;
          },
        };
      }

      const left = deadline - Date.now();
      if (left <= 0) {
        return {
          pass: false,
          message: () =>
            expected !== undefined && lastOtp !== null
              ? `Expected ${targetLabel} to receive OTP matching ${formatExpected(expected)} within ${timeoutMs}ms, but last received ${JSON.stringify(lastOtp)}.`
              : `Expected ${targetLabel} to receive an OTP within ${timeoutMs}ms, but timed out.`,
        };
      }
      await sleep(Math.min(pollIntervalMs, left));
    }
  },

  /**
   * Asserts that a MailGate inbox receives a magic / verification link within the configured timeout.
   * @this {{ isNot?: boolean }}
   * @param {import('./index.mjs').MailGateClient | { waitForEmail: Function }} received
   * @param {string | Record<string, unknown>} [emailOrOpts]
   * @param {Record<string, unknown>} [extraOpts]
   */
  async toReceiveMagicLink(received, emailOrOpts, extraOpts) {
    const { clientLike, opts } = normalizeMatcherArgs(received, emailOrOpts, extraOpts);
    if (typeof clientLike.waitForEmail !== 'function') {
      throw new TypeError(
        'toReceiveMagicLink requires a MailGateClient or helper with a waitForEmail() method.'
      );
    }

    const timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : 30_000;
    const pollIntervalMs = typeof opts.pollIntervalMs === 'number' ? opts.pollIntervalMs : 500;
    const expected = opts.expected ?? opts.url ?? opts.link ?? opts.match;
    const targetLabel = opts.email ? String(opts.email) : 'default inbox';

    let lastLink = null;
    const deadline = Date.now() + timeoutMs;

    while (true) {
      const remaining = Math.max(0, deadline - Date.now());
      try {
        const msg = await clientLike.waitForEmail({
          ...opts,
          timeoutMs: expected === undefined ? timeoutMs : Math.min(remaining, timeoutMs),
          pollIntervalMs,
        });
        lastLink = msg?.verification_link ?? null;

        if (lastLink && matchesExpected(lastLink, expected, { substring: true })) {
          return {
            pass: true,
            message: () =>
              expected !== undefined
                ? `Expected ${targetLabel} not to receive magic link matching ${formatExpected(expected)}, but received ${JSON.stringify(lastLink)}.`
                : `Expected ${targetLabel} not to receive a magic link, but received ${JSON.stringify(lastLink)}.`,
          };
        }
      } catch (err) {
        if (!(err instanceof MailGateTimeoutError)) {
          throw err;
        }
        return {
          pass: false,
          message: () => {
            if (expected !== undefined && lastLink !== null) {
              return `Expected ${targetLabel} to receive magic link matching ${formatExpected(expected)} within ${timeoutMs}ms, but last received ${JSON.stringify(lastLink)}.`;
            }
            if (expected !== undefined) {
              return `Expected ${targetLabel} to receive magic link matching ${formatExpected(expected)} within ${timeoutMs}ms, but timed out with no matching link.`;
            }
            return `Expected ${targetLabel} to receive a magic link within ${timeoutMs}ms, but timed out.`;
          },
        };
      }

      const left = deadline - Date.now();
      if (left <= 0) {
        return {
          pass: false,
          message: () => {
            if (expected !== undefined && lastLink !== null) {
              return `Expected ${targetLabel} to receive magic link matching ${formatExpected(expected)} within ${timeoutMs}ms, but last received ${JSON.stringify(lastLink)}.`;
            }
            if (lastLink === null) {
              return `Expected ${targetLabel} to receive a magic link within ${timeoutMs}ms, but arrived email contained no verification link.`;
            }
            return `Expected ${targetLabel} to receive a magic link within ${timeoutMs}ms, but timed out.`;
          },
        };
      }
      await sleep(Math.min(pollIntervalMs, left));
    }
  },
};
