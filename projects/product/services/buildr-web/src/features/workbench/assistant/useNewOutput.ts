import { readingBatch, type ReadingBatch } from './feed-pages';
import { useSyncExternalStore, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { readOptionalPreference, writeOptionalPreference } from '../../../lib/optional-preferences';
import type { State } from './api';

const key = (profile: string) => 'buildr.assistant.read:' + profile;
export function readTail(profile: string) {
  const value = readOptionalPreference(key(profile), () => sessionStorage)
    ?? readOptionalPreference('buildr.assistant.dot:' + profile, () => sessionStorage);
  return value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
}

function subscribeFocus(sync: () => void) {
  window.addEventListener('blur', sync);
  window.addEventListener('focus', sync);
  document.addEventListener('visibilitychange', sync);
  return () => {
    window.removeEventListener('blur', sync);
    window.removeEventListener('focus', sync);
    document.removeEventListener('visibilitychange', sync);
  };
}

export const windowFocused = () => !document.hidden && document.hasFocus();
export function useWindowFocus() {
  return useSyncExternalStore(subscribeFocus, windowFocused);
}

export function useNewOutput(
  profile: string, active: boolean, state: State | undefined, messages: State['messages'], paused: boolean,
  scroll: RefObject<HTMLDivElement | null>, placeUnread: (view: HTMLElement, marker: HTMLElement) => void,
) {
  const [locating, locate] = useState(false);
  const [batch, update] = useState<ReadingBatch>(() => ({ tail: profile ? readTail(profile) : undefined, count: 0 }));
  const returning = useRef(true);
  const previous = useRef<State | undefined>(undefined);
  useLayoutEffect(() => {
    if (!profile) return;
    if (!active) {
      returning.current = true;
      locate(false);
    }
  }, [profile, active]);
  useLayoutEffect(() => {
    // A retained surface shows its old state before the first successful poll.
    if (!profile || !state || !active || !windowFocused()) return;
    if (returning.current && previous.current === state) return;
    previous.current = state;
    const resumed = returning.current;
    returning.current = false;
    // Freeze the old cursor until the NEW element has actually been placed.
    const next = readingBatch(batch, messages, paused || resumed || locating, resumed);
    if (resumed && next.count) {
      locate(true);
    }
    const result = resumed && !next.count && !paused ? readingBatch(batch, messages, false, false) : next;
    if (batch.tail !== result.tail || batch.marker !== result.marker || batch.count !== result.count) update(result);
    if (result.tail !== undefined && !locating && !(resumed && next.count))
      writeOptionalPreference(key(profile), String(result.tail), () => sessionStorage);
  }, [profile, active, state, messages, paused, locating, batch]);
  useLayoutEffect(() => {
    const view = scroll.current;
    if (!locating || !active || !view || !batch.marker) return;
    const place = () => {
      if (!view.clientHeight || !windowFocused()) return;
      const marker = view.querySelector<HTMLElement>('.bot-new-output');
      if (!marker) return;
      placeUnread(view, marker);
      locate(false);
    };
    const observer = new ResizeObserver(place);
    observer.observe(view);
    place();
    return () => observer.disconnect();
  }, [locating, active, scroll, placeUnread, batch.marker]);
  return batch;
}
