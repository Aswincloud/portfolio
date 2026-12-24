/**
 * @file print.spec.js
 * @copyright © 2025 Aswin. All rights reserved.
 * @author Aswin
 * @description The page is readable when printed or saved as a PDF.
 *
 * Printing used to give the hero and then blank sheets. Sections below the fold start
 * at opacity 0 and are revealed by an IntersectionObserver as they scroll into view;
 * print lays the document out without scrolling, so they stayed invisible — and the
 * light-on-dark palette left what was visible as near-white text on white paper.
 *
 * Each test loads the page and switches to print media *without scrolling*, which is
 * exactly the state File → Print sees on a fresh visit. Only a real browser can check
 * this: the fix is a stylesheet, and jsdom applies none.
 */
import { test, expect } from '@playwright/test';

const SECTIONS = ['about', 'experience', 'projects', 'technologies', 'contact'];

test.beforeEach(async ({ page }) => {
  await page.route(/googletagmanager\.com|google-analytics\.com|support\.aswincloud\.com/i, r =>
    r.abort()
  );
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#home h1')).toBeVisible();
});

/** Product of the opacities from `selector`'s element up to the root. */
const effectiveOpacity = (page, selector) =>
  page.evaluate(sel => {
    let opacity = 1;
    for (let el = document.querySelector(sel); el; el = el.parentElement) {
      opacity *= Number(getComputedStyle(el).opacity);
    }
    return opacity;
  }, selector);

test('sections that were never scrolled to are hidden on screen but printed', async ({ page }) => {
  // The control half: if this ever stops being true on screen, the print half below
  // would pass without the print stylesheet doing anything.
  expect(await effectiveOpacity(page, '#contact h2')).toBeLessThan(0.05);

  await page.emulateMedia({ media: 'print' });
  for (const id of SECTIONS) {
    expect(await effectiveOpacity(page, `#${id} h2`), `#${id} heading`).toBe(1);
  }
});

test('text prints dark on a white page', async ({ page }) => {
  await page.emulateMedia({ media: 'print' });
  const colours = await page.evaluate(() => ({
    page: getComputedStyle(document.body).backgroundColor,
    heading: getComputedStyle(document.querySelector('#about h2')).color,
    body: getComputedStyle(document.querySelector('#about p')).color,
    // .gradient-text fills its glyphs with a clipped background; with backgrounds
    // gone the fill has to become a real colour or the word disappears.
    gradientFill: getComputedStyle(document.querySelector('#contact h2 .gradient-text'))
      .webkitTextFillColor,
  }));
  expect(colours.page).toBe('rgb(255, 255, 255)');
  expect(colours.heading).toBe('rgb(17, 17, 17)');
  expect(colours.body).toBe('rgb(17, 17, 17)');
  expect(colours.gradientFill).toBe('rgb(17, 17, 17)');
});

test('screen-only chrome is left off the page', async ({ page }) => {
  await page.emulateMedia({ media: 'print' });
  // The nav is position: fixed, which print repeats on top of every sheet.
  await expect(page.locator('nav').first()).toBeHidden();
  await expect(page.locator('#contact form')).toBeHidden();
  // …but the ways to get in touch that work on paper are still there.
  await expect(page.locator('#contact').getByText('contact@aswincloud.com').first()).toBeVisible();
});

test('the print rules do not leak onto the screen', async ({ page }) => {
  await expect(page.locator('nav').first()).toBeVisible();
  const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(background).not.toBe('rgb(255, 255, 255)');
});
