import { useEffect, useState } from 'react';
import { Button, Empty, Modal, Segmented, Spin } from 'antd';
import { useBot } from './BotPicker';
import { formatRate } from './cache-caption';
import './usage-report.css';

const roles = { answer: '答复', decision: '决策', check: '复核', all: '合计' };
const failures = { limited: '限流', timeout: '超时', cancelled: '取消', other: '失败' };
const openings = {
  first: '首次观测',
  directory: '可用空间变化',
  account: '账号变化',
  selection: '连接、模型或档位变化',
  reopened: '同配置重建',
};
const modes = { resident: '常驻', isolated: '隔离', direct: '单次' };
type Base = { role: keyof typeof roles; model?: string; tier?: string };
type Group = Base & {
  calls: number;
  failed: number;
  limited: number;
  input: number;
  output: number;
  cached: number;
  uncached: number;
  inputMissing: number;
  outputMissing: number;
  cacheMissing: number;
  hitRate: number | null;
  medianMs: number | null;
  p95Ms: number | null;
  resident: number;
  isolated: number;
  direct: number;
  nativeSamples: number;
  opened: number;
  compacted: number;
  afterCompaction: number;
  lookups: number;
  images: number;
  savedBytes: number;
};
type Row = Base & {
  at: number;
  failure?: keyof typeof failures;
  mode?: keyof typeof modes;
  lookup?: boolean;
  image?: boolean;
  opened?: boolean;
  opening?: keyof typeof openings;
  compacted?: boolean;
  afterCompaction?: boolean;
  input?: number;
  output?: number;
  cached?: number;
  uncached?: number;
  used?: number;
  window?: number;
  generationMs?: number;
  sessionWaitMs?: number;
  capacityMs?: number;
  firstTextMs?: number;
  gatewayMs?: number;
  nativeReusedBytes?: number;
};
type Report = { total: Group; groups: Group[]; recent: Row[]; through: number };
const number = (n?: number | null) => (n == null ? '—' : n.toLocaleString('zh-CN'));
const seconds = (n?: number | null) => (n == null ? '—' : (n / 1000).toFixed(2) + ' s');
const label = (r: Base) =>
  r.role === 'all' ? '合计' : [roles[r.role], r.model ?? '历史记录', r.tier].filter(Boolean).join(' · ');
const rate = (r: Group) => (r.hitRate == null ? '—' : formatRate(r.hitRate * 100));
function summary(r: Group, sessions: boolean) {
  const measured = r.resident + r.isolated + r.direct;
  const paired = r.calls > r.cacheMissing;
  return sessions
    ? [
        label(r),
        measured ? r.resident : '—',
        measured ? r.isolated : '—',
        measured ? r.direct : '—',
        r.nativeSamples ? r.opened : '—',
        r.nativeSamples ? r.nativeSamples - r.opened : '—',
        r.nativeSamples ? r.compacted : '—',
        r.nativeSamples ? r.afterCompaction : '—',
        measured ? r.lookups : '—',
        measured ? r.images : '—',
        r.limited,
      ]
    : [
        label(r),
        r.calls,
        r.failed,
        number(r.calls > r.inputMissing ? r.input : null),
        number(paired ? r.cached : null),
        number(paired ? r.uncached : null),
        rate(r),
        number(r.calls > r.outputMissing ? r.output : null),
        seconds(r.medianMs),
        seconds(r.p95Ms),
      ];
}
function detail(r: Row) {
  const state = [
    r.failure && failures[r.failure],
    r.mode && modes[r.mode],
    r.opened == null ? '' : r.opened ? '新建' : '复用',
    r.opened && r.opening && openings[r.opening],
    r.compacted && '压缩',
    r.afterCompaction && '压缩后首轮',
    r.lookup && '检索续答',
    r.image && '图片',
  ]
    .filter(Boolean)
    .join(' · ');
  return [
    new Date(r.at).toLocaleString('zh-CN', { hour12: false }),
    label(r),
    state || '—',
    number(r.input),
    number(r.cached),
    number(r.uncached),
    r.input && r.cached != null ? formatRate((100 * r.cached) / r.input) : '—',
    number(r.output),
    r.window ? number(r.used) + ' / ' + number(r.window) : '—',
    seconds(r.generationMs),
    number(r.sessionWaitMs),
    number(r.capacityMs),
    number(r.firstTextMs),
    number(r.gatewayMs),
    number(r.nativeReusedBytes),
  ];
}

export function UsageReport() {
  const { get } = useBot();
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState('today');
  const [tab, setTab] = useState('用量');
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState<Report | null>();
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setData(undefined);
    void get<Report>('assistant/usage?range=' + range, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]))
      .then((report) => {
        if (!controller.signal.aborted) setData(report);
      })
      .catch(() => {
        if (!controller.signal.aborted) setData(null);
      });
    return () => controller.abort();
  }, [open, range, get, refresh]);
  const sessions = tab === '会话';
  const details = tab === '调用明细';
  const columns = details
    ? [
        '完成时间',
        '角色 · 模型 · 档位',
        '状态',
        '输入',
        '缓存',
        '未缓存',
        '命中率',
        '输出',
        '上下文 / 窗口',
        '总耗时',
        '会话等待 ms',
        '容量等待 ms',
        '首字 ms',
        '网关 ms',
        '省略字节',
      ]
    : sessions
      ? [
          '角色 · 模型 · 档位',
          '常驻',
          '隔离',
          '单次',
          '新建',
          '复用',
          '压缩轮',
          '压缩后首轮',
          '检索续答',
          '图片请求',
          '限流失败',
        ]
      : ['角色 · 模型 · 档位', '成功', '失败', '输入', '缓存', '未缓存', '命中率', '输出', '中位耗时', 'P95 耗时'];
  const rows = !data
    ? []
    : details
      ? data.recent.map(detail)
      : [...data.groups, data.total].map((r) => summary(r, sessions));
  return (
    <>
      <button className="bot-usage-trigger" type="button" onClick={() => setOpen(true)}>
        用量统计
      </button>
      <Modal open={open} title="助手用量统计" width={1080} footer={null} onCancel={() => setOpen(false)}>
        <div className="bot-usage">
          <div className="bot-usage-tools">
            <Segmented options={['用量', '会话', '调用明细']} value={tab} onChange={setTab} />
            <Segmented
              options={[
                { label: '近一小时', value: '1h' },
                { label: '今天', value: 'today' },
                { label: '近七天', value: '7d' },
              ]}
              value={range}
              onChange={setRange}
            />
            <Button size="small" onClick={() => setRefresh((v) => v + 1)}>
              刷新
            </Button>
          </div>
          {data === undefined ? (
            <Spin />
          ) : !data ? (
            <p role="alert">用量读取失败，请刷新重试。</p>
          ) : !data.recent.length ? (
            <Empty description="这个时段还没有调用记录" />
          ) : (
            <>
              <div className="bot-usage-table" role="region" aria-label="用量数据" tabIndex={0}>
                <table aria-label={tab} className={details ? undefined : 'bot-usage-summary'}>
                  <thead>
                    <tr>
                      {columns.map((c) => (
                        <th key={c}>{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, i) => (
                      <tr key={i}>
                        {row.map((v, j) => (
                          <td key={j}>{v}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p>
                {details
                  ? '最近 200 次调用，按时间倒序。上下文为当轮已用量与有效窗口。新建标记对比同角色上次观测，首次观测不推断历史。各段耗时可能重叠。'
                  : sessions
                    ? '新建与复用按原生线程统计。压缩轮只计原生压缩完成事件，旧记录未采集的字段显示 —。'
                    : '成功请求按网关 Token 加总。命中率按缓存输入 ÷ 同时报告两项的输入计算，未缓存也只计这部分。耗时包含调度等待。'}
              </p>
              <p>
                截至 {new Date(data.through).toLocaleString('zh-CN')} · 当前助手 · 可查近七天 · 含隔离与单次请求 ·
                缺报输入 {data.total.inputMissing} 次，缺报缓存 {data.total.cacheMissing} 次，缺报输出{' '}
                {data.total.outputMissing} 次。用量不等于账单扣费。
              </p>
            </>
          )}
        </div>
      </Modal>
    </>
  );
}
