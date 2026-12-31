import { useLayoutEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';

// A single tab-local snapshot, never a preference for new links or other windows.
const storageKey = 'buildr.reload-view:v1';
const readers = new Map<string, { active: () => boolean; read: () => unknown }>();
function identity() {
  return JSON.stringify([document.querySelector('meta[name="buildr-web-profile"]')?.getAttribute('content'),
    window.history.state?.key ?? 'default']);
}
function restore() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
    sessionStorage.removeItem(storageKey);
    if (saved?.identity === identity() && (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)?.type === 'reload') return saved;
  } catch { /* Optional storage. */ }
  return null;
}
const initial = typeof window === 'undefined' ? null : restore();
function save() {
  try {
    const values = Object.fromEntries(Array.from(readers).filter(([, reader]) => reader.active())
      .map(([name, reader]) => [name, reader.read()]));
    sessionStorage.setItem(storageKey, JSON.stringify({identity: identity(), values}));
  } catch { /* Losing a view must not block navigation. */ }
}

/** Retained outlets have their own Location; never let a background page save over the visible one. */
export function useReloadView(name: string, read: () => unknown): unknown {
  const location = useLocation();
  const id = JSON.stringify([location.key, location.pathname, location.search, location.hash, name]);
  useLayoutEffect(() => {
    if (readers.size === 0) window.addEventListener('pagehide', save);
    readers.set(id, {read, active: () => location.pathname === window.location.pathname &&
      location.search === window.location.search && location.hash === window.location.hash &&
      location.key === (window.history.state?.key ?? 'default')});
    return () => {
      readers.delete(id);
      if (!readers.size) window.removeEventListener('pagehide', save);
    };
  }, [id, read]);
  return initial?.values?.[id];
}

export function useReloadField<T extends string | boolean>(name: string, fallback: T) {
  const saved = useReloadView(name, (): T => value);
  const [value, setValue] = useState<T>(() => typeof saved === typeof fallback ? saved as T : fallback);
  return [value, setValue] as const;
}
