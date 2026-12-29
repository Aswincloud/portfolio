/**
 * @file scrollBehavior.test.jsx
 * @author Aswin
 * @copyright © 2025 Aswin. All rights reserved.
 * @description Programmatic scrolls animate only for visitors who have not asked
 *   for reduced motion — see src/utils/scrollBehavior.js for why the stylesheet's
 *   own reduced-motion rule does not cover them.
 */

import { useEffect } from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router-dom';
import { scrollBehavior } from '../utils/scrollBehavior.js';
import { useRouteScroll, HEADER_OFFSET } from '../hooks/useRouteScroll.js';
import { usePageTransitions } from '../hooks/usePageTransitions.js';

/** Answer `(prefers-reduced-motion: reduce)` with `reduce`; everything else no. */
const setReducedMotion = reduce => {
  window.matchMedia = vi.fn().mockImplementation(query => ({
    matches: reduce && query.includes('prefers-reduced-motion: reduce'),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
};

let originalMatchMedia;
let scrollTo;
let section;
beforeEach(() => {
  originalMatchMedia = window.matchMedia;
  scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  scrollTo.mockClear();
  section = document.createElement('section');
  section.id = 'contact';
  document.body.appendChild(section);
});
afterEach(() => {
  window.matchMedia = originalMatchMedia;
  section.remove();
});

describe('scrollBehavior', () => {
  it('is smooth by default', () => {
    setReducedMotion(false);
    expect(scrollBehavior()).toBe('smooth');
  });

  it('is auto when reduced motion is requested, leaving it to the stylesheet', () => {
    setReducedMotion(true);
    expect(scrollBehavior()).toBe('auto');
  });

  it('follows the setting when it changes while the page is open', () => {
    setReducedMotion(false);
    expect(scrollBehavior()).toBe('smooth');
    setReducedMotion(true);
    expect(scrollBehavior()).toBe('auto');
  });

  it('falls back to smooth where matchMedia does not exist', () => {
    window.matchMedia = undefined;
    expect(scrollBehavior()).toBe('smooth');
  });
});

describe('the scrolls that use it', () => {
  it('nav: navigateToSection does not force an animated scroll under reduced motion', () => {
    setReducedMotion(true);
    const { result } = renderHook(() => usePageTransitions());
    act(() => result.current.navigateToSection('contact'));
    expect(scrollTo).toHaveBeenCalledWith({
      top: section.offsetTop - 80,
      behavior: 'auto',
    });
  });

  it('nav: navigateToSection still animates otherwise', () => {
    setReducedMotion(false);
    const { result } = renderHook(() => usePageTransitions());
    act(() => result.current.navigateToSection('contact'));
    expect(scrollTo).toHaveBeenCalledWith({
      top: section.offsetTop - 80,
      behavior: 'smooth',
    });
  });

  it('hashed URL: the landing does not force an animated scroll under reduced motion', async () => {
    setReducedMotion(true);
    let navigate;
    const Probe = () => {
      useRouteScroll();
      const nav = useNavigate();
      useEffect(() => {
        navigate = nav;
      }, [nav]);
      return null;
    };
    render(
      <MemoryRouter initialEntries={['/privacy']}>
        <Routes>
          <Route path='*' element={<Probe />} />
        </Routes>
      </MemoryRouter>
    );
    act(() => navigate('/#contact'));

    await waitFor(() =>
      expect(scrollTo).toHaveBeenCalledWith({
        top: section.offsetTop - HEADER_OFFSET,
        behavior: 'auto',
      })
    );
  });
});
