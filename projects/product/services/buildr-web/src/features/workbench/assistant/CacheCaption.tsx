import { useEffect, useRef, useState } from 'react';
import { Button, Popover, Progress, theme } from 'antd';
import { exited } from '../../../../../buildr-harness-web/src/http.ts';
import { useBot } from './BotPicker';
import { cacheCaption, cacheRows, type CacheRates } from './cache-caption';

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
  const [rates, setRates] = useState<CacheRates>();
  const [failed, setFailed] = useState(false);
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
      const next = await get<CacheRates>('assistant/diagnostics?range=1h',
        AbortSignal.any([signal, AbortSignal.timeout(10000)])).catch(() => undefined);
      if (signal.aborted) return;
      pending = false;
      setRates(next);
      setFailed(!next);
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

  const rows = cacheRows(rates).map(row => ({ ...row, color: row.role === '答复' ? token.colorPrimary : token.purple }));
  return (
    <Popover
      placement="top"
      trigger={window.matchMedia('(hover: hover)').matches ? ['hover', 'click'] : 'click'}
      onOpenChange={open => { if (open) refresh.current(); }}
      content={
        <div className="bot-cache-summary">
          <div className="bot-cache-heading"><strong>模型缓存命中率</strong><span className="bot-cache-secondary">最近一小时</span></div>
          {rows.map(row => (
            <div key={row.role} className="bot-cache-row">
              <Ring {...row} />{row.role}<strong>{row.label}</strong>
              <span className="bot-cache-secondary">{failed ? '读取失败' : !rates ? '读取中' : row.tokens ?? row.missing}</span>
            </div>
          ))}
          {rows.some(row => row.tokens) && <div className="bot-cache-secondary" style={{ textAlign: 'right' }}>缓存输入 / 已报告输入 Token</div>}
        </div>
      }
    >
      <Button type="text" size="small" className="bot-cache-caption" aria-label={`查看最近一小时缓存命中率：${cacheCaption(rates)}`}>
        {rows.map(row => <Ring key={row.role} {...row} />)}
      </Button>
    </Popover>
  );
}
