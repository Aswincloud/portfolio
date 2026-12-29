/**
 * @file contactApi.test.js
 * @author Aswin
 * @copyright © 2025 Aswin. All rights reserved.
 * @description Tests for the hardening applied to POST /api/contact.
 *
 * These exercise the Worker's exported helpers and route handler directly against
 * real Request/Response objects. The point of each test is a specific attack or
 * leak the hardening exists to stop, so a regression fails loudly rather than
 * quietly widening the endpoint again.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  ALLOWED_ORIGIN_PATTERNS,
  LIMITS,
  escapeHtml,
  redactEmail,
  resolveAllowedOrigin,
  createEmailHTML,
  createAutoReplyHTML,
  handleApiRoutes,
  handleContactForm,
  isForeignOrigin,
  readBodyCapped,
  MAX_BODY_BYTES,
  formatTimestamp,
  excerptOf,
  plainText,
  RESEND_TIMEOUT_MS,
  recipientKey,
  looksLikeLink,
  autoReplyContent,
} from '../../worker.js';
import worker from '../../worker.js';

/**
 * Stub the Resend call for every test in this file.
 *
 * A submission that clears validation calls fetch('https://api.resend.com/emails'),
 * so without this the suite makes real outbound requests — which is slow, flaky, and
 * (with a real key in the environment) would send mail. The stub is installed globally
 * rather than per-test so a future test that forgets cannot silently start doing I/O;
 * `fetchMock` is available to assert on where nothing should have been sent.
 */
let fetchMock;
beforeEach(() => {
  // mockImplementation, not mockResolvedValue: a single Response instance shared across
  // both sends would have its body consumed by the first, and the second read throws
  // "Body has already been read". Each call gets its own.
  fetchMock = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(
      async () => new Response(JSON.stringify({ id: 'stub-email-id' }), { status: 200 })
    );
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** Silence the Worker's console output for tests that don't assert on it. */
const muteLogs = () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
};

// Stands in for the Worker's RESEND_API_KEY binding. Not a credential — fetch is
// stubbed above, so it is never sent anywhere; it only has to be non-empty, because the
// Worker refuses to call the provider without one.
const TEST_KEY = 'unit-test-placeholder';

/** A Worker-shaped env with a rate limiter that always allows. */
const allowingEnv = () => ({
  CONTACT_RATE_LIMIT: { limit: vi.fn(async () => ({ success: true })) },
  RESEND_API_KEY: TEST_KEY,
});

/** A Worker-shaped env with a rate limiter that always denies. */
const denyingEnv = () => ({
  CONTACT_RATE_LIMIT: { limit: vi.fn(async () => ({ success: false })) },
  RESEND_API_KEY: TEST_KEY,
});

const contactRequest = (body, headers = {}) =>
  new Request('https://aswincloud.com/api/contact', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const validSubmission = {
  name: 'Jane Doe',
  email: 'jane@example.com',
  message: 'Hello, I would like to talk about a project.',
};

describe('escapeHtml', () => {
  it('neutralises the characters that can open a tag or escape an attribute', () => {
    expect(escapeHtml('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(escapeHtml(`" onmouseover='x'`)).toBe('&quot; onmouseover=&#39;x&#39;');
  });

  it('escapes & first so existing entities cannot be reconstructed', () => {
    // If & were escaped last, `&lt;` typed by a visitor would survive as a real
    // tag delimiter after the other replacements ran.
    expect(escapeHtml('&lt;img&gt;')).toBe('&amp;lt;img&amp;gt;');
  });

  it('coerces non-strings rather than throwing', () => {
    expect(escapeHtml(undefined)).toBe('undefined');
    expect(escapeHtml(42)).toBe('42');
  });
});

describe('createEmailHTML', () => {
  it('does not emit visitor markup as live HTML', () => {
    const html = createEmailHTML(
      '<b>Bold</b>',
      'attacker@example.com',
      '<img src=x onerror=alert(1)>'
    );
    expect(html).not.toContain('<b>Bold</b>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;b&gt;Bold&lt;/b&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('percent-encodes the address in mailto: hrefs so extra headers cannot be injected', () => {
    // A bare escapeHtml would leave `?` and `&` intact, letting the address smuggle
    // a bcc/cc into the reply link that the recipient would send on a single click.
    const html = createEmailHTML(
      'Jane',
      'jane@example.com?bcc=leak@evil.example',
      'A perfectly normal message body.'
    );
    expect(html).not.toMatch(/href="mailto:[^"]*\?bcc=/);
    expect(html).toContain('%3Fbcc%3Dleak%40evil.example');
  });

  it('keeps intended line breaks while escaping the surrounding text', () => {
    const html = createEmailHTML('Jane', 'jane@example.com', 'line one\n<b>line two</b>');
    expect(html).toContain('line one<br>&lt;b&gt;line two&lt;/b&gt;');
  });
});

describe('createAutoReplyHTML', () => {
  it('escapes the name in a message delivered to an address the caller chose', () => {
    const html = createAutoReplyHTML('<script>x</script>', 'A normal message body here.');
    expect(html).not.toContain('<script>x</script>');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
  });

  it('truncates before escaping so an entity is never cut in half', () => {
    // 99 chars, then a character that expands to a 5-char entity. Truncating after
    // escaping would slice `&quot;` mid-entity and emit `&quo` as literal text.
    const message = `${'a'.repeat(99)}"tail`;
    const html = createAutoReplyHTML('Jane', message);
    expect(html).toContain(`${'a'.repeat(99)}&quot;...`);
    expect(html).not.toMatch(/&quo[^t]/);
  });

  it('leaves short messages unabridged', () => {
    const html = createAutoReplyHTML('Jane', 'Short message.');
    expect(html).toContain('Short message.');
    expect(html).not.toContain('...');
  });
});

describe('redactEmail', () => {
  it('keeps the domain and shape but not the local part', () => {
    expect(redactEmail('someone@example.com')).toBe('s*****e@example.com');
  });

  it('handles local parts too short to partially mask', () => {
    expect(redactEmail('ab@example.com')).toBe('a*@example.com');
  });

  it('refuses to echo anything that is not an address', () => {
    expect(redactEmail('not-an-email')).toBe('[redacted]');
    expect(redactEmail('@example.com')).toBe('[redacted]');
    expect(redactEmail(undefined)).toBe('[redacted]');
  });

  it('never returns the input verbatim for a real address', () => {
    const address = 'contact.person@somewhere.co.uk';
    expect(redactEmail(address)).not.toBe(address);
    expect(redactEmail(address)).toContain('@somewhere.co.uk');
  });
});

describe('resolveAllowedOrigin', () => {
  const withOrigin = origin =>
    new Request('https://aswincloud.com/api/contact', {
      method: 'POST',
      headers: origin ? { Origin: origin } : {},
    });

  it.each([
    'https://aswincloud.com',
    'https://www.aswincloud.com',
    'https://aswin-portfolio.workers.dev',
    'https://preview-123.aswin-portfolio.workers.dev',
    'http://localhost:3000',
    'http://127.0.0.1:4173',
  ])('allows %s', origin => {
    expect(resolveAllowedOrigin(withOrigin(origin))).toBe(origin);
  });

  it.each([
    'https://evil.example',
    'https://aswincloud.com.evil.example',
    'http://aswincloud.com',
    'https://evil-aswincloud.com',
    'https://sub.aswincloud.com',
    'https://aswin-portfolio.workers.dev.evil.example',
    'null',
  ])('denies %s', origin => {
    expect(resolveAllowedOrigin(withOrigin(origin))).toBeNull();
  });

  it('returns null when no Origin header is present', () => {
    expect(resolveAllowedOrigin(withOrigin(null))).toBeNull();
  });

  it('anchors every pattern at both ends', () => {
    // An unanchored pattern is the classic way this check gets bypassed, so assert
    // on the regex sources rather than trusting the cases above to cover it.
    for (const pattern of ALLOWED_ORIGIN_PATTERNS) {
      expect(pattern.source.startsWith('^')).toBe(true);
      expect(pattern.source.endsWith('$')).toBe(true);
    }
  });
});

describe('CORS on API responses', () => {
  it('echoes an allowed origin and varies on Origin', async () => {
    const request = new Request('https://aswincloud.com/api/health', {
      method: 'GET',
      headers: { Origin: 'https://aswincloud.com' },
    });
    const response = await handleApiRoutes('/api/health', request, {});
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://aswincloud.com');
    expect(response.headers.get('Vary')).toContain('Origin');
  });

  it('sends no Access-Control-Allow-Origin for a foreign origin', async () => {
    const request = new Request('https://aswincloud.com/api/health', {
      method: 'GET',
      headers: { Origin: 'https://evil.example' },
    });
    const response = await handleApiRoutes('/api/health', request, {});
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
    // Still 200 — the browser, not the Worker, enforces the denial. What matters is
    // that the attacker's page cannot read the body.
    expect(response.status).toBe(200);
    expect(response.headers.get('Vary')).toContain('Origin');
  });

  it('never answers with the wildcard origin', async () => {
    for (const origin of ['https://aswincloud.com', 'https://evil.example']) {
      const request = new Request('https://aswincloud.com/api/health', {
        method: 'GET',
        headers: { Origin: origin },
      });
      const response = await handleApiRoutes('/api/health', request, {});
      expect(response.headers.get('Access-Control-Allow-Origin')).not.toBe('*');
    }
  });

  it('refuses to preflight a foreign origin', async () => {
    const request = new Request('https://aswincloud.com/api/contact', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    });
    const response = await handleApiRoutes('/api/contact', request, {});
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(response.headers.get('Access-Control-Max-Age')).toBeNull();
  });

  it('preflights an allowed origin with the methods it may use', async () => {
    const request = new Request('https://aswincloud.com/api/contact', {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:3000' },
    });
    const response = await handleApiRoutes('/api/contact', request, {});
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:3000');
    expect(response.headers.get('Access-Control-Allow-Methods')).toContain('POST');
    expect(response.headers.get('Access-Control-Max-Age')).toBe('86400');
  });
});

describe('contact form validation', () => {
  it('rejects a missing field', async () => {
    const response = await handleContactForm(
      contactRequest({ name: 'Jane', email: 'jane@example.com' }),
      allowingEnv()
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ success: false });
  });

  it('rejects a malformed address', async () => {
    const response = await handleContactForm(
      contactRequest({ ...validSubmission, email: 'not-an-email' }),
      allowingEnv()
    );
    expect(response.status).toBe(400);
  });

  it('rejects an address longer than the RFC 5321 forward-path limit', async () => {
    const email = `${'a'.repeat(LIMITS.email.max)}@example.com`;
    const response = await handleContactForm(
      contactRequest({ ...validSubmission, email }),
      allowingEnv()
    );
    expect(response.status).toBe(400);
  });

  it('bounds the name so it cannot be used as an unbounded payload', async () => {
    for (const name of ['a', 'a'.repeat(LIMITS.name.max + 1)]) {
      const response = await handleContactForm(
        contactRequest({ ...validSubmission, name }),
        allowingEnv()
      );
      expect(response.status).toBe(400);
    }
  });

  it('bounds the message at both ends', async () => {
    for (const message of ['too short', 'a'.repeat(LIMITS.message.max + 1)]) {
      const response = await handleContactForm(
        contactRequest({ ...validSubmission, message }),
        allowingEnv()
      );
      expect(response.status).toBe(400);
    }
  });

  it('does not consume rate-limit quota on invalid input', async () => {
    // Otherwise a bot could exhaust a shared-NAT visitor's quota with junk requests.
    const env = allowingEnv();
    await handleContactForm(contactRequest({ name: '', email: '', message: '' }), env);
    expect(env.CONTACT_RATE_LIMIT.limit).not.toHaveBeenCalled();
  });

  // JSON lets the caller choose the type. `!value` only rejects the falsy ones, so a
  // number/object/array is truthy, has no `.length`, and every `undefined < min` and
  // `undefined > max` comparison below it reads false — the bounds pass by default.
  // Each of these cleared validation entirely before the type check.
  it.each([
    ['a number', { name: 12345 }],
    ['an object', { name: { toString: () => 'x' } }],
    ['an array', { name: ['Jane', 'Doe'] }],
    ['a boolean', { message: true }],
    ['a number for the message', { message: 42 }],
    // RegExp.test stringifies, so this satisfies the email pattern by coercion.
    ['an array for the email', { email: ['jane@example.com'] }],
    ['null', { name: null }],
    ['a nested payload', { message: { text: 'hello there, this is long enough' } }],
  ])('rejects %s in place of a string field', async (_label, override) => {
    const response = await handleContactForm(
      contactRequest({ ...validSubmission, ...override }),
      allowingEnv()
    );
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['name', { name: '   ' }],
    ['email', { email: '   ' }],
    ['message', { message: '          ' }],
  ])('rejects a whitespace-only %s', async (_label, override) => {
    const response = await handleContactForm(
      contactRequest({ ...validSubmission, ...override }),
      allowingEnv()
    );
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('measures the bounds against the trimmed value, not the padding', async () => {
    // `'  a  '` is 5 characters but one letter. Counting the padding would admit a name
    // that fails the minimum it exists to enforce.
    const response = await handleContactForm(
      contactRequest({ ...validSubmission, name: `  ${'a'} ` }),
      allowingEnv()
    );
    expect(response.status).toBe(400);
  });

  it('accepts a padded address and sends to the trimmed one', async () => {
    // The regex forbids whitespace, so an untrimmed '  jane@example.com  ' would 400 on a
    // perfectly valid address. Validating the trimmed value means the address that passes
    // is also the address Resend receives.
    muteLogs();
    const response = await handleContactForm(
      contactRequest({ ...validSubmission, email: '  jane@example.com  ' }),
      allowingEnv()
    );
    expect(response.status).toBe(200);
    const recipients = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).to[0]);
    expect(recipients).toContain('jane@example.com');
    for (const to of recipients) expect(to).not.toMatch(/^\s|\s$/);
  });

  it('does not carry padding into the delivered email body', async () => {
    muteLogs();
    await handleContactForm(
      contactRequest({ ...validSubmission, name: '  Jane Doe  ' }),
      allowingEnv()
    );
    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).html);
    expect(bodies.join('')).not.toContain('  Jane Doe  ');
    expect(bodies.join('')).toContain('Jane Doe');
  });
});

describe('cross-site submissions', () => {
  beforeEach(muteLogs);

  // CORS response headers stop a foreign page reading the answer; they do nothing to
  // stop the request being delivered and acted on. These pin the part that does.
  it.each(['https://evil.example', 'https://aswincloud.com.evil.example', 'null'])(
    'refuses a submission whose Origin is %s, sending nothing',
    async origin => {
      const env = allowingEnv();
      const response = await handleContactForm(
        contactRequest(validSubmission, { Origin: origin }),
        env
      );
      expect(response.status).toBe(403);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(env.CONTACT_RATE_LIMIT.limit).not.toHaveBeenCalled();
    }
  );

  it('refuses a request the browser marks cross-site even with no Origin header', async () => {
    const response = await handleContactForm(
      contactRequest(validSubmission, { 'Sec-Fetch-Site': 'cross-site' }),
      allowingEnv()
    );
    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['https://www.aswincloud.com', 'https://aswincloud.com', 'http://localhost:3000'])(
    'accepts the real form posting from %s',
    async origin => {
      const response = await handleContactForm(
        contactRequest(validSubmission, { Origin: origin, 'Sec-Fetch-Site': 'same-origin' }),
        allowingEnv()
      );
      expect(response.status).toBe(200);
    }
  );

  it('lets an allowlisted origin through even when the browser calls it cross-site', () => {
    // A preview deployment calling production: the allowlist is the authority.
    const request = contactRequest(validSubmission, {
      Origin: 'https://pr-12.aswin-portfolio.workers.dev',
      'Sec-Fetch-Site': 'cross-site',
    });
    expect(isForeignOrigin(request)).toBe(false);
  });

  it('accepts same-origin on a hostname the allowlist does not describe', () => {
    const request = new Request('https://abc123-aswin-portfolio.example.workers.dev/api/contact', {
      method: 'POST',
      headers: { Origin: 'https://abc123-aswin-portfolio.example.workers.dev' },
      body: '{}',
    });
    expect(isForeignOrigin(request)).toBe(false);
  });

  it('does not block non-browser clients, which send neither header', () => {
    expect(isForeignOrigin(contactRequest(validSubmission))).toBe(false);
  });

  it.each(['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data', ''])(
    'refuses a body sent as "%s" — the types a cross-site form can use without a preflight',
    async contentType => {
      const request = new Request('https://aswincloud.com/api/contact', {
        method: 'POST',
        headers: contentType ? { 'Content-Type': contentType } : {},
        body: new TextEncoder().encode(JSON.stringify(validSubmission)),
      });
      const response = await handleContactForm(request, allowingEnv());
      expect(response.status).toBe(415);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it('accepts application/json with a charset parameter', async () => {
    const response = await handleContactForm(
      contactRequest(validSubmission, { 'Content-Type': 'Application/JSON; charset=utf-8' }),
      allowingEnv()
    );
    expect(response.status).toBe(200);
  });
});

describe('request body handling', () => {
  beforeEach(muteLogs);

  const rawRequest = (body, headers = {}) =>
    new Request('https://aswincloud.com/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
    });

  it.each(['{not json', '', 'null', '[]', '"a string"', '42'])(
    'answers 400, not 500, when the body is %j',
    async body => {
      const env = allowingEnv();
      const response = await handleContactForm(rawRequest(body), env);
      expect(response.status).toBe(400);
      expect(env.CONTACT_RATE_LIMIT.limit).not.toHaveBeenCalled();
    }
  );

  it('answers 413 for a body past the cap without parsing or sending it', async () => {
    const oversized = JSON.stringify({ ...validSubmission, padding: 'x'.repeat(MAX_BODY_BYTES) });
    const response = await handleContactForm(rawRequest(oversized), allowingEnv());
    expect(response.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('trusts the declared Content-Length enough to refuse early', async () => {
    const request = rawRequest('{}', { 'Content-Length': String(MAX_BODY_BYTES + 1) });
    expect(await readBodyCapped(request)).toBeNull();
  });

  it('counts the stream itself, so an undeclared oversized body is still refused', async () => {
    // A chunked upload carries no Content-Length at all.
    const chunk = new TextEncoder().encode('x'.repeat(1024));
    let sent = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (sent++ < 64) controller.enqueue(chunk);
        else controller.close();
      },
    });
    const request = { headers: new Headers(), body };
    expect(await readBodyCapped(request)).toBeNull();
    // Cancelled at the cap rather than drained to the end.
    expect(sent).toBeLessThan(64);
  });

  it('reads a body at the cap intact, multi-byte characters included', async () => {
    const text = JSON.stringify({ message: 'héllo — 你好 👋' });
    expect(await readBodyCapped(rawRequest(text))).toBe(text);
  });

  it('keeps the largest legitimate submission under the cap', async () => {
    // Worst case: every character of every field needs a six-byte \uXXXX escape.
    const worstCase = JSON.stringify({
      name: '\u0001'.repeat(LIMITS.name.max),
      email: `${'a'.repeat(LIMITS.email.max - 6)}@b.co`,
      message: '\u0001'.repeat(LIMITS.message.max),
      company: '',
    });
    expect(new TextEncoder().encode(worstCase).byteLength).toBeLessThan(MAX_BODY_BYTES);
  });
});

describe('header-bound fields', () => {
  beforeEach(muteLogs);

  it('folds line breaks out of the name before it reaches the Subject line', async () => {
    await handleContactForm(
      contactRequest({ ...validSubmission, name: 'Jane\r\nBcc: someone@example.org' }),
      allowingEnv()
    );
    const subjects = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).subject);
    expect(subjects[0]).toBe('New Portfolio Contact from Jane Bcc: someone@example.org');
    for (const subject of subjects) expect(subject).not.toMatch(/[\r\n]/);
  });

  it('still requires a real name once control characters are folded away', async () => {
    const response = await handleContactForm(
      contactRequest({ ...validSubmission, name: '\n\t\r\n' }),
      allowingEnv()
    );
    expect(response.status).toBe(400);
  });

  it('rejects an address containing a control character', async () => {
    const response = await handleContactForm(
      contactRequest({ ...validSubmission, email: 'jane\u0000@example.com' }),
      allowingEnv()
    );
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('honeypot', () => {
  beforeEach(muteLogs);

  it('drops a submission with the honeypot filled, without sending anything', async () => {
    const response = await handleContactForm(
      contactRequest({ ...validSubmission, company: 'Acme Bots Inc' }),
      allowingEnv()
    );
    expect(response.status).toBe(200);
    // The real assertion: no email left the Worker.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not consume rate-limit quota on a trapped submission', async () => {
    const env = allowingEnv();
    await handleContactForm(contactRequest({ ...validSubmission, company: 'bot' }), env);
    expect(env.CONTACT_RATE_LIMIT.limit).not.toHaveBeenCalled();
  });

  it('is indistinguishable from a real success, so bots cannot detect it', async () => {
    const trapped = await handleContactForm(
      contactRequest({ ...validSubmission, company: 'bot' }),
      allowingEnv()
    );
    const real = await handleContactForm(contactRequest(validSubmission), allowingEnv());
    expect(trapped.status).toBe(real.status);
    expect(await trapped.json()).toEqual(await real.json());
  });

  it('ignores an empty or whitespace-only honeypot from a real visitor', async () => {
    // The field ships in every submission, so treating '' or a stray space as a hit
    // would reject everyone.
    for (const company of ['', '   ']) {
      fetchMock.mockClear();
      const response = await handleContactForm(
        contactRequest({ ...validSubmission, company }),
        allowingEnv()
      );
      expect(response.status).toBe(200);
      // Mail was actually sent, so this was treated as a genuine submission.
      expect(fetchMock).toHaveBeenCalled();
    }
  });

  it('treats a submission with no honeypot field at all as genuine', async () => {
    // Older cached copies of the bundle post without `company`.
    await handleContactForm(contactRequest(validSubmission), allowingEnv());
    expect(fetchMock).toHaveBeenCalled();
  });

  it('logs no IP, user-agent or submitted content when it fires', async () => {
    // The honeypot is a heuristic — autofill can trip it for a real person. Logging who
    // they are and what device they used writes the PII this change removes from the
    // success path, for someone who may have been misclassified.
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await handleContactForm(
      contactRequest(
        { ...validSubmission, company: 'Acme Bots Inc' },
        { 'CF-Connecting-IP': '203.0.113.42', 'user-agent': 'Mozilla/5.0 (BotHunter 9.9)' }
      ),
      allowingEnv()
    );
    const written = JSON.stringify(log.mock.calls);
    expect(written).toContain('Honeypot');
    for (const secret of [
      '203.0.113.42',
      'BotHunter',
      'Mozilla',
      validSubmission.email,
      validSubmission.name,
      validSubmission.message,
      'Acme Bots Inc',
    ]) {
      expect(written).not.toContain(secret);
    }
  });
});

describe('rate limiting', () => {
  beforeEach(muteLogs);

  it('answers 429 with Retry-After once the limit is hit', async () => {
    const response = await handleContactForm(contactRequest(validSubmission), denyingEnv());
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('60');
    await expect(response.json()).resolves.toMatchObject({ success: false });
  });

  it('sends no email when the limit is hit', async () => {
    // The whole point of the limit: cap outbound mail, not just the status code.
    await handleContactForm(contactRequest(validSubmission), denyingEnv());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keys the limit on the client IP, not the whole endpoint', async () => {
    const env = denyingEnv();
    await handleContactForm(
      contactRequest(validSubmission, { 'CF-Connecting-IP': '203.0.113.7' }),
      env
    );
    expect(env.CONTACT_RATE_LIMIT.limit).toHaveBeenCalledWith({ key: 'contact:203.0.113.7' });
  });

  describe('per recipient', () => {
    /** A limiter that allows every IP key and counts recipient keys against `max`. */
    const recipientCountingEnv = max => {
      const seen = new Map();
      return {
        RESEND_API_KEY: TEST_KEY,
        CONTACT_RATE_LIMIT: {
          limit: vi.fn(async ({ key }) => {
            if (!key.startsWith('contact-to:')) return { success: true };
            seen.set(key, (seen.get(key) ?? 0) + 1);
            return { success: seen.get(key) <= max };
          }),
        },
      };
    };
    const from = (ip, email) =>
      contactRequest({ ...validSubmission, email }, { 'CF-Connecting-IP': ip });

    it('stops one inbox being mailed from many addresses', async () => {
      // The gap a per-IP limit leaves: each client is under its own quota, and every
      // one of them names the same recipient for the auto-reply.
      const env = recipientCountingEnv(2);
      const statuses = [];
      for (const ip of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) {
        statuses.push((await handleContactForm(from(ip, 'victim@example.com'), env)).status);
      }
      expect(statuses).toEqual([200, 200, 429]);
      // Two accepted submissions, two emails each; the third sent nothing.
      expect(fetchMock).toHaveBeenCalledTimes(4);
    });

    it('counts differently-cased spellings of an address as the same inbox', async () => {
      const env = recipientCountingEnv(1);
      const first = await handleContactForm(from('198.51.100.1', 'Victim@Example.com'), env);
      const second = await handleContactForm(from('198.51.100.2', 'victim@example.com'), env);
      expect([first.status, second.status]).toEqual([200, 429]);
    });

    it('does not let one recipient being limited affect another', async () => {
      const env = recipientCountingEnv(1);
      await handleContactForm(from('198.51.100.1', 'first@example.com'), env);
      const other = await handleContactForm(from('198.51.100.1', 'second@example.com'), env);
      expect(other.status).toBe(200);
    });

    it('keys the limiter on a hash, never on the address itself', async () => {
      const env = recipientCountingEnv(5);
      await handleContactForm(from('198.51.100.1', 'jane.doe@example.com'), env);
      const keys = env.CONTACT_RATE_LIMIT.limit.mock.calls.map(([{ key }]) => key);
      expect(keys).toEqual(['contact:198.51.100.1', await recipientKey('jane.doe@example.com')]);
      expect(keys.join(' ')).not.toContain('jane.doe');
      expect(keys[1]).toMatch(/^contact-to:[0-9a-f]{64}$/);
    });

    it("does not spend the recipient's quota on a client that is already over its own", async () => {
      const env = denyingEnv();
      await handleContactForm(from('198.51.100.1', 'victim@example.com'), env);
      expect(env.CONTACT_RATE_LIMIT.limit).toHaveBeenCalledTimes(1);
    });

    it('logs the limited recipient redacted', async () => {
      const lines = [];
      vi.spyOn(console, 'warn').mockImplementation((...args) => lines.push(JSON.stringify(args)));
      const env = recipientCountingEnv(0);
      const response = await handleContactForm(from('198.51.100.1', 'victim@example.com'), env);
      expect(response.status).toBe(429);
      expect(response.headers.get('Retry-After')).toBe('60');
      expect(lines.join('\n')).toContain('"limit":"recipient"');
      expect(lines.join('\n')).not.toContain('victim@example.com');
    });
  });

  it('fails open when the binding is missing so a config regression cannot take the form down', async () => {
    const env = { RESEND_API_KEY: TEST_KEY };
    const response = await handleContactForm(contactRequest(validSubmission), env);
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalled();
  });

  it('fails open when the limiter itself throws', async () => {
    const env = {
      CONTACT_RATE_LIMIT: {
        limit: vi.fn(async () => {
          throw new Error('limiter unavailable');
        }),
      },
      RESEND_API_KEY: TEST_KEY,
    };
    const response = await handleContactForm(contactRequest(validSubmission), env);
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalled();
  });
});

describe('log hygiene', () => {
  it('never writes the submitter address or message body to the logs', async () => {
    const lines = [];
    const capture = (...args) =>
      lines.push(args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    vi.spyOn(console, 'log').mockImplementation(capture);
    vi.spyOn(console, 'warn').mockImplementation(capture);
    vi.spyOn(console, 'error').mockImplementation(capture);

    const secretMessage = 'Confidential-project-details-that-must-not-be-logged.';
    await handleContactForm(
      contactRequest({
        name: 'Jane Doe',
        email: 'jane.doe@example.com',
        message: secretMessage,
      }),
      allowingEnv()
    );

    const output = lines.join('\n');
    expect(output).not.toContain('jane.doe@example.com');
    expect(output).not.toContain(secretMessage);
    // The redacted form should still be there — the logs stay useful for support.
    expect(output).toContain('@example.com');
    expect(output).toContain(redactEmail('jane.doe@example.com'));
  });

  it('redacts the address when Resend rejects the send', async () => {
    // The error path used to log the raw payload and full address; make sure the
    // failure branch is held to the same standard as the success branch.
    const lines = [];
    const capture = (...args) =>
      lines.push(args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    vi.spyOn(console, 'log').mockImplementation(capture);
    vi.spyOn(console, 'error').mockImplementation(capture);
    // Fresh Response per call — see the note on the global stub.
    fetchMock.mockImplementation(async () => new Response('domain not verified', { status: 403 }));

    const response = await handleContactForm(
      contactRequest({ ...validSubmission, email: 'jane.doe@example.com' }),
      allowingEnv()
    );

    expect(response.status).toBe(502);
    const output = lines.join('\n');
    expect(output).not.toContain('jane.doe@example.com');
    expect(output).toContain('403');
  });
});

describe('delivery outcome', () => {
  beforeEach(muteLogs);

  /**
   * Both sends go to the same URL, so route by payload: `to` is contact@aswincloud.com
   * for the notification and the visitor's address for the auto-reply.
   */
  const routeResend = ({ notification, autoReply }) => {
    fetchMock.mockImplementation(async (_url, init) => {
      const { to } = JSON.parse(init.body);
      const outcome = to[0] === 'contact@aswincloud.com' ? notification : autoReply;
      return outcome === 'ok'
        ? new Response(JSON.stringify({ id: 'stub-email-id' }), { status: 200 })
        : new Response('rejected by provider', { status: 422 });
    });
  };

  it('reports success when both emails are sent', async () => {
    routeResend({ notification: 'ok', autoReply: 'ok' });
    const response = await handleContactForm(contactRequest(validSubmission), allowingEnv());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true, delivered: true });
  });

  // The bug this suite exists for: the message reached nobody, and the caller was told
  // it had been sent.
  it('reports failure when the notification email could not be sent', async () => {
    routeResend({ notification: 'fail', autoReply: 'ok' });
    const response = await handleContactForm(contactRequest(validSubmission), allowingEnv());

    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body).toMatchObject({ success: false, delivered: false });
    // The client shows a mailto fallback, so the address has to be in the copy.
    expect(body.message).toContain('contact@aswincloud.com');
  });

  it('still reports success when only the courtesy auto-reply fails', async () => {
    // The submission did arrive. Telling the visitor it failed would be false and
    // would prompt a duplicate.
    routeResend({ notification: 'ok', autoReply: 'fail' });
    const response = await handleContactForm(contactRequest(validSubmission), allowingEnv());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true, delivered: true });
  });

  it('attempts the auto-reply even when the notification fails', async () => {
    // allSettled, not all: a short-circuit here would drop a send that might succeed.
    routeResend({ notification: 'fail', autoReply: 'ok' });
    await handleContactForm(contactRequest(validSubmission), allowingEnv());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports failure when the transport itself throws', async () => {
    fetchMock.mockRejectedValue(new TypeError('network unreachable'));
    const response = await handleContactForm(contactRequest(validSubmission), allowingEnv());
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toMatchObject({ success: false, delivered: false });
  });

  it('gives the honeypot a response byte-identical to a real success', async () => {
    // Any difference in shape — including the new `delivered` field — would tell a bot
    // it had been detected.
    routeResend({ notification: 'ok', autoReply: 'ok' });
    const real = await handleContactForm(contactRequest(validSubmission), allowingEnv());
    const trapped = await handleContactForm(
      contactRequest({ ...validSubmission, company: 'AcmeBot' }),
      allowingEnv()
    );

    expect(trapped.status).toBe(real.status);
    expect(await trapped.text()).toBe(await real.text());
  });
});

describe('formatTimestamp', () => {
  const when = new Date('2026-01-02T21:40:00Z');

  it('names the month and the zone, so the date cannot be misread', () => {
    // Was toLocaleString(): "1/2/2026, 9:40:00 PM" — UTC, US order, and no label.
    const text = formatTimestamp(when);
    expect(text).toContain('2 Jan 2026');
    expect(text).toContain('21:40');
    expect(text).toContain('UTC');
  });

  it("formats in the requested zone for the owner's notification", () => {
    // 21:40 UTC on the 2nd is 03:10 on the 3rd in India (UTC+5:30).
    const text = formatTimestamp(when, 'Asia/Kolkata');
    expect(text).toContain('3 Jan 2026');
    expect(text).toContain('03:10');
    expect(text).not.toContain('UTC');
  });

  it('is what both email bodies carry', () => {
    vi.useFakeTimers({ now: when });
    try {
      expect(createAutoReplyHTML('Jane', 'Hello there')).toContain(formatTimestamp(when));
      expect(createEmailHTML('Jane', 'jane@example.com', 'Hello there')).toContain(
        formatTimestamp(when, 'Asia/Kolkata')
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('excerptOf', () => {
  it('leaves a short message alone', () => {
    expect(excerptOf('Hello')).toBe('Hello');
    expect(excerptOf('x'.repeat(100))).toBe('x'.repeat(100));
  });

  it('truncates a long one and says so', () => {
    expect(excerptOf('x'.repeat(101))).toBe(`${'x'.repeat(100)}...`);
  });

  it('never cuts an emoji in half', () => {
    // 99 letters then an emoji: UTF-16 unit 100 is the first half of the pair, so
    // slice(0, 100) ended the excerpt on a lone surrogate.
    const excerpt = excerptOf(`${'x'.repeat(99)}😀 and the rest of the message`);
    expect(excerpt).toBe(`${'x'.repeat(99)}😀...`);
    expect(excerpt.isWellFormed()).toBe(true);
  });

  it('tolerates a missing message', () => {
    expect(excerptOf(undefined)).toBe('');
  });
});

describe('plainText', () => {
  it('removes the indentation the template literal needed', () => {
    expect(
      plainText(`
        Hi Jane,

        Thanks.
      `)
    ).toBe('Hi Jane,\n\nThanks.');
  });
});

describe('outbound email requests', () => {
  beforeEach(muteLogs);

  /** The two Resend payloads of one accepted submission, keyed by purpose. */
  const sendAndCapture = async (submission = validSubmission, env = allowingEnv()) => {
    const response = await handleContactForm(contactRequest(submission), env);
    const payloads = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
    return {
      response,
      notification: payloads.find(payload => payload.to[0] === 'contact@aswincloud.com'),
      autoReply: payloads.find(payload => payload.to[0] !== 'contact@aswincloud.com'),
    };
  };

  it("sets the notification's Reply-To to the visitor", async () => {
    // Without it, Reply in the mail client answered contact@aswincloud.com — the
    // site's own mailbox — and the visitor never heard back.
    const { notification } = await sendAndCapture({
      ...validSubmission,
      email: '  jane@example.com  ',
    });
    expect(notification.reply_to).toBe('jane@example.com');
  });

  it('leaves Reply-To off the auto-reply', async () => {
    // That one is already addressed to the visitor; a reply to it should not be
    // pointed anywhere a submitter chose.
    const { autoReply } = await sendAndCapture();
    expect(autoReply).not.toHaveProperty('reply_to');
  });

  it('sends plain-text parts without source-code indentation', async () => {
    const { notification, autoReply } = await sendAndCapture();
    expect(autoReply.text.startsWith('Hi Jane Doe,')).toBe(true);
    expect(notification.text.startsWith('New Portfolio Contact Form Submission')).toBe(true);
    for (const line of [...autoReply.text.split('\n'), ...notification.text.split('\n')]) {
      expect(line).toBe(line.trimStart());
    }
  });

  it("keeps the visitor's own line breaks and indentation in the notification", async () => {
    const message = 'Steps:\n    1. profile it\n    2. fix the slow part';
    const { notification } = await sendAndCapture({ ...validSubmission, message });
    expect(notification.text).toContain(`Message:\n${message}\n\nReply to: jane@example.com`);
  });

  it('bounds how long it waits for the provider', async () => {
    await sendAndCapture();
    for (const [, init] of fetchMock.mock.calls) {
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
    expect(RESEND_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
  });

  it('reports a provider timeout as an undelivered message, not a crash', async () => {
    fetchMock.mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError'));
    const { response } = await sendAndCapture();
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toMatchObject({ success: false, delivered: false });
  });

  it('does not call the provider at all when no API key is configured', async () => {
    // It used to send the request anyway with a made-up key: a certain 401, after
    // handing the visitor's details to a third party for nothing.
    const env = allowingEnv();
    delete env.RESEND_API_KEY;
    const { response } = await sendAndCapture(validSubmission, env);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body).toMatchObject({ success: false, delivered: false });
    expect(body.message).toContain('contact@aswincloud.com');
  });

  it('still skips the provider on preview deployments, key or no key', async () => {
    const request = new Request('https://pr-12-aswin-portfolio.example.workers.dev/api/contact', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        host: 'pr-12-aswin-portfolio.example.workers.dev',
      },
      body: JSON.stringify(validSubmission),
    });
    const response = await handleContactForm(request, {});
    expect(fetchMock).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
  });
});

describe('what the auto-reply repeats back', () => {
  beforeEach(muteLogs);

  // The auto-reply goes to whatever address the submitter typed, from this domain.
  // Anything it quotes is text a stranger can have delivered under the site's name.

  it('recognises the forms a mail client turns into a link', () => {
    for (const text of [
      'see https://example.test/offer',
      'HTTP://EXAMPLE.TEST',
      'www.example.test',
      'visit example.test today',
      'write to someone@example.test',
      // Full-width stop and solidus: rendered, and linked, like their ASCII forms.
      'example．test',
      'https:／／example',
    ]) {
      expect(looksLikeLink(text), text).toBe(true);
    }
  });

  it('leaves ordinary names and sentences alone', () => {
    for (const text of [
      'Jane Doe',
      'J. R. R. Tolkien',
      "Zoë O'Brien-Smith",
      'Hello, I would like to talk about a project.',
      'Budget is 3.5k, e.g. for a landing page. Thanks!',
      `${'a'.repeat(100)}...`,
      '',
      null,
      undefined,
    ]) {
      expect(looksLikeLink(text), String(text)).toBe(false);
    }
  });

  it('answers in linear time on input built to make a pattern backtrack', () => {
    const started = performance.now();
    looksLikeLink(`${'a.'.repeat(50_000)}!`);
    looksLikeLink(`${'www'.repeat(50_000)}`);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('greets by name and quotes the message when neither looks like a link', () => {
    expect(autoReplyContent('Jane Doe', 'Short message.')).toEqual({
      greetingName: 'Jane Doe',
      excerpt: 'Short message.',
    });
  });

  it('does not repeat a name that looks like a link', () => {
    const html = createAutoReplyHTML('Claim at example.test/win', 'A normal message body here.');
    expect(html).toContain('Hi there,');
    expect(html).not.toContain('example.test');
    expect(html).toContain('A normal message body here.');
  });

  it('does not quote an excerpt that looks like a link', () => {
    const html = createAutoReplyHTML('Jane', 'Go to https://example.test/win right now');
    expect(html).toContain('Hi Jane,');
    expect(html).not.toContain('example.test');
    // The block itself stays, with its timestamp, so the email still reads whole.
    expect(html).toContain('Submitted on:');
    expect(html).not.toContain('""');
  });

  it('judges the excerpt that would be quoted, not text past the cut', () => {
    const message = `${'Plain words only. '.repeat(8)}https://example.test`;
    const { excerpt } = autoReplyContent('Jane', message);
    expect(excerpt).not.toBeNull();
    expect(excerpt).not.toContain('example');
  });

  it('applies to both parts of the auto-reply, and leaves the notification complete', async () => {
    const submission = {
      name: 'Prize at example.test',
      email: 'jane@example.com',
      message: 'Collect it from https://example.test/win before midnight.',
    };
    await handleContactForm(contactRequest(submission), allowingEnv());
    const payloads = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
    const notification = payloads.find(payload => payload.to[0] === 'contact@aswincloud.com');
    const autoReply = payloads.find(payload => payload.to[0] !== 'contact@aswincloud.com');

    expect(autoReply.text.startsWith('Hi there,')).toBe(true);
    expect(autoReply.text).not.toContain('example.test');
    expect(autoReply.html).not.toContain('example.test');

    // The owner still sees exactly what was sent.
    expect(notification.text).toContain(submission.name);
    expect(notification.text).toContain(submission.message);
    expect(notification.subject).toContain(submission.name);
  });
});

describe('email validation order', () => {
  beforeEach(muteLogs);

  it('refuses an over-long address without running any pattern over it', async () => {
    // Shaped to be slow for the address pattern: one long dotted run, then a second
    // "@" that makes every candidate split fail. Sized to fit under the body cap.
    // Asserted on what was matched rather than on a stopwatch, so it cannot flake.
    const email = `a@${'a.'.repeat(6000)}@`;
    const matched = vi.spyOn(RegExp.prototype, 'test');
    const response = await handleContactForm(
      contactRequest({ ...validSubmission, email }),
      allowingEnv()
    );
    const sawTheAddress = matched.mock.calls.some(([input]) => input === email);
    matched.mockRestore();

    expect(response.status).toBe(400);
    expect((await response.json()).message).toBe('Invalid email address');
    expect(sawTheAddress).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('API responses', () => {
  beforeEach(muteLogs);

  const call = (path, init) =>
    worker.fetch(new Request(`https://aswincloud.com${path}`, init), allowingEnv());

  it('answers 405 with Allow when an endpoint is asked with the wrong method', async () => {
    const contact = await call('/api/contact');
    expect(contact.status).toBe(405);
    expect(contact.headers.get('Allow')).toBe('POST, OPTIONS');
    expect(await contact.json()).toEqual({ success: false, message: 'Method not allowed' });

    const health = await call('/api/health', { method: 'POST' });
    expect(health.status).toBe(405);
    expect(health.headers.get('Allow')).toBe('GET, OPTIONS');
  });

  it('sends nothing and spends no quota on a wrong-method request', async () => {
    const env = allowingEnv();
    await worker.fetch(
      new Request('https://aswincloud.com/api/contact', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validSubmission),
      }),
      env
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(env.CONTACT_RATE_LIMIT.limit).not.toHaveBeenCalled();
  });

  it('still answers 404 for a path that is not an endpoint', async () => {
    expect((await call('/api/nope')).status).toBe(404);
    // Inherited object keys are not endpoints.
    expect((await call('/api/constructor')).status).toBe(404);
  });

  it('marks every API response uncacheable, alongside the security headers', async () => {
    const responses = [
      await call('/api/health'),
      await call('/api/contact'),
      await call('/api/nope'),
      await call('/api/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validSubmission),
      }),
    ];
    for (const response of responses) {
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    }
  });
});
