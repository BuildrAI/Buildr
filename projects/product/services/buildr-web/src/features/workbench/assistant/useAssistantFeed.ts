import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { get, type State } from './api';
import { mergeFeed, type Page } from './feed-pages';

export function useAssistantFeed(state: State, active: boolean) {
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const lastTop = useRef(0);
  const request = useRef<AbortController | null>(null);

  const [failed, setFailed] = useState(false);
  const [latest, setLatest] = useState(state);
  const [page, setPage] = useState<Page>(state);
  if (latest !== state) {
    setLatest(state);
    setPage(mergeFeed(page, state));
  }
  const before = page.messages[0]?.seq;
  async function load() {
    if (!active || !page.earlier || before === undefined || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    try {
      const older = await get<Page>(
        'assistant/state?before=' + before,
        AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      );
      if (controller.signal.aborted) return;
      if (older.earlier && !(older.messages[0]?.seq < before)) throw new Error('历史游标未前进');
      const node = scroll.current?.querySelector(':scope > .bubble-row');
      const top = node?.getBoundingClientRect().top;
      // Commit before another wheel event; measure at response time, not request time.
      flushSync(() => {
        setFailed(false);
        setPage((current) =>
          current.messages[0]?.seq === before
            ? {
                messages: [...older.messages.filter((m) => m.seq < before), ...current.messages],
                earlier: older.earlier,
              }
            : current,
        );
      });
      const el = scroll.current;
      if (el && node?.isConnected && top !== undefined) {
        el.scrollTop += node.getBoundingClientRect().top - top;
        lastTop.current = el.scrollTop;
      }
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (request.current === controller) request.current = null;
    }
  }
  useLayoutEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [active],
  );

  useLayoutEffect(() => {
    const el = scroll.current;
    if (!active || !el) return;
    const observer = new ResizeObserver(() => {
      if (follow.current && el.clientHeight) {
        el.scrollTop = el.scrollHeight;
        lastTop.current = el.scrollTop;
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [active]);

  const tail = page.messages.at(-1)?.seq;
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!active || !el) return;
    if (follow.current) el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
  }, [active, tail, state.pending]);

  useLayoutEffect(() => {
    const el = scroll.current;
    if (!active || !el || !el.clientHeight) return;
    const frame = requestAnimationFrame(() => {
      if (
        !failed &&
        el.clientHeight &&
        (el.scrollHeight <= el.clientHeight || (!follow.current && el.scrollTop <= el.clientHeight))
      )
        void load();
    });
    return () => cancelAnimationFrame(frame);
  }, [active, before, page.earlier, tail, failed]);

  function onScroll() {
    const el = scroll.current!;
    const up = el.scrollTop < lastTop.current;
    lastTop.current = el.scrollTop;
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (up && !failed && el.scrollTop <= el.clientHeight) void load();
  }
  return { scroll, follow, onScroll, events: page.messages, failed, retry: load };
}
