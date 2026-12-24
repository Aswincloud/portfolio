/**
 * @file serveWithHeaders.test.js
 * @author Aswin
 * @copyright © 2025 Aswin. All rights reserved.
 * @description The test server routes the way production does.
 *
 * scripts/serve-with-headers.js is what the browser tests load the built site from,
 * so it is only worth anything if it answers like Cloudflare's assets runtime under
 * this repo's wrangler.toml. It used to fall back to index.html at 200 for every
 * unknown path — the single-page-application mode production stopped using — which
 * meant /privacy was never served from its own document and a soft 404 could not be
 * told from a real one.
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  candidatesFor,
  createHeadersServer,
  resolveInside,
} from '../../scripts/serve-with-headers.js';

let dir;
let server;
const get = (path, init) => fetch(`${server.url}${path}`, { redirect: 'manual', ...init });

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'serve-with-headers-'));
  const dist = join(dir, 'dist');
  await mkdir(join(dist, 'privacy'), { recursive: true });
  await mkdir(join(dist, 'assets'));
  await writeFile(join(dist, 'index.html'), '<title>home</title>');
  await writeFile(join(dist, '404.html'), '<title>not found</title>');
  await writeFile(join(dist, 'privacy', 'index.html'), '<title>privacy</title>');
  await writeFile(join(dist, 'assets', 'app.js'), 'export {};');
  await writeFile(
    join(dist, '_headers'),
    '/*\n  X-Frame-Options: DENY\n\n/assets/*\n  Cache-Control: immutable\n'
  );
  // Outside dist: must never be reachable.
  await writeFile(join(dir, 'outside.txt'), 'outside');
  server = await createHeadersServer(dist);
});

afterAll(async () => {
  await server?.close();
  await rm(dir, { recursive: true, force: true });
});

describe('routing', () => {
  it('serves the home page and real files', async () => {
    expect(await (await get('/')).text()).toContain('home');
    const asset = await get('/assets/app.js');
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toContain('text/javascript');
  });

  it("serves a route from its own document, not the home page's", async () => {
    const response = await get('/privacy');
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('privacy');
  });

  it('redirects the trailing-slash spelling to the canonical one', async () => {
    const response = await get('/privacy/');
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('/privacy');
  });

  it('answers an unknown path with the 404 document and a real 404 status', async () => {
    const response = await get('/no-such-page');
    expect(response.status).toBe(404);
    expect(await response.text()).toContain('not found');
  });

  it('applies _headers to every response, including the 404', async () => {
    expect((await get('/')).headers.get('x-frame-options')).toBe('DENY');
    expect((await get('/no-such-page')).headers.get('x-frame-options')).toBe('DENY');
    expect((await get('/assets/app.js')).headers.get('cache-control')).toBe('immutable');
    expect((await get('/')).headers.get('cache-control')).toBeNull();
  });
});

describe('hostile paths', () => {
  it('survives malformed percent-encoding instead of crashing', async () => {
    expect((await get('/%E0%A4%A')).status).toBe(400);
    // Still alive for the next request.
    expect((await get('/')).status).toBe(200);
  });

  it.each(['/..%2Foutside.txt', '/%2e%2e/outside.txt', '/assets/..%2F..%2Foutside.txt'])(
    'does not serve files outside the directory (%s)',
    async path => {
      const response = await get(path);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain('outside');
    }
  );

  it('never redirects to another host', async () => {
    const response = await get('//example.com/');
    expect(response.status).toBe(404);
    expect(response.headers.get('location')).toBeNull();
  });
});

describe('helpers', () => {
  it('tries the file, then .html, then the directory index', () => {
    expect(candidatesFor('/')).toEqual(['/index.html']);
    expect(candidatesFor('/privacy')).toEqual(['/privacy', '/privacy.html', '/privacy/index.html']);
  });

  it('refuses anything that resolves outside the root', () => {
    expect(resolveInside('/srv/dist', '/a/b.js')).toBe('/srv/dist/a/b.js');
    expect(resolveInside('/srv/dist', '/../secret')).toBeNull();
    expect(resolveInside('/srv/dist', '/a/../../secret')).toBeNull();
    expect(resolveInside('/srv/dist-other', '/x')).toBe('/srv/dist-other/x');
    expect(resolveInside('/srv/dist', '/../dist-other/x')).toBeNull();
  });
});
