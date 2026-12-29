/**
 * @file focusTarget.js
 * @author Aswin
 * @copyright © 2025 Aswin. All rights reserved.
 * @description Moves keyboard focus to the place a scroll just went.
 *
 *   A native `<a href="#contact">` does two things: it scrolls, and it moves the
 *   browser's focus starting point to the target, so the next Tab continues from
 *   there. The nav and the hashed-URL landing scroll with `window.scrollTo`,
 *   which only does the first. Focus stayed on the nav button, so for a keyboard
 *   visitor "Contact" showed the contact section and then the very next Tab went
 *   on through the header to the first link in the hero — and the browser
 *   scrolled all the way back up to show it. The nav could display a section but
 *   not take you to it. A screen reader was left in the header the same way.
 *
 *   `tabindex="-1"` makes the section focusable from script without adding it to
 *   the tab order. `preventScroll` leaves the positioning to the caller, which
 *   has already aimed the scroll under the fixed header (and may be animating
 *   it). The focus ring for these targets is switched off in index.css: the
 *   section is a place, not a control, and a ring around a whole screen of
 *   content says nothing the scroll has not.
 */

/**
 * @param {HTMLElement | null | undefined} element - The section scrolled to.
 */
export const focusTarget = element => {
  if (!element || typeof element.focus !== 'function') return;
  if (!element.hasAttribute('tabindex')) {
    element.setAttribute('tabindex', '-1');
    element.setAttribute('data-scroll-target', '');
  }
  element.focus({ preventScroll: true });
};

export default focusTarget;
