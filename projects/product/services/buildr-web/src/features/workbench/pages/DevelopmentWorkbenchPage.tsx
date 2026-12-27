import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Alert, App, Button, Dropdown, Empty, Input, Modal, Radio, Select, Skeleton } from 'antd';
import { CloseOutlined, CopyOutlined, DownOutlined, PlusOutlined, RightOutlined, RollbackOutlined, SearchOutlined } from '@ant-design/icons';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type ApiError } from '../../../api';
import { useAppShell } from '../../../app/AppShellContext';
import { DrawerShell } from '../../../components/DrawerShell';
import { RefreshButton } from '../../../components/RefreshButton';
import { copyText } from '../../../lib/copyText';
import { associationWorkspaces, type AssociationWorkspace } from '../../harness-ui/conversation-association-client';
import { TaskStatusTabs } from '../../task/components/TaskFilters';
import { CompactTaskTable } from '../../task/components/TaskTable';
import '../../task/task-workbench.css';
import '../../task/task-detail.css';
import { FormalTaskSection, type FormalTask, type FormalTaskChange } from '../components/FormalTaskSection';
import { ExecutionSessionSection } from '../components/ExecutionSessionSection';
import {
  executionSessionKey, executionSessionLabel, executionSessionPullRequests,
  type SessionChange, type WorkSession, type WorkSessionPlacement, type WorkbenchPullRequest,
} from '../execution-session-pull-requests';
import { WorkMaterialsSection, type WorkLink, type WorkMaterial, type WorkMaterialChange } from '../components/WorkMaterialsSection';
import '../workbench.css';
import { WorkDetailMenu } from '../components/WorkDetailMenu';
import { GoalBrief } from '../assistant/GoalBrief';
import { WorkbenchMarkdown } from '../components/WorkbenchMarkdown';
import {
  orderExecutionSessions,
  shouldCollapseExpectedByDefault,
  shouldShowNextStep,
} from '../development-workbench-presentation';
import { normalizeWorkbenchWorkspaceFilter, readWorkbenchTabFilters, rememberWorkbenchTabFilters } from '../development-workbench-workspace-filter';
import './development-workbench.css';

type CindyBuddy = { id: string; title: string };
type WorkAttentionKind = 'acceptance' | 'decision';
type WorkAttention = { kind: WorkAttentionKind; reason: string };
type WorkTaskWorkspace = { id: string; name: string; source: 'explicit' | 'derived' };
export type WorkSummary = {
  conclusion?: string;
  goalActions?: { managed: boolean; settled: boolean };
  id: string;
  title: string;
  expected: string;
  nextStep?: string;
  executionSessions?: WorkSession[];
  materialCount?: number;
  progress?: string;
  workspaceIds?: string[];
  workspaces?: WorkTaskWorkspace[];
  status: 'todo' | 'active' | 'completed' | 'abandoned';
  delivery?: 'idle' | 'keep';
  attention?: WorkAttention | null;
  revision: number;
  updatedAt: string;
};
export type WorkTask = WorkSummary & {
  progress: string;
  progressMessage?: string;
  result?: { summary: string } | null;
  links: WorkLink[];
  materials?: WorkMaterial[];
  formalTasks?: FormalTask[];
};
export type StatusFilter = 'delivered' | 'open' | 'review' | 'active' | 'todo' | 'completed' | 'abandoned' | 'all';
type WorkFacets = {
  all: number;
  unassigned: number;
  workspaces: Record<string, number>;
  attention: number;
  statuses: Record<StatusFilter, number> & { live: number };
};
export type WorkList = { tasks: WorkSummary[]; nextCursor: string | null; facets?: WorkFacets };
type FormMode = 'create' | 'edit';
type RestorableFilters = { workspace: string; status: StatusFilter; search: string; targetTitle: string };
type AttentionModalState = { kind: WorkAttentionKind; reason: string } | null;
type OutcomeModalState = { status: 'completed' | 'abandoned'; summary: string } | null;
type ManualStatus = WorkSummary['status'] | WorkAttentionKind;
type StatusChange = { expectedRevision: number; status: ManualStatus; reason?: string };

const manualStatuses: { value: ManualStatus; label: string; reasonLabel?: string }[] = [
  { value: 'todo', label: '待办' },
  { value: 'active', label: '进行中' },
  { value: 'acceptance', label: '待验收', reasonLabel: '验收说明' },
  { value: 'decision', label: '需决策', reasonLabel: '决策说明' },
  { value: 'completed', label: '已完成', reasonLabel: '完成结论' },
  { value: 'abandoned', label: '已取消', reasonLabel: '取消原因' },
];

const endpoint = '/api/v1/development-workbench/tasks';
export const statuses = [
  ['open', '未结束'], ['review', '需我处理'], ['active', '进行中'], ['todo', '待办'],
  ['delivered', '已交付'], ['completed', '已完成'], ['abandoned', '已取消'], ['all', '全部'],
] as const;
const statusSet = new Set<StatusFilter>(statuses.map(([value]) => value));

function readFilters(params: URLSearchParams): { workspace: string; status: StatusFilter; search: string } {
  const rawStatus = params.get('status');
  return {
    workspace: normalizeWorkbenchWorkspaceFilter(params.get('workspace')),
    status: rawStatus && statusSet.has(rawStatus as StatusFilter) ? rawStatus as StatusFilter : 'open',
    search: (params.get('q') || '').slice(0, 300),
  };
}

export const isWaiting = (task: Pick<WorkSummary, 'status' | 'attention'>) =>
  task.status === 'active' && (task.attention?.kind === 'acceptance' || task.attention?.kind === 'decision');
const taskStatus = (task: Pick<WorkSummary, 'status' | 'attention'>): ManualStatus =>
  task.status === 'active' && task.attention ? task.attention.kind : task.status;
export const statusLabel = (task: Pick<WorkSummary, 'status' | 'attention' | 'delivery'>) =>
  task.delivery ? '已交付' :
  manualStatuses.find(({ value }) => value === taskStatus(task))?.label ?? task.status;
export const canEdit = (task: Pick<WorkSummary, 'status'>) => task.status === 'todo' || task.status === 'active';
const errorText = (error: unknown) => error instanceof Error ? error.message : '工作台请求失败。';
const taskEndpoint = (id: string) => endpoint + '/' + encodeURIComponent(id);
const read = <T,>(url: string, signal: AbortSignal) =>
  api(url, { signal, headers: { 'x-buildr-session': '' } }) as Promise<T>;

function listUrl(workspace: string, status: StatusFilter, q: string, cursor?: string) {
  const query = new URLSearchParams({ workspace, status, limit: '12' });
  if (q) query.set('q', q);
  if (cursor) query.set('cursor', cursor);
  return endpoint + '?' + query;
}

export function WorkspaceFilterBar({ workspace, registered, facets, onChange }: {
  workspace: string;
  registered: AssociationWorkspace[];
  facets?: WorkFacets;
  onChange(workspace: string): void;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < 640));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const options: { id: string; label: string; count?: number }[] = [
    { id: 'all', label: '全部', count: facets?.all },
    ...registered.map(item => {
      const id = item.id.toLowerCase();
      return { id, label: item.name, count: facets ? (facets.workspaces[item.id] ?? facets.workspaces[id] ?? 0) : undefined };
    }),
  ];
  if (workspace !== 'all' && workspace !== 'unassigned' && !registered.some(item => item.id.toLowerCase() === workspace)) {
    options.push({ id: workspace, label: workspace.slice(0, 8), count: facets ? (facets.workspaces[workspace] ?? 0) : undefined });
  }
  options.push({ id: 'unassigned', label: '未关联', count: facets?.unassigned });

  const collapsible = narrow && options.length > 5;
  return <div ref={barRef} className="development-workspace-filter-wrap">
    <div className={'development-workspace-chips' + (expanded || !narrow ? ' is-wrapped' : ' is-scrollable')}
      role="group" aria-label="按工作空间筛选">
      {options.map(item => {
        const selected = workspace === item.id;
        return <button key={item.id} type="button" data-workspace-filter={item.id} aria-pressed={selected}
          className={'development-workspace-chip' + (selected ? ' is-selected' : '')}
          onClick={() => onChange(item.id)}>
          <span>{item.label}</span>
          {item.count !== undefined && <span className="development-workspace-chip-count" aria-hidden="true">{item.count}</span>}
        </button>;
      })}
    </div>
    {collapsible && <Button type="link" size="small" className="development-workspace-toggle"
      aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      {expanded ? '收起空间' : '展开全部'}
    </Button>}
  </div>;
}

export function WorkStatus({ task }: { task: WorkSummary }) {
  return <div className="task-compact-status">
    {isWaiting(task)
      ? <span className={'workbench-attention-label ' + task.attention!.kind}><i />{statusLabel(task)}</span>
      : <span className={'lifecycle-badge ' + task.status}>{statusLabel(task)}</span>}
  </div>;
}

export function WorkspaceBadges({ task }: { task: WorkSummary }) {
  const list = task.workspaces ?? [];
  if (!list.length) return <span className="development-workspace-tag unassigned">未关联</span>;
  const shown = list.slice(0, 2);
  const rest = list.length - shown.length;
  return <span className="development-workspace-tags">
    {shown.map(item => <span key={item.id} className="development-workspace-tag">{item.name}</span>)}
    {rest > 0 && <span className="development-workspace-tag muted">+{rest}</span>}
  </span>;
}

function useCindyWorkbenchActions() {
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState('');
  const [picker, setPicker] = useState<{ taskId: string; buddies: CindyBuddy[] } | null>(null);

  async function run(operation: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try { await operation(); }
    catch (cause) { setError(errorText(cause)); }
    finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const open = (taskId: string, { sessionId, deviceId }: WorkSession) => run(async () => {
    const result = await api(`${taskEndpoint(taskId)}/cindy/open`, {
      method: 'POST', body: JSON.stringify({ sessionId, deviceId }),
    }) as { navigationRequested?: boolean };
    if (result.navigationRequested !== true) throw new Error('Cindy 没有确认打开会话。');
  });

  const add = (taskId: string, buddyId?: string) => run(async () => {
    setPicker(null);
    const result = await api(`${taskEndpoint(taskId)}/cindy/draft`, {
      method: 'POST', body: JSON.stringify({ buddyId }),
    }) as { draftReady?: boolean; requiresBuddySelection?: boolean; buddies?: CindyBuddy[] };
    if (result.draftReady === true) return;
    if (!buddyId && result.requiresBuddySelection === true && Array.isArray(result.buddies)) {
      if (!result.buddies.length) throw new Error('当前 Cindy 实例没有可用的本机伙伴。');
      setPicker({ taskId, buddies: result.buddies });
      return;
    }
    throw new Error('Cindy 没有确认添加草稿。');
  });

  return { open, add, busy, error, picker, dismissError: () => setError(''), dismissPicker: () => setPicker(null) };
}

function CindyActionFeedback({ actions }: { actions: ReturnType<typeof useCindyWorkbenchActions> }) {
  const { picker } = actions;
  return <>
    {actions.error && <Alert type="error" showIcon closable onClose={actions.dismissError} message={actions.error} />}
    {picker && <Modal open title="加到哪个 Cindy 伙伴的草稿？" footer={null} onCancel={actions.dismissPicker}>
      <div className="development-work-actions">
        {picker.buddies.map(buddy => <Button key={buddy.id}
          onClick={() => void actions.add(picker.taskId, buddy.id)}>{buddy.title}</Button>)}
      </div>
    </Modal>}
  </>;
}

function CindyRowActions({ task, active, onOpenSession, onAdd }: {
  task: WorkSummary;
  active: boolean;
  onOpenSession(session: WorkSession): void;
  onAdd(): void;
}) {
  const sessions = task.executionSessions ?? [];
  const [open, setOpen] = useState(false);
  const [placements, setPlacements] = useState<WorkSessionPlacement[] | null>(null);
  const [failed, setFailed] = useState(false);
  const changeMenu = (next: boolean) => {
    setPlacements(null);
    setFailed(false);
    setOpen(next);
  };
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void read<{ sessions: WorkSessionPlacement[] }>(taskEndpoint(task.id) + '/cindy/sessions', controller.signal)
      .then(result => { if (!controller.signal.aborted) setPlacements(result.sessions); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [open, task.id]);
  const entries = sessions.map((session, index) => {
    const placement = placements?.find(item => executionSessionKey(item) === executionSessionKey(session));
    return { session, index, placement, label: executionSessionLabel(session, placement) };
  });
  const menuItems = placements ? entries.map(({ session, index, placement, label }) => {
    const workspace = placement?.available ? placement.workspaceName ?? '未关联工作空间' : '会话当前不可用';
    const collision = entries.some(item => item.index !== index && item.label === label
      && item.placement?.workspaceName === placement?.workspaceName);
    return {
      key: String(index), disabled: !placement?.available,
      label: <span className="development-session-option">
        <span>{label}</span>
        <small>{workspace}{collision ? ` · ${session.deviceId ?? '本机'} · ${session.sessionId.slice(-8)}` : ''}</small>
      </span>,
    };
  }) : [{ key: 'status', disabled: true, label: failed ? '无法读取会话归属，请重新展开' : '正在核对会话归属…' }];
  return <div className="development-row-actions" onClick={event => event.stopPropagation()}>
    {sessions.length > 0 && <Dropdown trigger={['click']} disabled={active} open={open}
      onOpenChange={changeMenu}
      menu={{ items: menuItems, onClick: ({ key }) => {
        const entry = entries[Number(key)];
        if (!entry?.placement?.available) return;
        changeMenu(false);
        onOpenSession(entry.session);
      } }}>
      <Button type="text" size="small">打开会话 <DownOutlined /></Button>
    </Dropdown>}
    <Button type="text" size="small" disabled={active} onClick={onAdd}>加到对话</Button>
  </div>;
}

function emptyDetailHint(workspace: string, status: StatusFilter, q: string) {
  if (q) return `未找到包含「${q}」的任务。`;
  if (status === 'review') return workspace === 'all' ? '当前没有待验收或需决策事项。' : '所选工作空间下暂无待验收或需决策事项。';
  if (workspace === 'unassigned') return '当前筛选状态下没有未关联工作空间的任务。';
  if (workspace !== 'all') return '所选工作空间下没有符合该状态的任务。';
  return undefined;
}

function WorkRows({ workspace, status, q, selected, located, taskHref, onFacets, onOpen, onClear }: {
  workspace: string;
  status: StatusFilter;
  q: string;
  selected?: string;
  located?: WorkSummary;
  taskHref(id: string): string;
  onFacets(facets: WorkFacets | undefined): void;
  onOpen(id: string): void;
  onClear(): void;
}) {
  const [list, setList] = useState<WorkList | null>(null);
  const [error, setError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const [retry, setRetry] = useState(0);
  const request = useRef<AbortController | null>(null);
  const tableRoot = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const cindy = useCindyWorkbenchActions();
  const pinned = located && list?.nextCursor && !list.tasks.some(task => task.id === located.id) ? located : null;
  const hasRows = Boolean(list && (pinned || list.tasks.length));
  const locatedId = hasRows ? located?.id : undefined;
  useEffect(() => {
    if (!locatedId) return;
    const row = tableRoot.current?.querySelector(`[data-task-id="${CSS.escape(locatedId)}"]`);
    if (!row) return;
    const highlight = 'task-row-reference-highlight';
    row.classList.add(highlight);
    row.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const timer = window.setTimeout(() => row.classList.remove(highlight), 2000);
    return () => { window.clearTimeout(timer); row.classList.remove(highlight); };
  }, [locatedId]);
  useEffect(() => {
    if (!tableRoot.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(tableRoot.current);
    return () => observer.disconnect();
  }, [hasRows]);

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    setError('');
    const delay = window.setTimeout(() => {
      void read<WorkList>(listUrl(workspace, status, q), controller.signal)
        .then(result => {
          if (controller.signal.aborted) return;
          setList(result);
          onFacets(result.facets);
        })
        .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    }, q ? 180 : 0);
    return () => { window.clearTimeout(delay); controller.abort(); };
  }, [workspace, status, q, retry, onFacets]);
  const loadMore = async () => {
    const signal = request.current?.signal;
    if (!signal || signal.aborted || !list?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError('');
    try {
      const next = await read<WorkList>(listUrl(workspace, status, q, list.nextCursor), signal);
      if (signal.aborted) return;
      const prior = new Set(list.tasks.map(task => task.id));
      setList({ ...next, tasks: [...list.tasks, ...next.tasks.filter(task => !prior.has(task.id))] });
      onFacets(next.facets);
    } catch (cause) {
      if (!signal.aborted) setError(errorText(cause));
    } finally {
      if (!signal.aborted) setLoadingMore(false);
    }
  };
  if (!list) return error ? <Alert type="error" showIcon message={error}
    action={<Button size="small" onClick={() => setRetry(value => value + 1)}>重试</Button>} />
    : <Skeleton active title={false} paragraph={{ rows: 3 }} />;
  const filtered = Boolean(q || status !== 'open' || workspace !== 'all');
  if (!hasRows) {
    const detailHint = emptyDetailHint(workspace, status, q);
    return <div className="empty-state">
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<div className="development-empty-copy">
        <span>{filtered ? '没有匹配的任务' : '没有未结束的任务'}</span>
        {detailHint && <small>{detailHint}</small>}
      </div>}>
        {filtered && <Button onClick={onClear}>清除筛选</Button>}
      </Empty>
    </div>;
  }

  const items = pinned ? [pinned, ...list.tasks] : list.tasks;
  const separateWorkspace = width >= 640;
  const separateStatus = width >= 560;
  return <>
    <CindyActionFeedback actions={cindy} />
    <CompactTaskTable items={items} rowKey={task => task.id} activeTaskId={selected} onOpen={onOpen} rootRef={tableRoot} columns={[
      { title: '任务', key: 'task', render: (_value, task) => {
        return <div className="task-compact-copy">
          <div className="task-row-heading"><Link className="task-row-main" to={taskHref(task.id)}
            onClick={event => event.stopPropagation()} aria-current={task.id === selected ? 'page' : undefined}>
            <strong>{task.title}</strong>
          </Link>{!separateStatus && <WorkStatus task={task} />}</div>
          {(!separateWorkspace || task.id === pinned?.id) && <div className="development-row-submeta">
            {!separateWorkspace && <WorkspaceBadges task={task} />}
            {task.id === pinned?.id && <span className="development-row-material-count">从对话定位的任务</span>}
          </div>}
        </div>;
      } },
      ...(separateWorkspace ? [{ title: '工作空间', key: 'workspace', width: 170, render: (_value: unknown, task: WorkSummary) => <WorkspaceBadges task={task} /> }] : []),
      ...(separateStatus ? [{ title: '状态', key: 'status', width: 108, render: (_value: unknown, task: WorkSummary) => <WorkStatus task={task} /> }] : []),
      { title: '操作', key: 'actions', width: separateStatus ? 184 : 102, render: (_value, task) => <CindyRowActions task={task}
        active={cindy.busy} onAdd={() => void cindy.add(task.id)} onOpenSession={session => void cindy.open(task.id, session)} /> },
    ]} />
    {error && <Alert type="error" showIcon message={error} />}
    {list.nextCursor && <div className="task-load-more-state">
      <Button loading={loadingMore} onClick={() => void loadMore()}>查看更多任务</Button>
    </div>}
  </>;
}

export function WorkForm({ mode, task, registeredWorkspaces, onSaved, onClose, goal = false }: {
  goal?: boolean;
  mode: FormMode;
  task?: WorkTask;
  registeredWorkspaces: AssociationWorkspace[];
  onSaved(task: WorkTask): void;
  onClose(): void;
}) {
  const [title, setTitle] = useState(task?.title ?? '');
  const [expected, setExpected] = useState(task?.expected ?? '');
  const [workspaceIds, setWorkspaceIds] = useState<string[]>(task?.workspaceIds ?? []);
  const [progress, setProgress] = useState(task?.progress ?? '');
  const [nextStep, setNextStep] = useState(task?.nextStep ?? '');
  const [attentionMode, setAttentionMode] = useState<'none' | WorkAttentionKind>(task?.attention?.kind ?? 'none');
  const [attentionReason, setAttentionReason] = useState(task?.attention?.reason ?? '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [requestId] = useState(() => globalThis.crypto.randomUUID());

  const needsReason = mode === 'edit' && task?.status === 'active' && attentionMode !== 'none';
  const canSave = title.trim() && expected.trim() && (!needsReason || attentionReason.trim());
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSave || saving) return;
    setSaving(true);
    setError('');
    try {
      const workspaceField = mode === 'create'
        ? (workspaceIds.length > 0 ? { workspaceIds } : {})
        : { workspaceIds };
      const attentionField = mode === 'edit' && task?.status === 'active'
        ? { attention: attentionMode === 'none' ? null : { kind: attentionMode, reason: attentionReason.trim() } }
        : {};
      const payload = {
        title,
        expected,
        ...workspaceField,
        ...(mode === 'edit' ? { progress, nextStep, ...attentionField } : {}),
      };
      const changes = goal && task ? {
        ...(title !== task.title && { title }),
        ...(expected !== task.expected && { expected }),
        ...(progress !== task.progress && { progress }),
        ...(nextStep !== (task.nextStep ?? '') && { nextStep }),
        ...(JSON.stringify(workspaceIds) !== JSON.stringify(task.workspaceIds ?? []) && { workspaceIds }),
      } : payload;
      if (task && !Object.keys(changes).length) return onClose();
      const input = task ? { expectedRevision: task.revision, ...changes } : { requestId, ...payload };
      const saved = await api(task ? taskEndpoint(task.id) : endpoint, {
        method: task ? 'PATCH' : 'POST', body: JSON.stringify(input),
      }) as WorkTask;
      onSaved(saved);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  };
  const heading = goal ? (task ? '纠正目标记录' : '登记待办目标') : (mode === 'create' ? '新建' : '编辑') + '任务';
  return <Modal open centered={goal} className={goal ? 'goal-record-modal' : undefined} title={heading} onCancel={onClose} closable={!saving} maskClosable={false} keyboard={!saving} footer={null}>
    <form className="development-work-form" onSubmit={event => void submit(event)}>
      {error && <Alert type="error" showIcon message={error} />}
      {goal && <small>{task ? '仅修改记录，不改变执行要求。修改标题以外的字段会清除交付标记，修改进展会解除原消息关联。' : '仅保存为待办，不派发。要安排工作，请在主聊提出要求。'}</small>}
      <label>标题<Input aria-label={goal ? '目标标题' : undefined} autoFocus required maxLength={160} value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label>预期结果<Input.TextArea aria-label={goal ? '目标预期' : undefined} required maxLength={10000} rows={3} placeholder="写清用户目标与验收口径（支持 Markdown 列表）" value={expected} onChange={event => setExpected(event.target.value)} /></label>
      <label>所属工作空间（可多选，留空为未关联）
        <Select mode="multiple" allowClear placeholder="选择关联的工作空间" value={workspaceIds}
          options={registeredWorkspaces.map(({ id, name }) => ({ value: id, label: name }))}
          onChange={values => setWorkspaceIds(values)} />
      </label>
      {mode === 'edit' && <>
        <label>进展<Input.TextArea maxLength={10000} rows={3} placeholder="概括当前现状与主要变化，支持 Markdown 要点，直接覆写收敛" value={progress} onChange={event => setProgress(event.target.value)} /></label>
        <label>下一步<Input.TextArea maxLength={10000} rows={2} placeholder="当前待办与下一步动作（与验收/决策说明相同可留空）" value={nextStep} onChange={event => setNextStep(event.target.value)} /></label>
        {!goal && task?.status === 'active' && <>
          <label>需人处理状态
            <Radio.Group value={attentionMode} onChange={event => setAttentionMode(event.target.value)}>
              <Radio value="none">无（正常进行中）</Radio>
              <Radio value="acceptance">待验收</Radio>
              <Radio value="decision">需决策</Radio>
            </Radio.Group>
          </label>
          {attentionMode !== 'none' && <label>{attentionMode === 'decision' ? '决策问题说明' : '验收说明'}
            <Input.TextArea required maxLength={10000} rows={2}
              placeholder={attentionMode === 'decision' ? '说明需要用户决定的问题或备选方案' : '说明已完成的内容与验收要点'}
              value={attentionReason} onChange={event => setAttentionReason(event.target.value)} />
          </label>}
        </>}
      </>}
      <div className="development-work-actions">
        <Button disabled={saving} onClick={onClose}>取消</Button>
        <Button type="primary" htmlType="submit" loading={saving} disabled={!canSave}>{mode === 'create' && !goal ? '创建任务' : '保存'}</Button>
      </div>
    </form>
  </Modal>;
}

function appendNote(existing: string, prefix: string, note: string) {
  const clean = note.trim();
  if (!clean) return undefined;
  const line = `${prefix}${clean}`;
  return existing.trim() ? `${existing.trim()}\n${line}` : line;
}

export function DetailAttentionCard({ task, onCommit, goal = false }: {
  goal?: boolean;
  task: WorkTask;
  onCommit(patch: Record<string, unknown>): Promise<void>;
}) {
  const attention = task.attention!;
  const isDecision = attention.kind === 'decision';
  const [intent, setIntent] = useState<'primary' | 'reject' | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const [observed, observe] = useState(task.revision);
  const stale = goal && !!intent && observed !== task.revision;
  useEffect(() => {
    if (goal) return;
    setIntent(null);
    setNote('');
    setError('');
  }, [goal, task.id, task.revision]);

  function openPrimary() {
    observe(task.revision);
    setError('');
    setNote(isDecision || goal ? '' : '验收通过。');
    setIntent('primary');
  }

  function openReject() {
    observe(task.revision);
    setError('');
    setNote('');
    setIntent('reject');
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || !intent || stale || (goal && intent === 'primary' && !isDecision && !task.goalActions?.settled)) return;
    const summary = note.trim();
    if ((goal || intent === 'primary') && !summary) {
      setError(isDecision ? '请填写你的决策结论后再继续。' : '请填写验收结论后再完成。');
      return;
    }
    setSaving(true);
    setError('');
    try {
      if (intent === 'primary' && !isDecision) {
        await onCommit({ expectedRevision: task.revision, status: 'completed', result: { summary } });
      } else if (intent === 'primary' && isDecision) {
        await onCommit({
          expectedRevision: task.revision,
          attention: null,
          progress: appendNote(task.progress, '[已决策] ', summary) ?? task.progress,
        });
      } else {
        const nextProgress = appendNote(task.progress, isDecision ? '[退回补充] ' : '[验收退回] ', summary);
        await onCommit({
          expectedRevision: task.revision,
          attention: null,
          ...(nextProgress !== undefined ? { progress: nextProgress } : {}),
        });
      }
      setIntent(null);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  return <section className={'development-action-card ' + attention.kind} aria-label={isDecision ? '等待你决策' : goal && !task.goalActions?.settled ? '核对交付内容' : '等待你验收确认'}>
    <div className="development-action-copy">
      <strong>{isDecision ? '等待你决策' : goal && !task.goalActions?.settled ? '核对交付内容' : '等待你验收确认'}</strong>
      {goal && !intent ? (attention.reason === '相关执行任务已交付，请核对证据后验收。' && !isDecision ? null : <GoalBrief mode="decision" text={attention.reason}/>) : <WorkbenchMarkdown text={attention.reason} />}
    </div>
    {error && <Alert type="error" showIcon message={error} />}
    {goal && <small>{!isDecision && !task.goalActions?.settled ? '关联执行尚未结束，暂不能确认完成。可以先反馈修改意见。' : '仅保存意见不会派发工作。需要继续执行时，请带入主聊发送。'}</small>}
    {intent === null ? <div className="development-action-buttons">
      {(!goal || isDecision || task.goalActions?.settled) && <Button type="primary" onClick={openPrimary}>{goal && isDecision ? '记录决定' : isDecision ? '提交决策并继续' : '确认通过并完成'}</Button>}
      <Button type="default" onClick={openReject}>{goal ? '记录退回意见' : isDecision ? '退回补充方案' : '退回继续处理'}</Button>
    </div> : <form className="development-action-reply" onSubmit={event => void submit(event)}>
      {stale && <Alert type="warning" message="目标已更新。请核对新内容后再提交。" action={<Button size="small" onClick={() => observe(task.revision)}>已核对</Button>} />}
      <Input.TextArea autoFocus rows={2} maxLength={10000}
        placeholder={intent === 'primary' ? (isDecision ? '记录你的决策结论与后续要求' : '填写验收结论') : goal ? '说明退回原因或补充要求' : '可选：说明退回原因或补充要求'}
        value={note} onChange={event => setNote(event.target.value)} />
      <div className="development-work-actions">
        <Button size="small" disabled={saving} onClick={() => setIntent(null)}>取消</Button>
        <Button size="small" type="primary" htmlType="submit" loading={saving}
          disabled={stale || ((goal || intent === 'primary') && !note.trim()) || (goal && intent === 'primary' && !isDecision && !task.goalActions?.settled)}>
          {intent === 'primary' ? (isDecision ? '确认决策' : '确认完成') : '确认退回'}
        </Button>
      </div>
    </form>}
  </section>;
}

export function WorkStatusForm({ goal, task, onSave, onClose, onRefresh }: {
  goal?: boolean;
  task: WorkSummary;
  onSave(change: StatusChange): Promise<void>;
  onClose(): void;
  onRefresh(): void;
}) {
  const [status, setStatus] = useState<ManualStatus>();
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState('');
  const currentStatus = taskStatus(task);
  const reasonLabel = manualStatuses.find(option => option.value === status)?.reasonLabel;
  const canSave = status && status !== currentStatus && (!reasonLabel || reason.trim()) && !conflict;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSave || !status || saving) return;
    setSaving(true);
    setError('');
    try {
      await onSave({
        expectedRevision: task.revision,
        status,
        ...(reasonLabel ? { reason: reason.trim() } : {}),
      });
    } catch (cause) {
      setConflict((cause as ApiError | undefined)?.status === 409);
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  return <Modal open centered={goal} className={goal ? 'goal-record-modal' : undefined} title={goal ? '更正登记状态' : '修改状态'} width={420} footer={null} onCancel={onClose}
    closable={!saving} keyboard={!saving} maskClosable={false}>
    <form className="development-work-form" onSubmit={event => void submit(event)}>
      {goal && <small>仅更正登记状态，不会启动或停止执行。</small>}
      <div>当前状态 <strong>{statusLabel(task)}</strong></div>
      <label>目标状态
        <Select<ManualStatus> aria-label="目标状态" value={status} placeholder="选择状态"
          options={manualStatuses.map(({ value, label }) => ({ value, label, disabled: currentStatus === value }))}
          disabled={saving || conflict} onChange={next => {
            setStatus(next);
            setReason('');
            setError('');
          }} />
      </label>
      {reasonLabel && <label>{reasonLabel}
        <Input.TextArea required rows={3} maxLength={10000} disabled={saving || conflict}
          value={reason} onChange={event => setReason(event.target.value)} />
      </label>}
      {error && <Alert type="error" showIcon message={error} />}
      <div className="development-work-actions">
        <Button disabled={saving} onClick={onClose}>取消</Button>
        {conflict ? <Button type="primary" onClick={onRefresh}>返回并刷新</Button>
          : <Button type="primary" danger={status === 'abandoned'} htmlType="submit"
            loading={saving} disabled={!canSave}>保存</Button>}
      </div>
    </form>
  </Modal>;
}

function DetailOpenSessionAction({
  sessions,
  placements,
  pullRequests,
  busy,
  onOpenSession,
}: {
  sessions: WorkSession[];
  placements: ReadonlyMap<string, WorkSessionPlacement>;
  pullRequests: ReadonlyMap<string, readonly WorkbenchPullRequest[]>;
  busy: boolean;
  onOpenSession(session: WorkSession): void;
}) {
  const ordered = useMemo(
    () => orderExecutionSessions(sessions, pullRequests),
    [sessions, pullRequests],
  );
  if (!ordered.length) return null;
  if (ordered.length === 1) {
    const sole = ordered[0];
    const placement = placements.get(executionSessionKey(sole));
    const disabled = busy || Boolean(placement && !placement.available);
    return <Button size="small" disabled={disabled} onClick={() => onOpenSession(sole)}>打开会话</Button>;
  }
  const items = ordered.map((session, index) => {
    const key = executionSessionKey(session);
    const placement = placements.get(key);
    const label = executionSessionLabel(session, placement);
    const prs = pullRequests.get(key);
    const activePr = prs?.some(pr => pr.statusLabel === '跟进中');
    const spaceText = placement
      ? (placement.available ? (placement.workspaceName ?? session.deviceId ?? '本机') : '会话当前不可用')
      : (session.deviceId ?? '本机');
    return {
      key: String(index),
      disabled: Boolean(placement && !placement.available),
      label: <span className="development-session-option">
        <span>{label}</span>
        <small>{spaceText}{activePr ? ' · PR 跟进中' : ''}</small>
      </span>,
    };
  });
  return <Dropdown trigger={['click']} disabled={busy} menu={{
    items,
    onClick: ({ key }) => {
      const target = ordered[Number(key)];
      if (target) onOpenSession(target);
    },
  }}>
    <Button size="small">打开会话 <DownOutlined /></Button>
  </Dropdown>;
}

function WorkDetail({ id, reload, registeredWorkspaces, onSaved }: {
  id: string;
  reload: number;
  registeredWorkspaces: AssociationWorkspace[];
  onSaved(): void;
}) {
  const { message } = App.useApp();
  const cindy = useCindyWorkbenchActions();
  const [task, setTask] = useState<WorkTask | null>(null);
  const [taskLink, setTaskLink] = useState<string>();
  const [sessionInfo, setSessionInfo] = useState<{ sessions: WorkSessionPlacement[] }>();
  const [error, setError] = useState('');
  const [savingAction, setSavingAction] = useState(false);
  const [expectedExpanded, setExpectedExpanded] = useState(false);
  const [editing, setEditing] = useState<WorkTask | null>(null);
  const [statusEditing, setStatusEditing] = useState<WorkSummary | null>(null);
  const [attentionModal, setAttentionModal] = useState<AttentionModalState>(null);
  const [outcomeModal, setOutcomeModal] = useState<OutcomeModalState>(null);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void read<WorkTask & { href?: string }>(taskEndpoint(id), controller.signal).then(({ href, ...observed }) => {
      if (controller.signal.aborted) return;
      setTask(current => current && current.revision > observed.revision ? current : observed);
      setTaskLink(href);
    }).catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [id, reload]);

  const executionSessions = task?.executionSessions;
  useEffect(() => {
    setSessionInfo(undefined);
    if (!executionSessions?.length) return;
    const controller = new AbortController();
    void read<{ sessions: WorkSessionPlacement[] }>(taskEndpoint(id) + '/cindy/sessions', controller.signal).then(reply => {
      if (!controller.signal.aborted && Array.isArray(reply.sessions)) setSessionInfo(reply);
    }).catch(() => {
      // The host may be offline or older. Opening the existing session still verifies its target.
    });
    return () => controller.abort();
  }, [id, executionSessions]);

  const placements = useMemo(() =>
    new Map(sessionInfo?.sessions.map(item => [executionSessionKey(item), item])), [sessionInfo]);
  const pullRequests = useMemo(() => executionSessionPullRequests(sessionInfo), [sessionInfo]);

  const workspaceNames = useMemo(() => {
    const map: Record<string, string> = {};
    for (const item of registeredWorkspaces) map[item.id] = item.name;
    for (const item of task?.workspaces ?? []) map[item.id] ??= item.name;
    return map;
  }, [registeredWorkspaces, task?.workspaces]);

  if (!task) return error ? <Alert type="error" showIcon message={error} /> : <Skeleton active />;

  async function copyTaskLink() {
    if (!taskLink) {
      void message.error('无法取得任务链接，请刷新后重试。');
      return;
    }
    const copied = await copyText(taskLink).catch(() => false);
    if (copied) void message.success('任务链接已复制。');
    else void message.error('未能复制任务链接，请重试。');
  }

  async function patchTask(payload: Record<string, unknown>, path = taskEndpoint(id)) {
    const saved = await api(path, { method: 'PATCH', body: JSON.stringify(payload) }) as WorkTask;
    setTask(current => current && current.revision > saved.revision ? current : saved);
    onSaved();
  }

  async function runQuickPatch(payload: Record<string, unknown>) {
    if (savingAction) return;
    setSavingAction(true);
    setError('');
    try { await patchTask(payload); }
    catch (cause) { setError(errorText(cause)); }
    finally { setSavingAction(false); }
  }

  async function updateAssociation(expectedRevision: number, change: FormalTaskChange | WorkMaterialChange | SessionChange) {
    await patchTask({ expectedRevision, ...change });
  }

  const waiting = isWaiting(task);
  const showNext = shouldShowNextStep(task);
  const collapseExpected = shouldCollapseExpectedByDefault(task);
  const hasPrimaryBody = Boolean(task.progress?.trim() || showNext || task.expected.trim());
  const menuItems = [
    { key: 'change-status', label: '修改状态' },
    ...(task.status === 'active' && !task.attention ? [
      { key: 'mark-acceptance', label: '标记待验收' },
      { key: 'mark-decision', label: '标记需决策' },
      { type: 'divider' as const },
      { key: 'complete', label: '完成任务' },
    ] : []),
    ...(canEdit(task) ? [{ key: 'abandon', label: '取消任务', danger: true }] : []),
    { type: 'divider' as const },
    { key: 'copy', icon: <CopyOutlined aria-hidden />, label: '复制任务链接' },
  ];

  return <article className="task-detail-page development-work-reading" aria-label="任务详情">
    <CindyActionFeedback actions={cindy} />
    {error && <Alert type="error" showIcon message={error} />}
    <header className="development-detail-header">
      <div className="development-detail-title">
        <h2>{task.title}</h2>
        <div className="development-detail-meta">
          <WorkStatus task={task} />
          <WorkspaceBadges task={task} />
        </div>
      </div>
      <div className="development-detail-tools-group">
        <Button size="small" disabled={cindy.busy} onClick={() => void cindy.add(id)}>加到对话</Button>
        <DetailOpenSessionAction
          sessions={task.executionSessions ?? []}
          placements={placements}
          pullRequests={pullRequests}
          busy={cindy.busy}
          onOpenSession={session => void cindy.open(id, session)}
        />
        {canEdit(task) && <Button size="small" onClick={() => setEditing(task)}>编辑</Button>}
        {task.status === 'todo' && <Button size="small" loading={savingAction}
          onClick={() => void runQuickPatch({ expectedRevision: task.revision, status: 'active' })}>开始处理</Button>}
        {task.status === 'active' && !waiting && <Button size="small"
          onClick={() => setOutcomeModal({ status: 'completed', summary: '' })}>完成</Button>}
        <WorkDetailMenu label="任务操作" menu={{ items: menuItems, onClick: ({ key }) => {
          if (key === 'copy') void copyTaskLink();
          else if (key === 'change-status') setStatusEditing(task);
          else if (key === 'mark-acceptance') setAttentionModal({ kind: 'acceptance', reason: '' });
          else if (key === 'mark-decision') setAttentionModal({ kind: 'decision', reason: '' });
          else if (key === 'complete') setOutcomeModal({ status: 'completed', summary: '' });
          else if (key === 'abandon') setOutcomeModal({ status: 'abandoned', summary: '' });
        } }} />
      </div>
    </header>
    {waiting && <DetailAttentionCard task={task} onCommit={patchTask} />}
    {task.result?.summary.trim() && <section className="development-detail-result">
      <h3>{canEdit(task) ? '此前结论' : task.status === 'abandoned' ? '取消原因' : '完成结论'}</h3>
      <WorkbenchMarkdown text={task.result.summary} />
    </section>}
    {hasPrimaryBody && <div className="development-detail-body">
      {task.progress?.trim() && <section className="development-body-block">
        <h3>进展</h3>
        <WorkbenchMarkdown text={task.progress} maxHeight={260} expandLabel="展开完整进展" collapseLabel="收起进展" />
      </section>}
      {showNext && <section className="development-body-block development-body-next">
        <h3>下一步</h3>
        <WorkbenchMarkdown text={task.nextStep!} />
      </section>}
      {task.expected.trim() && <section className="development-body-block development-body-expected">
        {collapseExpected ? <>
          <h3 className="development-dock-title">
            <button type="button" className="development-disclosure-row" aria-expanded={expectedExpanded}
              onClick={() => setExpectedExpanded(value => !value)}>
              {expectedExpanded ? <DownOutlined aria-hidden /> : <RightOutlined aria-hidden />}
              <span>预期结果</span>
              <span className="development-section-muted">{expectedExpanded ? '收起' : '展开查看'}</span>
            </button>
          </h3>
          {expectedExpanded && <WorkbenchMarkdown text={task.expected} />}
        </> : <>
          <h3>预期结果</h3>
          <WorkbenchMarkdown text={task.expected} />
        </>}
      </section>}
    </div>}
    <div className="development-detail-dock">
      <ExecutionSessionSection sessions={task.executionSessions} placements={placements} pullRequests={pullRequests} revision={task.revision}
        onUpdate={updateAssociation} opening={cindy.busy} onOpenSession={session => cindy.open(id, session)} />
      <FormalTaskSection tasks={task.formalTasks} revision={task.revision} onUpdate={updateAssociation} />
      <WorkMaterialsSection taskUrl={taskEndpoint(id)} links={task.links} materials={task.materials}
        taskWorkspaceIds={task.workspaceIds} workspaceNames={workspaceNames} revision={task.revision} onUpdate={updateAssociation} />
    </div>
    {editing && <WorkForm mode="edit" task={editing} registeredWorkspaces={registeredWorkspaces}
      onClose={() => setEditing(null)} onSaved={saved => {
        setTask(current => current && current.revision > saved.revision ? current : saved);
        setEditing(null);
        onSaved();
      }} />}
    {statusEditing && <WorkStatusForm task={statusEditing}
      onClose={() => setStatusEditing(null)}
      onSave={async change => {
        await patchTask(change, taskEndpoint(id) + '/status');
        setStatusEditing(null);
      }}
      onRefresh={() => {
        setStatusEditing(null);
        onSaved();
      }} />}
    {attentionModal && <Modal open footer={null} onCancel={() => setAttentionModal(null)}
      title={attentionModal.kind === 'decision' ? '登记需决策事项' : '登记待验收事项'}
      closable={!savingAction} keyboard={!savingAction} maskClosable={false}>
      <form className="development-work-form" onSubmit={event => {
        event.preventDefault();
        if (!attentionModal.reason.trim()) return;
        void runQuickPatch({ expectedRevision: task.revision, attention: { kind: attentionModal.kind, reason: attentionModal.reason.trim() } })
          .then(() => setAttentionModal(null));
      }}>
        <label>{attentionModal.kind === 'decision' ? '决策说明' : '验收说明'}
          <Input.TextArea autoFocus required rows={3} maxLength={10000}
            value={attentionModal.reason} onChange={event => setAttentionModal({ ...attentionModal, reason: event.target.value })} />
        </label>
        <div className="development-work-actions">
          <Button disabled={savingAction} onClick={() => setAttentionModal(null)}>取消</Button>
          <Button type="primary" htmlType="submit" loading={savingAction} disabled={!attentionModal.reason.trim()}>保存</Button>
        </div>
      </form>
    </Modal>}
    {outcomeModal && <Modal open footer={null} onCancel={() => setOutcomeModal(null)}
      title={outcomeModal.status === 'completed' ? '完成任务' : '取消任务'}
      closable={!savingAction} keyboard={!savingAction} maskClosable={false}>
      <form className="development-work-form" onSubmit={event => {
        event.preventDefault();
        if (!outcomeModal.summary.trim()) return;
        void runQuickPatch({ expectedRevision: task.revision, status: outcomeModal.status, result: { summary: outcomeModal.summary.trim() } })
          .then(() => setOutcomeModal(null));
      }}>
        <label>{outcomeModal.status === 'completed' ? '完成结论' : '取消原因'}
          <Input.TextArea autoFocus required rows={3} maxLength={10000}
            value={outcomeModal.summary} onChange={event => setOutcomeModal({ ...outcomeModal, summary: event.target.value })} />
        </label>
        <div className="development-work-actions">
          <Button disabled={savingAction} onClick={() => setOutcomeModal(null)}>取消</Button>
          <Button type="primary" danger={outcomeModal.status === 'abandoned'} htmlType="submit"
            loading={savingAction} disabled={!outcomeModal.summary.trim()}>
            {outcomeModal.status === 'completed' ? '确认完成' : '确认取消'}
          </Button>
        </div>
      </form>
    </Modal>}
  </article>;
}

export function DevelopmentWorkbenchPage() {
  const { setBreadcrumbParts } = useAppShell();
  const [params, setParams] = useSearchParams();
  const reference = params.get('focus') ?? undefined;
  const locate = params.get('embed') === 'cindy' ? params.get('locate') ?? undefined : undefined;
  const selected = params.get('task') || undefined;
  const { workspace, status, search } = readFilters(params);
  const q = search.trim();
  const [reload, setReload] = useState(0);
  const [creating, setCreating] = useState(false);
  const [registeredWorkspaces, setRegisteredWorkspaces] = useState<AssociationWorkspace[]>([]);
  const [facets, setFacets] = useState<WorkFacets | undefined>();
  const [locationError, setLocationError] = useState('');
  const [located, setLocated] = useState<{ task: WorkSummary; workspace: string; status: string; q: string } | null>(null);
  const [restoreFilters, setRestoreFilters] = useState<RestorableFilters | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void associationWorkspaces(controller.signal)
      .then(items => { if (!controller.signal.aborted) setRegisteredWorkspaces(items); })
      .catch(() => { /* Registered workspaces remain optional if the registry endpoint fails transiently. */ });
    return () => controller.abort();
  }, [reload]);

  useEffect(() => {
    if (reference === undefined && locate === undefined) {
      rememberWorkbenchTabFilters({ workspace, status, q: search });
      return;
    }
    setLocated(null);
    setLocationError('');
    if (!reference && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(locate ?? '')) {
      setLocationError('无法定位工作台任务，任务标识无效。');
      return;
    }
    const controller = new AbortController();
    // Cindy can navigate this same tab to a task-only URL, without the current filter parameters.
    let requested = { workspace, status, search };
    if (!params.has('workspace') && !params.has('status') && !params.has('q')) {
      requested = readFilters(new URLSearchParams(readWorkbenchTabFilters()));
    }
    const query = new URLSearchParams(reference !== undefined ? { reference } : { id: locate! });
    query.set('workspace', requested.workspace);
    query.set('status', requested.status);
    if (requested.search.trim()) query.set('q', requested.search.trim());
    void read<{ task: WorkSummary; status: StatusFilter; matchesSearch: boolean; workspace: string; matchesWorkspace: boolean }>(
      '/api/v1/development-workbench/focus?' + query, controller.signal,
    ).then(result => {
      if (controller.signal.aborted) return;
      const next = new URLSearchParams(params);
      next.delete('focus');
      next.delete('locate');
      const nextWorkspace = normalizeWorkbenchWorkspaceFilter(result.workspace);
      if (nextWorkspace === 'all') next.delete('workspace');
      else next.set('workspace', nextWorkspace);
      if (result.status === 'open') next.delete('status');
      else next.set('status', result.status);
      const nextSearch = result.matchesSearch ? requested.search : '';
      if (nextSearch) next.set('q', nextSearch);
      else next.delete('q');
      const adjusted = nextWorkspace !== requested.workspace || result.status !== requested.status || nextSearch !== requested.search;
      setRestoreFilters(adjusted ? { ...requested, targetTitle: result.task.title } : null);
      setLocated({ task: result.task, workspace: nextWorkspace, status: result.status, q: nextSearch.trim() });
      setParams(next, { replace: true });
    })
      .catch(cause => { if (!controller.signal.aborted) setLocationError(errorText(cause)); });
    return () => controller.abort();
  }, [reference, locate, workspace, status, search, params, setParams, reload]);

  useEffect(() => {
    if (reference !== undefined || locate !== undefined) return;
    setLocationError('');
    if (located && (located.workspace !== workspace || located.status !== status || located.q !== q)) {
      setLocated(null);
      setRestoreFilters(null);
    }
  }, [reference, locate, workspace, status, q, located]);

  useEffect(() => { setBreadcrumbParts(['工作台']); }, [setBreadcrumbParts]);
  const taskHref = (id: string) => {
    const next = new URLSearchParams(params);
    next.set('task', id);
    return '?' + next.toString();
  };
  const clearLocation = () => {
    setLocated(null);
    setLocationError('');
    setRestoreFilters(null);
  };
  const applyFilters = (nextValues: Partial<{ workspace: string; status: StatusFilter; q: string }>) => {
    clearLocation();
    // Browser history advances before React finishes rendering the previous filter change.
    const next = new URLSearchParams(window.location.search);
    const current = readFilters(next);
    next.delete('focus'); next.delete('locate');
    const resolvedWorkspace = nextValues.workspace ?? current.workspace;
    const resolvedStatus = nextValues.status ?? current.status;
    const resolvedQ = nextValues.q ?? current.search;
    if (!resolvedWorkspace || resolvedWorkspace === 'all') next.delete('workspace');
    else next.set('workspace', resolvedWorkspace);
    if (!resolvedStatus || resolvedStatus === 'open') next.delete('status');
    else next.set('status', resolvedStatus);
    if (!resolvedQ) next.delete('q');
    else next.set('q', resolvedQ);
    setParams(next, { replace: true });
  };
  const clearFilters = () => {
    clearLocation();
    const next = new URLSearchParams(window.location.search);
    next.delete('workspace'); next.delete('q'); next.delete('status'); next.delete('focus'); next.delete('locate');
    setParams(next, { replace: true });
  };
  const handleRestoreFilters = () => {
    if (!restoreFilters) return;
    applyFilters({ workspace: restoreFilters.workspace, status: restoreFilters.status, q: restoreFilters.search });
  };
  const refresh = () => {
    clearLocation();
    setReload(value => value + 1);
  };
  const handleFacets = useCallback((nextFacets: WorkFacets | undefined) => {
    setFacets(nextFacets);
  }, []);
  const computedStatusOptions = useMemo(() => statuses.map(([value, label]) => (
    value === 'review' && facets ? [value, label, facets.attention] as const : [value, label] as const
  )), [facets]);

  return <div id="development-workbench" className="workbench-page">
    <header className="development-work-header">
      <h1>工作台</h1>
      <div className="development-work-actions">
        <RefreshButton label="刷新工作台" onClick={refresh} />
        <Button type="primary" icon={<PlusOutlined aria-hidden />} onClick={() => setCreating(true)}>新建任务</Button>
      </div>
    </header>
    <section className="development-work-list" aria-label="工作台任务">
      <WorkspaceFilterBar workspace={workspace} registered={registeredWorkspaces} facets={facets}
        onChange={value => applyFilters({ workspace: value })} />
      <div className="resource-toolbar task-workbench-toolbar">
        <div className="task-workbench-filterline">
          <Input className="task-search-slot" type="search" prefix={<SearchOutlined aria-hidden />} allowClear autoComplete="off"
            aria-label="搜索标题或预期结果" placeholder="搜索标题或预期结果" maxLength={300}
            value={search} onChange={event => applyFilters({ q: event.target.value })} />
        </div>
        <TaskStatusTabs status={status} options={computedStatusOptions} onChange={value => applyFilters({ status: value })} />
      </div>
      {restoreFilters && <div className="development-focus-restore" role="status">
        <span>已自动调整筛选以定位「{restoreFilters.targetTitle}」</span>
        <div className="development-work-actions">
          <Button type="link" size="small" icon={<RollbackOutlined aria-hidden />} onClick={handleRestoreFilters}>返回原筛选</Button>
          <Button type="text" size="small" aria-label="关闭返回提示" icon={<CloseOutlined aria-hidden />} onClick={() => setRestoreFilters(null)} />
        </div>
      </div>}
      {locationError && <Alert type="error" showIcon message={locationError} />}
      <WorkRows key={JSON.stringify([workspace, status, q, reload, reference, locate])}
        workspace={workspace} status={status} q={q} selected={selected}
        located={reference === undefined && locate === undefined && located?.workspace === workspace && located?.status === status && located.q === q ? located.task : undefined}
        taskHref={taskHref} onFacets={handleFacets} onOpen={id => setParams(new URLSearchParams(taskHref(id)))} onClear={clearFilters} />
    </section>
    {selected && <DrawerShell open title="任务详情" width={560} rootClassName="development-detail-drawer" closeAriaLabel="关闭任务详情" onClose={() => setParams(current => {
      const next = new URLSearchParams(current);
      next.delete('task');
      return next;
    })}>
      <WorkDetail key={selected} id={selected} reload={reload} registeredWorkspaces={registeredWorkspaces} onSaved={refresh} />
    </DrawerShell>}
    {creating && <WorkForm mode="create" registeredWorkspaces={registeredWorkspaces} onClose={() => setCreating(false)} onSaved={task => {
      setCreating(false);
      setParams(current => {
        const next = new URLSearchParams(current);
        next.set('task', task.id);
        return next;
      });
      refresh();
    }} />}
  </div>;
}
