/**
 * @file focusTarget.test.jsx
 * @author Aswin
 * @copyright © 2025 Aswin. All rights reserved.
 * @description Focus follows a programmatic scroll (src/utils/focusTarget.js), and
 *   the 404 page's "Go back" has somewhere to go when there is no history.
 */

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render, renderHook, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { focusTarget } from '../utils/focusTarget.js';
import { usePageTransitions } from '../hooks/usePageTransitions.js';
import NotFound from '../components/NotFound.jsx';

describe('focusTarget', () => {
  let section;
  beforeEach(() => {
    section = document.createElement('section');
    section.id = 'contact';
    document.body.appendChild(section);
  });
  afterEach(() => section.remove());

  it('focuses a section that is not normally focusable', () => {
    focusTarget(section);
    expect(document.activeElement).toBe(section);
  });

  it('keeps the section out of the tab order and marks it for the stylesheet', () => {
    focusTarget(section);
    expect(section.getAttribute('tabindex')).toBe('-1');
    expect(section.hasAttribute('data-scroll-target')).toBe(true);
  });

  it('leaves the scroll position to the caller', () => {
    const focus = vi.spyOn(section, 'focus');
    focusTarget(section);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('does not overwrite a tabindex the element already has', () => {
    section.setAttribute('tabindex', '0');
    focusTarget(section);
    expect(section.getAttribute('tabindex')).toBe('0');
    // Its own focus styling stays in force, so it is not marked.
    expect(section.hasAttribute('data-scroll-target')).toBe(false);
  });

  it('ignores a target that does not exist', () => {
    expect(() => focusTarget(null)).not.toThrow();
    expect(() => focusTarget(undefined)).not.toThrow();
  });

  it('is what the nav does after it scrolls', () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const { result } = renderHook(() => usePageTransitions());
    act(() => result.current.navigateToSection('contact'));
    expect(document.activeElement).toBe(section);
  });
});

describe('404 "Go back"', () => {
  const Home = () => <p>home page</p>;
  const mount = () =>
    render(
      <MemoryRouter initialEntries={['/nope']}>
        <Routes>
          <Route path='/' element={<Home />} />
          <Route path='*' element={<NotFound />} />
        </Routes>
      </MemoryRouter>
    );

  let back;
  let length;
  beforeEach(() => {
    back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    length = vi.spyOn(window.history, 'length', 'get');
  });
  afterEach(() => vi.restoreAllMocks());

  it('goes back when there is a page to go back to', () => {
    length.mockReturnValue(3);
    mount();
    fireEvent.click(screen.getByRole('button', { name: /go back/i }));
    expect(back).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('home page')).not.toBeInTheDocument();
  });

  it('goes home when this page is the first entry in the history', () => {
    // A link opened in a new tab: history.back() would silently do nothing.
    length.mockReturnValue(1);
    mount();
    fireEvent.click(screen.getByRole('button', { name: /go back/i }));
    expect(back).not.toHaveBeenCalled();
    expect(screen.getByText('home page')).toBeInTheDocument();
  });
});
