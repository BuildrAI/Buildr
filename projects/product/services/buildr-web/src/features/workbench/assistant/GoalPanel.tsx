import { useEffect, useState } from 'react';
import { Alert, Button, Empty, Input, Popover, Skeleton } from 'antd';
import { ArrowLeftOutlined, PlusOutlined, ReloadOutlined, SearchOutlined, RightOutlined } from '@ant-design/icons';
import { api } from '../../../api';
import { TaskStatusTabs } from '../../task/components/TaskFilters';
import {
  WorkspaceFilterBar,
  WorkspaceBadges,
  WorkStatus,
  WorkForm,
  WorkStatusForm,
  DetailAttentionCard,
  statuses,
  isWaiting,
  canEdit,
  type WorkList,
  type StatusFilter,
} from '../pages/DevelopmentWorkbenchPage';
import { WorkbenchMarkdown } from '../components/WorkbenchMarkdown';
import { WorkMaterialsSection } from '../components/WorkMaterialsSection';
import { ExecutionSessionSection } from '../components/ExecutionSessionSection';
import { FormalTaskSection } from '../components/FormalTaskSection';
import { endpoint, get, problem, phase, type Goal, type Job, type Message, type Workspace } from './api';

type Props = {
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
  const { id, inspect, jobs, messages, workspaces, focus, open, target, onUpdated } = props;
  const [workspace, setWorkspace] = useState('all'),
    [q, query] = useState(''),
    [status, filter] = useState<StatusFilter>('open');
  const [page, show] = useState<WorkList>(),
    [cursor, more] = useState(''),
    [tick, reload] = useState(0),
    [loading, load] = useState(false);
  const [error, fail] = useState(''),
    [detail, read] = useState<Goal>(),
    [tab, view] = useState<(typeof overviewTabs)[number]>('总览');
  const [editing, edit] = useState<Goal | 'create'>(),
    [changing, change] = useState<Goal>();
  const names = Object.fromEntries(workspaces.map((w) => [w.id, w.name]));
  const revisionKey = jobs.map((j) => `${j.goal}:${j.version}`).join();
  const goal = detail?.id === id ? detail : undefined;
  const refresh = () => {
    more('');
    reload((n) => n + 1);
  };
  const reset = () => {
    more('');
    query('');
    filter('open');
    setWorkspace('all');
  };
  useEffect(() => {
    view('总览');
    more('');
    read(undefined);
  }, [id]);
  useEffect(() => {
    more('');
  }, [revisionKey]);
  useEffect(() => {
    const controller = new AbortController(),
      signal = controller.signal;
    const params = new URLSearchParams({ q, workspace, status, limit: '25', ...(cursor ? { cursor } : {}) });
    const timer = setTimeout(async () => {
      load(true);
      try {
        if (id) {
          const value = await get<Goal>('tasks/' + id, signal);
          if (!signal.aborted) read(value);
        } else {
          const next = await get<WorkList>('tasks?' + params, signal);
          if (!signal.aborted)
            show((old) =>
              cursor && old
                ? { ...next, tasks: [...new Map([...old.tasks, ...next.tasks].map((row) => [row.id, row])).values()] }
                : next,
            );
        }
        if (!signal.aborted) fail('');
      } catch (e) {
        if (!signal.aborted) fail(problem(e));
      } finally {
        if (!signal.aborted) load(false);
      }
    }, 100);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [id, q, workspace, status, cursor, tick, revisionKey]);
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
  const related = (goalId: string) => jobs.filter((j) => j.goal === goalId).sort((a, b) => b.updated - a.updated);
  const list = goal ? related(goal.id) : [];
  const latest = list.find((j) => j.detail && !j.archived);
  const timeline = goal
    ? messages.filter((m) => m.goal === goal.id || list.some((j) => j.id === m.task)).reverse()
    : [];
  const taskList = (items: Job[]) =>
    items.map((j) => (
      <div key={j.id} className="goal-job">
        <button type="button" className="bot-row" onClick={() => focus(j)}>
          <b>{j.title}</b>
          <small>
            {names[j.scope] || '工作空间不可用'} · {phase(j)}
          </small>
          {j.detail && <span>{j.detail}</span>}
        </button>
        {j.conversation && (
          <Button type="link" size="small" onClick={() => open(j)}>
            打开对话
          </Button>
        )}
      </div>
    ));
  const materialCount = (goal?.materials?.length ?? 0) + (goal?.links?.length ?? 0);
  const counts = [0, list.length, materialCount, timeline.length];
  return (
    <section className="bot-goals goal-board" aria-label="目标工作台" aria-busy={loading}>
      <div className="goal-tools">
        {id ? (
          <Button type="text" size="small" icon={<ArrowLeftOutlined />} onClick={() => inspect()}>
            全部目标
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
            options={statuses.map(([k, label]) => [k, label, page?.facets?.statuses[k]] as const)}
            onChange={(value) => {
              filter(value);
              more('');
            }}
          />
          <div className="goal-table">
            <div className="goal-column-head">
              <span>目标与最新进展</span>
              <span>工作空间</span>
              <span>状态</span>
              <span>任务</span>
              <span>更新</span>
            </div>
            {!page && !error && <Skeleton active />}
            {page?.tasks.map((item) => {
              const rows = related(item.id);
              const last = rows.find((j) => j.detail && !j.archived);
              const brief =
                item.attention?.kind === 'acceptance' && item.progress
                  ? item.progress
                  : item.attention?.reason ||
                    (last && `${phase(last)} · ${last.detail}`) ||
                    item.progress ||
                    item.nextStep ||
                    item.expected;
              return (
                <div key={item.id} className="goal-entry">
                  <button type="button" className="goal-open" onClick={() => inspect(item.id)}>
                    <b>{item.title}</b>
                    <span>{brief}</span>
                  </button>
                  <WorkspaceBadges task={item} />
                  <WorkStatus task={item} />
                  {rows.length ? (
                    <Popover
                      trigger={['hover', 'click']}
                      placement="bottomRight"
                      title="执行任务"
                      content={<div className="goal-peek">{taskList(rows)}</div>}
                    >
                      <Button type="text" size="small" aria-label={`${item.title} 的 ${rows.length} 个执行任务`}>
                        {rows.length}
                        <RightOutlined />
                      </Button>
                    </Popover>
                  ) : (
                    <span className="goal-zero">0</span>
                  )}
                  <time>{time(Math.max(Date.parse(item.updatedAt), last?.updated ?? 0))}</time>
                </div>
              );
            })}
            {page && !page.tasks.length && !error && !loading && (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  workspace !== 'all' || q || status !== 'open' ? '没有符合筛选条件的目标' : '暂无未结束的目标'
                }
              >
                {workspace !== 'all' || q || status !== 'open' ? (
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
        !error && <Skeleton active />
      ) : (
        <>
          <div className="goal-heading">
            <h3>{goal.title}</h3>
            <WorkStatus task={goal} />
            <WorkspaceBadges task={goal} />
          </div>
          {canEdit(goal) && (
            <div className="goal-cta">
              <Button type="primary" size="small" onClick={() => target(goal)}>
                围绕此目标继续
              </Button>
              <Button size="small" onClick={() => target(goal, undefined, true)}>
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
                        goal.result?.summary || (goal.attention && goal.progress) || latest?.detail || goal.progress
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
                {list.length ? taskList(list.slice(0, 3)) : <p className="bot-muted">尚未派发执行任务。</p>}
                {!!materialCount && (
                  <Button type="link" onClick={() => view('资料')}>
                    查看资料与链接 · {materialCount}
                  </Button>
                )}
              </>
            )}
            {tab === '任务' && (
              <>
                <h4>执行任务</h4>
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
                    <Button type="link" key={m.id} onClick={() => target(goal, m.id)}>
                      随下一条转交：{m.label}
                    </Button>
                  ))}
              </>
            )}
            {tab === '进展' && (
              <>
                {goal.progress && (
                  <>
                    <h4>进展记录</h4>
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
                {!timeline.length && <p className="bot-muted">暂无近期动态</p>}
                {timeline.map((event) => (
                  <article className="goal-update" key={event.id}>
                    <time>
                      {time(event.at)} ·{' '}
                      {list.find((j) => j.id === event.task)?.title || (event.role === 'user' ? '我的要求' : '助手')}
                    </time>
                    <WorkbenchMarkdown text={event.text} maxHeight={180} />
                  </article>
                ))}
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
