import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPuppeteerInbox,
  fillOtp,
  waitForMagicLink,
  waitForOtp,
  waitForOtpAndFill,
} from '../sdk/puppeteer.mjs';

test('createPuppeteerInbox scopes email, password, and since and fills OTP on Puppeteer page', async () => {
  const calls = [];
  const fakeClient = {
    async waitForOtp(opts) {
      calls.push({ method: 'waitForOtp', opts });
      return {
        ok: true,
        found: true,
        otpCode: '739104',
        verificationLink: null,
        message: {
          id: 'pup-1',
          recipient_email: opts.email,
          sender: 'auth@example.com',
          sender_name: 'Auth',
          subject: 'Your OTP',
          received_at: new Date().toISOString(),
        },
      };
    },
    async waitForEmail(opts) {
      calls.push({ method: 'waitForEmail', opts });
      return {
        id: 'pup-2',
        recipient_email: opts.email,
        sender: 'auth@example.com',
        sender_name: 'Auth',
        subject: 'Sign in link',
        body_text: 'https://app.example.com/magic?token=pup123',
        body_html: '',
        otp_code: null,
        verification_link: 'https://app.example.com/magic?token=pup123',
        is_read: true,
        received_at: new Date().toISOString(),
        attachments: [],
      };
    },
  };

  const pageActions = [];
  const fakePage = {
    async waitForSelector(selector) {
      pageActions.push(['waitForSelector', selector]);
    },
    async type(selector, text) {
      pageActions.push(['type', selector, text]);
    },
  };

  const startedAt = new Date('2026-01-01T00:00:00.000Z');
  const inbox = createPuppeteerInbox(fakeClient, {
    defaultEmail: 'pup@example.com',
    defaultPassword: 'placeholder-password',
    startedAt,
  });

  const res = await inbox.waitForOtpAndFill(fakePage, 'input[name="otp"]', { sender: 'auth@example.com' });
  assert.equal(res.otpCode, '739104');
  assert.deepEqual(pageActions, [
    ['waitForSelector', 'input[name="otp"]'],
    ['type', 'input[name="otp"]', '739104'],
  ]);
  assert.equal(calls[0].opts.email, 'pup@example.com');
  assert.equal(calls[0].opts.password, 'placeholder-password');
  assert.equal(calls[0].opts.since, startedAt);
  assert.equal(calls[0].opts.sender, 'auth@example.com');

  const magicLink = await inbox.waitForMagicLink({ subjectIncludes: 'Sign in' });
  assert.equal(magicLink, 'https://app.example.com/magic?token=pup123');
});

test('standalone Puppeteer helpers validate inputs and fall back to page.fill', async () => {
  const filled = [];
  const fakeClient = {
    async waitForOtp() {
      return {
        ok: true,
        found: true,
        otpCode: '112233',
        verificationLink: null,
        message: null,
      };
    },
    async waitForEmail() {
      return {
        id: 'pup-3',
        verification_link: null,
      };
    },
  };

  const pageWithFillOnly = {
    async fill(selector, value) {
      filled.push([selector, value]);
    },
  };

  const otpRes = await waitForOtp({ client: fakeClient, email: 'qa@example.com' });
  assert.equal(otpRes.otpCode, '112233');

  await fillOtp(pageWithFillOnly, '#otp', { client: fakeClient, email: 'qa@example.com' });
  assert.deepEqual(filled, [['#otp', '112233']]);
  assert.equal(waitForOtpAndFill, fillOtp);

  await assert.rejects(
    waitForMagicLink({ client: fakeClient, email: 'qa@example.com' }),
    /no verification link was detected/
  );
  await assert.rejects(fillOtp({}, '#otp', { client: fakeClient, email: 'qa@example.com' }), /requires a Puppeteer/);
  await assert.rejects(fillOtp(pageWithFillOnly, '', { client: fakeClient, email: 'qa@example.com' }), /non-empty CSS/);
  await assert.rejects(waitForOtp({}), /requires `email`/);
});
