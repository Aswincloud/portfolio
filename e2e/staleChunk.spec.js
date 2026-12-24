/**
 * @file staleChunk.spec.js
 * @copyright © 2025 Aswin. All rights reserved.
 * @author Aswin
 * @description A tab left open across a deploy can still reach the lazy routes.
 *
 * Route chunks are content-hashed, so a deploy removes the files an already-open tab
 * knows about. Following a link to /privacy from such a tab used to end on the
 * "Something went wrong" screen, with a "Try Again" that could not succeed. The app
 * now reloads once, which picks up the current chunk names.
 *
 * Simulated by answering the chunk request the way the assets runtime answers a
 * missing file — an HTML 404 — exactly once: the request after the reload succeeds,
 * as it would against a fresh deploy.
 */
import { test, expect } from '@playwright/test';

const PRIVACY_CHUNK = /\/assets\/PrivacyPolicy-[^/]+\.js$/;

test.beforeEach(async ({ page }) => {
  await page.route(/googletagmanager\.com|google-analytics\.com|support\.aswincloud\.com/i, r =>
    r.abort()
  );
});

const openPrivacyFromFooter = async page => {
  await page.goto('/', { waitUntil: 'load' });
  const link = page.locator('footer').getByRole('link', { name: 'Privacy Policy' });
  await link.scrollIntoViewIfNeeded();
  await link.click();
};

test('recovers with a single reload when the chunk has been replaced', async ({ page }) => {
  let failures = 0;
  await page.route(PRIVACY_CHUNK, route => {
    if (failures > 0) return route.continue();
    failures += 1;
    return route.fulfill({ status: 404, contentType: 'text/html', body: '<h1>Not found</h1>' });
  });

  await openPrivacyFromFooter(page);

  await expect(page.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByText(/something went wrong/i)).toHaveCount(0);
  expect(failures).toBe(1);
});

test('shows the error screen, without looping, when a reload cannot fix it', async ({ page }) => {
  let requests = 0;
  await page.route(PRIVACY_CHUNK, route => {
    requests += 1;
    return route.fulfill({ status: 404, contentType: 'text/html', body: '<h1>Not found</h1>' });
  });

  await openPrivacyFromFooter(page);

  await expect(page.getByText(/something went wrong/i)).toBeVisible();
  // Give a reload loop time to show itself if there is one.
  await page.waitForTimeout(1500);
  // Once from the stale tab, once from the single reload. (A modulepreload for the
  // same URL may add to this, so assert the bound that matters rather than equality.)
  expect(requests).toBeGreaterThanOrEqual(2);
  expect(requests).toBeLessThanOrEqual(4);
  await expect(page.getByText(/something went wrong/i)).toBeVisible();
});
