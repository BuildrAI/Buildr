import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { get, type State } from './api';
import { locateFeed, type Destination, mergeFeed, type Page } from './feed-pages';

function highlightMessage(node: HTMLElement) {
  // A one-shot animation cannot restart when a hidden pane becomes visible again.
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const still = { outline: '2px solid #21936c' };
    return node.animate([still, still], 1400);
  }
  const clear = '0 0 0 2px transparent, inset 0 0 0 100vmax transparent';
  const glow = '0 0 0 2px #21936c99, inset 0 0 0 100vmax #49c99414';
  return node.animate([
    { boxShadow: clear, easing: 'ease-out' },
    { boxShadow: glow, offset: 0.14 },
    { boxShadow: glow, offset: 0.3, easing: 'ease-in-out' },
    { boxShadow: clear },
  ], 1400);
}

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
  const highlight = useRef<Animation | null>(null);
  const navigation = useRef<AbortController | null>(null);
  const [revealed, reveal] = useState<string>();
  const [hint, setHint] = useState('');
  useLayoutEffect(() => {
    if (!hint || hint === '正在定位…') return;
    const timeout = window.setTimeout(() => setHint(''), 4000);
    return () => window.clearTimeout(timeout);
  }, [hint]);
  async function jump(target: Destination, show: () => void) {
    navigation.current?.abort();
    if ('id' in target && !target.id) return setHint('这条记录没有可靠的原消息关联。');
    const controller = new AbortController();
    navigation.current = controller;
    const signal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    setHint('正在定位…');
    try {
      const found = await locateFeed(page, target,
        async query => (await get<{location: {id: string; seq: number} | null}>(
          'assistant/location?' + new URLSearchParams(query), signal())).location,
        before => get<Page>('assistant/state' + (before ? '?before=' + before : ''), signal()));
      if (controller.signal.aborted) return;
      if (!found) return setHint('goal' in target ? '此目标暂无可定位的进展。' : '原消息已不可用。');
      follow.current = false;
      flushSync(() => {
        show();
        setHint('');
        reveal(found.id);
        setPage(current => {
          // A poll or manual pagination may have completed during the read.
          const merged = new Map(found.page.messages.map(m => [m.seq, m]));
          for (const m of current.messages) merged.set(m.seq, m);
          return { messages: [...merged.values()].sort((a,b) => a.seq-b.seq), earlier: current.earlier && found.page.earlier };
        });
      });
      const node = scroll.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(found.id)}"] > .bot-message`);
      if (!node) return setHint('原消息已不可用。');
      node.scrollIntoView({ block: node.offsetHeight > scroll.current!.clientHeight ? 'start' : 'center', behavior: 'instant' });
      highlight.current?.cancel();
      const animation = highlightMessage(node);
      highlight.current = animation;
      animation.onfinish = () => {
        if (highlight.current === animation) highlight.current = null;
      };
    } catch {
      if (!controller.signal.aborted) setHint('定位失败，请重新点击。');
    }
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
      highlight.current?.cancel();
      highlight.current = null;
      navigation.current?.abort();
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
  return { jump, revealed, hint, scroll, follow, onScroll, events: page.messages, failed, retry: load };
}
