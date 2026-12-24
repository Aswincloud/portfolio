/**
 * @file lazyWithReload.test.js
 * @author Aswin
 * @copyright © 2025 Aswin. All rights reserved.
 * @description Tests for the stale-chunk recovery around the lazy routes.
 *
 * What matters here is the pair of failure modes on either side of the fix: not
 * reloading (the visitor is stranded on an error screen whose retry cannot work),
 * and reloading more than once (a page that refreshes itself forever when the real
 * cause is something a reload cannot cure).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importWithReload, RELOAD_WINDOW_MS } from '../utils/lazyWithReload.js';

const chunkError = () => new TypeError('Failed to fetch dynamically imported module');

/** Resolves to 'pending' if `promise` has not settled by the next macrotask. */
const stateOf = promise =>
  Promise.race([
    promise.then(
      () => 'resolved',
      () => 'rejected'
    ),
    new Promise(resolve => setTimeout(() => resolve('pending'), 0)),
  ]);

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('importWithReload', () => {
  it('passes a successful import straight through without touching the page', async () => {
    const reload = vi.fn();
    const module = { default: () => null };
    await expect(importWithReload(async () => module, 'privacy', reload)).resolves.toBe(module);
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads the page once when the chunk cannot be fetched', async () => {
    const reload = vi.fn();
    const result = importWithReload(() => Promise.reject(chunkError()), 'privacy', reload);

    // Never settles: the document is on its way out, and rejecting here would flash
    // the error screen for the moment before it goes.
    expect(await stateOf(result)).toBe('pending');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('gives up and surfaces the error if the reload did not help', async () => {
    // First failure → reload. The reloaded page tries again and fails again: that is
    // not a stale tab, and a second reload would be the start of a loop.
    const reload = vi.fn();
    importWithReload(() => Promise.reject(chunkError()), 'privacy', reload);
    await stateOf(Promise.resolve());

    await expect(
      importWithReload(() => Promise.reject(chunkError()), 'privacy', reload)
    ).rejects.toThrow(/dynamically imported module/);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('tracks each chunk separately', async () => {
    const reload = vi.fn();
    importWithReload(() => Promise.reject(chunkError()), 'privacy', reload);
    importWithReload(() => Promise.reject(chunkError()), 'terms', reload);
    await stateOf(Promise.resolve());
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('is willing to reload again for a later deploy', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const reload = vi.fn();
    importWithReload(() => Promise.reject(chunkError()), 'privacy', reload);
    await stateOf(Promise.resolve());

    vi.setSystemTime(Date.now() + RELOAD_WINDOW_MS + 1);
    importWithReload(() => Promise.reject(chunkError()), 'privacy', reload);
    await stateOf(Promise.resolve());
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('does not reload at all when it cannot record that it did', async () => {
    // Blocked storage: with no memory of the first reload, every load would look
    // like the first, and the page would refresh forever.
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    const reload = vi.fn();
    await expect(
      importWithReload(() => Promise.reject(chunkError()), 'privacy', reload)
    ).rejects.toThrow();
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not reload when the record can be read but not written', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    const reload = vi.fn();
    await expect(
      importWithReload(() => Promise.reject(chunkError()), 'privacy', reload)
    ).rejects.toThrow();
    expect(reload).not.toHaveBeenCalled();
  });
});
