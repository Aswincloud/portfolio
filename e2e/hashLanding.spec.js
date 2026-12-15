/**
 * @file e2e/hashLanding.spec.js
 * @copyright © 2025 Aswin. All rights reserved.
 * @author Aswin
 * @description A cold-loaded hash link must come to rest on its section, even when
 *   the page above it changes height after the scroll was aimed.
 *
 * The real cause is the webfont swap: the scroll target is measured on the first
 * frame, the fonts arrive, every section above re-wraps, and the heading ends up
 * under the fixed header or off-screen (223px out on a phone-width viewport when
 * this was found). That depends on network timing, so this spec produces the same
 * shift deterministically instead — fonts blocked, then the hero resized by hand —
 * and asserts on where the section ends up. Only a real engine has layout to shift,
 * which is why the jsdom tests of useRouteScroll cannot cover this end of it.
 */
import { test, expect } from '@playwright/test';

const HEADER_OFFSET = 80;

/** Distance from the top of the viewport to the top of #contact. */
const contactTop = page =>
  page.evaluate(() => Math.round(document.getElementById('contact').getBoundingClientRect().top));

for (const viewport of [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 390, height: 844 },
]) {
  test.describe(`/#contact on a cold load (${viewport.name})`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test.beforeEach(async ({ page }) => {
      await page.route(/googletagmanager\.com|google-analytics\.com|chatwoot|widget/i, r =>
        r.abort()
      );
      // No webfonts: the only layout shift in this spec is the one it makes itself.
      await page.route(/fonts\.(googleapis|gstatic)\.com/i, r => r.abort());
    });

    test('follows the section when the content above it changes height mid-scroll', async ({
      page,
    }) => {
      // Grow the hero shortly after the scroll towards #contact has started, which is
      // when the font swap lands in practice. Mid-flight matters: once the page is at
      // rest the browser's own scroll anchoring absorbs a shift like this, but it does
      // not retarget a smooth scroll that is already under way.
      await page.addInitScript(() => {
        window.addEventListener(
          'scroll',
          () => {
            setTimeout(() => {
              const style = document.createElement('style');
              style.textContent = '#home { padding-bottom: 300px !important; }';
              document.head.appendChild(style);
              window.__shifted = true;
            }, 50);
          },
          { once: true }
        );
      });
      await page.goto('/#contact');
      await page.waitForFunction(() => window.__shifted === true);

      // Without the fix the section comes to rest 300px below where it was aimed.
      await expect.poll(() => contactTop(page)).toBe(HEADER_OFFSET);
    });

    test('leaves the viewport alone once the visitor has scrolled', async ({ page }) => {
      await page.goto('/#contact');
      await expect.poll(() => contactTop(page)).toBe(HEADER_OFFSET);

      await page.mouse.wheel(0, -400);
      await expect.poll(() => contactTop(page)).toBe(HEADER_OFFSET + 400);

      await page.addStyleTag({ content: '#home { padding-bottom: 300px !important; }' });
      await page.waitForTimeout(1000);

      // Wherever the browser's scroll anchoring leaves it, it is not dragged back.
      expect(await contactTop(page)).toBeGreaterThanOrEqual(HEADER_OFFSET + 400);
    });
  });
}
