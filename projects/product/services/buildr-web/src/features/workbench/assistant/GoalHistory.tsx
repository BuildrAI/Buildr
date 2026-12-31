import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MessageAttachments } from './MessageAttachments';
import { Button } from 'antd';
import { WorkbenchMarkdown } from '../components/WorkbenchMarkdown';
import { useBot } from './BotPicker';
import { problem, type Goal, type Job, type Message } from './api';
import { goalEntries } from './goal-history';
import './goal-history.css';

type Page = { messages: Message[]; earlier: boolean };
type Props = {
  goal: Goal;
  jobs: Job[];
  messages: Message[];
  open(job: Job): void;
  jump(id: string): void;
  visible: boolean;
  tick: number;
};
const stages = { active: '进行中', todo: '待办', completed: '已完成', abandoned: '已取消' };

export function GoalHistory({ goal, jobs, messages, open, jump, visible, tick }: Props) {
  const { get } = useBot();
  const [mine, filter] = useState(false);
  const [page, setPage] = useState<Page>();
  const [before, request] = useState<number>();
  const [error, fail] = useState('');
  const [retry, reload] = useState(0);
  const [readingStart, seek] = useState(false);
  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const anchor = useRef<{ height: number; top: number } | undefined>(undefined);
  const oldest = page?.messages.at(-1)?.seq;
  const pending = !page || (before !== undefined && oldest === before);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ goal: goal.id });
    if (before) params.set('before', String(before));
    fail('');
    void get<Page>(
      'assistant/timeline?' + params,
      AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        if (before && feed.current && !follow.current)
          anchor.current = { height: feed.current.scrollHeight, top: feed.current.scrollTop };
        setPage((prev) =>
          before && prev
            ? { ...result, messages: [...prev.messages.filter((m) => m.seq >= before), ...result.messages] }
            : result,
        );
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          fail(problem(e));
          seek(false);
        }
      });
    return () => controller.abort();
  }, [goal.id, before, retry, tick]);
  const entries = useMemo(
    () => goalEntries(goal, jobs, page?.messages ?? [], messages, mine, page?.earlier ?? true),
    [goal, jobs, page, messages, mine],
  );
  useLayoutEffect(() => {
    const box = feed.current;
    if (!box || !visible) return;
    if (readingStart && page && !pending) {
      if (page.earlier && oldest) {
        request(oldest);
        return;
      }
      seek(false);
      box.scrollTop = 0;
    } else if (follow.current) box.scrollTop = box.scrollHeight;
    else if (anchor.current) box.scrollTop = anchor.current.top + box.scrollHeight - anchor.current.height;
    anchor.current = undefined;
  }, [entries, visible, page, pending, oldest, readingStart]);
  function latest() {
    seek(false);
    follow.current = true;
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }
  return (
    <section className="goal-history" aria-label="目标记录">
      <header>
        <Button
          size="small"
          aria-pressed={mine}
          type={mine ? 'primary' : 'text'}
          onClick={() => {
            filter(!mine);
            latest();
          }}
        >
          只看我的要求
        </Button>
        <Button
          type="text"
          size="small"
          disabled={readingStart || !!error}
          onClick={() => {
            follow.current = false;
            seek(true);
          }}
        >
          {readingStart ? '读取中…' : '从头读'}
        </Button>
        <Button type="text" size="small" onClick={latest}>
          回到最新
        </Button>
      </header>
      {error && (
        <div role="alert">
          {error}
          <Button type="link" onClick={() => reload((v) => v + 1)}>
            重试
          </Button>
        </div>
      )}
      <div
        className="goal-stream bot-feed"
        ref={feed}
        tabIndex={0}
        aria-label="沟通历史"
        onScroll={(e) => {
          const box = e.currentTarget;
          if (!visible || readingStart || !box.clientHeight) return;
          follow.current = box.scrollHeight - box.scrollTop - box.clientHeight <= 8;
          if (box.scrollTop < 12 && page?.earlier && !pending && !error) request(oldest);
        }}
      >
        {page?.earlier && (
          <Button
            type="link"
            size="small"
            disabled={pending || !!error}
            onClick={() => {
              follow.current = false;
              request(oldest);
            }}
          >
            更早记录
          </Button>
        )}
        {!entries.length && !error && (
          <p className="bot-muted">{pending ? '正在加载…' : mine ? '暂无我的要求' : '暂无目标记录'}</p>
        )}
        {entries.map(({ key, day, at, message, change, related }, index) => (
          <div key={key}>
            {entries[index - 1]?.day !== day && <div className="goal-marker">{day}</div>}
            {message && (
              <div className={'goal-bubble ' + message.role}>
                <div
                  className={'bot-message ' + message.role}
                  title="定位主聊原消息"
                  onClick={(event) => {
                    const target = event.target as Element;
                    if (event.defaultPrevented || !event.currentTarget.contains(target) ||
                        target.closest('a, button, input, textarea, select, summary, [role="button"], .bot-message-attachments')) return;
                    const selection = window.getSelection();
                    if (selection && !selection.isCollapsed && selection.containsNode(event.currentTarget, true)) return;
                    jump(message.id);
                  }}
                >
                  {message.role === 'user' ? message.text : <WorkbenchMarkdown text={message.text} />}
                  {message.attachments && <MessageAttachments messageId={message.id} attachments={message.attachments} />}
                </div>
                <footer>
                  <span>{message.role === 'user' ? '我' : '助手'}</span>
                  <button type="button" title="定位主聊原消息" onClick={() => jump(message.id)}>
                    {new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}
                  </button>
                  {related.map((j) => (
                    <button key={j.id} type="button" onClick={() => open(j)}>
                      {j.summaryMessage === message.id && j.phase === 'delivered' ? (j.delivery === 'ready' ? '待交付 · ' : '已交付 · ') : ''}
                      {j.title} →
                    </button>
                  ))}
                </footer>
              </div>
            )}
            {change && (
              <div className="goal-change">
                {change.description && (
                  <details>
                    <summary>目标描述已更新 · 查看变化</summary>
                    <b>此前</b>
                    <p>{change.description.before}</p>
                    <b>改为</b>
                    <p>{change.description.after}</p>
                  </details>
                )}
                {change.attention?.kind === 'acceptance' && (
                  <div className="goal-acceptance">已提交成果，等待确认 · {change.attention.reason}</div>
                )}
                {change.attention?.kind === 'decision' && (
                  <details>
                    <summary>提出决策事项</summary>
                    <p>{change.attention.reason}</p>
                  </details>
                )}
                {change.response && (
                  <details>
                    <summary>事项处理记录</summary>
                    <p>{change.response}</p>
                  </details>
                )}
                {change.deliveryFact && <div>交付 · {change.deliveryFact.method} · {change.deliveryFact.version} · {new Date(change.deliveryFact.at).toLocaleString()}</div>}
                    {!change.deliveryFact && change.delivery && <div>{change.delivery === 'ready' ? '待交付' : change.delivery === 'keep' ? '已交付，保留现场' : '已交付'}</div>}
                {change.stage &&
                  (change.outcome ? (
                    <details>
                      <summary>
                        {stages[change.stage]} · {change.stage === 'completed' ? '查看成果' : '查看原因'}
                      </summary>
                      <WorkbenchMarkdown text={change.outcome} />
                    </details>
                  ) : (
                    <div>{stages[change.stage]}</div>
                  ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
