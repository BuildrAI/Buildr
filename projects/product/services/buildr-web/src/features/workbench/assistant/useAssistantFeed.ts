import {useBot} from './BotPicker';
import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { type State } from './api';
import { latestButtonVisible, atFeedBottom, alignUnread, alignFeed, observeFeedLayout, trackFeedScroll } from './feed-scroll';
import { locateFeed, type Destination, mergeFeed, type Page } from './feed-pages';

function highlightMessage(node: HTMLElement) {
  // A one-shot animation cannot restart when a hidden pane becomes visible again.
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return node.animate(
    { opacity: reduced ? [1, 1] : [0, 1, 0] },
    {
      pseudoElement: '::before',
      duration: reduced ? 1400 : 800,
      iterations: reduced ? 1 : 2,
      easing: 'ease-in-out',
    },
  );
}

export function useAssistantFeed(state: State, active: boolean) {
  const {get, id}=useBot();
  const [showLatest, setShowLatest] = useState(false);
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  function updateLatest(el: HTMLElement) {
    if (!id || !el.clientHeight) return;
    setAwayFromBottom(!atFeedBottom(el));
    const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
    setShowLatest(visible => latestButtonVisible(gap, visible));
  }
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const position = useRef({ following: true, top: 0 });
  const request = useRef<AbortController | null>(null);

  const [failed, setFailed] = useState(false);
  const [latest, setLatest] = useState(state);
  const [page, setPage] = useState<Page>(state);
  if (latest !== state) {
    setLatest(state);
    setPage(mergeFeed(page, state));
  }
  // A question can settle after its message has slid out of the polling window.
  const stale = page.messages.find(m => m.seq < (state.messages[0]?.seq ?? 0) && m.decision &&
    (m.decision.status === 'pending' || m.decision.status === 'unknown') &&
    !state.jobs.some(j => j.openQuestions?.some(d => d.id === m.id && d.status === m.decision?.status)));
  useLayoutEffect(() => {
    if (!active || !stale) return;
    const controller = new AbortController();
    void get<Page>('assistant/state?before=' + (stale.seq + 1), controller.signal).then(result => {
      const fresh = result.messages.find(m => m.id === stale.id);
      if (!controller.signal.aborted && fresh?.decision && fresh.decision.status !== stale.decision?.status) {
        setPage(current => ({...current, messages:current.messages.map(m => m === stale ? fresh : m)}));
      }
    }).catch(() => { /* Next poll reconciles without resubmitting. */ });
    return () => controller.abort();
  }, [active, get, stale, state]);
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
      position.current.following = false;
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
      position.current.top = scroll.current!.scrollTop;
      updateLatest(scroll.current!);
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
      const node = content.current?.querySelector(':scope > .bubble-row');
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
        position.current.top = el.scrollTop;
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
    if (!active || !el || !content.current) return;
    return observeFeedLayout(el, content.current, position.current, () => updateLatest(el));
  }, [active]);

  const tail = page.messages.at(-1)?.seq;
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!active || !el || !el.clientHeight) return;
    const frame = requestAnimationFrame(() => {
      if (
        !failed &&
        el.clientHeight &&
        (el.scrollHeight <= el.clientHeight || (!position.current.following && el.scrollTop <= el.clientHeight))
      )
        void load();
    });
    return () => cancelAnimationFrame(frame);
  }, [active, before, page.earlier, tail, failed]);

  function onScroll() {
    const el = scroll.current;
    if (!active || !el?.clientHeight) return;
    const up = trackFeedScroll(el, position.current);
    updateLatest(el);
    if (up && !failed && el.scrollTop <= el.clientHeight) void load();
  }
  function placeUnread(view: HTMLElement, marker: HTMLElement) {
    alignUnread(view, marker, position.current);
    updateLatest(view);
  }
  function resumeFollowing() {
    position.current.following = true;
    const el = scroll.current;
    if (active && el) {
      alignFeed(el, position.current);
      updateLatest(el);
    }
  }
  function pauseFollowing(){
    const following = position.current.following;
    position.current.following = false;
    return following;
  }
  return { showLatest, awayFromBottom, placeUnread, pauseFollowing, jump, revealed, hint, scroll, content, onScroll, resumeFollowing, events: page.messages, failed, retry: load };
}
