/**
 * @file reducedMotionScroll.spec.js
 * @author Aswin
 * @copyright © 2025 Aswin. All rights reserved.
 * @description A visitor who asks for reduced motion is taken to a section
 *   directly, not flown there.
 *
 *   index.css already turns `scroll-behavior` off under prefers-reduced-motion,
 *   but that only governs scrolls that leave the behaviour to the stylesheet. The
 *   nav and the hashed-URL landing call `scrollTo({ behavior: 'smooth' })`, and an
 *   explicit behaviour wins over the CSS — so those two, the longest scrolls on
 *   the site, animated the whole page past regardless. Only a real browser can
 *   show this: jsdom does not scroll.
 */

import { test, expect } from '@playwright/test';

// Record every scroll position the page passes through. A jump is one position;
// an animated scroll is a long run of them.
const recordScroll = page =>
  page.addInitScript(() => {
    window.__scrollPositions = [];
    window.addEventListener(
      'scroll',
      () => window.__scrollPositions.push(Math.round(window.scrollY)),
      { passive: true }
    );
  });

const distinctPositions = page =>
  page.evaluate(() => new Set(window.__scrollPositions.filter(y => y > 0)).size);

test.describe('with prefers-reduced-motion: reduce', () => {
  test.use({ reducedMotion: 'reduce', viewport: { width: 1280, height: 800 } });

  test('a nav click jumps to the section instead of animating to it', async ({ page }) => {
    await recordScroll(page);
    await page.goto('/');
    await page.getByRole('navigation').first().getByRole('button', { name: 'Contact' }).click();

    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
    await page.waitForTimeout(600);
    // One jump, plus at most a correction or two — not dozens of frames.
    expect(await distinctPositions(page)).toBeLessThanOrEqual(3);
  });

  test('a hashed URL lands on its section without animating', async ({ page }) => {
    await recordScroll(page);
    await page.goto('/#contact');

    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
    await page.waitForTimeout(600);
    // The landing is re-aimed while fonts settle (see useRouteScroll), so allow
    // a few corrections; a smooth scroll over this distance is 30+ positions.
    expect(await distinctPositions(page)).toBeLessThanOrEqual(6);
  });
});

test.describe('without a motion preference', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('a nav click still scrolls smoothly', async ({ page }) => {
    await recordScroll(page);
    await page.goto('/');
    await page.getByRole('navigation').first().getByRole('button', { name: 'Contact' }).click();

    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
    await page.waitForTimeout(600);
    expect(await distinctPositions(page)).toBeGreaterThan(6);
  });
});
