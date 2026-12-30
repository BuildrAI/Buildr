import {useBot} from './BotPicker';
import { useEffect, useRef, useState } from 'react';
import { type Message } from './api';
import { deliver, enqueueOrSend, nextPending, lifetime, outbox, type Pending } from './outbox';

export function useOutbox(profile: string, refresh: () => Promise<void>, messages: Message[]) {
  const {id:instance,received,sendMessage,uploadAttachment}=useBot();
  const latest = useRef(refresh);
  latest.current = refresh;
  const [box] = useState(() => outbox(profile));
  const [items, set] = useState<Pending[]>([]);
  const [error, report] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const [bus] = useState(() => new EventTarget());
  const wake = () => bus.dispatchEvent(new Event('wake'));
  useEffect(() => {
    // A late server echo is authoritative even after the retry deadline.
    for (const item of items) {
      if (item.phase === 'failed' && messages.some((m) => m.id === item.id)) {
        void box.change(item).then(
          (ok) => {
            if (ok) wake();
          },
          () => report('无法清理已送达的消息。'),
        );
      }
    }
  }, [items, messages, box, bus]);
  useEffect(() => {
    if (!instance) return;
    let live = true,
      running = false,
      again = false,
      timer: number,
      revision = 0;
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(box.name) : null;
    async function changed() {
      if (!live) return;
      channel?.postMessage(null);
      await load();
    }
    async function load() {
      const token = ++revision;
      const rows = await box.list();
      if (live && token === revision) set(rows);
      return rows;
    }
    async function drain() {
      if (!live) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      clearTimeout(timer);
      let delay = 0;
      try {
        const rows = await load();
        if (live) setUnavailable(false);
        if (!rows.some((row) => row.phase !== 'failed')) return;
        delay = 3000;
        const processNext = async () => {
          if (!live) return;
          const item = nextPending(await load());
          if (!item) return;
          await deliver(
            item,
            async (prev, next) => {
              const ok = await box.change(prev, next);
              if (ok) {
                if (!next && live) await latest.current();
                await changed();
                delay = next?.phase === 'waiting' && !next.retryUploadAt ? 3000 : 1;
              }
              return ok;
            },
            { received, send: sendMessage, upload: uploadAttachment },
          );
          report('');
        };
        // Without Web Locks, version checks still fence writes and the server deduplicates by id.
        if (navigator.locks)
          await navigator.locks.request(box.name, { ifAvailable: true }, (lock) => (lock ? processNext() : undefined));
        else await processNext();
      } catch {
        if (live) setUnavailable(true);
        delay = 5000;
      } finally {
        running = false;
        if (live && (delay || again)) timer = window.setTimeout(drain, again ? 0 : delay);
        again = false;
      }
    }
    function local() {
      channel?.postMessage(null);
      void load().catch(() => setUnavailable(true));
      void drain();
    }
    if (channel)
      channel.onmessage = () => {
        void load().catch(() => setUnavailable(true));
        void drain();
      };
    bus.addEventListener('wake', local);
    window.addEventListener('online', drain);
    window.addEventListener('pageshow', drain);
    void drain();
    return () => {
      live = false;
      clearTimeout(timer);
      channel?.close();
      bus.removeEventListener('wake', local);
      window.removeEventListener('online', drain);
      window.removeEventListener('pageshow', drain);
    };
  }, [box, bus]);
  async function enqueue(item: Pending, remember: () => void) {
    const persisted = await enqueueOrSend(item, box.add, { received, send: sendMessage, upload: uploadAttachment }, remember);
    if (!persisted) return;
    set((rows) => (rows.some((row) => row.id === item.id) ? rows : [...rows, item]));
    wake();
  }
  async function action(item: Pending, retry: boolean) {
    try {
      const applied = await box.change(
        item,
        retry
          ? { ...item, phase: 'queued', retryUploadAt: undefined, error: undefined, version: item.version + 1, until: Date.now() + lifetime }
          : undefined,
      );
      report(applied ? '' : '消息状态已变化，请核对最新发送状态。');
      wake();
    } catch {
      report('未能更新待发送消息，请刷新核对。');
    }
  }
  return { items, error: error || (unavailable ? '待发队列暂不可用，正在自动恢复。' : ''), enqueue, action };
}
