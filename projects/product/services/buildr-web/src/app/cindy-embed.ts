import { useEffect, useState } from 'react';

const STORAGE_KEY = 'buildr.cindy-embed';

function remember() {
  try { sessionStorage.setItem(STORAGE_KEY, '1'); } catch { /* Private mode keeps the live signal. */ }
}

/** Cindy's plugin webview injects host colors and may open the page with embed=cindy. A normal browser tab does neither. */
export function readCindyEmbed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (sessionStorage.getItem(STORAGE_KEY) === '1') return true;
  } catch { /* Continue with the live signals. */ }
  if (new URLSearchParams(window.location.search).get('embed') === 'cindy') {
    remember();
    return true;
  }
  if (typeof document !== 'undefined' && getComputedStyle(document.documentElement).getPropertyValue('--cindy-workspace-canvas').trim()) {
    remember();
    return true;
  }
  return false;
}

export function useCindyEmbed(): boolean {
  const [embedded, setEmbedded] = useState(readCindyEmbed);
  useEffect(() => {
    if (embedded) return;
    let attempts = 0;
    let timer = 0;
    const check = () => {
      if (readCindyEmbed()) {
        setEmbedded(true);
        return;
      }
      if (attempts++ < 20) timer = window.setTimeout(check, 50);
    };
    timer = window.setTimeout(check, 0);
    return () => window.clearTimeout(timer);
  }, [embedded]);
  return embedded;
}

export function withCindyEmbed(path: string, embedded: boolean): string {
  if (!embedded) return path;
  const url = new URL(path, 'http://buildr.local');
  url.searchParams.set('embed', 'cindy');
  return url.pathname + url.search + url.hash;
}
