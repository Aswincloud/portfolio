/**
 * @file lazyWithReload.js
 * @author Aswin
 * @copyright © 2025 Aswin. All rights reserved.
 * @description React.lazy for route chunks that survives a deploy happening
 * underneath an open tab.
 *
 * The problem: chunk filenames are content-hashed, and every deploy replaces them.
 * A tab opened before the deploy still holds the old index, so the first time its
 * visitor follows a link to a lazy route it asks for `PrivacyPolicy-<old hash>.js`,
 * which no longer exists. The import rejects, the route's error boundary shows the
 * full "Something went wrong" screen — and "Try Again" can never work, because
 * React.lazy caches the rejection and re-throws it on every render.
 *
 * The fix is the one thing that does work: load the page again. The HTML is served
 * with `max-age=0, must-revalidate`, so a reload gets the current index and with it
 * the current chunk names; the URL has already changed to the route being opened,
 * so the visitor lands where they were going.
 *
 * It reloads at most once per chunk per RELOAD_WINDOW_MS. If the import still fails
 * after that, the cause is not a stale tab (offline, a blocked request, a real bug),
 * and reloading again would only loop — so the error is rethrown to the boundary.
 */

import { lazy } from 'react';

const STORAGE_PREFIX = 'portfolio_chunk_reload:';

// Long enough that the reloaded page's own attempt is recognised as the second try;
// short enough that the next deploy, hours later, gets its own reload.
export const RELOAD_WINDOW_MS = 60_000;

// sessionStorage can throw (blocked storage, private modes). Without a record of the
// reload there is no way to know a second one would loop, so the safe reading of
// "cannot remember" is "do not reload".
const readStamp = key => {
  try {
    return Number(window.sessionStorage.getItem(STORAGE_PREFIX + key)) || 0;
  } catch {
    return null;
  }
};

const writeStamp = (key, value) => {
  try {
    window.sessionStorage.setItem(STORAGE_PREFIX + key, String(value));
    return true;
  } catch {
    return false;
  }
};

/**
 * Run `load()`; if it rejects, reload the page once and never settle, otherwise
 * rethrow. Exported separately from the React.lazy wrapper so it can be tested
 * without rendering.
 *
 * @param {() => Promise<unknown>} load   the dynamic import
 * @param {string} key                    names the chunk in sessionStorage
 * @param {() => void} [reload]           injectable for tests
 */
export async function importWithReload(load, key, reload = () => window.location.reload()) {
  try {
    return await load();
  } catch (error) {
    const last = readStamp(key);
    const now = Date.now();
    const alreadyTried = last === null || now - last < RELOAD_WINDOW_MS;
    if (alreadyTried || !writeStamp(key, now)) throw error;

    reload();
    // The document is being replaced. Staying pending keeps Suspense on its
    // fallback for those few milliseconds instead of flashing the error screen.
    return new Promise(() => {});
  }
}

/** Drop-in for `React.lazy(load)`; `key` must be unique per route chunk. */
export default function lazyWithReload(load, key) {
  return lazy(() => importWithReload(load, key));
}
