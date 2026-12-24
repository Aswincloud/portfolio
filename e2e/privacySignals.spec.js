/**
 * @file privacySignals.spec.js
 * @copyright © 2025 Aswin. All rights reserved.
 * @author Aswin
 * @description Google Analytics stays off for a browser that sends Do Not Track or
 * Global Privacy Control.
 *
 * The privacy policy says a visitor can keep analytics off by enabling "Do Not Track".
 * That sentence was there before any code backed it: the tag was a static
 * <script src>, which loads whatever the browser says. These tests are what stop the
 * page and the policy from drifting apart again.
 *
 * A real browser is the only place this can be checked — the decision is made by an
 * inline script in index.html, before React exists.
 */
import { test, expect } from '@playwright/test';

const GA_HOSTS = /googletagmanager\.com|google-analytics\.com/i;

/**
 * Load the home page and report what it did about analytics. GA requests are
 * recorded and then aborted, so the suite never sends a real hit; the live chat is
 * blocked because it is irrelevant here.
 */
async function loadHome(page, initScript) {
  const requested = [];
  await page.route(GA_HOSTS, route => {
    requested.push(route.request().url());
    return route.abort();
  });
  await page.route(/support\.aswincloud\.com/i, route => route.abort());
  if (initScript) await page.addInitScript(initScript);

  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#root > *').first()).toBeVisible();

  const state = await page.evaluate(() => ({
    hasTag: !!document.querySelector('script[src*="googletagmanager.com/gtag/js"]'),
    configured: (window.dataLayer ?? []).some(entry => Array.from(entry ?? [])[0] === 'config'),
    gtagDefined: typeof window.gtag === 'function',
  }));
  return { requested, ...state };
}

test('loads analytics for a browser that sends neither signal', async ({ page }) => {
  // The control: without it, the two tests below would also pass if the loader were
  // simply broken for everyone.
  const result = await loadHome(page);
  expect(result.hasTag).toBe(true);
  expect(result.configured).toBe(true);
  expect(result.requested.some(url => url.includes('/gtag/js?id='))).toBe(true);
});

test('does not load analytics when Do Not Track is on', async ({ page }) => {
  const result = await loadHome(page, () => {
    Object.defineProperty(Navigator.prototype, 'doNotTrack', { get: () => '1' });
  });
  expect(result.requested).toEqual([]);
  expect(result.hasTag).toBe(false);
  expect(result.configured).toBe(false);
});

test('does not load analytics when Global Privacy Control is on', async ({ page }) => {
  const result = await loadHome(page, () => {
    Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true });
  });
  expect(result.requested).toEqual([]);
  expect(result.hasTag).toBe(false);
  expect(result.configured).toBe(false);
});

test('keeps gtag() callable when analytics is off', async ({ page }) => {
  // The error boundaries call gtag() whenever it exists. It must stay a harmless
  // function rather than become a ReferenceError thrown from inside an error handler.
  const result = await loadHome(page, () => {
    Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true });
  });
  expect(result.gtagDefined).toBe(true);
  await expect(page.evaluate(() => window.gtag('event', 'exception', {}))).resolves.toBeUndefined();
  expect(result.requested).toEqual([]);
});
