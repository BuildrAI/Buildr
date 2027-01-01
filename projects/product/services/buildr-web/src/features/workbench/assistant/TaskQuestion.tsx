import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from 'antd';
import { HarnessRequestCard } from '../../../../../buildr-harness-web/src/conversation';
import type { Decision, Job } from './api';
import { PendingOperation } from './api';

const labels = { pending: '待回答', unknown: '待确认', expired: '已失效', answered: '已回答' };
export function promptOf({request:r}: Decision) {
  return r.questions?.map(q => q.label).join(' · ') || r.title;
}
function parts({request:r, answer}: Decision) {
  const questions = r.questions?.length ? r.questions : [{label:r.title, options:r.options, id:''}];
  return questions.map(q => {
    const value = q.id ? (answer as Record<string, unknown>)?.[q.id] : answer;
    const text = (Array.isArray(value) ? value : [value]).map(v => {
      if (typeof v === 'string') return q.options?.find(o => o.id === v)?.label ?? v;
      return v?.text ?? JSON.stringify(v);
    }).join('、');
    return {...q, text};
  });
}
export function QuestionSummary({record, open, source}: {record:Decision;open:()=>void;source?:()=>void}) {
  const {request:r, status} = record;
  const [expanded, expand] = useState(false);
  const items = parts(record);
  const count = items.reduce((n,q) => n + (q.options?.length ?? 0), 0);
  const custom = !r.questions?.length || r.questions.some(q => q.allowOther || !q.options?.length);
  return <article className="decision-summary" data-status={status}>
    <header><b>{labels[status]}</b><button disabled={!source} onClick={source}>{record.title}{source && ' ↗'}</button></header>
    <strong title={promptOf(record)}>{promptOf(record)}</strong>
    <footer>{status === 'answered' ? <><span>你的回答：{items.map(q => q.text).join('；')}</span>
      <time dateTime={record.answeredAt}>{record.answeredAt && new Date(record.answeredAt).toLocaleString([], {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time></>
      : <span>{count ? `${count} 个选项` : '自由回答'}{count > 0 && custom && ' · 可自定义回答'}</span>}
      {status === 'pending' ? <Button size="small" onClick={open}>查看并回答</Button> :
        <Button size="small" type="text" aria-expanded={expanded} onClick={() => expand(!expanded)}>{expanded?'收起详情':'查看详情'}</Button>}
    </footer>
    {expanded && <section>{r.description && <p>{r.description}</p>}{r.progress && <p>{r.progress}</p>}
      {items.map(q => <div key={q.id}><strong>{q.label}</strong>
        <ul>{q.options?.map(o => <li key={o.id}>{o.label}{o.description && <div>{o.description}</div>}</li>)}</ul>
        {status === 'answered' && <p>你的回答：{q.text}</p>}</div>)}
    </section>}
  </article>;
}

export function QuestionPanel({record, item, visible, close, busy, submit}: {
  record: Decision; item: Job; visible:boolean; close:()=>void; busy:boolean; submit:(answer:unknown)=>Promise<unknown>;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  const [visited, visit] = useState(false);
  useLayoutEffect(() => {
    if (visible) { visit(true); panel.current?.showModal(); }
    else panel.current?.close();
  }, [visible]);
  const r = record.request;
  return <dialog className="decision-panel" ref={panel} aria-label="回答任务问题" onCancel={close}>
    <header><strong>{item.title}</strong><Button onClick={close}>稍后处理</Button></header>
    {error && <p role="alert">{error}</p>}
    {(visible || visited) && <div className="bot-decision">
      <HarnessRequestCard request={r} provider={item.connection} busy={busy || !!item.stopping || record.status !== 'pending'}
        decisionContext={<div className="bot-question-context">
          {r.progress && <div>{r.progress}</div>}
          {!r.progress && !r.description && <div>本次提问未附进展说明。</div>}
          {item.questionTask && <details><summary>任务说明</summary><div>{item.questionTask}</div></details>}
        </div>}
        onReply={async answer => {
          setError('');
          try { await submit(answer); }
          catch (e) { setError(e instanceof PendingOperation ? '结果待确认，请勿重复提交。' : `回答失败，可重试。${e instanceof Error ? e.message : ''}`); }
        }}/>
    </div>}
  </dialog>;
}
