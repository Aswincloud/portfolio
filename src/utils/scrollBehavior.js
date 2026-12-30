/**
 * @file scrollBehavior.js
 * @author Aswin
 * @copyright © 2025 Aswin. All rights reserved.
 * @description The `behavior` to pass to a programmatic scroll: animated, unless
 *   the visitor has asked for reduced motion.
 *
 *   index.css sets `scroll-behavior: auto` under prefers-reduced-motion, but that
 *   only decides scrolls that leave the choice to the stylesheet. An explicit
 *   `scrollTo({ behavior: 'smooth' })` overrides it — which is what the nav and
 *   the hashed-URL landing passed, so the two longest scrolls on the site flew
 *   the whole page past a visitor who had asked for exactly that not to happen.
 *
 *   Read at call time rather than cached: the setting can change while the page
 *   is open.
 */

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/** @returns {'smooth' | 'auto'} */
export const scrollBehavior = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia(REDUCED_MOTION_QUERY).matches
    ? 'auto'
    : 'smooth';

export default scrollBehavior;
