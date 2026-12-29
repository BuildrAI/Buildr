import { firstNewOutput } from './feed-pages';
import { useLayoutEffect, useRef, useState } from 'react';
import { readOptionalPreference, writeOptionalPreference } from '../../../lib/optional-preferences';
import type { State } from './api';

const key = (profile: string) => 'buildr.assistant.read:' + profile;
export function readTail(profile: string) {
  const value = readOptionalPreference(key(profile), () => sessionStorage);
  return value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
}

export function useNewOutput(profile: string, active: boolean, state?: State) {
  const [marker, mark] = useState<string>();
  const returning = useRef(true);
  const previous = useRef<State | undefined>(undefined);
  useLayoutEffect(() => {
    if (!profile) return;
    function leave() {
      returning.current = true;
      mark(undefined);
    }
    if (!active) return leave();
    const visibility = () => { if (document.hidden) leave(); };
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, [profile, active]);
  useLayoutEffect(() => {
    // A retained surface shows its old state before the first successful poll.
    if (!profile || !state || previous.current === state) return;
    previous.current = state;
    if (!active || document.hidden) return;
    if (returning.current) {
      returning.current = false;
      mark(firstNewOutput(state, readTail(profile)));
    }
    writeOptionalPreference(key(profile), String(state.messages.at(-1)?.seq ?? 0), () => sessionStorage);
  }, [profile, active, state]);
  return marker;
}
