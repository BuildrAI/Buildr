import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert, App, Button, Dropdown, Empty, Input, Modal, Skeleton } from 'antd';
import { CopyOutlined, DownOutlined, EditOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../../api';
import { useAppShell } from '../../../app/AppShellContext';
import { DrawerShell } from '../../../components/DrawerShell';
import { RefreshButton } from '../../../components/RefreshButton';
import { copyText } from '../../../lib/copyText';
import { taskStatusLabel } from '../../../lib/taskLabels';
import { TaskStatusTabs } from '../../task/components/TaskFilters';
import { CompactTaskTable } from '../../task/components/TaskTable';
import '../../task/task-workbench.css';
import '../../task/task-detail.css';
import { FormalTaskSection, type FormalTask, type FormalTaskChange } from '../components/FormalTaskSection';
import { ExecutionSessionSection, type WorkSession } from '../components/ExecutionSessionSection';
import '../workbench.css';
import './development-workbench.css';

type WorkLink = { label: string; href: string };
type WorkSessionPlacement = Omit<WorkSession, 'label'> & { available: boolean; workspaceName: string | null };
type CindyBuddy = { id: string; title: string };
type WorkSummary = {
  id: string;
  title: string;
  expected: string;
  nextStep?: string;
  executionSessions?: WorkSession[];
  status: 'todo' | 'active' | 'completed' | 'abandoned';
  attention?: { kind: 'acceptance'; reason: string } | null;
};
type WorkTask = WorkSummary & {
  progress: string;
  result?: { summary: string } | null;
  links: WorkLink[];
  formalTasks?: FormalTask[];
  revision: number;
};
type WorkList = { tasks: WorkSummary[]; nextCursor: string | null };
type FormMode = 'create' | 'edit' | 'link';

const endpoint = '/api/v1/development-workbench/tasks';
const statuses = [
  ['open', '未结束'], ['todo', '待办'], ['active', '进行中'], ['review', '待验收'],
  ['completed', '已完成'], ['abandoned', '已取消'], ['all', '全部'],
] as const;
const tabFiltersKey = 'buildr.development-workbench.filters';

function readFilters(params: URLSearchParams) {
  const status = statuses.find(([value]) => value === params.get('status'))?.[0] ?? 'open';
  return { status, search: (params.get('q') || '').slice(0, 300) };
}

const statusLabel = (task: WorkSummary) => task.status === 'abandoned' ? '已取消' : taskStatusLabel(task.status);
const isWaiting = (task: WorkSummary) => task.status === 'active' && task.attention?.kind === 'acceptance';
const canEdit = (task: WorkSummary) => task.status === 'todo' || task.status === 'active';
const errorText = (error: unknown) => error instanceof Error ? error.message : '工作台请求失败。';
const taskEndpoint = (id: string) => endpoint + '/' + encodeURIComponent(id);
const read = <T,>(url: string, signal: AbortSignal) =>
  api(url, { signal, headers: { 'x-buildr-session': '' } }) as Promise<T>;

function listUrl(status: string, q: string, cursor?: string) {
  const query = new URLSearchParams({ status, limit: '12' });
  if (q) query.set('q', q);
  if (cursor) query.set('cursor', cursor);
  return endpoint + '?' + query;
}

function WorkStatus({ task }: { task: WorkSummary }) {
  return <div className="task-compact-status">
    {isWaiting(task)
      ? <span className="workbench-attention-label acceptance"><i />待验收</span>
      : <span className={'lifecycle-badge ' + task.status}>{statusLabel(task)}</span>}
  </div>;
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
  const entries = sessions.map((session, index) => ({
    session, index, placement: placements?.find(item =>
      item.sessionId === session.sessionId && (item.deviceId ?? 'local') === (session.deviceId ?? 'local')),
  }));
  const menuItems = placements ? entries.map(({ session, index, placement }) => {
    const workspace = placement?.available ? placement.workspaceName ?? '未关联工作空间' : '会话当前不可用';
    const collision = entries.some(item => item.index !== index && item.session.label === session.label
      && item.placement?.workspaceName === placement?.workspaceName);
    return {
      key: String(index), disabled: !placement?.available,
      label: <span className="development-session-option">
        <span>{session.label}</span>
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

function WorkRows({ status, q, selected, located, taskHref, onOpen, onClear }: {
  status: string;
  q: string;
  selected?: string;
  located?: WorkSummary;
  taskHref(id: string): string;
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
  const [action, setAction] = useState<{ kind: 'error' | 'info'; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState<{ task: WorkSummary; buddies: CindyBuddy[] } | null>(null);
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

  const sendAction = async (task: WorkSummary, kind: 'open' | 'draft', input: object) => {
    const response = await api(`${taskEndpoint(task.id)}/cindy/${kind}`, {
      method: 'POST', body: JSON.stringify(input),
    }) as { navigationRequested?: boolean; draftReady?: boolean };
    if (kind === 'draft' && response.draftReady !== true || kind === 'open' && response.navigationRequested !== true) {
      throw new Error('Cindy 没有确认操作。');
    }
    setAction({ kind: 'info', message: kind === 'draft' ? '任务引用已加入 Cindy 草稿。' : '已请 Cindy 打开关联会话。' });
  };
  const runAction = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setAction(null);
    try { await operation(); }
    catch (error) { setAction({ kind: 'error', message: errorText(error) }); }
    finally { setBusy(false); }
  };
  const pickBuddy = (task: WorkSummary) => runAction(async () => {
    const result = await api(endpoint.replace(/\/tasks$/, '/cindy/buddies'), { headers: { 'x-buildr-session': '' } }) as { buddies: CindyBuddy[] };
    if (!result.buddies.length) throw new Error('当前 Cindy 实例没有可用的本机伙伴。');
    if (result.buddies.length === 1) {
      await sendAction(task, 'draft', { buddyId: result.buddies[0].id });
    } else {
      setPicker({ task, buddies: result.buddies });
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    setError('');
    const delay = window.setTimeout(() => {
      void read<WorkList>(listUrl(status, q), controller.signal)
        .then(result => { if (!controller.signal.aborted) setList(result); })
        .catch(error => { if (!controller.signal.aborted) setError(errorText(error)); });
    }, q ? 180 : 0);
    return () => { window.clearTimeout(delay); controller.abort(); };
  }, [status, q, retry]);
  const loadMore = async () => {
    const signal = request.current?.signal;
    if (!signal || signal.aborted || !list?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError('');
    try {
      const next = await read<WorkList>(listUrl(status, q, list.nextCursor), signal);
      if (signal.aborted) return;
      const prior = new Set(list.tasks.map(task => task.id));
      setList({ ...next, tasks: [...list.tasks, ...next.tasks.filter(task => !prior.has(task.id))] });
    } catch (error) {
      if (!signal.aborted) setError(errorText(error));
    } finally {
      if (!signal.aborted) setLoadingMore(false);
    }
  };
  if (!list) return error ? <Alert type="error" showIcon message={error}
    action={<Button size="small" onClick={() => setRetry(value => value + 1)}>重试</Button>} />
    : <Skeleton active title={false} paragraph={{ rows: 3 }} />;
  if (!hasRows) return <div className="empty-state">
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={q || status !== 'open' ? '没有匹配的任务' : '没有未结束的任务'}>
      {(q || status !== 'open') && <Button onClick={onClear}>清除筛选</Button>}
    </Empty>
  </div>;

  const separateStatus = width >= 600;
  const separateNext = width >= 850;
  return <>
    {action && <Alert type={action.kind} showIcon closable onClose={() => setAction(null)} message={action.message} />}
    <CompactTaskTable items={pinned ? [pinned, ...list.tasks] : list.tasks} rowKey={task => task.id} activeTaskId={selected} onOpen={onOpen} rootRef={tableRoot} columns={[
      { title: '任务', key: 'task', render: (_value, task) => <div className="task-compact-copy">
        <div className="task-row-heading"><Link className="task-row-main" to={taskHref(task.id)}
          onClick={event => event.stopPropagation()} aria-current={task.id === selected ? 'page' : undefined}>
          <strong>{task.title}</strong>
        </Link>{!separateStatus && <WorkStatus task={task} />}</div>
        <p className="task-row-summary" title={task.expected}>{task.expected}</p>
        {task.id === pinned?.id && <p className="task-row-summary">从对话定位的任务</p>}
        {!separateNext && task.nextStep && <p className="task-row-summary" title={task.nextStep}>下一步：{task.nextStep}</p>}
      </div> },
      ...(separateStatus ? [{ title: '状态', key: 'status', width: 100, render: (_value: unknown, task: WorkSummary) => <WorkStatus task={task} /> }] : []),
      ...(separateNext ? [{ title: '下一步', key: 'next', width: '26%', render: (_value: unknown, task: WorkSummary) =>
        task.nextStep && <p className="task-row-summary" title={task.nextStep}>{task.nextStep}</p> }] : []),
      { title: '操作', key: 'actions', width: separateStatus ? 188 : 94, render: (_value, task) => <CindyRowActions task={task}
        active={busy} onAdd={() => void pickBuddy(task)} onOpenSession={session => void runAction(() => sendAction(task, 'open', {
          sessionId: session.sessionId, deviceId: session.deviceId,
        }))} /> },
    ]} />
    {picker && <Modal open title="加到哪个 Cindy 伙伴的草稿？" footer={null} onCancel={() => setPicker(null)}>
      <div className="development-work-actions">
        {picker.buddies.map((buddy, index) => <Button key={buddy.id} type={index === 0 ? 'primary' : 'default'} onClick={() => {
          setPicker(null);
          void runAction(() => sendAction(picker.task, 'draft', { buddyId: buddy.id }));
        }}>{buddy.title}</Button>)}
      </div>
    </Modal>}
    {error && <Alert type="error" showIcon message={error} />}
    {list.nextCursor && <div className="task-load-more-state">
      <Button loading={loadingMore} onClick={() => void loadMore()}>查看更多任务</Button>
    </div>}
  </>;
}

function WorkForm({ mode, task, onSaved, onClose }: {
  mode: FormMode;
  task?: WorkTask;
  onSaved(task: WorkTask): void;
  onClose(): void;
}) {
  const [title, setTitle] = useState(task?.title ?? '');
  const [expected, setExpected] = useState(task?.expected ?? '');
  const [progress, setProgress] = useState(task?.progress ?? '');
  const [nextStep, setNextStep] = useState(task?.nextStep ?? '');
  const [label, setLabel] = useState('');
  const [href, setHref] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [requestId] = useState(() => globalThis.crypto.randomUUID());
  const canSave = mode === 'link' ? label.trim() && href.trim() : title.trim() && expected.trim();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSave || saving) return;
    setSaving(true);
    setError('');
    try {
      const fields = mode === 'link' ? { addLink: { label, href } } : { title, expected, ...(mode === 'edit' ? { progress, nextStep } : {}) };
      const input = task ? { expectedRevision: task.revision, ...fields } : { requestId, ...fields };
      const saved = await api(task ? taskEndpoint(task.id) : endpoint, {
        method: task ? 'PATCH' : 'POST', body: JSON.stringify(input),
      }) as WorkTask;
      onSaved(saved);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setSaving(false);
    }
  };
  const heading = mode === 'link' ? '添加参考链接' : mode === 'create' ? '新建任务' : '编辑任务';
  return <Modal open title={heading} onCancel={onClose} closable={!saving} maskClosable={false} keyboard={!saving} footer={null}>
    <form className="development-work-form" onSubmit={event => void submit(event)}>
      {error && <Alert type="error" showIcon message={error} />}
      {mode === 'link' ? <>
        <label>链接名称<Input autoFocus required maxLength={160} value={label} onChange={event => setLabel(event.target.value)} /></label>
        <label>链接地址<Input required maxLength={4096} value={href} onChange={event => setHref(event.target.value)} /></label>
      </> : <>
        <label>标题<Input autoFocus required maxLength={160} value={title} onChange={event => setTitle(event.target.value)} /></label>
        <label>预期结果<Input.TextArea required maxLength={10000} rows={3} value={expected} onChange={event => setExpected(event.target.value)} /></label>
        {mode === 'edit' && <>
          <label>进展<Input.TextArea maxLength={10000} rows={3} value={progress} onChange={event => setProgress(event.target.value)} /></label>
          <label>下一步<Input.TextArea maxLength={10000} rows={2} value={nextStep} onChange={event => setNextStep(event.target.value)} /></label>
        </>}
      </>}
      <div className="development-work-actions">
        <Button disabled={saving} onClick={onClose}>取消</Button>
        <Button type="primary" htmlType="submit" loading={saving} disabled={!canSave}>{mode === 'create' ? '创建任务' : '保存'}</Button>
      </div>
    </form>
  </Modal>;
}

function WorkDetail({ id, reload, onSaved }: { id: string; reload: number; onSaved(): void }) {
  const { message } = App.useApp();
  const [task, setTask] = useState<WorkTask | null>(null);
  const [taskLink, setTaskLink] = useState<string>();
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<{ mode: 'edit' | 'link'; task: WorkTask } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void read<WorkTask & { href?: string }>(taskEndpoint(id), controller.signal).then(({ href, ...observed }) => {
      if (controller.signal.aborted) return;
      setTask(current => current && current.revision > observed.revision ? current : observed);
      setTaskLink(href);
    }).catch(error => { if (!controller.signal.aborted) setError(errorText(error)); });
    return () => controller.abort();
  }, [id, reload]);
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

  async function updateAssociation(expectedRevision: number, change: FormalTaskChange | { addExecutionSession: WorkSession } | { removeExecutionSession: Omit<WorkSession, 'label'> }) {
    const saved = await api(taskEndpoint(id), { method: 'PATCH', body: JSON.stringify({ expectedRevision, ...change }) }) as WorkTask;
    setTask(current => current && current.revision > saved.revision ? current : saved);
    onSaved();
  }
  const fields = [
    ['预期结果', task.expected],
    ['进展', task.progress],
    ['下一步', task.nextStep],
    [task.status === 'abandoned' ? '取消原因' : '结论', task.result?.summary],
  ];
  return <article className="task-detail-page development-work-reading" aria-label="任务详情">
    {error && <Alert type="error" showIcon message={error} />}
    <header className="detail-page-header">
      <div className="detail-title-row">
        <div className="detail-title-copy"><div className="task-title-heading"><h2>{task.title}</h2><WorkStatus task={task} /></div></div>
        <div className="task-header-actions">
          <Button type="text" icon={<CopyOutlined aria-hidden />} onClick={() => void copyTaskLink()}>复制任务链接</Button>
          <Button type="text" icon={<PlusOutlined />} onClick={() => setDialog({ mode: 'link', task })}>添加链接</Button>
          {canEdit(task) && <Button icon={<EditOutlined />} onClick={() => setDialog({ mode: 'edit', task })}>编辑</Button>}
        </div>
      </div>
    </header>
    {isWaiting(task) && <div className="task-summary-attention">
      <div><strong>等待你确认成果</strong><p>{task.attention?.reason}</p></div>
    </div>}
    {fields.map(([label, value]) => value?.trim() && <section key={label} className="task-reader-section development-work-section">
      <h3>{label}</h3>
      <p>{value}</p>
    </section>)}
    <FormalTaskSection tasks={task.formalTasks} revision={task.revision} onUpdate={updateAssociation} />
    <ExecutionSessionSection sessions={task.executionSessions} revision={task.revision} onUpdate={updateAssociation} />
    {task.links.length > 0 && <section className="task-reader-section development-work-section">
      <h3>参考链接</h3>
      <ul className="development-work-references">
        {task.links.map(link => <li key={JSON.stringify(link)}><a href={link.href} target="_blank" rel="noreferrer">{link.label}</a></li>)}
      </ul>
    </section>}
    {dialog && <WorkForm mode={dialog.mode} task={dialog.task} onClose={() => setDialog(null)} onSaved={saved => {
      setTask(current => current && current.revision > saved.revision ? current : saved);
      setDialog(null);
      onSaved();
    }} />}
  </article>;
}

export function DevelopmentWorkbenchPage() {
  const { setBreadcrumbParts } = useAppShell();
  const [params, setParams] = useSearchParams();
  const reference = params.get('focus') ?? undefined;
  const locate = params.get('embed') === 'cindy' ? params.get('locate') ?? undefined : undefined;
  const selected = params.get('task') || undefined;
  const { status, search } = readFilters(params);
  const q = search.trim();
  const [reload, setReload] = useState(0);
  const [creating, setCreating] = useState(false);
  const [locationError, setLocationError] = useState('');
  const [located, setLocated] = useState<{ task: WorkSummary; status: string; q: string } | null>(null);
  useEffect(() => {
    if (reference === undefined && locate === undefined) {
      try { sessionStorage.setItem(tabFiltersKey, new URLSearchParams({ status, q: search }).toString()); }
      catch { /* The visible URL still carries the current filters. */ }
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
    let requested = { status, search };
    if (!params.has('status') && !params.has('q')) {
      try { requested = readFilters(new URLSearchParams(sessionStorage.getItem(tabFiltersKey) ?? '')); }
      catch { /* A new or storage-restricted tab uses the default view. */ }
    }
    const query = new URLSearchParams(reference !== undefined ? { reference } : { id: locate! });
    query.set('status', requested.status);
    if (requested.search.trim()) query.set('q', requested.search.trim());
    void read<{ task: WorkSummary; status: string; matchesSearch: boolean }>(
      '/api/v1/development-workbench/focus?' + query, controller.signal,
    ).then(result => {
      if (controller.signal.aborted) return;
      const next = new URLSearchParams(params);
      next.delete('focus');
      next.delete('locate');
      if (result.status === 'open') next.delete('status');
      else next.set('status', result.status);
      const nextSearch = result.matchesSearch ? requested.search : '';
      if (nextSearch) next.set('q', nextSearch);
      else next.delete('q');
      setLocated({ task: result.task, status: result.status, q: nextSearch.trim() });
      setParams(next, { replace: true });
    })
      .catch(error => { if (!controller.signal.aborted) setLocationError(errorText(error)); });
    return () => controller.abort();
  }, [reference, locate, status, search, params, setParams, reload]);

  useEffect(() => { setBreadcrumbParts(['开发工作台']); }, [setBreadcrumbParts]);
  const taskHref = (id: string) => {
    const next = new URLSearchParams(params);
    next.set('task', id);
    return '?' + next.toString();
  };
  const clearLocation = () => {
    setLocated(null);
    setLocationError('');
  };
  const setFilter = (key: 'status' | 'q', value: string) => {
    clearLocation();
    // Browser history advances before React finishes rendering the previous filter change.
    const next = new URLSearchParams(window.location.search);
    next.delete('focus'); next.delete('locate');
    if (!value || (key === 'status' && value === 'open')) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };
  const clearFilters = () => {
    clearLocation();
    const next = new URLSearchParams(window.location.search);
    next.delete('q'); next.delete('status'); next.delete('focus'); next.delete('locate');
    setParams(next, { replace: true });
  };
  const refresh = () => {
    clearLocation();
    setReload(value => value + 1);
  };
  return <div id="development-workbench" className="workbench-page">
    <header className="development-work-header">
      <h1>开发工作台</h1>
      <div className="development-work-actions">
        <RefreshButton label="刷新开发工作台" onClick={refresh} />
        <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>新建任务</Button>
      </div>
    </header>
    <section className="development-work-list" aria-label="工作台任务">
      <div className="resource-toolbar task-workbench-toolbar">
        <div className="task-workbench-filterline">
          <Input className="task-search-slot" type="search" prefix={<SearchOutlined />} allowClear autoComplete="off"
            aria-label="搜索标题或预期结果" placeholder="搜索标题或预期结果" maxLength={300}
            value={search} onChange={event => setFilter('q', event.target.value)} />
        </div>
        <TaskStatusTabs status={status} options={statuses} onChange={value => setFilter('status', value)} />
      </div>
      {locationError && <Alert type="error" showIcon message={locationError} />}
      <WorkRows key={JSON.stringify([status, q, reload, reference, locate])} status={status} q={q} selected={selected}
        located={reference === undefined && locate === undefined && located?.status === status && located.q === q ? located.task : undefined}
        taskHref={taskHref} onOpen={id => setParams(new URLSearchParams(taskHref(id)))} onClear={clearFilters} />
    </section>
    {selected && <DrawerShell open title="任务详情" width={560} closeAriaLabel="关闭任务详情" onClose={() => setParams(current => {
      const next = new URLSearchParams(current);
      next.delete('task');
      return next;
    })}>
      <WorkDetail key={selected} id={selected} reload={reload} onSaved={refresh} />
    </DrawerShell>}
    {creating && <WorkForm mode="create" onClose={() => setCreating(false)} onSaved={task => {
      setCreating(false);
      setParams({ task: task.id });
      refresh();
    }} />}
  </div>;
}
