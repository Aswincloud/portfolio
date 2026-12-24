/**
 * @file serve-with-headers.js
 * @author Aswin
 * @copyright © 2025 Aswin. All rights reserved.
 * @description Static file server that applies `dist/_headers` the way Cloudflare's
 * assets runtime does, so the generated Content-Security-Policy can be exercised by a
 * real browser (see e2e/csp.spec.js) rather than only eyeballed.
 *
 * `vite preview` ignores `_headers`, which is why this exists. Routing follows
 * wrangler.toml too — `html_handling = "drop-trailing-slash"` and
 * `not_found_handling = "404-page"` — so what a test sees for /privacy or for an
 * unknown path is what production serves.
 *
 * Importable (`createHeadersServer`) and runnable directly:
 *   node scripts/serve-with-headers.js [dist-dir] [port]
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.map': 'application/json',
};

/**
 * Parse a `_headers` file into `[{ pattern, headers }]` in declaration order.
 * Deliberately minimal — it supports the `/*` catch-all and prefix rules such as
 * `/assets/*`, which is all this project's `_headers` uses.
 */
export function parseHeadersFile(text) {
  const rules = [];
  let current = null;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      current = { pattern: line.trim(), headers: [] };
      rules.push(current);
    } else if (current) {
      const idx = line.indexOf(':');
      if (idx > 0) {
        current.headers.push([line.slice(0, idx).trim(), line.slice(idx + 1).trim()]);
      }
    }
  }
  return rules;
}

export function headerRuleMatches(pattern, pathname) {
  if (pattern === '/*') return true;
  if (pattern.endsWith('/*')) return pathname.startsWith(pattern.slice(0, -1));
  return pattern === pathname;
}

/**
 * The files that can answer `pathname`, in the order the assets runtime tries them
 * under `html_handling = "drop-trailing-slash"`: the file itself, then `<path>.html`,
 * then `<path>/index.html` — which is how /privacy is served from privacy/index.html
 * without a redirect.
 */
export function candidatesFor(pathname) {
  if (pathname === '/') return ['/index.html'];
  return [pathname, `${pathname}.html`, `${pathname}/index.html`];
}

/**
 * `relative` resolved under `root`, or null if it would land outside it. Compared on
 * the resolved path rather than by stripping `..` from the input, so there is no
 * spelling of a traversal to get wrong.
 */
export function resolveInside(root, relative) {
  const target = resolve(root, `.${sep}${relative}`);
  return target === root || target.startsWith(root + sep) ? target : null;
}

/**
 * Start a server over `distDir`. Resolves to `{ url, close }`; port 0 picks a free
 * port, so concurrent test workers can't collide.
 */
export async function createHeadersServer(distDir = 'dist', port = 0) {
  const dist = resolve(distDir);
  const rules = parseHeadersFile(await readFile(join(dist, '_headers'), 'utf8'));

  const send = (res, status, filePath, body, pathname) => {
    for (const rule of rules) {
      if (!headerRuleMatches(rule.pattern, pathname)) continue;
      for (const [name, value] of rule.headers) res.setHeader(name, value);
    }
    res.setHeader('Content-Type', MIME[extname(filePath)] ?? 'application/octet-stream');
    res.writeHead(status);
    res.end(body);
  };

  const server = createServer(async (req, res) => {
    let pathname;
    try {
      // Prefixed, not passed as a base: resolved against a base, a request for
      // `//example.com/` is a protocol-relative URL and its "path" comes back as `/`.
      pathname = decodeURIComponent(new URL(`http://localhost${req.url}`).pathname);
    } catch {
      // Malformed percent-encoding (`/%E0`). Thrown from an async handler this was an
      // unhandled rejection, which takes the whole server — and the test run — down.
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    // html_handling = "drop-trailing-slash": /privacy/ is not a second URL for the
    // page, it redirects to the one spelling the canonical tags and sitemap publish.
    // Not for paths starting `//`: the Location would be protocol-relative, i.e. a
    // redirect to whatever host the path names.
    if (pathname.length > 1 && pathname.endsWith('/') && !pathname.startsWith('//')) {
      let end = pathname.length;
      while (end > 1 && pathname[end - 1] === '/') end -= 1;
      res.writeHead(307, { Location: pathname.slice(0, end) });
      res.end();
      return;
    }

    for (const candidate of candidatesFor(pathname)) {
      const filePath = resolveInside(dist, candidate);
      if (!filePath) continue;
      try {
        send(res, 200, filePath, await readFile(filePath), pathname);
        return;
      } catch {
        // Not a file (missing, or a directory) — try the next candidate.
      }
    }

    // not_found_handling = "404-page": a real 404 status with dist/404.html as the
    // body. This used to answer every unknown path with index.html at 200 — the
    // single-page-application behaviour production stopped using — so nothing run
    // against this server could tell a soft 404 from a real one.
    const notFound = join(dist, '404.html');
    try {
      send(res, 404, notFound, await readFile(notFound), pathname);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    }
  });

  await new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolvePromise);
  });

  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(done => server.close(done)),
  };
}

// CLI entry point (no-op when imported).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url } = await createHeadersServer(
    process.argv[2] ?? 'dist',
    Number(process.argv[3] ?? 4174)
  );
  console.log(`serving ${resolve(process.argv[2] ?? 'dist')} with _headers on ${url}`);
}
