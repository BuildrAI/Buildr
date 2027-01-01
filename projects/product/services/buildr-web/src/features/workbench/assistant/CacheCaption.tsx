import { useEffect, useRef, useState } from 'react';
import { UsageFooter } from '../../../../../buildr-harness-web/src/conversation';
import { exited } from '../../../../../buildr-harness-web/src/http.ts';
import { UsageReport } from './UsageReport';
import { useBot } from './BotPicker';
import { cacheRows, type CacheTotals } from './cache-caption';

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
  return <div className="bot-usage-footer"><UsageFooter
    cacheLabel={rows[0].percent === null ? '—' : rows[0].label}
    onInspect={() => refresh.current()}
    cacheDetails={<div className="bot-cache-summary">
      <div className="bot-cache-heading"><strong>原生会话缓存命中率</strong> · 底栏显示答复</div>
      <div className="bot-cache-secondary">各常驻会话分别统计累计缓存输入 ÷ 累计输入。临时会话不计入，— 表示答复会话暂无可用读数。</div>
      {rows.map(row => <div key={row.role}>
        <div className="bot-cache-row">{row.role}<strong>{row.label}</strong></div>
        {row.tokens && <div className="bot-cache-secondary">{row.tokens}</div>}
      </div>)}
    </div>}
  /><UsageReport/></div>;
}
