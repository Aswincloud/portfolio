/**
 * @file mobileLayout.spec.js
 * @author Aswin
 * @copyright © 2025 Aswin. All rights reserved.
 * @description Layout checks that need real layout: nothing on a small phone is
 *   pushed past the edge of the screen, and the mobile menu stays usable when the
 *   viewport is short or changes under it.
 *
 *   None of this is visible to jsdom (no layout, no media queries), and none of it
 *   shows up as horizontal scrolling either — the sections are `overflow-hidden`,
 *   so content that runs past the viewport is silently cut off rather than
 *   scrollable. That is how the contact form came to be clipped on every phone
 *   narrower than ~390px without any existing check noticing. So these measure the
 *   elements themselves.
 */

import { test, expect } from '@playwright/test';

// The widths that matter below 390px: the smallest phone still in circulation,
// the most common Android width, and the most common iPhone width.
const NARROW_WIDTHS = [320, 360, 375];

for (const width of NARROW_WIDTHS) {
  test.describe(`contact section at ${width}px`, () => {
    test.use({ viewport: { width, height: 740 }, reducedMotion: 'reduce' });

    test('the form and the contact cards stay inside the viewport', async ({ page }) => {
      await page.goto('/');
      const contact = page.locator('#contact');
      await contact.scrollIntoViewIfNeeded();
      await expect(contact.getByRole('button', { name: 'Send message' })).toBeVisible();

      // Polled: the columns slide in when the section is revealed, and mid-slide
      // their boxes are legitimately offset.
      const overflowing = () =>
        contact.evaluate(section => {
          const limit = document.documentElement.clientWidth;
          return Array.from(
            section.querySelectorAll('form, input:not([tabindex="-1"]), textarea, button, a, h3, p')
          )
            .filter(el => {
              const box = el.getBoundingClientRect();
              return box.width > 0 && (box.right > limit + 0.5 || box.left < -0.5);
            })
            .map(el => `${el.tagName.toLowerCase()} "${el.textContent.trim().slice(0, 30)}"`);
        });
      await expect.poll(overflowing).toEqual([]);
    });

    test('the email address is shown whole, not cut off', async ({ page }) => {
      await page.goto('/');
      const link = page.locator('#contact a[href="mailto:contact@aswincloud.com"]').first();
      await link.scrollIntoViewIfNeeded();
      await expect(link).toHaveText('contact@aswincloud.com');

      const clipped = await link.evaluate(
        el => el.scrollWidth > el.clientWidth || getComputedStyle(el).textOverflow === 'ellipsis'
      );
      expect(clipped).toBe(false);
    });

    test('the "wasn\'t sent" fallback button stays inside its panel', async ({ page }) => {
      await page.route('**/api/contact', route => route.abort('failed'));
      await page.goto('/#contact');
      await page.locator('#contact-name').fill('Jane Doe');
      await page.locator('#contact-email').fill('jane@example.com');
      await page.locator('#contact-message').fill('Hello, I would like to discuss a project.');
      await page.getByRole('button', { name: 'Send message' }).click();

      const panel = page.locator('#contact [role="alert"]');
      const button = panel.locator('a[href^="mailto:contact@aswincloud.com?"]');
      await expect(button).toBeVisible();
      await expect(button).toHaveText('contact@aswincloud.com');

      const [panelBox, buttonBox] = [await panel.boundingBox(), await button.boundingBox()];
      expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(panelBox.x + panelBox.width);
    });
  });
}

test.describe('mobile menu on a short (landscape) viewport', () => {
  // A small phone held sideways. The sheet is ~320px tall on its own, under a
  // 64px bar, and the page behind it is scroll-locked while it is open.
  test.use({ viewport: { width: 568, height: 320 }, hasTouch: true });

  test('every item in the sheet can be reached', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: /open menu/i }).click();

    const sheet = page.locator('#mobile-menu');
    const last = sheet.getByRole('link', { name: /view résumé/i });
    await expect(last).toBeAttached();

    // A real scroll gesture over the sheet, not scrollIntoView: script can scroll
    // an `overflow: hidden` box, a visitor's finger or wheel cannot, and it is
    // the visitor this is about.
    await sheet.getByRole('button', { name: 'Experience' }).hover();
    await page.mouse.wheel(0, 600);
    await expect(last).toBeInViewport({ ratio: 1 });

    // …by scrolling the sheet, not by letting the page move behind it.
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });
});

test.describe('mobile menu when the viewport outgrows it', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('closes and releases the scroll lock when the layout switches to desktop', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('button', { name: /open menu/i }).click();
    await expect(page.getByRole('button', { name: /close menu/i })).toBeVisible();

    // Rotating a phone or tablet, or un-snapping a window: past 768px the sheet
    // and its toggle are both hidden by CSS.
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(page.locator('#mobile-menu')).toHaveCount(0);

    await page.mouse.wheel(0, 600);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

    // And it does not spring back open on the way down again.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('button', { name: /open menu/i })).toBeVisible();
  });
});
