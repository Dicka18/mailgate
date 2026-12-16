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

test('extractOtpCode extracts Slack workspace confirmation codes', () => {
  assert.equal(
    extractOtpCode('Slack workspace verification', 'Your workspace confirmation code is ABC-123.'),
    'ABC123'
  );
  assert.equal(
    extractOtpCode('Slack workspace verification', 'Use this code to join workspace: XYZ-789'),
    'XYZ789'
  );
});

test('extractOtpCode extracts Discord security verification codes', () => {
  assert.equal(
    extractOtpCode('Discord security verification', 'Your security code is 741-852.'),
    '741852'
  );
  assert.equal(
    extractOtpCode('Discord security verification', 'Your Discord security code is 963-258'),
    '963258'
  );
});

test('extractOtpCode extracts AWS Cognito verification codes', () => {
  assert.equal(
    extractOtpCode('Your Amazon Cognito code', 'Your code is 852456. Please enter it now.'),
    '852456'
  );
  assert.equal(
    extractOtpCode('Amazon Cognito verification', 'Your verification code: 159753'),
    '159753'
  );
});

test('extractOtpCode extracts Supabase magic sign-in codes', () => {
  assert.equal(
    extractOtpCode('Sign in to Supabase', 'Your sign-in code is 456123. This code will expire in 5 minutes.'),
    '456123'
  );
  assert.equal(
    extractOtpCode('Supabase authentication', 'Your authentication code is 789456'),
    '789456'
  );
});

test('extractVerificationLink extracts Supabase magic links', () => {
  const body = 'Click here to sign in: https://app.supabase.com/auth/v1/verify?token=magic_xyz123';
  assert.equal(
    extractVerificationLink(body),
    'https://app.supabase.com/auth/v1/verify?token=magic_xyz123'
  );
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

test('extractOtpCode handles Figma verification code emails (plain text and HTML-only)', () => {
  const fromText = extractOtpCode(
    'Your Figma verification code',
    'Hi there,\n\nUse this verification code to sign in to Figma:\n\n482915\n\nThis code expires in 30 minutes. If you did not request it, you can safely ignore this email.'
  );
  assert.equal(fromText, '482915');

  const fromHtml = extractOtpCode(
    'Verify your Figma account',
    '',
    '<table><tr><td><p>Welcome to Figma!</p>' +
      '<p>Enter the code below to verify your account:</p>' +
      '<p style="font-size:32px">739204</p>' +
      '<p>Code expires in 10 minutes.</p></td></tr></table>'
  );
  assert.equal(fromHtml, '739204');
});

test('extractOtpCode and extractVerificationLink handle Shopify login code and magic sign-in emails', () => {
  const otp = extractOtpCode(
    'Your Shopify login code',
    'Hello,\n\nYour login code is 618273. It expires in 10 minutes.\n\nIf you did not try to log in to Shopify, you can ignore this email.'
  );
  assert.equal(otp, '618273');

  const linkText = `
    Sign in to Shopify

    Click the link below to sign in to your account:
    https://accounts.shopify.com/login/confirm?token=anon_sh_tok_123456&locale=en

    This link expires in 10 minutes.
    Privacy policy: https://www.shopify.com/legal/privacy
  `;
  assert.equal(
    extractVerificationLink(linkText),
    'https://accounts.shopify.com/login/confirm?token=anon_sh_tok_123456&locale=en'
  );

  const linkHtml =
    '<p><img src="https://cdn.shopify.com/shopifycloud/email/logo.png" alt="Shopify"/></p>' +
    '<p><a href="https://accounts.shopify.com/login/confirm?token=anon_sh_tok_654321&amp;locale=en">Sign in to Shopify</a></p>' +
    '<p><a href="https://www.shopify.com/legal/privacy">Privacy policy</a></p>';
  assert.equal(
    extractVerificationLink('', linkHtml),
    'https://accounts.shopify.com/login/confirm?token=anon_sh_tok_654321&locale=en'
  );
});

test('extractOtpCode and extractVerificationLink handle Cloudflare verification code and confirm-email emails', () => {
  const otp = extractOtpCode(
    'Cloudflare verification code',
    'Your verification code is: 275846\n\nThis code expires in 15 minutes. Do not share it with anyone.\n\n\u00a9 2026 Cloudflare, Inc.'
  );
  assert.equal(otp, '275846');

  const confirmText = `
    Confirm your email address

    Thanks for signing up for Cloudflare! Confirm your email to finish creating your account:
    https://dash.cloudflare.com/email-verification?token=anon_cf_tok_abc123

    Privacy Policy: https://www.cloudflare.com/privacypolicy/
  `;
  assert.equal(
    extractVerificationLink(confirmText),
    'https://dash.cloudflare.com/email-verification?token=anon_cf_tok_abc123'
  );

  const confirmHtml =
    '<p>Confirm your email to finish creating your account.</p>' +
    '<p><a href="https://dash.cloudflare.com/email-verification?token=anon_cf_tok_abc123&amp;email=user%40example.com">Confirm email</a></p>';
  assert.equal(
    extractVerificationLink('', confirmHtml),
    'https://dash.cloudflare.com/email-verification?token=anon_cf_tok_abc123&email=user%40example.com'
  );
});

test('extractOtpCode handles Twilio verification code and passcode emails', () => {
  const plain = extractOtpCode(
    'Your Twilio verification code',
    'Your verification code is: 904127\n\nThis code is valid for 10 minutes.'
  );
  assert.equal(plain, '904127');

  const passcode = extractOtpCode(
    'Twilio account verification',
    'Use verification passcode 531-902 to continue. This passcode is valid for 10 minutes.'
  );
  assert.equal(passcode, '531902');

  const fromHtml = extractOtpCode(
    'Twilio account verification',
    '',
    '<p>Your Twilio verification code is</p><p><strong>904127</strong></p><p>The code expires in 10 minutes.</p>'
  );
  assert.equal(fromHtml, '904127');
});

test('extractOtpCode and extractVerificationLink handle PayPal security code and confirmation link emails', () => {
  const plainOtp = extractOtpCode(
    'Your PayPal security code',
    'Your PayPal security code is 684291. It expires in 10 minutes. Never share this code.'
  );
  assert.equal(plainOtp, '684291');

  const tableHtmlOtp = extractOtpCode(
    'Confirm your login',
    '',
    '<table><tr><td><p>Enter this security code:</p></td></tr>' +
      '<tr><td><table><tr>' +
      '<td style="padding:8px"><span>5</span></td>' +
      '<td style="padding:8px"><span>1</span></td>' +
      '<td style="padding:8px"><span>9</span></td>' +
      '<td style="padding:8px"><span>4</span></td>' +
      '<td style="padding:8px"><span>0</span></td>' +
      '<td style="padding:8px"><span>2</span></td>' +
      '</tr></table></td></tr></table>'
  );
  assert.equal(tableHtmlOtp, '519402');

  const linkHtml =
    '<p><a href="https://paypal.example.test/unsubscribe?id=anon">Unsubscribe</a></p>' +
    '<p><a href="https://paypal.example.test/signin/confirm?token=anon_pp_tok_123&amp;flow=otp">Confirm sign in</a></p>';
  assert.equal(
    extractVerificationLink('', linkHtml),
    'https://paypal.example.test/signin/confirm?token=anon_pp_tok_123&flow=otp'
  );
});

test('extractOtpCode handles Uber 4-digit and 6-digit verification code emails', () => {
  const fourDigit = extractOtpCode(
    'Your Uber verification code',
    'Your Uber code is 7391. Never share this code with anyone, including Uber support.'
  );
  assert.equal(fourDigit, '7391');

  const htmlTable = extractOtpCode(
    'Uber verification code',
    '',
    '<table><tr><td><p>Welcome back!</p><p>Here is your verification code:</p></td></tr>' +
      '<tr><td style="font-size:28px;letter-spacing:6px">8 2 4 6 1 9</td></tr></table>'
  );
  assert.equal(htmlTable, '824619');
});

test('extractOtpCode and extractVerificationLink handle Airbnb security code and email confirmation', () => {
  const otp = extractOtpCode(
    'Confirm your Airbnb account',
    'Enter this 6-digit security code to continue:\n\n394815\n\nThis code is valid for 15 minutes.'
  );
  assert.equal(otp, '394815');

  const confirmHtml =
    '<p><a href="https://airbnb.example.test/email/unsubscribe?sig=anon">Manage preferences</a></p>' +
    '<p><a href="https://airbnb.example.test/users/confirm_email?token=anon_abnb_tok_456">Confirm email address</a></p>' +
    '<p><a href="https://x.com/airbnb_example">Follow</a></p>';
  assert.equal(
    extractVerificationLink('', confirmHtml),
    'https://airbnb.example.test/users/confirm_email?token=anon_abnb_tok_456'
  );
});

test('extractOtpCode and extractVerificationLink handle Dropbox one-time code and verification emails', () => {
  const plainOtp = extractOtpCode(
    'Your Dropbox security code',
    'Enter one-time code 740295 to finish signing in to Dropbox.'
  );
  assert.equal(plainOtp, '740295');

  const htmlOtp = extractOtpCode(
    'Dropbox sign-in code',
    '',
    '<table><tr><td>Your sign-in code</td></tr><tr><td><strong>318</strong> <strong>642</strong></td></tr></table>'
  );
  assert.equal(htmlOtp, '318642');

  const verifyText = `
    Verify your Dropbox email
    Click here to verify: https://dropbox.example.test/verify_email?token=anon_dbx_tok_789
    Unsubscribe: https://dropbox.example.test/unsubscribe?u=anon
  `;
  assert.equal(
    extractVerificationLink(verifyText),
    'https://dropbox.example.test/verify_email?token=anon_dbx_tok_789'
  );
});

test('extractOtpCode and extractVerificationLink handle Linear login code and magic-link emails', () => {
  const code = extractOtpCode(
    'Log in to Linear',
    'Enter this login code to sign in to Linear:\n\n842913\n\nThis code expires in 15 minutes.'
  );
  assert.equal(code, '842913');

  const magicText = `
    Sign in to Linear
    Click the button or copy this link to log in:
    https://linear.app/auth/magic?token=anon_lin_tok_987654&email=dev%40example.test
    Unsubscribe: https://linear.app/unsubscribe?id=anon
  `;
  assert.equal(
    extractVerificationLink(magicText),
    'https://linear.app/auth/magic?token=anon_lin_tok_987654&email=dev%40example.test'
  );

  const magicHtml =
    '<p>Continue signing in to Linear.</p>' +
    '<p><a href="https://linear.app/login/callback?token=anon_lin_cb_12345&amp;next=%2F">Open Linear</a></p>';
  assert.equal(
    extractVerificationLink('', magicHtml),
    'https://linear.app/login/callback?token=anon_lin_cb_12345&next=%2F'
  );
});

test('extractOtpCode handles Notion temporary login code emails (numeric and word-hyphen)', () => {
  const numeric = extractOtpCode(
    'Your Notion temporary login code',
    'Copy and paste this temporary login code:\n\n648291\n\nIf you did not try to log in, ignore this email.'
  );
  assert.equal(numeric, '648291');

  const wordHyphen = extractOtpCode(
    'Your Notion login code',
    'Your temporary login code is:\n\ncoral-tiger-maple-stone\n\nValid for 10 minutes.'
  );
  assert.equal(wordHyphen, 'coral-tiger-maple-stone');

  const htmlWordHyphen = extractOtpCode(
    'Log in to Notion',
    '',
    '<div><p>Temporary login code:</p><p><code>amber-river-cloud-frost</code></p></div>'
  );
  assert.equal(htmlWordHyphen, 'amber-river-cloud-frost');
});

test('extractOtpCode and extractVerificationLink handle Auth0 verification and passwordless OTP emails', () => {
  const passwordlessOtp = extractOtpCode(
    'Verify your identity',
    'Your verification code is: 529104\n\nEnter this code to complete your Auth0 passwordless login.'
  );
  assert.equal(passwordlessOtp, '529104');

  const verifyHtml =
    '<p>Welcome! Please verify your email address.</p>' +
    '<p><a href="https://auth.example.test/u/email-verification?ticket=anon_auth0_ticket_789&amp;state=abc">Verify Email</a></p>' +
    '<p><a href="https://example.test/privacy">Privacy Policy</a></p>';
  assert.equal(
    extractVerificationLink('', verifyHtml),
    'https://auth.example.test/u/email-verification?ticket=anon_auth0_ticket_789&state=abc'
  );
});

test('extractOtpCode and extractVerificationLink handle Clerk 6-digit code and sign-in link emails', () => {
  const code = extractOtpCode(
    '384920 is your Clerk verification code',
    'Enter verification code 384920 to finish signing in. It expires in 10 minutes.'
  );
  assert.equal(code, '384920');

  const htmlCode = extractOtpCode(
    'Verify your email',
    '',
    '<table><tr><td><p>Verification code</p><h2>719402</h2><p>Requested from example.test</p></td></tr></table>'
  );
  assert.equal(htmlCode, '719402');

  const linkHtml =
    '<p>Click below to sign in:</p>' +
    '<p><a href="https://clerk.example.test/v1/verify?token=anon_clerk_tok_456&amp;redirect_url=https%3A%2F%2Fapp.example.test">Sign in</a></p>';
  assert.equal(
    extractVerificationLink('', linkHtml),
    'https://clerk.example.test/v1/verify?token=anon_clerk_tok_456&redirect_url=https%3A%2F%2Fapp.example.test'
  );
});

test('extractOtpCode handles OpenAI 6-digit login and account verification emails (plain text and HTML)', () => {
  const plain = extractOtpCode(
    'Your OpenAI verification code is 582914',
    'Enter this temporary verification code to continue:\n\n582914\n\nThis code is valid for 10 minutes.'
  );
  assert.equal(plain, '582914');

  const htmlOnly = extractOtpCode(
    'OpenAI - Verify your email',
    '',
    '<div><p>To continue setting up your OpenAI account, please enter the code below:</p>' +
      '<div style="font-size:24px;font-weight:bold">739105</div>' +
      '<p>This verification code expires in 20 minutes.</p></div>'
  );
  assert.equal(htmlOnly, '739105');
});

test('extractVerificationLink handles Hugging Face email verification and sign-in confirmation links', () => {
  const plain = `
    Hugging Face
    Click the link below to verify your email address:
    https://huggingface.example.test/email/confirm?token=anon_hf_tok_123456&user=dev_example
    Privacy: https://huggingface.example.test/privacy
  `;
  assert.equal(
    extractVerificationLink(plain),
    'https://huggingface.example.test/email/confirm?token=anon_hf_tok_123456&user=dev_example'
  );

  const html =
    '<p>Confirm your sign-in to Hugging Face:</p>' +
    '<p><a href="https://huggingface.example.test/auth/verify?code=anon_hf_code_987&amp;next=%2Fmodels">Confirm sign in</a></p>' +
    '<p><a href="https://huggingface.example.test/unsubscribe?id=anon">Unsubscribe</a></p>';
  assert.equal(
    extractVerificationLink('', html),
    'https://huggingface.example.test/auth/verify?code=anon_hf_code_987&next=%2Fmodels'
  );
});

test('extractOtpCode handles DigitalOcean 6-digit login security code emails', () => {
  const plain = extractOtpCode(
    'DigitalOcean Security Code',
    'Hello,\n\nUse security code 418926 to finish signing in to your DigitalOcean account.\n\nIf this was not you, reset your password immediately.'
  );
  assert.equal(plain, '418926');

  const htmlOnly = extractOtpCode(
    'Verify your DigitalOcean login',
    '',
    '<p>Your DigitalOcean security code is:</p><p><strong>692041</strong></p><p>Valid for 15 minutes.</p>'
  );
  assert.equal(htmlOnly, '692041');
});

test('extractVerificationLink handles Render sign-in magic link and email confirmation templates', () => {
  const plain = `
    Sign in to Render
    Use this magic link to log in to your Render dashboard:
    https://dashboard.render.example.test/auth/magic?token=anon_rnd_tok_abc123
    Unsubscribe: https://render.example.test/unsubscribe?id=anon
  `;
  assert.equal(
    extractVerificationLink(plain),
    'https://dashboard.render.example.test/auth/magic?token=anon_rnd_tok_abc123'
  );

  const html =
    '<p>Welcome to Render! Confirm your email address below:</p>' +
    '<p><a href="https://dashboard.render.example.test/confirm-email?token=anon_rnd_confirm_456&amp;source=signup">Confirm Email</a></p>';
  assert.equal(
    extractVerificationLink('', html),
    'https://dashboard.render.example.test/confirm-email?token=anon_rnd_confirm_456&source=signup'
  );
});
test('extractOtpCode and extractVerificationLink handle GitLab verification code and email confirmation emails', () => {
  const otp = extractOtpCode(
    'Verify your identity',
    'Hello, Alex Example!\n\nHelp us protect your account. Before you sign in, we need to verify your identity. Enter the following code on the sign-in page:\n\n730194\n\nThis code expires in 60 minutes. If you have not recently tried to sign in, change your password.'
  );
  assert.equal(otp, '730194');

  const html =
    '<p>Welcome, Alex Example!</p>' +
    '<p>Thank you for creating an account. Click the link below to confirm your email address.</p>' +
    '<p><a href="https://gitlab.example.test/users/confirmation?confirmation_token=anon_gl_tok_9f3k">Confirm your email address</a></p>' +
    '<p><a href="https://gitlab.example.test/-/profile/notifications">Manage email notifications</a></p>';
  assert.equal(
    extractVerificationLink('', html),
    'https://gitlab.example.test/users/confirmation?confirmation_token=anon_gl_tok_9f3k'
  );
});

test('extractOtpCode handles Bitbucket 6-digit login verification code emails', () => {
  const plain = extractOtpCode(
    'Your Bitbucket verification code',
    'Hi Alex,\n\nUse this verification code to log in to Bitbucket: 284617\n\nThe code expires in 10 minutes. If you did not try to log in, you can ignore this email.'
  );
  assert.equal(plain, '284617');

  const htmlOnly = extractOtpCode(
    'Log in to Bitbucket',
    '',
    '<p>Here is your Bitbucket login code:</p><p style="font-size:24px"><strong>509 316</strong></p><p>It expires in 10 minutes.</p>'
  );
  assert.equal(htmlOnly, '509316');
});

test('extractOtpCode handles Atlassian 6-digit and 8-character login verification codes (plain text and HTML)', () => {
  const sixDigitHtml = extractOtpCode(
    'Verify your email for Atlassian',
    '',
    '<p>Hi there,</p><p>Use the verification code below to log in to your Atlassian account.</p><p><strong>861042</strong></p><p>This code expires in 10 minutes.</p>'
  );
  assert.equal(sixDigitHtml, '861042');

  const eightCharPlain = extractOtpCode(
    'Your Atlassian login verification code',
    'Hi there,\n\nYour verification code is: Q7XK2M9P\n\nEnter it on the log in screen. It expires in 10 minutes.'
  );
  assert.equal(eightCharPlain, 'Q7XK2M9P');

  const eightCharHtml = extractOtpCode(
    'Log in to Atlassian',
    '',
    '<p>Enter this verification code to log in:</p><p><strong>K4RT8ZWQ</strong></p><p>The code expires in 10 minutes.</p>'
  );
  assert.equal(eightCharHtml, 'K4RT8ZWQ');

  // A promo code is not a login code, even when it has the same shape.
  assert.equal(
    extractOtpCode('Holiday sale', 'Save 20% this week. Use the code: SUMMER20 at checkout.'),
    null
  );
  assert.equal(
    extractOtpCode('Your order has shipped', 'Thanks for your order.\n\nTRACKING\n\nWe will email you when it arrives.'),
    null
  );
});

test('extractOtpCode and extractVerificationLink handle Okta one-time verification code and passwordless sign-in emails', () => {
  const otp = extractOtpCode(
    'One-time verification code',
    'Hi Alex,\n\nYou have requested an email verification code to sign in to your Okta account. Your one-time verification code is 395027.\n\nThis code expires in 5 minutes.'
  );
  assert.equal(otp, '395027');

  const linkText = `
    Sign in to Okta
    Click the button below to sign in. This link expires in 5 minutes.
    https://acme.okta.example.test/email/verify/anon_okta_00a1?token=anon_okta_tok_7c2e&type=signin
    Can't use the link? Enter a code instead: 395027
    Privacy policy: https://www.okta.example.test/privacy-policy
  `;
  assert.equal(
    extractVerificationLink(linkText),
    'https://acme.okta.example.test/email/verify/anon_okta_00a1?token=anon_okta_tok_7c2e&type=signin'
  );
  assert.equal(extractOtpCode('Sign in to Okta', linkText), '395027');
});
