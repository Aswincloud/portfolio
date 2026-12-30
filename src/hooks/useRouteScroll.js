/**
 * @file useRouteScroll.js
 * @author Aswin
 * @copyright © 2025 Aswin. All rights reserved.
 * @description Decides where the viewport lands after a client-side navigation:
 *   at a hashed section, offset for the fixed header, or at the top of the new
 *   page when there is no hash.
 *
 *   The second case is the one that used to be missing. BrowserRouter swaps the
 *   route's element and leaves the scroll position where it was, so the footer
 *   link to /privacy — pressed from the very bottom of a long page — rendered the
 *   policy already scrolled to its last paragraph, and the wordmark back to /
 *   landed somewhere in the middle of the home page. Data routers ship a
 *   <ScrollRestoration> for this; the plain <BrowserRouter> used here does not.
 */

import { useEffect, useRef } from 'react';
import { scrollBehavior } from '../utils/scrollBehavior.js';
import { focusTarget } from '../utils/focusTarget.js';
import { useLocation, useNavigationType } from 'react-router-dom';

// Keep in step with HEADER_OFFSET in usePageTransitions.js and
// `scroll-padding-top` in index.css; all three describe the same fixed header,
// and this is the one that applies to hashed URLs.
export const HEADER_OFFSET = 80;

// How many frames to wait for a hash target that isn't in the DOM yet — a
// lazily-loaded route, or a section that hasn't painted on a cold load.
const MAX_HASH_ATTEMPTS = 20;

// How long after a hash scroll the target is kept aligned while the page settles.
export const SETTLE_WINDOW_MS = 4000;

// Anything that says the visitor has taken over the viewport.
const INPUT_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'];

/**
 * Keep `el` under the header while the layout above it is still moving.
 *
 * The scroll target is computed once, from `offsetTop` at the moment the element
 * first exists. On a cold load that is before the webfonts have swapped in, and
 * the swap re-wraps every section above: measured on the production build,
 * /#contact came to rest with its heading 223px above where it was aimed on a
 * phone-width viewport (136px on desktop) — under the fixed header or off the
 * top of the screen entirely. With the fonts blocked, every section lands
 * exactly on the offset, which is what identifies the cause.
 *
 * So for a short window, re-aim whenever the page's height changes and the
 * target has moved with it. The window closes on the first sign of input — a
 * visitor who has started scrolling must never be pulled back — or after
 * SETTLE_WINDOW_MS, whichever is first. Returns the function that closes it.
 */
const keepAligned = el => {
  if (typeof ResizeObserver === 'undefined') return () => {};

  let lastTop = el.offsetTop;
  const observer = new ResizeObserver(() => {
    if (el.offsetTop === lastTop) return;
    lastTop = el.offsetTop;
    window.scrollTo({ top: lastTop - HEADER_OFFSET, behavior: scrollBehavior() });
  });
  observer.observe(document.body);

  let timer = 0;
  const stop = () => {
    observer.disconnect();
    clearTimeout(timer);
    INPUT_EVENTS.forEach(type => window.removeEventListener(type, stop));
  };
  timer = setTimeout(stop, SETTLE_WINDOW_MS);
  INPUT_EVENTS.forEach(type => window.addEventListener(type, stop, { passive: true }));
  return stop;
};

export const useRouteScroll = () => {
  const { pathname, hash } = useLocation();
  const navigationType = useNavigationType();
  const isFirstRun = useRef(true);

  useEffect(() => {
    const firstRun = isFirstRun.current;
    isFirstRun.current = false;

    // A hashed URL — from the 404 page, the footer, or an external link. The
    // target may not exist yet at the moment the hash is set, so wait for it via
    // rAF and then scroll with the fixed-header offset. Runs on the first render
    // too: this, not `scroll-padding-top`, is what places a cold-loaded hash.
    if (hash) {
      let raf = 0;
      let stopSettling = () => {};
      const attempt = (tries = 0) => {
        const el = document.getElementById(hash.slice(1));
        if (el) {
          window.scrollTo({ top: el.offsetTop - HEADER_OFFSET, behavior: scrollBehavior() });
          // What a native fragment navigation does and scrollTo does not: the
          // next Tab should start from the section, not from the top of the page.
          focusTarget(el);
          stopSettling = keepAligned(el);
        } else if (tries < MAX_HASH_ATTEMPTS) {
          raf = requestAnimationFrame(() => attempt(tries + 1));
        }
      };
      raf = requestAnimationFrame(() => attempt());
      return () => {
        cancelAnimationFrame(raf);
        stopSettling();
      };
    }

    // No hash. On the first render the browser owns the position — a reload
    // restores where the visitor was, and forcing 0 here would undo that. On a
    // back/forward (POP) it likewise restores what it saved for that entry, so
    // only a fresh PUSH or REPLACE means "new page, start at the top".
    if (firstRun || navigationType === 'POP') return undefined;

    // `instant`, not the default: index.css sets `scroll-behavior: smooth` on
    // <html>, and a smooth scroll from the bottom of one page to the top of a
    // different one animates through content the visitor never asked to see.
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    return undefined;
  }, [pathname, hash, navigationType]);
};

export default useRouteScroll;
