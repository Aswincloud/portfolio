# Contact Form Setup

The contact form posts JSON to `POST /api/contact`, which is handled by the
Cloudflare Worker in [`worker.js`](../worker.js). The Worker validates the
submission and sends two emails through [Resend](https://resend.com): a
notification to `contact@aswincloud.com` and an auto-reply to the visitor.

There is no separate backend server. (Earlier versions of this guide described
an Express + Nodemailer server on port 3001; that was removed when the API moved
into the Worker.)

## How it works

| Step | Where | What happens |
| --- | --- | --- |
| Validate in the browser | `src/components/sections/ContactSection.jsx` | Field-level checks against the shared limits in `src/data/contactLimits.js` |
| Origin check | `worker.js` → `isForeignOrigin` | Submissions initiated by another site are refused (403) |
| Content type and size | `worker.js` → `handleContactForm` | Body must be `application/json` (415) and under 16 KB (413) |
| Honeypot | `worker.js` | A filled `company` field is silently dropped with a normal-looking 200 |
| Validate again | `worker.js` | Same limits as the browser; a rejection is a 400 |
| Rate limit | `wrangler.toml` → `CONTACT_RATE_LIMIT` | 5 per minute per IP; over the limit is a 429 with `Retry-After` |
| Send | `worker.js` → `sendEmail` | Notification + auto-reply via Resend; a failed notification is a 502 |
| Auto-reply content | `worker.js` → `autoReplyContent` | The auto-reply greets by name and quotes the first 100 characters — unless either looks like a link, in which case that part is left out. The notification always carries the full submission |

The form maps those responses to four visible outcomes: sent, "please check"
(400), "too many messages, wait a minute" (429), and "wasn't sent" with a
pre-filled `mailto:` fallback (everything else, including network errors).

Other methods on `/api/contact` or `/api/health` get a 405 with an `Allow`
header, and every `/api/*` response is sent `Cache-Control: no-store`.

## Configuration

The Worker reads one secret:

```bash
npx wrangler secret put RESEND_API_KEY
```

The sending domain must be verified in the Resend dashboard — see
[email-setup.md](./email-setup.md) and
[email-deliverability-guide.md](./email-deliverability-guide.md).

On `*.workers.dev` preview deployments the Worker logs what it would have sent
and does not call Resend, so previews never send real mail.

## Local development

`npm run dev` serves the site on <http://localhost:3000> and proxies `/api/*` to
<http://127.0.0.1:8787>, the default port of `wrangler dev` (see `server.proxy`
in `vite.config.js`). To exercise the form end to end:

```bash
npm run build          # wrangler serves ./dist as the assets directory
npx wrangler dev       # terminal 1 — the Worker, on :8787
npm run dev            # terminal 2 — the site, on :3000
```

Without the Worker running, submitting the form shows the "wasn't sent" state,
which is the correct outcome for an unreachable API.

`wrangler dev` runs on `localhost`, which is not a preview hostname, so a
submission there does call Resend. Without a `RESEND_API_KEY` in `.dev.vars`
the Worker refuses to send (nothing leaves the machine) and the form reports
the failure; with one, real email is sent.

## Tests

- `src/__tests__/contactApi.test.js` — the Worker: validation, origin and
  content-type checks, body cap, honeypot, rate limit, log hygiene, delivery outcomes.
- `src/__tests__/contactSubmit.test.jsx` and `contactForm.test.jsx` — the form's
  handling of each outcome.
- `e2e/contactFailure.spec.js`, `e2e/honeypot.spec.js` — the same in a real browser.
