import { useEffect, useRef, useState } from 'react';
import { Button, Popover, Progress, theme } from 'antd';
import { exited } from '../../../../../buildr-harness-web/src/http.ts';
import { useBot } from './BotPicker';
import { cacheRows, type CacheTotals } from './cache-caption';

function Ring({ percent, color }: { percent: number | null; color: string }) {
  return (
    <span aria-hidden="true" className={`bot-cache-ring${percent === null ? ' empty' : ''}`}>
      {percent !== null && (
        <Progress type="circle" size={14} strokeWidth={15} percent={percent} strokeColor={color} showInfo={false} />
      )}
    </span>
  );
}

export function CacheCaption({ visible, revision }: { visible: boolean; revision?: string }) {
  const { get } = useBot();
  const { token } = theme.useToken();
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

  const rows = cacheRows(totals).map(row => ({ ...row, color: row.role === '答复' ? token.colorPrimary : token.purple }));
  return (
    <Popover
      placement="top"
      trigger={window.matchMedia('(hover: hover)').matches ? ['hover', 'click'] : 'click'}
      onOpenChange={open => { if (open) refresh.current(); }}
      content={
        <div className="bot-cache-summary">
          <div className="bot-cache-heading"><strong>原生会话缓存命中率</strong></div>
          {rows.map(row => (
            <div key={row.role} className="bot-cache-row" title={row.tokens}>
              <Ring {...row} />{row.role}
              {row.percent === null ? <span className="bot-cache-secondary">{row.label}</span> : <strong>{row.label}</strong>}
            </div>
          ))}
        </div>
      }
    >
      <Button type="text" size="small" className="bot-cache-caption" aria-label={`原生会话缓存命中率：${rows.map(row => `${row.role} ${row.label}`).join('，')}`}>
        {rows.map(row => <Ring key={row.role} {...row} />)}
      </Button>
    </Popover>
  );
}
