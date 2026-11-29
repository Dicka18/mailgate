import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPreview,
  extractOtpCode,
  extractVerificationLink,
  sanitizeEmailHtml,
  stripHtmlToText,
} from '../src/lib/otp.ts';

test('extractOtpCode extracts 6-digit English verification code', () => {
  const otp = extractOtpCode(
    'Your verification code',
    'Hello, your verification code is 849201 and expires in 10 minutes.'
  );
  assert.equal(otp, '849201');
});

test('extractOtpCode extracts hyphenated 3-3 OTP code and strips separator', () => {
  const otp = extractOtpCode(
    'One-time login token',
    'Enter one-time token 417-932 to sign in.'
  );
  assert.equal(otp, '417932');
});

test('extractOtpCode extracts Indonesian verification code', () => {
  const otp = extractOtpCode(
    'Kode Verifikasi Masuk',
    'Gunakan kode verifikasi Anda adalah 590412 untuk melanjutkan.'
  );
  assert.equal(otp, '590412');
});

test('extractOtpCode matches short "is" connector without requiring expiry text', () => {
  assert.equal(
    extractOtpCode('Sign in to Acme', 'Your verification code is 628-491.'),
    '628491'
  );
  assert.equal(
    extractOtpCode('Policy update', 'Our verification code policy changed for order 998123.'),
    null
  );
});

test('extractOtpCode falls back to standalone line in HTML-only body', () => {
  const otp = extractOtpCode(
    'Sign in request',
    '',
    '<div><p>Please copy the code below:</p><p>918273</p><p>Valid for 5 minutes.</p></div>'
  );
  assert.equal(otp, '918273');
});

test('extractOtpCode ignores calendar years in receipts and newsletters', () => {
  const otp = extractOtpCode(
    'Invoice #INV-2026-041',
    'Copyright 2026 Acme Corp. Your monthly payment was received on 2025.'
  );
  assert.equal(otp, null);
});

test('extractVerificationLink prioritizes auth/verify URLs and ignores unsubscribe links', () => {
  const body = `
    Click to sign in: https://app.acme.dev/auth/verify?token=abc123456.
    Unsubscribe: https://app.acme.dev/unsubscribe?id=999
    Follow us: https://x.com/acmedev
  `;
  assert.equal(
    extractVerificationLink(body),
    'https://app.acme.dev/auth/verify?token=abc123456'
  );
});

test('sanitizeEmailHtml strips scripts, iframes, inline handlers, javascript: URLs, and remote CSS', () => {
  const dirty =
    '<div onclick="evil()" style="background:url(https://tracker.evil/px.png)">Hello<script>alert(1)</script><iframe src="https://evil.test"></iframe><a href="javascript:alert(2)">Click</a></div>';
  const clean = sanitizeEmailHtml(dirty);
  assert.ok(!clean.includes('<script'));
  assert.ok(!clean.includes('<iframe'));
  assert.ok(!clean.includes('onclick='));
  assert.ok(!clean.includes('javascript:'));
  assert.ok(!clean.includes('tracker.evil'));
  assert.ok(clean.includes('Hello'));
});

test('stripHtmlToText and buildPreview normalize whitespace and decode entities', () => {
  const text = stripHtmlToText('<p>Hello &amp; welcome<br/>to <strong>MailGate</strong>!</p>');
  assert.equal(text, 'Hello & welcome\nto MailGate !');
  assert.equal(buildPreview('', ''), 'No message preview available.');
  assert.equal(buildPreview('A'.repeat(200), '', 20).length, 20);
});

test('extractOtpCode and extractVerificationLink handle Stripe verification and login link emails', () => {
  const otp = extractOtpCode(
    'Your Stripe verification code',
    'Enter this verification code to confirm your sign-in to Stripe:\n\n482910\n\nIf you did not request this, ignore this email.'
  );
  assert.equal(otp, '482910');

  const linkText = `
    Stripe Dashboard
    Use this link to log in to your Stripe account:
    https://dashboard.stripe.com/confirm_login?token=st_test_anon_987654321
    Unsubscribe: https://stripe.com/unsubscribe?id=anon
  `;
  assert.equal(
    extractVerificationLink(linkText),
    'https://dashboard.stripe.com/confirm_login?token=st_test_anon_987654321'
  );
});

test('extractOtpCode handles GitHub 6-digit and 8-digit device verification emails', () => {
  const sixDigit = extractOtpCode(
    '[GitHub] Please verify your device',
    'Hey octocat-example!\n\nVerification code: 639104\n\nIf you did not attempt to sign in, change your password.'
  );
  assert.equal(sixDigit, '639104');

  const eightDigit = extractOtpCode(
    '[GitHub] Your single-use code',
    'Enter your GitHub single-use code 73910482 to complete verification.'
  );
  assert.equal(eightDigit, '73910482');
});

test('extractOtpCode handles Google verification code emails including G-123456 format', () => {
  assert.equal(
    extractOtpCode(
      'Google Verification Code',
      'Your Google verification code is G-482910. Do not share this code with anyone.'
    ),
    '482910'
  );
  assert.equal(
    extractOtpCode(
      'Google Security Alert',
      'G-731905 is your Google verification code.'
    ),
    '731905'
  );
  assert.equal(
    extractOtpCode(
      'Verify your Google Account',
      '',
      '<div><p>Use the code below:</p><p>G-519204</p></div>'
    ),
    '519204'
  );
});

test('extractVerificationLink extracts Vercel email sign-in magic links', () => {
  const bodyText = `
    Sign in to Vercel
    Click the link below to verify your email address and sign in:
    https://vercel.com/confirm?email=dev%40example.test&token=vc_anon_tok_12345
    Privacy Policy: https://vercel.com/legal/privacy-policy
  `;
  assert.equal(
    extractVerificationLink(bodyText),
    'https://vercel.com/confirm?email=dev%40example.test&token=vc_anon_tok_12345'
  );

  const bodyHtml =
    '<p><img src="https://assets.vercel.com/logo.png" alt="Vercel"/></p>' +
    '<p><a href="https://vercel.com/api/auth/callback/email?token=vc_anon_cb_67890">Verify Sign In</a></p>';
  assert.equal(
    extractVerificationLink('', bodyHtml),
    'https://vercel.com/api/auth/callback/email?token=vc_anon_cb_67890'
  );
});
