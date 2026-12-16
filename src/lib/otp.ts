/**
 * OTP & verification link extraction plus defensive HTML sanitization.
 */

const HTML_ENTITY_MAP: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
};

function decodeHtmlEntitiesOnce(input: string): string {
  return input.replace(/&(nbsp|amp|lt|gt|quot|#39);/gi, (match, key: string) => {
    const mapped = HTML_ENTITY_MAP[key.toLowerCase()];
    return mapped ?? match;
  });
}

function isTagNameDelimiter(ch: string | undefined): boolean {
  return ch === undefined || ch === '>' || ch === '/' || /\s/.test(ch);
}

/**
 * Strips full `<tag ...>...</tag>` blocks using linear index scanning instead of
 * regex tag filters, handling whitespace or junk inside closing tags safely.
 */
function stripTagBlocks(html: string, tagNames: readonly string[], replacement: string): string {
  let current = html;
  for (let pass = 0; pass < 5; pass += 1) {
    const lower = current.toLowerCase();
    let changed = false;
    let cursor = 0;
    let out = '';

    while (cursor < current.length) {
      const lt = lower.indexOf('<', cursor);
      if (lt === -1) {
        out += current.slice(cursor);
        break;
      }

      let matchedTag: string | null = null;
      for (const tag of tagNames) {
        if (lower.startsWith(tag, lt + 1) && isTagNameDelimiter(lower[lt + 1 + tag.length])) {
          matchedTag = tag;
          break;
        }
      }

      if (!matchedTag) {
        out += current.slice(cursor, lt + 1);
        cursor = lt + 1;
        continue;
      }

      out += current.slice(cursor, lt) + replacement;
      changed = true;

      const openEnd = lower.indexOf('>', lt + 1 + matchedTag.length);
      if (openEnd === -1) {
        cursor = current.length;
        break;
      }

      // Scan forward for a matching `</tag ...>` closing tag
      const closePrefix = `</${matchedTag}`;
      let searchFrom = openEnd + 1;
      let closeEnd = -1;
      while (searchFrom < lower.length) {
        const closeStart = lower.indexOf(closePrefix, searchFrom);
        if (closeStart === -1) break;
        const afterName = closeStart + closePrefix.length;
        if (isTagNameDelimiter(lower[afterName])) {
          const gt = lower.indexOf('>', afterName);
          closeEnd = gt === -1 ? current.length : gt + 1;
          break;
        }
        searchFrom = afterName;
      }

      cursor = closeEnd === -1 ? openEnd + 1 : closeEnd;
    }

    current = out;
    if (!changed) break;
  }
  return current;
}

/**
 * Strips standalone/void dangerous tags (e.g. `<embed ...>`, `<meta ...>`) safely.
 */
function stripStandaloneTags(html: string, tagNames: readonly string[]): string {
  const lower = html.toLowerCase();
  let cursor = 0;
  let out = '';

  while (cursor < html.length) {
    const lt = lower.indexOf('<', cursor);
    if (lt === -1) {
      out += html.slice(cursor);
      break;
    }

    const isClosing = lower[lt + 1] === '/';
    const nameStart = isClosing ? lt + 2 : lt + 1;
    let matched = false;
    for (const tag of tagNames) {
      if (lower.startsWith(tag, nameStart) && isTagNameDelimiter(lower[nameStart + tag.length])) {
        matched = true;
        break;
      }
    }

    if (!matched) {
      out += html.slice(cursor, lt + 1);
      cursor = lt + 1;
      continue;
    }

    out += html.slice(cursor, lt);
    const gt = lower.indexOf('>', nameStart);
    cursor = gt === -1 ? html.length : gt + 1;
  }

  return out;
}

/**
 * Removes all remaining HTML tags linearly without regex backtracking.
 */
function stripAllTags(html: string): string {
  let out = '';
  let inTag = false;
  for (let i = 0; i < html.length; i += 1) {
    const ch = html[i];
    if (ch === '<') {
      inTag = true;
      out += ' ';
    } else if (ch === '>') {
      inTag = false;
    } else if (!inTag) {
      out += ch;
    }
  }
  return out;
}

export function stripHtmlToText(html: string): string {
  if (!html) return '';
  let text = stripTagBlocks(html, ['style', 'script'], ' ');
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])\s*>/gi, '\n');
  text = stripAllTags(text);
  text = decodeHtmlEntitiesOnce(text);
  return text
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const BLOCKED_CONTAINER_TAGS = ['script', 'iframe', 'object', 'applet', 'form'] as const;
const BLOCKED_STANDALONE_TAGS = [
  'embed',
  'base',
  'meta',
  'link',
  'input',
  'textarea',
  'button',
  'frame',
  'frameset',
] as const;

function replaceUntilStable(input: string, pattern: RegExp, replacement: string): string {
  let prev: string;
  let current = input;
  do {
    prev = current;
    current = current.replace(pattern, replacement);
  } while (current !== prev);
  return current;
}

export function sanitizeEmailHtml(html: string): string {
  if (!html) return '';
  let prev: string;
  let clean = html;
  do {
    prev = clean;
    clean = stripTagBlocks(clean, BLOCKED_CONTAINER_TAGS, '');
    clean = stripStandaloneTags(clean, BLOCKED_STANDALONE_TAGS);
    clean = replaceUntilStable(clean, /[\s/]on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, ' ');
    clean = replaceUntilStable(clean, /@import\s+[^;]{0,512};/gi, ' ');
    clean = replaceUntilStable(clean, /url\(\s*["']?\s*https?:\/\/[^)]{0,512}\)/gi, ' ');
    clean = replaceUntilStable(clean, /expression\s*\([^)]{0,512}\)/gi, ' ');
    clean = replaceUntilStable(
      clean,
      /(href|src|action|formaction)\s*=\s*(["'])\s*(?:javascript|vbscript|data\s*:\s*text\/html):[^"']{0,2048}\2/gi,
      '$1=$2#$2'
    );
  } while (clean !== prev);
  return clean;
}

function isLikelyYear(code: string): boolean {
  if (code.length !== 4) return false;
  const n = Number(code);
  return n >= 1990 && n <= 2035;
}

/** An 8-character code of uppercase letters and digits that holds at least one of each. */
function isMixedAlphanumericCode(code: string): boolean {
  return /^[A-Z0-9]{8}$/.test(code) && /[A-Z]/.test(code) && /\d/.test(code);
}

export function extractOtpCode(subject: string, bodyText: string, bodyHtml = ''): string | null {
  const plainBody = bodyText?.trim() ? bodyText : stripHtmlToText(bodyHtml);
  const combined = `${subject}\n${plainBody}`;

  // 1. Explicit OTP / verification keyword patterns (English & Indonesian, linear-time regex)
  const keywordPatterns: RegExp[] = [
    /(?:verification\s+code|security\s+code|one-time\s+(?:code|passcode|password|token|pin)|single[-\s]use\s+code|login\s+(?:code|token)|sign[-\s]?in\s+code|authentication\s+code|confirmation\s+code|your(?:\s+[a-z0-9-]{1,24})?\s+code|passcode|otp(?:\s+code)?|pin\s+code|kode\s+(?:verifikasi|otp|keamanan|masuk|login|konfirmasi))(?:[\s:=\-\u2013\u2014]{1,4}(?:is|are|adalah|yaitu|anda|your|berikut|ini)){0,3}[\s:=\-\u2013\u2014]{0,6}(?:G-)?(\d{3}[-\s]\d{3}|\d{4,8}|\d(?:[ \t]\d){3,7})\b/i,
    /\b(\d{3}[-\s]\d{3}|\d{4,8}|\d(?:[ \t]\d){3,7})\b[^\n]{0,40}(?:is\s+your\s+(?:[a-z0-9-]+\s+)?(?:verification|security|login|otp|confirmation)|expires\s+in|adalah\s+kode|berlaku\s+selama)/i,
  ];

  for (const regex of keywordPatterns) {
    const match = combined.match(regex);
    if (match?.[1]) {
      const normalized = match[1].replace(/[-\s]/g, '');
      if (!isLikelyYear(normalized)) {
        return normalized;
      }
    }
  }

  // 1b. Uppercase 3-3 alphanumeric codes (e.g., Slack workspace confirmation codes like ABC-123)
  if (/\b(?:confirmation|verification|security|workspace|sign[-\s]?in)\b/i.test(combined)) {
    const alphaMatch = plainBody.match(/(?:\bis|:)\s+([A-Z0-9]{3}-[A-Z0-9]{3})(?![A-Za-z0-9-])/);
    if (alphaMatch?.[1] && /[A-Z]/.test(alphaMatch[1]) && /\d/.test(alphaMatch[1])) {
      return alphaMatch[1].replace(/-/g, '');
    }
  }

  // 1c. Hyphenated multi-word login codes (e.g., Notion temporary login codes like coral-tiger-maple-stone)
  const wordCodeMatch = plainBody.match(
    /(?:temporary\s+login\s+code|login\s+code|sign[-\s]?in\s+code)(?:[\s:=\-\u2013\u2014]{1,4}(?:is|are)){0,2}[\s:=\-\u2013\u2014]{0,6}([a-z]{2,16}-[a-z]{2,16}-[a-z]{2,16}(?:-[a-z]{2,16})?)(?![a-zA-Z0-9-])/i
  );
  if (wordCodeMatch?.[1]) {
    return wordCodeMatch[1].toLowerCase();
  }

  // 1d. A code named a few words before a colon (e.g., Bitbucket "verification code to log in to Bitbucket: 284617",
  //     Okta "Enter a code instead: 395027", Atlassian "verification code is: Q7XK2M9P")
  //     A letter-and-digit code needs a verification/login/security/sign-in keyword, so a promo code after
  //     "Use the code:" is not taken for one.
  const colonMatch = plainBody.match(
    /\b(verification|login|security|sign[-\s]?in|a|the|this)\s+code\b[^\n:]{0,40}:[ \t]*(\d{3}[-\s]\d{3}|\d{4,8}|[A-Z0-9]{8})(?![A-Za-z0-9-])/i
  );
  if (colonMatch?.[2]) {
    const code = colonMatch[2].replace(/[-\s]/g, '');
    const genericKeyword = /^(?:a|the|this)$/i.test(colonMatch[1]);
    if (/^\d+$/.test(code) ? !isLikelyYear(code) : !genericKeyword && isMixedAlphanumericCode(code)) {
      return code;
    }
  }

  // 2. 6-digit or 3-3 hyphenated code in the subject line
  const subjectSix = subject.match(/\b(\d{3}[-\s]\d{3}|\d{6})\b/);
  if (subjectSix?.[1]) {
    return subjectSix[1].replace(/[-\s]/g, '');
  }

  // 3. Standalone line containing 4-8 digits (common in transactional OTP templates)
  const standaloneLine = plainBody.match(/^\s*(?:G-)?(\d{3}[-\s]\d{3}|\d{4,8}|\d(?:[ \t]\d){3,7})\s*$/m);
  if (standaloneLine?.[1]) {
    const normalized = standaloneLine[1].replace(/[-\s]/g, '');
    if (!isLikelyYear(normalized)) {
      return normalized;
    }
  }

  // 4. Standalone line holding an 8-character uppercase alphanumeric code (e.g., Atlassian login codes),
  //    only when the email talks about a code
  if (/\b(?:verification|login|security|sign[-\s]?in)\s+code\b/i.test(combined)) {
    const alnumLine = plainBody.match(/^\s*([A-Z0-9]{8})\s*$/m);
    if (alnumLine?.[1] && isMixedAlphanumericCode(alnumLine[1])) {
      return alnumLine[1];
    }
  }

  return null;
}

export function extractVerificationLink(bodyText: string, bodyHtml = ''): string | null {
  const sources = [bodyText || '', bodyHtml || ''];
  const urlRegex = /https?:\/\/[^\s"'<>()]+/gi;
  const priorityKeywords = /(verify|login|signin|sign-in|magic|confirm|auth|token|activate|callback|reset)/i;
  const ignoredDomains = /(unsubscribe|privacy|terms|twitter\.com|x\.com|facebook\.com|instagram\.com|linkedin\.com)/i;

  let fallbackUrl: string | null = null;
  for (const src of sources) {
    const matches = src.match(urlRegex) || [];
    for (const raw of matches) {
      // HTML href attributes encode `&` as `&amp;`; decode so multi-parameter links stay valid.
      const clean = decodeHtmlEntitiesOnce(raw).replace(/[.,;!?]+$/, '');
      if (ignoredDomains.test(clean)) {
        continue;
      }
      if (priorityKeywords.test(clean)) {
        return clean;
      }
      if (!fallbackUrl && clean.length > 24) {
        fallbackUrl = clean;
      }
    }
  }
  return fallbackUrl;
}

export function buildPreview(bodyText: string, bodyHtml: string, maxLength = 128): string {
  const raw = (bodyText?.trim() ? bodyText : stripHtmlToText(bodyHtml))
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return 'No message preview available.';
  if (raw.length <= maxLength) return raw;
  return `${raw.slice(0, maxLength - 1).trimEnd()}…`;
}