/**
 * @file keyboardNav.spec.js
 * @author Aswin
 * @copyright © 2025 Aswin. All rights reserved.
 * @description The nav takes a keyboard visitor *to* a section, not just past it.
 *
 *   Scrolling with window.scrollTo leaves focus where it was. Before
 *   src/utils/focusTarget.js, pressing Enter on "Contact" showed the contact
 *   section, and the next Tab walked on through the header into the hero — at
 *   which point the browser scrolled back to the top of the page to show the
 *   newly focused link. Needs a real browser: jsdom has neither a tab order that
 *   depends on focus position nor focus-driven scrolling.
 */

import { test, expect } from '@playwright/test';

test.use({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });

const focusedSection = page =>
  page.evaluate(() => document.activeElement?.closest('section')?.id ?? null);

test('Tab after choosing a nav item continues inside that section', async ({ page }) => {
  await page.goto('/');
  const contact = page.getByRole('navigation').first().getByRole('button', { name: 'Contact' });
  await contact.focus();
  await page.keyboard.press('Enter');

  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
  const landedAt = await page.evaluate(() => window.scrollY);

  await page.keyboard.press('Tab');
  expect(await focusedSection(page)).toBe('contact');
  // And the page has not been dragged back up to wherever focus used to lead.
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(landedAt - 400);
});

test('the section it lands on is not given a focus ring or put in the tab order', async ({
  page,
}) => {
  await page.goto('/');
  const projects = page.getByRole('navigation').first().getByRole('button', { name: 'Projects' });
  await projects.focus();
  await page.keyboard.press('Enter');

  const section = page.locator('#projects');
  await expect(section).toBeFocused();
  expect(await section.getAttribute('tabindex')).toBe('-1');
  expect(await section.evaluate(el => getComputedStyle(el).outlineStyle)).toBe('none');
});

test('a hashed link from another page hands focus to its section too', async ({ page }) => {
  await page.goto('/terms');
  await page.getByRole('navigation').first().getByRole('link', { name: 'Contact' }).click();

  await expect(page.locator('#contact')).toBeFocused();
  await page.keyboard.press('Tab');
  expect(await focusedSection(page)).toBe('contact');
});
