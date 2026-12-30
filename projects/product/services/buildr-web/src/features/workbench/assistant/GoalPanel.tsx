import {useBot} from './BotPicker';
import { blockedReview, goalJobs, goalNeedsCheck } from './assistant-view-state';
import { PendingOperation, readyGeneration } from './api';
import { observeRead } from './recovery';
import { useEffect, useState } from 'react';
import { Alert, Button, Empty, Input, Popconfirm, Popover, Skeleton } from 'antd';
import {
  ArrowLeftOutlined,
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
import { WorkMaterialsSection } from '../components/WorkMaterialsSection';
import { ExecutionSessionSection } from '../components/ExecutionSessionSection';
import { FormalTaskSection } from '../components/FormalTaskSection';
import { problem, phase, type Goal, type Job, type Message, type Workspace } from './api';

function GoalStatus({ task, jobs }: { task: WorkSummary; jobs: Job[] }) {
  if (task.status === 'active' && !task.attention && !task.delivery && goalNeedsCheck(jobs))
    return <div className="task-compact-status"><span className="workbench-attention-label decision">需核对</span></div>;
  return <WorkStatus task={task} />;
}

type Props = {
  scope: string | null;
  visible: boolean;
  jump(id: string): void;
  busy: boolean;
  setReferencing(value: boolean): void;
  id?: string;
  inspect(id?: string): void;
  jobs: Job[];
  messages: Message[];
  workspaces: Workspace[];
  focus(job: Job): void;
  open(job: Job): void;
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
const overviewTabs = ['总览', '任务', '资料', '进展'] as const;
export function GoalPanel(props: Props) {
  const {endpoint,get,post}=useBot();
  const { id, inspect, jobs, messages, workspaces, focus, open, target, onUpdated } = props;
  const scope = props.scope || 'all';
  const [workspace, setWorkspace] = useState(scope),
    [q, query] = useState(''),
    [status, filter] = useState<'live' | 'delivered' | 'review' | 'todo' | 'closed'>('live');
  const [fetchedPage, show] = useState<WorkList>(),
    [cursor, more] = useState(''),
    [tick, reload] = useState(0),
    [loading, load] = useState(false);
  // Pin the page underneath the pointer, not the jobs. A pending list read or
  // a cursor reset must not move the trigger while the user picks a session.
  const [peek, setPeek] = useState<{ id: string; page: WorkList; count: number; revision: string }>();
  const page = peek?.page ?? fetchedPage;
  // A top-level scope change updates the next list, not the identity of an open goal or draft.
  const [lastScope, rememberScope] = useState(scope);
  if (lastScope !== scope) {
    rememberScope(scope);
    setWorkspace(scope);
    more('');
    show(undefined);
    setPeek(undefined);
  }
  const [panelIssue, panelFail] = useState('');
  const [error, fail] = useState(''),
    [detail, read] = useState<Goal>(),
    [tab, view] = useState<(typeof overviewTabs)[number]>('总览');
  const [editing, edit] = useState<Goal | 'create'>(),
    [changing, change] = useState<Goal>();
  const names = Object.fromEntries(workspaces.map((w) => [w.id, w.name]));
  const revisionKey = peek?.revision ?? jobs.map((j) => `${j.goal}:${j.version}`).join();
  useEffect(() => setPeek(undefined), [props.visible, id, q, workspace, status, tick]);
  useEffect(() => {
    if (peek && !jobs.some(job => job.goal === peek.id)) setPeek(undefined);
  }, [jobs, peek]);
  const goal = detail?.id === id ? detail : undefined;
  const refresh = () => {
    more('');
    reload((n) => n + 1);
  };
  const reset = () => {
    more('');
    query('');
    filter('live');
    setWorkspace('all');
  };
  useEffect(() => {
    if (id) show(undefined);
    setReference(undefined);
    view('总览');
    more('');
    read(undefined);
  }, [id]);
  useEffect(() => {
    more('');
  }, [revisionKey]);
  useEffect(() => {
    panelFail('');
    load(true);
    const params = new URLSearchParams({ q, workspace, status, limit: '25', ...(cursor ? { cursor } : {}) });
    const stop = observeRead('panel', async (signal) => {
      load(true);
      try {
        return id ? {goal: await get<Goal>('tasks/' + id, signal)} : {list: await get<WorkList>('tasks?' + params, signal)};
      } finally { if (!signal.aborted || signal.reason?.name==='TimeoutError') load(false); }
    }, (result) => {
      if (result.goal) return read(result.goal);
      const next = result.list!;
      show((old) => cursor && old
        ? { ...next, tasks: [...new Map([...old.tasks, ...next.tasks].map((row) => [row.id, row])).values()] }
        : next);
    }, panelFail, '目标列表暂时无法更新，正在重连。', 100, readyGeneration);
    return stop;
  }, [id, q, workspace, status, cursor, tick, revisionKey]);
  const [reference, setReference] = useState<WorkSummary>();
  useEffect(() => {
    if (!reference || id) return;
    props.setReferencing(true);
    const controller = new AbortController();
    void get<Goal>('tasks/' + reference.id, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      if (next.id !== reference.id || next.title !== reference.title || next.expected.slice(0, 240) !== reference.expected || next.status !== reference.status || next.revision < reference.revision) {
        fail('目标已变化，请刷新并核对后再补充。');
      } else target(next);
    }).catch((error) => {
      if (!controller.signal.aborted) fail(problem(error));
    }).finally(() => {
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
    read(next);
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
  };
  const update = (expectedRevision: number, change: object) => patch({ expectedRevision, ...change });
  const list = goal ? goalJobs(jobs, goal.id).rows : [];
  const recentJobs = [...list].sort((a, b) => b.updated - a.updated);
  const latest = recentJobs.find((j) => j.detail && !j.archived);
  const [history, setHistory] = useState<{ goal: string; messages: Message[]; earlier: boolean }>();
  const [before, setBefore] = useState<number>();
  const [historyError, setHistoryError] = useState('');
  useEffect(() => {
    setHistory(undefined);
    setBefore(undefined);
    setHistoryError('');
  }, [id]);
  useEffect(() => {
    if (!id || tab !== '进展') return;
    const controller = new AbortController();
    const params = new URLSearchParams({ goal: id });
    if (before) params.set('before', String(before));
    setHistoryError('');
    void get<{ messages: Message[]; earlier: boolean }>('assistant/timeline?' + params,
      AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])).then(result => {
      if (controller.signal.aborted) return;
      setHistory(prev => ({ ...result, goal: id, messages: before && prev?.goal === id
        ? [...prev.messages.filter(m => m.seq >= before), ...result.messages] : result.messages }));
    }).catch(error => { if (!controller.signal.aborted) setHistoryError(problem(error)); });
    return () => controller.abort();
  }, [id, tab, before, tick]);
  const historical = history?.goal === id ? history : undefined;
  const recent = goal ? messages.filter(m => m.goal === goal.id || (!m.goal && list.some(j => j.id === m.task))) : [];
  const timeline = [...new Map([...(historical?.messages ?? []), ...recent].map(m => [m.id, m])).values()]
    .sort((a,b) => b.seq-a.seq);
  const jumpButton = (id?: string) => (
    <Button type="text" size="small" icon={<MessageOutlined />} aria-label="定位主聊消息"
      title={id ? '定位主聊消息' : '没有关联的主聊消息'} disabled={!id} onClick={() => id && props.jump(id)} />
  );
  const [restoring, setRestoring] = useState(false);
  const restore = async (job?: Job) => {
    if (!goal || restoring) return;
    setRestoring(true);
    try {
      const next = await post('restore', {goal:goal.id, revision:goal.revision, task:job?.id, version:job?.version}) as Goal;
      saved(next);
      if (!job) view('任务');
    } catch (e) { if (!(e instanceof PendingOperation)) fail(problem(e)); }
    finally { setRestoring(false); }
  };
  const taskList = (items: Job[]) =>
    items.map((j) => (
      <div key={j.id} className="goal-job">
        <button type="button" className="bot-row" onClick={() => focus(j)}>
          <b>{j.discussion && <span className="bot-discussion-badge">深度讨论</span>}{j.title}</b>
          <small>
            {names[j.scope] || '工作空间不可用'} · {phase(j)}
          </small>
          {j.detail && <span>{j.detail}</span>}
        </button>
        {goal?.status === 'active' && j.archived && j.conversation && !j.replacedBy && !j.discussion?.handedOff && (
          <Popconfirm title={j.discussion ? '恢复此深度讨论？' : '恢复此执行会话？'}
            description={j.discussion ? '回到原讨论，不交办或重发。' : '允许助手在后续要求中调度此会话，不重发原指令。'}
            okText="确认恢复" cancelText="取消" onConfirm={() => restore(j)}>
            <Button type="link" size="small" disabled={props.busy || restoring}>恢复会话</Button>
          </Popconfirm>
        )}
        {j.conversation && (
          <Button type="link" size="small" onClick={() => open(j)}>
            打开对话
          </Button>
        )}
      </div>
    ));
  const materialCount = (goal?.materials?.length ?? 0) + (goal?.links?.length ?? 0);
  const totals = page?.facets?.statuses;
  const counts = [0, list.length, materialCount, timeline.length];
  return (
    <section className="bot-goals goal-board" aria-label="目标" aria-busy={loading}>
      <div className="goal-tools">
        {id ? (
          <Button type="text" size="small" aria-label="目标列表" icon={<ArrowLeftOutlined />} onClick={() => inspect()}>
            目标列表
          </Button>
        ) : (
          <Input
            type="search"
            aria-label="搜索目标"
            prefix={<SearchOutlined />}
            placeholder="搜索目标或预期结果"
            allowClear
            maxLength={300}
            value={q}
            onChange={(e) => {
              query(e.target.value);
              more('');
            }}
          />
        )}
        <Button type="text" aria-label="刷新目标" icon={<ReloadOutlined />} onClick={refresh} />
        {!id && (
          <Button type="primary" aria-label="新建目标" icon={<PlusOutlined />} onClick={() => edit('create')}>
            新建目标
          </Button>
        )}
        {goal && (
          <>
            {canEdit(goal) && (
              <Button size="small" onClick={() => edit(goal)}>
                编辑目标
              </Button>
            )}
            <Button size="small" onClick={() => change(goal)}>
              修改状态
            </Button>
          </>
        )}
      </div>
      {panelIssue && <Alert type="warning" message={panelIssue} />}
      {error && <Alert type="error" message={error} />}
      {!id ? (
        <>
          <WorkspaceFilterBar
            registered={workspaces}
            workspace={workspace}
            facets={page?.facets}
            onChange={(value) => {
              setWorkspace(value);
              more('');
            }}
          />
          <TaskStatusTabs
            status={status}
            options={[
              ['live', '活跃', totals?.live],
              ['review', '需我处理', totals?.review],
              ['todo', '待办', totals?.todo],
              ['delivered', '已交付', totals?.delivered],
              ['closed', '已完成', totals && totals.completed + totals.abandoned],
            ]}
            onChange={(value) => {
              filter(value);
              more('');
            }}
          />
          <div className="goal-table">
            <div className="goal-column-head">
              <span>目标与进展</span>
              <span>任务</span>
              <span>工作空间</span>
              <span>状态</span>
              <span>最近更新</span>
              <span>操作</span>
            </div>
            {!page && loading && !panelIssue && !error && <Skeleton active />}
            {page?.tasks.map((item) => {
              const { rows, latest: last } = goalJobs(jobs, item.id);
              const detail = last && taskDetail(last);
              const brief =
                (item.delivery || item.attention?.kind === 'acceptance') && item.progress
                  ? item.progress
                  : blockedReview(item, last, messages) || item.attention?.reason ||
                    (last && detail && `${phase(last)} · ${detail}`) ||
                    item.progress ||
                    item.nextStep ||
                    item.expected;
              return (
                <div key={item.id} className="goal-entry">
                  <button type="button" className="goal-open" onClick={() => inspect(item.id)}>
                    <b>{item.title}</b>
                    <span>{brief}</span>
                  </button>
                  {rows.length ? (
                    <Popover
                      trigger={['hover', 'click']}
                      open={peek?.id === item.id}
                      onOpenChange={(visible) => setPeek(current => visible
                        ? { id: item.id, page, count: rows.length, revision: revisionKey }
                        : current?.id === item.id ? undefined : current)}
                      placement="bottom"
                      arrow={false}
                      classNames={{ body: 'goal-peek-body' }}
                      destroyOnHidden
                      content={
                        <div className="goal-peek" style={{
                          maxHeight: `min(45vh, calc(var(--peek-row) * ${peek?.count ?? rows.length}))`,
                        }}>
                          {rows.map((row) => {
                            const action = row.discussion ? '查看深度讨论' : row.conversation ? '进入对话' : '查看任务';
                            return (
                              <button
                                type="button"
                                key={row.id}
                                aria-label={`${action}：${row.title}`}
                                title={`${action}：${row.title}`}
                                onClick={() => {
                                  setPeek(undefined);
                                  if (row.conversation) open(row);
                                  else focus(row);
                                }}
                              >
                                <b>{row.discussion && <span className="bot-discussion-badge">深度讨论</span>}{row.title}</b>
                                <span className="goal-peek-meta">
                                  <small>{names[row.scope] || '工作空间不可用'}</small>
                                  {phase(row)}
                                </span>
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
                        aria-label={`${item.title} 的 ${rows.length} 个${rows.some(j => j.discussion) ? '任务' : '执行任务'}`}
                      >
                        <UnorderedListOutlined />
                        {rows.length}
                      </Button>
                    </Popover>
                  ) : (
                    <span className="goal-zero">0</span>
                  )}
                  <WorkspaceBadges task={item} />
                  <GoalStatus task={item} jobs={rows} />
                  <time>{time(Math.max(Date.parse(item.updatedAt), last?.updated ?? 0))}</time>
                  <Button aria-label="补充" className="goal-add" type="link" size="small" loading={reference?.id === item.id} disabled={props.busy || !!reference} onClick={() => setReference(item)}>
                    补充
                  </Button>
                </div>
              );
            })}
            {page && !page.tasks.length && !panelIssue && !error && !loading && (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={workspace !== 'all' || q || status !== 'live' ? '没有符合筛选条件的目标' : '暂无活跃目标'}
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
          </div>
          {page?.nextCursor && (
            <Button type="link" disabled={loading} onClick={() => more(page.nextCursor!)}>
              更多目标
            </Button>
          )}
        </>
      ) : !goal ? (
        loading && !panelIssue && !error && <Skeleton active />
      ) : (
        <>
          <div className="goal-heading">
            <h3>{goal.title}</h3>
            <GoalStatus task={goal} jobs={list} />
            <WorkspaceBadges task={goal} />
          </div>
          {!canEdit(goal) && list.length > 0 && (
            <Popconfirm title="恢复此目标？" description="恢复为进行中，原会话仍归档。请在任务页选取需要恢复的会话。" okText="确认恢复" cancelText="取消" onConfirm={() => restore()}>
              <Button type="primary" size="small" disabled={props.busy || restoring}>恢复目标</Button>
            </Popconfirm>
          )}
          {canEdit(goal) && (
            <div className="goal-cta">
              <Button type="primary" size="small" disabled={props.busy} onClick={() => target(goal)}>
                围绕此目标继续
              </Button>
              <Button size="small" disabled={props.busy} onClick={() => target(goal, undefined, true)}>
                独立复核
              </Button>
            </div>
          )}
          <div role="tablist" aria-label="目标详情" className="goal-tabs">
            {overviewTabs.map((label, i) => (
              <button type="button" role="tab" aria-selected={tab === label} key={label} onClick={() => view(label)}>
                {label}
                {i > 0 && <small>{counts[i]}</small>}
              </button>
            ))}
          </div>
          <div className="goal-body" role="tabpanel" key={tab}>
            {tab === '总览' && (
              <>
                {isWaiting(goal) && <DetailAttentionCard task={goal} onCommit={patch} />}
                <h4>预期结果</h4>
                <WorkbenchMarkdown text={goal.expected} />
                {(goal.result || latest || goal.progress) && (
                  <>
                    <h4>{goal.result ? '目标结论' : '最新进展'}</h4>
                    <WorkbenchMarkdown
                      text={
                        goal.result?.summary || blockedReview(goal, latest, messages) || (goal.attention && goal.progress) || latest?.detail || goal.progress
                      }
                      maxHeight={220}
                    />
                  </>
                )}
                {goal.nextStep && (
                  <>
                    <h4>下一步</h4>
                    <WorkbenchMarkdown text={goal.nextStep} />
                  </>
                )}
                <h4>
                  最近任务{' '}
                  <Button type="link" size="small" onClick={() => view('任务')}>
                    查看全部 {list.length}
                  </Button>
                </h4>
                {list.length ? taskList(recentJobs.slice(0, 3)) : <p className="bot-muted">尚未派发执行任务。</p>}
                {!!materialCount && (
                  <Button type="link" onClick={() => view('资料')}>
                    查看资料与链接 · {materialCount}
                  </Button>
                )}
              </>
            )}
            {tab === '任务' && (
              <>
                <h4>{list.some(j => j.discussion) ? '讨论与执行任务' : '执行任务'}</h4>
                {list.length ? taskList(list) : <p>还没有执行任务。</p>}
                <FormalTaskSection key={goal.id} tasks={goal.formalTasks} revision={goal.revision} onUpdate={update} />
                {!!goal.executionSessions?.length && (
                  <ExecutionSessionSection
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
              </>
            )}
            {tab === '资料' && (
              <>
                <WorkMaterialsSection
                  key={goal.id}
                  taskUrl={endpoint + 'tasks/' + goal.id}
                  links={goal.links}
                  materials={goal.materials}
                  taskWorkspaceIds={goal.workspaceIds}
                  workspaceNames={names}
                  revision={goal.revision}
                  onUpdate={update}
                />
                {canEdit(goal) &&
                  goal.materials?.map((m) => (
                    <Button type="link" key={m.id} disabled={props.busy} onClick={() => target(goal, m.id)}>
                      随下一条转交：{m.label}
                    </Button>
                  ))}
              </>
            )}
            {tab === '进展' && (
              <>
                {goal.progress && (
                  <>
                    <h4 className="goal-progress-heading">进展记录{jumpButton(goal.progressMessage)}</h4>
                    <WorkbenchMarkdown text={goal.progress} />
                  </>
                )}
                {goal.nextStep && (
                  <>
                    <h4>下一步</h4>
                    <WorkbenchMarkdown text={goal.nextStep} />
                  </>
                )}
                <h4>近期动态</h4>
                {historyError && <Button type="link" onClick={refresh}>动态加载失败，重试</Button>}
                {!timeline.length && !historyError && <p className="bot-muted">{historical ? '暂无近期动态' : '正在加载…'}</p>}
                {timeline.map((event) => (
                  <article className="goal-update" key={event.id}>
                    <div className="goal-update-meta">
                      <time>
                        {time(event.at)} ·{' '}
                        {list.find((j) => j.id === event.task)?.title || (event.role === 'user' ? '我的要求' : '助手')}
                      </time>
                      {jumpButton(event.id)}
                    </div>
                    <WorkbenchMarkdown text={event.text} maxHeight={180} />
                  </article>
                ))}
                {historical?.earlier && <Button type="link" onClick={() => setBefore(historical.messages.at(-1)?.seq)}>更早动态</Button>}
              </>
            )}
          </div>
        </>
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
