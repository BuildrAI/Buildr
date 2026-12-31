import { useEffect, useRef, useState } from 'react';
import { UsageFooter } from '../../../../../buildr-harness-web/src/conversation';
import { exited } from '../../../../../buildr-harness-web/src/http.ts';
import { useBot } from './BotPicker';
import { cacheRows, windowPercent, type CacheTotals } from './cache-caption';

export function CacheCaption({ visible, revision }: { visible: boolean; revision?: string }) {
  const { get } = useBot();
  const [totals, setTotals] = useState<CacheTotals | null>();
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, exited]);
    let timer: number;
    let pending = false;
    let again = false;
    async function load() {
      window.clearTimeout(timer);
      if (signal.aborted || document.hidden) return;
      // Do not abort an in-flight read on each activity change. Keep one trailing refresh.
      if (pending) {
        again = true;
        return;
      }
      pending = true;
      const next = await get<CacheTotals>('assistant/cache-totals',
        AbortSignal.any([signal, AbortSignal.timeout(10000)])).catch(() => null);
      if (signal.aborted) return;
      pending = false;
      setTotals(next ?? null);
      timer = window.setTimeout(load, again ? 250 : 60000);
      again = false;
    }
    refresh.current = load;
    document.addEventListener('visibilitychange', load, { signal });
    void load();
    return () => {
      controller.abort();
      refresh.current = () => {};
      window.clearTimeout(timer);
    };
  }, [visible, get]);
  const last = useRef(revision);
  useEffect(() => {
    if (revision === last.current) return;
    last.current = revision;
    const timer = window.setTimeout(() => refresh.current(), 350);
    return () => window.clearTimeout(timer);
  }, [revision]);

  const rows = cacheRows(totals);
  const context = totals?.context;
  const percent = windowPercent(context);
  return <UsageFooter
    cacheLabel={rows[0].percent === null ? '—' : rows[0].label}
    onInspect={() => refresh.current()}
    cacheDetails={<div className="bot-cache-summary">
      <div className="bot-cache-heading"><strong>原生会话缓存命中率</strong> · 底栏显示答复</div>
      {rows.map(row => <div key={row.role}>
        <div className="bot-cache-row">{row.role}<strong>{row.label}</strong></div>
        {row.tokens && <div className="bot-cache-secondary">{row.tokens}</div>}
      </div>)}
    </div>}
    contextPercent={percent}
    contextDetails={<div><strong>答复会话上下文窗口</strong>
      {context && percent !== undefined ? <>
        <div>已用 {context.usedTokens.toLocaleString()} / {context.windowTokens.toLocaleString()} Token</div>
        <div>使用率 {percent}% · 剩余 {100 - percent}%</div>
      </> : <div>{totals === undefined ? '读取中' : totals === null ? '读取失败' : '尚未收到原生窗口报告'}</div>}
    </div>}
  />;
}
