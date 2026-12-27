import './goal-reading.css';
import { PendingOperation, readyGeneration } from './api';
import { observeRead } from './recovery';
import { useEffect, useState, useRef, useLayoutEffect } from 'react';
import { Alert, Button, Dropdown, Modal, Empty, Input, Popconfirm, Popover, Skeleton } from 'antd';
import {
  ArrowLeftOutlined,
  EllipsisOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  UnorderedListOutlined,
  MessageOutlined,
} from '@ant-design/icons';
import { api } from '../../../api';
import { TaskStatusTabs } from '../../task/components/TaskFilters';
import {
  WorkspaceFilterBar,
  WorkspaceBadges,
  WorkStatus,
  WorkForm,
  WorkStatusForm,
  DetailAttentionCard,
  type WorkSummary,
  isWaiting,
  canEdit,
  type WorkList,
} from '../pages/DevelopmentWorkbenchPage';
import { WorkbenchMarkdown } from '../components/WorkbenchMarkdown';
import { GoalBrief } from './GoalBrief';
import { briefLines, compactBrief, keyEvents, sameText } from './goal-brief';
import { WorkMaterialsSection } from '../components/WorkMaterialsSection';
import { ExecutionSessionSection } from '../components/ExecutionSessionSection';
import { FormalTaskSection } from '../components/FormalTaskSection';
import {
  endpoint,
  get,
  post,
  problem,
  phase,
  type Goal,
  type Job,
  type Message,
  type Workspace,
} from './api';

type Props = {
  jump(id: string): void;
  busy: boolean;
  setReferencing(value: boolean): void;
  id?: string;
  inspect(id?: string): void;
  jobs: Job[];
  messages: Message[];
  workspaces: Workspace[];
  focus(job: Job): void;

  target(goal: Goal, material?: string, review?: boolean): void;
  onUpdated(goal: Goal): void;
};
function taskDetail(job: Job) {
  const text = (job.detail ?? '').trim().replace(/\*\*([^*]+)\*\*/g, '$1');
  return text === job.title || text === phase(job) ? '' : text;
}
const time = (at: string | number) =>
  new Date(at).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
const overviewTabs = ['总览', '资料', '执行', '进展'] as const;
export function GoalPanel(props: Props) {
  const { id, inspect, jobs, messages, workspaces, focus, target, onUpdated } = props;
  const [workspace, setWorkspace] = useState('all'),
    [q, query] = useState(''),
    [status, filter] = useState<'live' | 'delivered' | 'review' | 'todo' | 'closed'>('live');
  const [page, show] = useState<WorkList>(),
    [depth, more] = useState(25),
    [tick, reload] = useState(0),
    [loading, load] = useState(false);
  const [panelIssue, panelFail] = useState('');
  const [error, fail] = useState(''),
    [detail, read] = useState<Goal>(),
    [tab, view] = useState<(typeof overviewTabs)[number]>('总览');
  const [editing, edit] = useState<Goal | 'create'>(),
    [changing, change] = useState<Goal>();
  const names = Object.fromEntries(workspaces.map((w) => [w.id, w.name]));
  const revisionKey = jobs.map((j) => `${j.goal}:${j.version}`).join();
  const goal = detail?.id === id ? detail : undefined;
  const refresh = () => {
    reload((n) => n + 1);
  };
  const reset = () => {
    more(25);
    query('');
    filter('live');
    setWorkspace('all');
  };
  useEffect(() => {
    fail('');
    setNotice('');
    setRename(undefined);
    edit(undefined);
    change(undefined);
    setReference(undefined);
    view('总览');
    setAllEvents(false);
    read(undefined);
  }, [id]);
  const rowsRef = useRef<HTMLDivElement>(null);
  const lastRow = useRef<string | undefined>(undefined);
  const [notice, setNotice] = useState('');
  const [rename, setRename] = useState<Goal>();
  const [title, setTitle] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [renameError, setRenameError] = useState('');
  useLayoutEffect(() => {
    if (id) {
      lastRow.current = id;
      return;
    }
    const row = Array.from(rowsRef.current?.querySelectorAll<HTMLButtonElement>('.goal-open') ?? []).find(
      (button) => button.dataset.goal === lastRow.current,
    );
    row?.focus({ preventScroll: true });
  }, [id]);
  useLayoutEffect(() => {
    show(undefined);
    if (rowsRef.current) rowsRef.current.scrollTop = 0;
  }, [q, workspace, status]);
  useEffect(() => {
    panelFail('');
    fail('');
    load(true);

    const stop = observeRead(
      'panel',
      async (signal) => {
        load(true);
        try {
          if (id)
            return {
              goal: await (api(endpoint + 'tasks/' + id, {
                signal,
                headers: { 'x-buildr-session': '', 'x-buildr-goal-panel': '1' },
              }) as Promise<Goal>),
            };
          const params = new URLSearchParams({ q, workspace, status });
          const tasks = new Map<string, WorkSummary>();
          let list: WorkList;
          do {
            params.set('limit', String(Math.min(100, depth - tasks.size)));
            list = await get<WorkList>('tasks?' + params, signal);
            for (const task of list.tasks) tasks.set(task.id, task);
            if (!list.nextCursor || !list.tasks.length || params.get('cursor') === list.nextCursor) break;
            params.set('cursor', list.nextCursor);
          } while (tasks.size < depth);
          return { list: { ...list, tasks: [...tasks.values()] } };
        } finally {
          if (!signal.aborted || signal.reason?.name === 'TimeoutError') load(false);
        }
      },
      (result) => {
        if (result.goal) return read(result.goal);
        show(result.list);
      },
      panelFail,
      id ? '目标详情暂时无法更新，正在重连。' : '目标列表暂时无法更新，正在重连。',
      100,
      readyGeneration,
    );
    return stop;
  }, [id, q, workspace, status, depth, tick, revisionKey]);
  const [reference, setReference] = useState<WorkSummary>();
  useEffect(() => {
    if (!reference || id) return;
    props.setReferencing(true);
    const controller = new AbortController();
    void get<Goal>('tasks/' + reference.id, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        if (
          next.id !== reference.id ||
          next.title !== reference.title ||
          next.expected.slice(0, 240) !== reference.expected ||
          next.status !== reference.status ||
          next.revision < reference.revision
        ) {
          fail('目标已变化，请刷新并核对后再补充。');
        } else target(next);
      })
      .catch((error) => {
        if (!controller.signal.aborted) fail(problem(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setReference(undefined);
      });
    return () => {
      controller.abort();
      props.setReferencing(false);
    };
  }, [reference, id, props.setReferencing]);
  const saved = (next: Goal) => {
    edit(undefined);
    change(undefined);
    read((current) => ({ ...next, goalActions: current?.id === next.id ? current.goalActions : undefined }));
    onUpdated(next);
    inspect(next.id);
    refresh();
  };
  const patch = async (payload: object, route = '') => {
    if (!goal) throw Error('请重新打开目标。');
    const next = (await api(endpoint + 'tasks/' + goal.id + route, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    })) as Goal;
    saved(next);
    if ('attention' in payload && !payload.attention)
      setNotice('已更新记录，未派发新工作。如需继续，请在主聊发送要求。');
  };
  const update = (expectedRevision: number, change: object) => patch({ expectedRevision, ...change });
  const related = (goalId: string) =>
    jobs.filter((j) => j.goal === goalId).sort((a, b) => b.updated - a.updated);
  const list = goal ? related(goal.id) : [];
  const latest = list.find((j) => j.detail && !j.archived);
  const [history, setHistory] = useState<{ goal: string; messages: Message[]; earlier: boolean }>();
  const [before, setBefore] = useState<number>();
  const [historyError, setHistoryError] = useState('');
  useEffect(() => {
    setHistory(undefined);
    setBefore(undefined);
    setHistoryError('');
  }, [id]);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ goal: id });
    if (before) params.set('before', String(before));
    setHistoryError('');
    void get<{ messages: Message[]; earlier: boolean }>(
      'assistant/timeline?' + params,
      AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        setHistory((prev) => ({
          ...result,
          goal: id,
          messages:
            before && prev?.goal === id
              ? [...prev.messages.filter((m) => m.seq >= before), ...result.messages]
              : result.messages,
        }));
      })
      .catch((error) => {
        if (!controller.signal.aborted) setHistoryError(problem(error));
      });
    return () => controller.abort();
  }, [id, before, tick]);
  const historical = history?.goal === id ? history : undefined;
  const recent = goal
    ? messages.filter((m) => m.goal === goal.id || (!m.goal && list.some((j) => j.id === m.task)))
    : [];
  const timeline = [
    ...new Map([...(historical?.messages ?? []), ...recent].map((m) => [m.id, m])).values(),
  ].sort((a, b) => b.seq - a.seq);
  const [allEvents, setAllEvents] = useState(false);
  const milestones = keyEvents(timeline, goal?.progressMessage);
  const visibleEvents = allEvents ? timeline : milestones;
  const jumpButton = (id?: string) =>
    id && (
      <Button
        type="text"
        size="small"
        icon={<MessageOutlined />}
        aria-label="定位主聊消息"
        title={id ? '定位主聊消息' : '没有关联的主聊消息'}
        disabled={!id}
        onClick={() => id && props.jump(id)}
      />
    );
  const [restoring, setRestoring] = useState(false);
  const restore = async (job?: Job) => {
    if (!goal || restoring) return;
    setRestoring(true);
    try {
      const next = (await post('restore', {
        goal: goal.id,
        revision: goal.revision,
        task: job?.id,
        version: job?.version,
      })) as Goal;
      saved(next);
      if (!job) locate('执行');
    } catch (e) {
      if (!(e instanceof PendingOperation)) fail(problem(e));
    } finally {
      setRestoring(false);
    }
  };
  const taskList = (items: Job[]) =>
    items.map((j) => (
      <div key={j.id} className="goal-job">
        <button type="button" className="bot-row" onClick={() => focus(j)}>
          <b>{j.title}</b>
          <small>
            {names[j.scope] || '工作空间不可用'} · {phase(j)}
          </small>
          {taskDetail(j) && <span>{compactBrief(briefLines(taskDetail(j)))}</span>}
        </button>
        {j.result && !sameText(j.result, taskDetail(j)) && (
          <details className="goal-report">
            <summary>执行回报</summary>
            <WorkbenchMarkdown text={j.result} />
          </details>
        )}
        {goal?.status === 'active' && j.archived && j.conversation && !j.replacedBy && (
          <Popconfirm
            title="恢复此执行会话？"
            description="允许助手在后续要求中调度此会话，不重发原指令。"
            okText="确认恢复"
            cancelText="取消"
            onConfirm={() => restore(j)}
          >
            <Button type="link" size="small" disabled={props.busy || restoring}>
              恢复会话
            </Button>
          </Popconfirm>
        )}
      </div>
    ));
  const materialCount = (goal?.materials?.length ?? 0) + (goal?.links?.length ?? 0);
  const totals = page?.facets?.statuses;
  const closed = !!goal && !canEdit(goal);
  const manual = goal?.goalActions?.managed === false;
  const waiting = goal && isWaiting(goal);
  const restoreAllowed = closed && goal?.goalActions?.managed && goal.goalActions.settled;
  const outcome = closed
    ? goal?.result?.summary || goal?.progress
    : goal?.progress || (latest && taskDetail(latest));
  const body = useRef<HTMLDivElement>(null);
  const [feedbackOutside, setFeedbackOutside] = useState(false);
  useEffect(() => {
    const card = body.current?.querySelector('.development-action-card');
    if (!card || !waiting) return;
    const observer = new IntersectionObserver(([entry]) => setFeedbackOutside(!entry.isIntersecting), {
      root: body.current,
    });
    observer.observe(card);
    return () => observer.disconnect();
  }, [goal?.id, waiting, goal?.attention?.kind]);
  function locate(label: (typeof overviewTabs)[number]) {
    const region = body.current?.querySelector<HTMLElement>(`[data-section="${label}"]`);
    if (!region || !body.current) return;
    body.current.scrollTop = region.offsetTop;
    region.focus({ preventScroll: true });
    view(label);
  }
  function trackPosition() {
    const reader = body.current;
    if (!reader) return;
    const active = overviewTabs.filter(
      (label) =>
        (reader.querySelector<HTMLElement>(`[data-section="${label}"]`)?.offsetTop ?? Infinity) <=
        reader.scrollTop + 24,
    );
    view(active.at(-1) ?? '总览');
  }
  const action =
    !closed &&
    goal?.nextStep &&
    briefLines(goal.nextStep, 'action', [goal.attention?.reason ?? '', goal.title]).length &&
    !sameText(goal.nextStep, outcome)
      ? goal.nextStep
      : undefined;
  const omit = [goal?.attention?.reason ?? '', action ?? ''];
  const counts = [0, materialCount, list.length];
  return (
    <section className="bot-goals goal-board" aria-label="目标" aria-busy={loading}>
      {goal && (
        <header className="goal-header">
          <div className="goal-tools">
            <Button
              type="text"
              aria-label="目标列表"
              title="返回目标列表"
              icon={<ArrowLeftOutlined />}
              onClick={() => inspect()}
            />
            <h3 title={goal.title}>{goal.title}</h3>
            <WorkStatus task={goal} />
            {restoreAllowed && (
              <Popconfirm
                title="恢复此目标？"
                description="恢复为进行中，不会重发指令。原会话仍归档，可在执行记录中单独恢复。"
                okText="确认恢复"
                cancelText="取消"
                onConfirm={() => restore()}
              >
                <Button size="small" disabled={props.busy || restoring}>
                  恢复目标
                </Button>
              </Popconfirm>
            )}
            {!closed && !waiting && (
              <Button
                type="primary"
                size="small"
                disabled={props.busy}
                title="带入主聊，发送后再处理"
                onClick={() => target(goal)}
              >
                补充要求
              </Button>
            )}
            {waiting && feedbackOutside && (
              <Button
                type="primary"
                size="small"
                onClick={() =>
                  body.current
                    ?.querySelector('.development-action-card')
                    ?.scrollIntoView({ block: 'nearest' })
                }
              >
                {goal.attention?.kind === 'decision' ? '查看决策' : '查看验收'}
              </Button>
            )}
            <Dropdown
              trigger={['click']}
              menu={{
                items: [
                  ...(!closed
                    ? [
                        { key: 'review', label: '独立复核 · 带入主聊', disabled: props.busy },
                        { key: 'rename', label: '重命名' },
                        { key: 'edit', label: '纠正记录与工作空间' },
                      ]
                    : []),
                  ...(manual ? [{ key: 'status', label: '更正登记状态' }] : []),
                  { key: 'refresh', label: '刷新目标' },
                ],
                onClick: ({ key }) => {
                  if (key === 'refresh') refresh();
                  if (key === 'rename') {
                    setRename(goal);
                    setTitle(goal.title);
                    setRenameError('');
                  }
                  if (key === 'edit') edit(goal);
                  if (key === 'status') change(goal);
                  if (key === 'review') target(goal, undefined, true);
                },
              }}
            >
              <Button type="text" aria-label="目标操作" icon={<EllipsisOutlined />} />
            </Dropdown>
          </div>
          <div role="navigation" aria-label="目标详情" className="goal-tabs">
            {overviewTabs.map((label, i) => (
              <button
                type="button"

                tabIndex={tab === label ? 0 : -1}
                aria-current={tab === label ? 'location' : undefined}
                key={label}
                onKeyDown={(event) => {
                  const next =
                    event.key === 'ArrowLeft'
                      ? (i + 3) % 4
                      : event.key === 'ArrowRight'
                        ? (i + 1) % 4
                        : event.key === 'Home'
                          ? 0
                          : event.key === 'End'
                            ? 3
                            : -1;
                  if (next < 0) return;
                  event.preventDefault();
                  locate(overviewTabs[next]);
                  event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
                }}
                onClick={() => locate(label)}
              >
                {label}
                {counts[i] > 0 && <small>{counts[i]}</small>}
              </button>
            ))}
          </div>
        </header>
      )}
      {id && !goal && (
        <Button type="text" aria-label="目标列表" icon={<ArrowLeftOutlined />} onClick={() => inspect()}>
          目标列表
        </Button>
      )}
      {panelIssue && (
        <Alert
          type="warning"
          message={panelIssue}
          action={
            <Button size="small" onClick={refresh}>
              重试
            </Button>
          }
        />
      )}
      {error && <Alert type="error" message={error} closable onClose={() => fail('')} />}
      {notice && <Alert type="info" message={notice} closable onClose={() => setNotice('')} />}
      <div className="goal-index" hidden={!!id}>
        <div className="goal-tools">
          <Input
            type="search"
            aria-label="搜索目标"
            prefix={<SearchOutlined />}
            placeholder="搜索目标或要求"
            allowClear
            maxLength={300}
            value={q}
            onChange={(e) => {
              query(e.target.value);
              more(25);
            }}
          />
          <Button
            type="text"
            aria-label="刷新目标"
            title="刷新目标"
            icon={<ReloadOutlined />}
            onClick={refresh}
          />
          <Button
            aria-label="新建目标"
            title="只登记目标，不派发"
            icon={<PlusOutlined />}
            onClick={() => edit('create')}
          >
            登记待办
          </Button>
        </div>
        <WorkspaceFilterBar
          registered={workspaces}
          workspace={workspace}
          facets={page?.facets}
          onChange={(value) => {
            setWorkspace(value);
            more(25);
          }}
        />
        <TaskStatusTabs
          status={status}
          options={[
            ['live', '未交付', totals?.live],
            ['review', '需我处理', totals?.review],
            ['todo', '待办', totals?.todo],
            ['delivered', '已交付', totals?.delivered],
            ['closed', '已结束', totals && totals.completed + totals.abandoned],
          ]}
          onChange={(value) => {
            filter(value);
            more(25);
          }}
        />
        <div ref={rowsRef} className={id ? 'goal-rows' : 'goal-rows goal-table'}>
          {!page && loading && !panelIssue && !error && <Skeleton active />}
          {page?.tasks.map((item) => {
            const rows = related(item.id);
            const last = rows.find((j) => !j.archived);
            const detail = last && taskDetail(last);
            const candidates = !canEdit(item)
              ? [item.conclusion, item.expected]
              : [item.attention?.reason, item.progress, detail, item.nextStep, item.expected];
            let brief = '';
            for (const text of candidates) {
              if (!text) continue;
              brief = compactBrief(
                briefLines(text, text === item.attention?.reason ? 'decision' : 'result', [item.title]),
              );
              if (brief) break;
            }
            return (
              <div key={item.id} className="goal-entry" data-attention={item.attention?.kind}>
                <button
                  type="button"
                  data-goal={item.id}
                  className="goal-open"
                  onClick={() => inspect(item.id)}
                >
                  <b>{item.title}</b>
                  {brief && <span>{brief}</span>}
                </button>
                <div className="goal-meta">
                  {rows.length ? (
                    <Popover
                      trigger={['hover', 'click']}
                      placement="bottom"
                      arrow={false}
                      classNames={{ body: 'goal-peek-body' }}
                      destroyOnHidden
                      content={
                        <div className="goal-peek">
                          {rows.map((row) => {
                            const action = row.conversation ? '进入对话' : '查看任务';
                            const summary = compactBrief(briefLines(taskDetail(row)));
                            return (
                              <button
                                type="button"
                                key={row.id}
                                aria-label={`${action}：${row.title}`}
                                title={action}
                                onClick={() => focus(row)}
                              >
                                <b>{row.title}</b>
                                <span className="goal-peek-meta">
                                  <small>{names[row.scope] || '工作空间不可用'}</small>
                                  {phase(row)}
                                </span>
                                {summary && <div>{summary}</div>}
                                <span className="goal-peek-action" aria-hidden="true">
                                  {row.conversation ? <MessageOutlined /> : action}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      }
                    >
                      <Button
                        className="goal-count"
                        type="text"
                        size="small"
                        aria-label={`${item.title} 的 ${rows.length} 个执行任务`}
                      >
                        <UnorderedListOutlined />
                        {rows.length}
                      </Button>
                    </Popover>
                  ) : null}
                  <WorkspaceBadges task={item} />
                  {!!item.materialCount && <small>资料 {item.materialCount}</small>}
                </div>
                <WorkStatus task={item} />
                <time>{time(Math.max(Date.parse(item.updatedAt), last?.updated ?? 0))}</time>
                {isWaiting(item) ? (
                  <Button className="goal-add" type="link" size="small" onClick={() => inspect(item.id)}>
                    {item.attention?.kind === 'decision' ? '查看问题' : '核对成果'}
                  </Button>
                ) : (
                  canEdit(item) && (
                    <Button
                      aria-label="补充要求"
                      className="goal-add"
                      type="link"
                      size="small"
                      loading={reference?.id === item.id}
                      disabled={props.busy || !!reference}
                      onClick={() => setReference(item)}
                    >
                      补充要求
                    </Button>
                  )
                )}
              </div>
            );
          })}
          {page && !page.tasks.length && !panelIssue && !error && !loading && (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                workspace !== 'all' || q || status !== 'live' ? '没有符合筛选条件的目标' : '暂无未交付目标'
              }
            >
              {workspace !== 'all' || q || status !== 'live' ? (
                <Button type="link" onClick={reset}>
                  清除筛选
                </Button>
              ) : (
                <p>在主聊里交代工作，助手会把目标和执行进展放在这里。</p>
              )}
            </Empty>
          )}
          {page?.nextCursor && (
            <Button type="link" disabled={loading} onClick={() => more(depth + 25)}>
              更多目标
            </Button>
          )}
        </div>
      </div>
      {id && !goal && loading && !panelIssue && <Skeleton active />}
      {goal && (
        <div className="goal-body" ref={body} onScroll={trackPosition} tabIndex={0} key={goal.id}>
          <section tabIndex={-1} data-section="总览">
            <div className="goal-spaces">
              <WorkspaceBadges task={goal} />
              <time>更新于 {time(goal.updatedAt)}</time>
            </div>
            {waiting && goal.attention?.kind === 'decision' && (
              <DetailAttentionCard goal task={goal} onCommit={patch} />
            )}
            {!sameText(outcome, goal.attention?.reason) && !sameText(outcome, goal.expected) && (
              <>
                <h4>
                  {closed
                    ? goal.status === 'abandoned'
                      ? '取消原因'
                      : '最终结果'
                    : goal.delivery
                      ? '交付成果'
                      : goal.status === 'todo'
                        ? '待办目标'
                        : goal.attention?.kind === 'acceptance'
                          ? '待验收成果'
                          : '当前进展'}
                </h4>
                {outcome ? (
                  <div className="goal-outcome">
                    {closed || goal.delivery || waiting ? (
                      <WorkbenchMarkdown text={outcome} />
                    ) : (
                      <GoalBrief text={outcome} omit={omit} />
                    )}
                    {goal.progressMessage && outcome === goal.progress && (
                      <div className="goal-progress-source">进展来源{jumpButton(goal.progressMessage)}</div>
                    )}
                  </div>
                ) : (
                  <p className="bot-muted">
                    {closed
                      ? '暂无结论。'
                      : goal.status === 'todo'
                        ? '尚未开始，可在主聊发送要求。'
                        : '暂无进展记录。'}
                  </p>
                )}
              </>
            )}
            {waiting && goal.attention?.kind === 'acceptance' && (
              <DetailAttentionCard goal task={goal} onCommit={patch} />
            )}
            {waiting && (
              <Button
                type="link"
                className="goal-doc-link"
                disabled={props.busy}
                onClick={() => target(goal)}
              >
                引用目标到主聊
              </Button>
            )}
            {action && (
              <>
                <h4>下一步</h4>
                <GoalBrief text={action} mode="action" />
              </>
            )}
            {!sameText(goal.expected, goal.title) && (
              <>
                <h4>目标要求</h4>
                <GoalBrief text={goal.expected} mode="requirement" omit={[goal.title]} />
              </>
            )}
            {!closed && goal.result && (
              <details>
                <summary>此前结论</summary>
                <GoalBrief text={goal.result.summary} />
              </details>
            )}
          </section>
          <section tabIndex={-1} data-section="资料">
            <WorkMaterialsSection
              goal
              readOnly={closed}
              transfer={!closed && !props.busy ? (material) => target(goal, material) : undefined}
              key={goal.id}
              taskUrl={endpoint + 'tasks/' + goal.id}
              links={goal.links}
              materials={goal.materials}
              taskWorkspaceIds={goal.workspaceIds}
              workspaceNames={names}
              revision={goal.revision}
              onUpdate={update}
            />
          </section>
          <section tabIndex={-1} data-section="执行">
            <h4>执行记录</h4>
            {list.length ? taskList(list) : <p className="bot-muted">尚未派发执行任务。</p>}
            {(!closed || !!goal.formalTasks?.length || !!goal.executionSessions?.length) && (
              <details className="goal-associations">
                <summary>
                  关联任务与会话 · {(goal.formalTasks?.length ?? 0) + (goal.executionSessions?.length ?? 0)}
                </summary>
                {(!closed || !!goal.formalTasks?.length) && (
                  <FormalTaskSection
                    readOnly={closed}
                    key={goal.id}
                    tasks={goal.formalTasks}
                    revision={goal.revision}
                    onUpdate={update}
                  />
                )}
                {(!closed || !!goal.executionSessions?.length) && (
                  <ExecutionSessionSection
                    readOnly={closed}
                    sessions={goal.executionSessions}
                    revision={goal.revision}
                    onUpdate={update}
                    onOpenSession={async ({ sessionId, deviceId }) => {
                      try {
                        await api(endpoint + 'tasks/' + goal.id + '/cindy/open', {
                          method: 'POST',
                          body: JSON.stringify({ sessionId, deviceId }),
                        });
                      } catch (e) {
                        fail(problem(e));
                      }
                    }}
                  />
                )}
              </details>
            )}
          </section>
          <section tabIndex={-1} data-section="进展">
            <h4>进展记录</h4>
            <div className="goal-event-filter" role="group" aria-label="进展范围">
              <button type="button" aria-pressed={!allEvents} onClick={() => setAllEvents(false)}>
                关键节点
              </button>
              <button type="button" aria-pressed={allEvents} onClick={() => setAllEvents(true)}>
                全部记录
              </button>
            </div>
            {!!timeline.length && !visibleEvents.length && (
              <p className="bot-muted">当前记录未提取到关键节点，可查看全部记录。</p>
            )}
            {historyError && (
              <Button type="link" onClick={refresh}>
                动态加载失败，重试
              </Button>
            )}
            {!timeline.length && !historyError && (
              <p className="bot-muted">{historical ? '暂无近期动态' : '正在加载…'}</p>
            )}
            {visibleEvents.map((event, index) => (
              <article className="goal-update" key={event.id}>
                {(!index ||
                  new Date(event.at).toDateString() !==
                    new Date(visibleEvents[index - 1].at).toDateString()) && (
                  <strong>{new Date(event.at).toLocaleDateString('zh-CN')}</strong>
                )}
                <div className="goal-update-meta">
                  <time>
                    {time(event.at).slice(-5)} ·{' '}
                    {event.role === 'user' ? '我的要求' : event.role === 'notice' ? '通知' : '助手'}
                    {event.task &&
                      list.find((j) => j.id === event.task)?.title &&
                      ` · ${list.find((j) => j.id === event.task)?.title}`}
                  </time>
                  {jumpButton(event.id)}
                </div>
                {allEvents ? (
                  <WorkbenchMarkdown text={event.text} />
                ) : (
                  <GoalBrief
                    compact
                    text={event.text}
                    mode={event.role === 'user' ? 'requirement' : 'result'}
                  />
                )}
              </article>
            ))}
            {historical?.earlier && (
              <Button type="link" onClick={() => setBefore(historical.messages.at(-1)?.seq)}>
                更早动态
              </Button>
            )}
          </section>
        </div>
      )}
      {rename && (
        <Modal
          centered
          open
          title="重命名目标"
          confirmLoading={renaming}
          okText="保存"
          cancelText="取消"
          closable={!renaming}
          maskClosable={false}
          okButtonProps={{ disabled: !title.trim() || title.trim() === rename.title }}
          onCancel={() => {
            if (!renaming) setRename(undefined);
          }}
          onOk={async () => {
            if (renaming || goal?.id !== rename.id) return;
            setRenaming(true);
            try {
              await patch({ expectedRevision: rename.revision, title: title.trim() });
              setRename(undefined);
            } catch (e) {
              setRenameError(problem(e));
            } finally {
              setRenaming(false);
            }
          }}
        >
          <Input
            autoFocus
            aria-label="目标名称"
            value={title}
            maxLength={160}
            onChange={(event) => setTitle(event.target.value)}
          />
          {renameError && <Alert type="error" message={renameError} />}
        </Modal>
      )}
      {editing && (
        <WorkForm
          goal
          mode={editing === 'create' ? 'create' : 'edit'}
          task={editing === 'create' ? undefined : editing}
          registeredWorkspaces={workspaces}
          onClose={() => edit(undefined)}
          onSaved={saved}
        />
      )}
      {changing && (
        <WorkStatusForm
          goal
          task={changing}
          onClose={() => change(undefined)}
          onSave={(value) => patch(value, '/status')}
          onRefresh={() => {
            change(undefined);
            refresh();
          }}
        />
      )}
    </section>
  );
}
