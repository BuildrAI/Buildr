import { deliveryPresentation } from '../development-workbench-presentation';
import { DeliveryHelp, DeliveryHint } from './DeliveryHelp';
import { InlineSearch, useSearchDelay, useVisibleTab } from './InlineSearch';
import { goalQuery, type GoalSearch, type GoalStatusFilter } from './search-state';
import { GoalHistory } from './GoalHistory';
import {useBot} from './BotPicker';
import { type TaskOrigin, blockedReview, goalJobs, goalReviewNeedsUser, goalReviewStatus, reviewState } from './assistant-view-state';
import { PendingOperation, readyGeneration } from './api';
import { observeRead } from './recovery';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button, Empty, Input, Popconfirm, Popover, Skeleton, Tabs, Modal, Tooltip } from 'antd';
import {
  ArrowLeftOutlined,
  RightOutlined,
  UnorderedListOutlined,
  MessageOutlined,
} from '@ant-design/icons';
import { markdownSummary } from '../../../markdown';
import { api } from '../../../api';
import { TaskStatusTabs } from '../../task/components/TaskFilters';
import {
  WorkspaceFilterBar,
  WorkspaceBadges,
  WorkStatus,
  WorkForm,
  DetailAttentionCard,
  type WorkSummary,
  isWaiting,
  canEdit,
  type WorkList,
} from '../pages/DevelopmentWorkbenchPage';
import { WorkbenchMarkdown } from '../components/WorkbenchMarkdown';
import { WorkMaterialsSection } from '../components/WorkMaterialsSection';
import { ExecutionSessionSection } from '../components/ExecutionSessionSection';
import { WorkDetailMenu } from '../components/WorkDetailMenu';
import { Link } from 'react-router-dom';
import { workspaceHref } from '../../../lib/labels';
import { problem, phase, type Goal, type Job, type Message, type Workspace } from './api';

import { DiscussionMarks } from './TaskSessions';

function GoalStatus({ task, jobs }: { task: WorkSummary; jobs: Job[] }) {
  const review = task.status === 'active' && !task.attention && !task.delivery ? goalReviewStatus(jobs) : undefined;
  if (review) {
    const needsUser = goalReviewNeedsUser(jobs);
    return <div className="task-compact-status">
      {needsUser
        ? <span className="workbench-attention-label decision" title={review.detail}><i />{review.label}</span>
        : <span className={'bot-goal-review-badge' + (review.kind === 'waiting' || review.kind === 'interrupted' ? ' is-quiet' : '')} title={review.detail}>{review.label}</span>}
    </div>;
  }
  const delivery = deliveryPresentation(task);
  if (!delivery) return <WorkStatus task={task} />;
  const badge = <div tabIndex={0}><WorkStatus task={task} /></div>;
  return delivery.hint === 'ready' ? <DeliveryHint>{badge}</DeliveryHint>
    : <Tooltip title={delivery.hint} trigger={['hover', 'focus']}>{badge}</Tooltip>;
}

type Props = {
  visible: boolean;
  jump(id: string): void;
  busy: boolean;
  setReferencing(value: boolean): void;
  id?: string;
  inspect(id?: string): void;
  jobs: Job[];
  messages: Message[];
  workspaces: Workspace[];
  restore?: TaskOrigin;
  open(job: Job, source: TaskOrigin): void;
  target(goal: Goal, material?: string, linkText?: string): void;
  onUpdated(goal: Goal): void;
};
function taskDetail(job: Job) {
  const text = markdownSummary(job.detail ?? '');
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
export function GoalPanel(props: Props) {
  const { endpoint, get, post, goalWorkspace, selectGoalWorkspace } = useBot();
  const { id, inspect, jobs, messages, workspaces, target, onUpdated } = props;
  const board = useRef<HTMLElement>(null);
  const [browseStatus, browse] = useState<GoalStatusFilter>('live');
  const [search, setSearch] = useState<GoalSearch>({ query: null });
  const q = search.query?.trim() ?? '';
  const status = search.filters?.status ?? browseStatus;
  const workspace = search.filters?.workspace ?? goalWorkspace;
  const delay = useSearchDelay(q, props.visible && !id, workspace);
  const [fetchedPage, show] = useState<WorkList>(),
    [cursor, more] = useState(''),
    [tick, reload] = useState(0),
    [loading, load] = useState(false);
  // Pin the page underneath the pointer, not the jobs. A pending list read or
  // a cursor reset must not move the trigger while the user picks a session.
  const [peek, setPeek] = useState<{ id: string; pinned?: boolean; page: WorkList; count: number; revision: string }>();
  const popup = useRef<HTMLDivElement | null>(null);
  const restorePeek = useRef<number | undefined>(undefined);
  const page = peek?.page ?? fetchedPage;
  function resetPage() {
    // Keep rows and facets from the same response until their replacement arrives.
    more('');
    setPeek(undefined);
  }
  function query(value: string | null) {
    if ((value?.trim() ?? '') !== q) {
      more('');
      setPeek(undefined);
    }
    setSearch(goalQuery(search, value, goalWorkspace));
  }
  function chooseWorkspace(value: string) {
    if (value === workspace) return;
    if (search.filters) setSearch({ ...search, filters: { status, workspace: value } });
    else selectGoalWorkspace(value);
    resetPage();
  }
  function filter(value: GoalStatusFilter) {
    delay.flush();
    if (value === status) return;
    if (search.filters) setSearch({ ...search, filters: { status: value, workspace } });
    else browse(value);
    resetPage();
  }
  const [panelIssue, panelFail] = useState('');
  const [error, fail] = useState(''),
    [detail, read] = useState<Goal>();
  const [editing, edit] = useState<Goal>();
  const [evidence, setEvidence] = useState<{goal: Goal; text: string}>();
  const [savingEvidence, setSavingEvidence] = useState(false);
  const [evidenceError, setEvidenceError] = useState('');
  const names = Object.fromEntries(workspaces.map((w) => [w.id, w.name]));
  const revisionKey = peek?.revision ?? jobs.filter(j => !id || j.goal === id).map((j) => `${j.id}:${j.goal}:${j.version}:${j.goalRevision}`).join();
  // Hover timers can finish after returning from a task. Only explicit
  // dismissal should close the restored selection.
  useEffect(() => {
    if (!peek?.pinned) return;
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && !popup.current?.contains(target) && !target.closest('.goal-count')) setPeek(undefined);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setPeek(undefined); };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, [peek]);
  useEffect(() => { if (!props.visible) setPeek(undefined); }, [props.visible]);
  useEffect(() => setPeek(undefined), [id, q, workspace, status, tick]);
  useEffect(() => {
    if (peek && !jobs.some(job => job.goal === peek.id)) setPeek(undefined);
  }, [jobs, peek]);
  const [tab, setTab] = useState('overview');
  function open(job: Job) {
    const root = board.current;
    if (!root) return;
    const top = root.scrollTop;
    if (id) {
      const inner = root.querySelector(tab === 'history' ? '.goal-stream' : '.goal-body')?.scrollTop ?? 0;
      props.open(job, { kind: 'detail', goal: id, tab, inner, top });
    } else if (peek) {
      const row = root.querySelector(`[data-goal-id="${CSS.escape(peek.id)}"]`);
      const offset = row ? row.getBoundingClientRect().top - root.getBoundingClientRect().top : 0;
      // Selecting a discussion from hover makes its return target explicit.
      props.open(job, { kind: 'goals', anchor: peek.id, pinned: !!peek.pinned || !!job.discussion,
        peekTop: popup.current?.scrollTop, offset, top });
      setPeek(undefined);
    }
  }
  const [actionRevision, setActionRevision] = useState<number>();
  const goal = detail?.id === id ? detail : undefined;
  const pendingReturn = useRef<TaskOrigin | undefined>(undefined);
  useLayoutEffect(() => {
    if (props.restore) pendingReturn.current = props.restore;
    const source = pendingReturn.current;
    const root = board.current;
    if (!root || !props.visible || !source) return;
    if (source.kind === 'detail' && id === source.goal) {
      if (!goal) return;
      if (tab !== source.tab) { setTab(source.tab); return; }
      root.scrollTop = source.top;
      const inner = root.querySelector(tab === 'history' ? '.goal-stream' : '.goal-body');
      if (inner) inner.scrollTop = source.inner;
    } else if (source.kind === 'goals' && !id) {
      if (!page) return;
      const row = root.querySelector(`[data-goal-id="${CSS.escape(source.anchor)}"]`);
      root.scrollTop = row ? root.scrollTop + row.getBoundingClientRect().top - root.getBoundingClientRect().top - source.offset : source.top;
      const count = goalJobs(jobs, source.anchor).rows.length;
      if (row && source.pinned && count) {
        restorePeek.current = source.peekTop;
        setPeek({ id: source.anchor, page, count, revision: revisionKey, pinned: true });
      }
    }
    pendingReturn.current = undefined;
  }, [props.restore, props.visible, id, goal, tab, page, jobs, revisionKey]);
  const refresh = () => {
    more('');
    reload((n) => n + 1);
  };
  const reset = () => {
    if (q) return query('');
    filter('live');
    chooseWorkspace('all');
  };
  useEffect(() => {
    if (id) show(undefined);
    setReference(undefined);
    more('');
    read(undefined);
    setTab('overview');
    setActionRevision(undefined);
  }, [id]);
  useEffect(() => {
    more('');
  }, [revisionKey]);
  useEffect(() => {
    if (!props.visible || delay.waiting) return;
    panelFail('');
    load(true);
    const params = new URLSearchParams({ q, workspace, status, limit: '25', ...(cursor ? { cursor } : {}) });
    const stop = observeRead('panel', async (signal) => {
      load(true);
      try {
        return id ? {goal: await get<Goal>('tasks/' + id + '?history=1', signal)} : {list: await get<WorkList>('tasks?' + params, signal)};
      } catch (error) {
        if (id && !signal.aborted && [403, 404, 410].includes(Number((error as {status?: number})?.status))) {
          inspect();
        }
        throw error;
      } finally { if (!signal.aborted || signal.reason?.name==='TimeoutError') load(false); }
    }, (result) => {
      if (result.goal) return read(prev => prev?.id === result.goal!.id && prev.revision > result.goal!.revision ? prev : result.goal);
      const next = result.list!;
      show((old) => cursor && old
        ? { ...next, tasks: [...new Map([...old.tasks, ...next.tasks].map((row) => [row.id, row])).values()] }
        : next);
    }, panelFail, '目标列表暂时无法更新，正在重连。', 0, readyGeneration);
    return stop;
  }, [get, props.visible, delay.waiting, id, q, workspace, status, cursor, tick, revisionKey]);
  const [reference, setReference] = useState<WorkSummary>();
  useEffect(() => {
    if (!reference || id) return;
    props.setReferencing(true);
    const controller = new AbortController();
    void get<Goal>('tasks/' + reference.id, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      if (next.id !== reference.id || next.title !== reference.title || next.expected.slice(0, 240) !== reference.expected || next.status !== reference.status || next.revision < reference.revision) {
        fail('目标已变化，请重新打开核对后再引用。');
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
    read(prev => prev?.id === next.id ? { ...next, goalChanges: prev.goalChanges } : next);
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
  const { rows: members, executions: list } = goalJobs(jobs, goal?.id ?? '');
  const recentJobs = [...list].sort((a, b) => b.updated - a.updated);
  const latest = recentJobs.find((j) => j.detail && !j.archived);
  const latestReview = recentJobs.find((j) => !j.archived && !j.cancelled && !j.replacedBy && j.phase === 'blocked' && (j.reviewBlocked || j.reviewInterrupted));
  const canSupply = goal && canEdit(goal) && goal.status === 'active' && !goal.attention && !goal.delivery &&
    latestReview?.reviewBlocked && latestReview.reviewBlocked.kind !== 'decision' && latestReview.canRecheck &&
    latestReview.recheckRevision === goal.revision && latestReview.reviewBlocked.run === latestReview.run;
  const saveEvidence = async () => {
    if (!evidence?.text.trim() || savingEvidence) return;
    if (!canSupply || evidence.goal.id !== goal?.id || evidence.goal.revision !== goal.revision) {
      setEvidenceError('目标或核对状态已变化，请保留填写内容并核对最新进展。');
      return;
    }
    setSavingEvidence(true);
    try {
      await patch({expectedRevision: evidence.goal.revision, progress: evidence.text.trim()});
      setEvidence(undefined);
    } catch (error) {
      setEvidenceError(problem(error));
    } finally {
      setSavingEvidence(false);
    }
  };
  const [restoring, setRestoring] = useState(false);
  const restore = async (job?: Job) => {
    if (!goal || restoring) return;
    setRestoring(true);
    try {
      const next = await post('restore', {goal:goal.id, revision:goal.revision, task:job?.id, version:job?.version}) as Goal;
      saved(next);
    } catch (e) { if (!(e instanceof PendingOperation)) fail(problem(e)); }
    finally { setRestoring(false); }
  };
  const taskList = (items: Job[]) =>
    items.map((j) => (
      <div key={j.id} className="goal-job">
        <button type="button" className="bot-row" onClick={() => open(j)}>
          <b className="goal-job-title" title={j.title}><span>{j.title}</span><DiscussionMarks job={j} /></b>
          <small>
            {names[j.scope] || '工作空间不可用'} · {phase(j)}
          </small>
          <RightOutlined aria-hidden />
        </button>
        {goal?.status === 'active' && j.archived && j.conversation && !j.replacedBy && !j.discussion?.handedOff && (
          <Popconfirm title={j.discussion ? '恢复此深度讨论？' : '恢复此执行会话？'}
            description={j.discussion ? '回到原讨论，不交办或重发。' : '允许助手在后续要求中调度此会话，不重发原指令。'}
            okText="确认恢复" cancelText="取消" onConfirm={() => restore(j)}>
            <Button type="link" size="small" disabled={props.busy || restoring}>恢复会话</Button>
          </Popconfirm>
        )}
      </div>
    ));
  const materialCount = (goal?.materials?.length ?? 0) + (goal?.links?.length ?? 0);
  const needsDecision = goal && isWaiting(goal) && goal.attention?.kind === 'decision';
  const totals = page?.facets?.statuses;
  const statusBar = useVisibleTab(status, props.visible && !id);
  const spaces = useVisibleTab(workspace, props.visible && !id);
  const progress = goal && ((['completed','abandoned'].includes(goal.status) && goal.result?.summary) ||
    blockedReview(goal, latestReview, messages) || blockedReview(goal, latest, messages) || goal.progress || latest?.detail);

  return (
    <section ref={board} className="bot-goals goal-board" aria-label="目标" aria-busy={loading && !(id ? goal : page)}>
      {id && <div className="goal-tools">
        <Button type="text" size="small" aria-label="目标列表" icon={<ArrowLeftOutlined />} onClick={() => inspect()}>
          目标列表
        </Button>
      </div>}
      {panelIssue && <Alert type="warning" message={panelIssue} action={<Button size="small" onClick={refresh}>重试</Button>} />}
      {error && <Alert type="error" message={error} />}
      {!id ? (
        <>
          <WorkspaceFilterBar
            scrollRef={spaces}
            registered={workspaces}
            workspace={workspace}
            facets={page?.facets}
            onChange={chooseWorkspace}
          />
          <div className="goal-status-bar">
            <div className="goal-status-options" ref={statusBar}>
              <TaskStatusTabs<GoalStatusFilter>
                status={status}
                showZero
                options={[
                  ['live', '活跃', totals?.live],
                  ['review', '需我处理', totals?.review],
                  ['todo', '待办', totals?.todo],
                  ['ready', '待交付', totals?.ready],
                  ['completed', '已完成', totals?.completed],
                  ['all', '全部状态', totals?.all],
                ]}
                onChange={filter}
              />
              <DeliveryHelp />
            </div>
            <InlineSearch name="目标" query={search.query} change={query} compose={delay.compose} />
          </div>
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
              const { rows, executions, latest: last } = goalJobs(jobs, item.id);
              const review = item.status === 'active' && !item.attention && !item.delivery ? goalReviewStatus(executions) : undefined;
              const priority = (item.delivery || item.attention?.kind === 'acceptance') && item.progress
                || blockedReview(item, last, messages) || item.attention?.reason
                || (review?.kind === 'blocked' && (executions.map(j=>blockedReview(item,j,messages)).find(Boolean) || item.progress));
              const keepProgress = !priority && (review?.kind === 'interrupted' || review?.kind === 'waiting') && item.progress;
              const detail = !priority && !keepProgress && last && taskDetail(last);
              const brief = priority ? markdownSummary(priority)
                : keepProgress ? markdownSummary(item.progress!)
                : last && detail ? `${phase(last)} · ${detail}`
                : markdownSummary(item.progress || item.nextStep || item.expected);
              return (
                <div key={item.id} data-goal-id={item.id} className="goal-entry">
                  <button type="button" className="goal-open" onClick={() => inspect(item.id)}>
                    <b>{item.title}</b>
                    <span>{brief}</span>
                  </button>
                  {rows.length ? (
                    <Popover
                      trigger={peek?.pinned ? [] : ['hover']}
                      open={peek?.id === item.id}
                      onOpenChange={(visible) => setPeek(current => {
                        if (current?.pinned) return current;
                        return visible ? { id: item.id, page, count: rows.length, revision: revisionKey }
                          : current?.id === item.id ? undefined : current;
                      })}
                      placement="bottom"
                      arrow={false}
                      classNames={{ body: 'goal-peek-body' }}
                      destroyOnHidden
                      content={
                        <div ref={peek?.id === item.id ? node => {
                          popup.current = node;
                          if (node && restorePeek.current !== undefined) {
                            node.scrollTop = restorePeek.current;
                            restorePeek.current = undefined;
                          }
                        } : undefined} className="goal-peek" style={{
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
                                onClick={() => open(row)}
                              >
                                <b className="goal-job-title" title={row.title}><span>{row.title}</span><DiscussionMarks job={row} /></b>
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
                        onClick={() => {
                          if (peek?.id === item.id && peek.pinned) return setPeek(undefined);
                          setPeek({ id: item.id, page, count: rows.length, revision: revisionKey, pinned: true });
                        }}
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
                  <GoalStatus task={item} jobs={executions} />
                  <time>{time(Math.max(Date.parse(item.updatedAt), last?.updated ?? 0))}</time>
                  <Button aria-label="引用" className="goal-add" type="link" size="small" loading={reference?.id === item.id} disabled={props.busy || !!reference} onClick={() => setReference(item)}>
                    引用
                  </Button>
                </div>
              );
            })}
            {page && !page.tasks.length && !panelIssue && !error && (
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
            <Button type="link" disabled={loading || delay.waiting} onClick={() => more(page.nextCursor!)}>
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
            {needsDecision && (
              <Button type="link" size="small" onClick={() => setActionRevision(goal.revision)}>处理决策</Button>
            )}
            <WorkspaceBadges task={goal} />
            <div className="goal-cta">
              <Button type="primary" size="small" disabled={props.busy} onClick={() => target(goal)}>引用</Button>
              {canEdit(goal) && <WorkDetailMenu label="更多目标操作" menu={{
                items: [
                  { key: 'edit', label: '编辑目标' },
                  ...(goal.status === 'active' && goal.attention?.kind === 'acceptance'
                    ? [{ key: 'accept', label: '验收' }] : []),
                ],
                onClick: ({ key }) => {
                  if (key === 'edit') edit(goal);
                  if (key === 'accept') setActionRevision(goal.revision);
                },
              }} />}
              {!canEdit(goal) && list.length > 0 && list.every(j => j.archived) && (
                <Popconfirm title="恢复此目标？" description="恢复为进行中，原会话仍归档。请在任务页选取需要恢复的会话。" okText="确认恢复" cancelText="取消" onConfirm={() => restore()}>
                  <Button type="primary" size="small" disabled={props.busy || restoring}>恢复目标</Button>
                </Popconfirm>
              )}
            </div>
          </div>
          {actionRevision === goal.revision && isWaiting(goal) && (
            <Modal open title={needsDecision ? '处理决策' : '目标验收'} footer={null} maskClosable={false} onCancel={() => setActionRevision(undefined)}>
              <DetailAttentionCard task={goal} onCommit={patch} goalMode={needsDecision ? 'decision' : list.some(j => !j.archived) ? 'archive' : 'ready'} />
            </Modal>
          )}
          <Tabs className="goal-detail-tabs" activeKey={tab} onChange={setTab} items={[
            { key: 'overview', label: '目标概览', children: (
                <div className="goal-body" key={goal.id}>
                  <h4>目标描述</h4>
                  <WorkbenchMarkdown text={goal.expected} />
                  <section className="goal-current" aria-label="当前进展">
                    <strong>当前进展</strong>
                    {progress ? <WorkbenchMarkdown blockedLinkDisplay="label" text={progress} /> : <p>暂无进展</p>}
                    {latestReview?.reviewInterrupted && <p className="bot-muted">{reviewState(latestReview).detail || '核对中断，原执行回报已保留，可在对应任务中重新复核。'}</p>}
                    {!!latestReview?.reviewBlocked?.missingRequired?.length && (
                      <div>
                        <small>待补充验证：</small>
                        <ul>
                          {latestReview.reviewBlocked.missingRequired.map((item, idx) => <li key={idx}>{item}</li>)}
                        </ul>
                      </div>
                    )}
                    {latestReview?.reviewBlocked?.resumeCondition?.summary &&
                      !(typeof progress === 'string' && progress.includes(latestReview.reviewBlocked.resumeCondition.summary)) && (
                      <p><small>恢复条件：</small>{latestReview.reviewBlocked.resumeCondition.summary}</p>
                    )}
                    {canSupply && <Button size="small" disabled={props.busy} onClick={() => {
                      setEvidenceError('');
                      setEvidence({goal, text: goal.progressMessage ? '' : goal.progress || ''});
                    }}>补充验证结果</Button>}
                    {canEdit(goal) && goal.nextStep && <WorkbenchMarkdown blockedLinkDisplay="label" text={'下一步：' + goal.nextStep} />}
                  </section>
                  {goal.deliveryFact && <section className="goal-current">
                    <strong>交付记录</strong>
                    <p>{goal.deliveryFact.method} · {goal.deliveryFact.version} · {new Date(goal.deliveryFact.at).toLocaleString()}</p>
                    {goal.deliveryFact.keep && <p>保留现场，不自动归档</p>}
                  </section>}
                  {goal.deliveryPlan && <section className="goal-current">
                    <strong>交付条件</strong>
                    {goal.deliveryPlan.spaces.map(space => <p key={space.scope}>
                      {names[space.scope] || space.scope} · {space.platforms.join('、') || '平台待核实'}<br />
                      {space.remaining.join('；')}
                    </p>)}
                    {goal.deliveryPlan.tasks.map(task => <p key={task.workspaceId + ':' + task.taskId}>
                      {task.taskId} · {task.commits.map(c => c.hash.slice(0, 12)).join('、') || '提交待核实'}
                    </p>)}
                    {goal.deliveryPlan.gap && goal.deliveryPlan.gap !== progress && <p>{goal.deliveryPlan.gap}</p>}
                  </section>}
                  <h4>所属任务 <small>{members.length}</small></h4>
                  {members.length ? taskList(members) : <p className="bot-muted">尚未派发执行任务。</p>}
                  {!!goal.formalTasks?.length && <>
                    <h4>关联空间任务</h4>
                    {goal.formalTasks.map(({ workspaceId, taskId, title, unavailableReason, workspaceName }) => (
                      <div key={`${workspaceId}:${taskId}`} className="goal-related">
                        {unavailableReason ? <span>{title || taskId} · {unavailableReason}</span> :
                          <Link to={workspaceHref(workspaceId, '/tasks/' + encodeURIComponent(taskId))}>{title || taskId}</Link>}
                        <small>{workspaceName ?? workspaceId}</small>
                      </div>
                    ))}
                  </>}
                  {!!goal.executionSessions?.length && (
                    <ExecutionSessionSection
                      sessions={goal.executionSessions}
                      revision={goal.revision}
                      readOnly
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
                  {materialCount > 0 && <WorkMaterialsSection
                    key={goal.id}
                    taskUrl={endpoint + 'tasks/' + goal.id}
                    links={goal.links}
                    materials={goal.materials}
                    taskWorkspaceIds={goal.workspaceIds}
                    workspaceNames={names}
                    revision={goal.revision}
                    reference={{
                      disabled: props.busy,
                      nameOnly: !canEdit(goal),
                      local: material => canEdit(goal) ? target(goal, material.id)
                        : target(goal, undefined, `资料名称：${material.label}`),
                      link: text => target(goal, undefined, text),
                    }}
                  />}
                </div>
            ) },
            { key: 'history', label: '目标记录', children: (
              <GoalHistory jump={props.jump} key={goal.id} goal={goal} jobs={list} messages={messages} open={open} visible={props.visible && tab === 'history'} tick={tick} />
            ) },
          ]} />
        </>
      )}
      {evidence && <Modal title="补充验证结果" open okText="更新进展" cancelText="取消"
        confirmLoading={savingEvidence} onOk={saveEvidence}
        okButtonProps={{disabled: !evidence.text.trim() || evidence.text.trim() === evidence.goal.progress?.trim()}}
        maskClosable={false} onCancel={() => { if (!savingEvidence) setEvidence(undefined); }}>
        <p>将更新「{evidence.goal.title}」的当前进展，助手会结合原回执重新核对。原执行记录保留。</p>
        <Input.TextArea aria-label="验证结果" rows={6} maxLength={10000} value={evidence.text}
          placeholder="说明实测环境、操作、结果和仍未验证的部分"
          disabled={savingEvidence} onChange={event => setEvidence({...evidence, text:event.target.value})} />
        {evidenceError && <Alert type="warning" message={evidenceError} />}
      </Modal>}
      {editing && (
        <WorkForm
          goalTasksEndpoint={endpoint + 'tasks'}
          mode="edit"
          task={editing}
          registeredWorkspaces={workspaces}
          onClose={() => edit(undefined)}
          onSaved={saved}
        />
      )}
    </section>
  );
}
