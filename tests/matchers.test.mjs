import assert from 'node:assert/strict';
import test from 'node:test';
import { MailGateTimeoutError } from '../sdk/index.mjs';
import { mailgateMatchers } from '../sdk/matchers.mjs';

function makeMockClient({ otpCode = '482910', verificationLink = 'https://app.example.com/verify?t=m1', shouldTimeout = false } = {}) {
  return {
    async waitForOtp(opts) {
      if (shouldTimeout) {
        throw new MailGateTimeoutError(`Timed out after ${opts.timeoutMs}ms waiting for an OTP in ${opts.email}`);
      }
      return {
        ok: true,
        found: true,
        otpCode,
        verificationLink,
        message: {
          id: 'm1',
          recipient_email: opts.email || 'qa@example.com',
          sender: 'auth@example.com',
          sender_name: 'Auth',
          subject: 'Your OTP',
          received_at: new Date().toISOString(),
        },
      };
    },
    async waitForEmail(opts) {
      if (shouldTimeout) {
        throw new MailGateTimeoutError(`Timed out after ${opts.timeoutMs}ms waiting for a matching email in ${opts.email}`);
      }
      return {
        id: 'm1',
        recipient_email: opts.email || 'qa@example.com',
        sender: 'auth@example.com',
        sender_name: 'Auth',
        subject: 'Sign in',
        body_text: verificationLink || '',
        body_html: '',
        otp_code: otpCode,
        verification_link: verificationLink,
        is_read: true,
        received_at: new Date().toISOString(),
        attachments: [],
      };
    },
  };
}

test('toReceiveOtp passes on arrival, validates expected code/regex, and formats .not failure message', async () => {
  const client = makeMockClient({ otpCode: '619204' });

  const passAny = await mailgateMatchers.toReceiveOtp.call({ isNot: false }, client, { email: 'qa@example.com' });
  assert.equal(passAny.pass, true);
  assert.match(passAny.message(), /not to receive an OTP.*"619204"/);

  const passExact = await mailgateMatchers.toReceiveOtp.call({ isNot: false }, client, 'qa@example.com', {
    expected: '619204',
  });
  assert.equal(passExact.pass, true);

  const passRegex = await mailgateMatchers.toReceiveOtp.call({ isNot: false }, client, {
    email: 'qa@example.com',
    code: /^\d{6}$/,
  });
  assert.equal(passRegex.pass, true);

  const mismatch = await mailgateMatchers.toReceiveOtp.call({ isNot: false }, client, {
    email: 'qa@example.com',
    expected: '000000',
    timeoutMs: 25,
    pollIntervalMs: 10,
  });
  assert.equal(mismatch.pass, false);
  assert.match(mismatch.message(), /Expected qa@example\.com to receive OTP matching "000000" within 25ms, but last received "619204"/);
});

test('toReceiveOtp handles timeout cleanly for both positive and .not assertions', async () => {
  const client = makeMockClient({ shouldTimeout: true });
  const res = await mailgateMatchers.toReceiveOtp.call({ isNot: true }, client, {
    email: 'qa@example.com',
    timeoutMs: 20,
    pollIntervalMs: 10,
  });
  assert.equal(res.pass, false);
  assert.match(res.message(), /Expected qa@example\.com to receive an OTP within 20ms, but timed out/);
});

test('toReceiveMagicLink passes on link arrival, checks substring/regex, and handles missing link or timeout', async () => {
  const client = makeMockClient({ verificationLink: 'https://app.example.com/auth/callback?token=xyz999' });

  const passAny = await mailgateMatchers.toReceiveMagicLink.call({ isNot: false }, client, 'qa@example.com');
  assert.equal(passAny.pass, true);
  assert.match(passAny.message(), /not to receive a magic link/);

  const passSub = await mailgateMatchers.toReceiveMagicLink.call({ isNot: false }, client, {
    email: 'qa@example.com',
    url: '/auth/callback',
  });
  assert.equal(passSub.pass, true);

  const noLinkClient = makeMockClient({ verificationLink: null });
  const noLinkRes = await mailgateMatchers.toReceiveMagicLink.call({ isNot: false }, noLinkClient, {
    email: 'qa@example.com',
    timeoutMs: 25,
    pollIntervalMs: 10,
  });
  assert.equal(noLinkRes.pass, false);
  assert.match(noLinkRes.message(), /contained no verification link/);

  const timeoutClient = makeMockClient({ shouldTimeout: true });
  const timeoutRes = await mailgateMatchers.toReceiveMagicLink.call({ isNot: false }, timeoutClient, {
    email: 'qa@example.com',
    expected: /token=/,
    timeoutMs: 15,
    pollIntervalMs: 5,
  });
  assert.equal(timeoutRes.pass, false);
  assert.match(timeoutRes.message(), /Expected qa@example\.com to receive magic link matching \/token=\/ within 15ms, but timed out/);
});

test('matchers reject invalid received objects cleanly', async () => {
  await assert.rejects(
    mailgateMatchers.toReceiveOtp.call({}, null, 'qa@example.com'),
    /MailGate matchers expect a MailGateClient/
  );
  await assert.rejects(
    mailgateMatchers.toReceiveMagicLink.call({}, { waitForOtp() {} }, 'qa@example.com'),
    /requires a MailGateClient or helper with a waitForEmail\(\) method/
  );
});
