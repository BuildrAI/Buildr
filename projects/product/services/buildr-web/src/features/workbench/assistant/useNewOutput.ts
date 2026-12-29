import { readingBatch, type ReadingBatch } from './feed-pages';
import { useLayoutEffect, useRef, useState } from 'react';
import { readOptionalPreference, writeOptionalPreference } from '../../../lib/optional-preferences';
import type { State } from './api';

const key = (profile: string) => 'buildr.assistant.read:' + profile;
export function readTail(profile: string) {
  const value = readOptionalPreference(key(profile), () => sessionStorage);
  return value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
}

export function useNewOutput(profile: string, active: boolean, state: State | undefined, messages: State['messages'], paused: boolean) {
  const [batch, update] = useState<ReadingBatch>(() => ({ tail: profile ? readTail(profile) : undefined, count: 0 }));
  const returning = useRef(true);
  const previous = useRef<State | undefined>(undefined);
  useLayoutEffect(() => {
    if (!profile) return;
    function leave() {
      returning.current = true;
    }
    if (!active) return leave();
    const visibility = () => { if (document.hidden) leave(); };
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, [profile, active]);
  useLayoutEffect(() => {
    // A retained surface shows its old state before the first successful poll.
    if (!profile || !state || !active || document.hidden) return;
    if (returning.current && previous.current === state) return;
    previous.current = state;
    const resumed = returning.current;
    returning.current = false;
    update(old => {
      const next = readingBatch(old, messages, paused, resumed);
      return old.tail === next.tail && old.marker === next.marker && old.count === next.count ? old : next;
    });
    if (!paused) writeOptionalPreference(key(profile), String(messages.at(-1)?.seq ?? 0), () => sessionStorage);
  }, [profile, active, state, messages, paused]);
  return batch;
}
