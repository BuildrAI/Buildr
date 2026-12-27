import { BubbleActions, copiedBubble } from './BubbleActions';
import { MessageAttachments } from './MessageAttachments';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Dropdown, Input, Modal, Select } from 'antd';
import {
  ArrowLeftOutlined,
  ArrowUpOutlined,
  CloseOutlined,
  CommentOutlined,
  EllipsisOutlined,
  RobotOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { EngineeringEvidence } from './EngineeringEvidence';
import {
  HarnessModelPicker,
  ConversationComposer,
  attachmentMimeType,
  imageSelectionError,
  assistantAttachmentAccept,
  readConversationModelPreference,
  reasoningEffortLabel,
  reasoningEffortRank,
  sortReasoningEfforts,
  HarnessRequestCard,
  type HarnessConversationHost,
} from '../../../../../buildr-harness-web/src/conversation';
import { ResizablePanels } from '../../../components/ResizablePanels';
import { readOptionalPreference, writeOptionalPreference } from '../../../lib/optional-preferences';
import type { useAgentConversations } from '../../harness-ui/AgentConversationsContext';
import { WorkbenchMarkdown } from '../components/WorkbenchMarkdown';
import { canEdit } from '../pages/DevelopmentWorkbenchPage';
import { GoalPanel } from './GoalPanel';
import {
  ASSISTANT_DEFAULT_RATIO,
  assistantRatioStorageKey,
  readAssistantViewState,
  reconcileRestoredTaskSelection,
  writeAssistantViewState,
  type AssistantViewState,
  type AssistantWorkbenchTab,
} from './assistant-view-state';
import {
  get,
  post,
  phase,
  problem,
  uploadAttachment,
  type Binding,
  type Combo,
  type Goal,
  type Job,
  type Message,
  type Model,
  type State,
  type Workspace,
} from './api';
import './assistant.css';

function webProfile(): string {
  return typeof document === 'undefined'
    ? 'local'
    : document.querySelector('meta[name="buildr-web-profile"]')?.getAttribute('content') || 'local';
}
const prefs = 'buildr.assistant.choices:' + webProfile();
const ratioStorageKey = assistantRatioStorageKey(webProfile());

function readSessionStorage(): Storage | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

type Options = { assistant?: Combo; executor?: Combo };
function readOptions(): Options {
  try {
    const { assistant, executor } = JSON.parse(readOptionalPreference(prefs) || '{}');
    return { assistant, executor };
  } catch {
    return {};
  }
}
function initialOptions(saved: Options, models: Model[]): Options {
  if (saved.assistant) return saved;
  const recent = readConversationModelPreference();
  if (!recent?.modelAccountId || !recent.modelAccountIdentity) return saved;
  const match = models.find(
    (m) =>
      m.chat &&
      m.accountId === recent.modelAccountId &&
      m.identity === recent.modelAccountIdentity &&
      m.modelId === recent.model,
  );
  return match ? { ...saved, assistant: { model: match.id, identity: match.identity } } : saved;
}
function ModelChoice({
  models,
  value,
  select,
  execution = false,
  busy,
}: {
  models: Model[];
  value?: Combo;
  select(v: Combo): void;
  execution?: boolean;
  busy: boolean;
}) {
  const model = models.find((m) => m.id === value?.model && m.identity === value.identity);
  const groups = new Map<
    string,
    { id: string; label: string; options: { label: string; value: string; disabled: boolean; title?: string }[] }
  >();
  for (const m of models) {
    if (execution && !m.executors.length) continue;
    if (!groups.has(m.accountId)) groups.set(m.accountId, { id: m.accountId, label: m.account, options: [] });
    const issue = execution ? undefined : m.issue;
    const capacity = m.window ? ` · ${m.window.toLocaleString()} tokens` : '';
    const description = m.name + (!execution && m.images ? ' · 可看图' : '') + capacity;
    groups.get(m.accountId)!.options.push({
      value: m.id,
      label: (issue ? '不可用 · ' : '') + description,
      disabled: !!issue,
      title: issue || description,
    });
  }
  const options = sortReasoningEfforts(model?.efforts ?? []);
  const ordered = options.length > 1 && options.every((o) => reasoningEffortRank(o.id) !== undefined);
  const effort = value?.effort ?? (execution ? model?.defaultEffort : ordered ? options[0]?.id : undefined);
  const index = options.findIndex((o) => o.id === effort);
  return (
    <>
      <HarnessModelPicker
        resetKey={model?.id || ''}
        selectedKey={model?.id || ''}
        modelLabel={model?.label || (execution ? '选择执行模型' : '选择主聊模型')}
        popupPlacement="bottomLeft"
        id={execution ? 'assistant-executor' : 'assistant-model'}
        defaultLabel="选择账号与模型"
        groups={[...groups.values()]}
        disabled={busy}
        unavailable={busy}
        tierSwitchable={false}
        tierDisabled
        accelerated={false}
        onCycleTier={() => {}}
        reasoning={{
          options,
          index,
          ordered,
          inherited: !value?.effort,
          label: index >= 0 ? reasoningEffortLabel(options[index]!) : '默认',
        }}
        onSelectModel={(id) => {
          const m = models.find((item) => item.id === id);
          if (!m || !(execution ? m.executors.length : m.chat)) return;
          select({ model: id, identity: m.identity, connection: execution ? m.executors[0]?.id : undefined });
        }}
        onSelectEffort={(effort) => {
          if (value && model) select({ ...value, effort });
        }}
      />
      {execution && model && value && (
        <Select
          aria-label="执行方"
          size="small"
          disabled={busy}
          value={value.connection}
          options={model.executors.map((e) => ({ value: e.id, label: e.label }))}
          onChange={(connection) => select({ ...value, connection })}
        />
      )}
    </>
  );
}

const empty: State = { jobs: [], messages: [], earlier: false, pending: 0 };
type HostContext = ReturnType<typeof useAgentConversations>;
export function useAssistantSurface(
  workspaces: Workspace[],
  _current: string | null,
  host: HostContext,
): HarnessConversationHost['workSurface'] {
  const [label, rename] = useState(() => readOptionalPreference(prefs + ':name') || '');
  const name = label.trim() || '助手';
  const [initialView] = useState(() => {
    const narrow = typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches;
    return readAssistantViewState(readSessionStorage(), webProfile(), !narrow);
  });
  const [viewState, setViewState] = useState<AssistantViewState>(initialView.state);
  const viewStateRef = useRef(viewState);
  viewStateRef.current = viewState;
  const persistedRef = useRef(initialView.persisted);
  const updateViewState = useCallback(
    (updater: (previous: AssistantViewState) => AssistantViewState) => {
      const next = updater(viewStateRef.current);
      viewStateRef.current = next;
      persistedRef.current = true;
      setViewState(next);
      writeAssistantViewState(readSessionStorage(), webProfile(), next);
    },
    [],
  );

  const [opened, visit] = useState(initialView.state.active);
  const [bindings, bind] = useState<Binding[]>([]);
  const [state, set] = useState<State>(empty);
  const [jobsLoaded, setJobsLoaded] = useState(false);
  const [error, fail] = useState('');
  const [missingTaskNotice, setMissingTaskNotice] = useState('');
  const [threadSlot, setThreadSlot] = useState<HTMLElement | null>(null);

  const visible = viewState.active && host.open && host.full;
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++generation.current;
    try {
      if (visible) {
        const next = await get<State>('assistant/state');
        if (generation.current !== seq) return;
        set(next);
        setJobsLoaded(true);
        bind(
          next.jobs.flatMap((j) =>
            j.conversation ? [{ scope: j.scope, conversation: j.conversation, waiting: !!j.requests.length }] : [],
          ),
        );
        const reconciled = reconcileRestoredTaskSelection(viewStateRef.current, next.jobs, true);
        if (reconciled.missingTask) {
          setMissingTaskNotice('原任务已不存在或不可访问，已返回任务列表。');
          updateViewState(() => reconciled.next);
        } else if (reconciled.next !== viewStateRef.current) {
          updateViewState(() => reconciled.next);
          if (reconciled.next.thread) {
            void host.openConversation(
              reconciled.next.thread.workspaceId,
              reconciled.next.thread.conversationId,
              { preserveSurface: true },
            );
          }
        }
      } else {
        const ids = await get<Binding[]>('assistant/bindings');
        if (generation.current !== seq) return;
        bind(ids);
      }
      fail('');
    } catch (e) {
      if (seq === generation.current) fail(problem(e));
    }
  }, [visible, updateViewState, host.openConversation]);
  useEffect(() => {
    let disposed = false,
      timer: number;
    const poll = async () => {
      if (!document.hidden) await refresh();
      if (!disposed) timer = window.setTimeout(poll, visible ? 2000 : 15000);
    };
    void poll();
    return () => {
      disposed = true;
      generation.current++;
      clearTimeout(timer);
    };
  }, [refresh, visible]);

  const waiting = bindings.filter((b) => b.waiting).length;
  const openTask = useCallback(
    (job?: Job) => {
      setMissingTaskNotice('');
      if (!job) {
        updateViewState(({ taskId: _taskId, thread: _thread, ...rest }) => rest);
        return;
      }
      const nextThread = job.conversation
        ? { workspaceId: job.scope, conversationId: job.conversation }
        : undefined;
      updateViewState(({ taskId: _oldTask, thread: _oldThread, ...rest }) => ({
        ...rest,
        panelOpen: true,
        tab: 'tasks',
        taskId: job.id,
        ...(job.archived ? { archive: true } : {}),
        ...(nextThread ? { thread: nextThread } : {}),
      }));
      if (nextThread) {
        void host.openConversation(nextThread.workspaceId, nextThread.conversationId, {
          preserveSurface: true,
        });
      }
    },
    [host.openConversation, updateViewState],
  );

  const activeThread =
    viewState.panelOpen && viewState.tab === 'tasks' ? viewState.thread : undefined;

  return {
    entry: (
      <>
        <RobotOutlined />
        {name}
        {waiting > 0 && <small>{waiting} 待处理</small>}
      </>
    ),
    active: visible,
    open() {
      host.setOpen(true);
      host.setFull(true);
      updateViewState((prev) => ({ ...prev, active: true }));
      visit(true);
    },
    dismiss() {
      updateViewState(({ thread: _thread, ...prev }) => ({ ...prev, active: false }));
    },
    separate: (workspace, id) => bindings.some((b) => b.scope === workspace && b.conversation === id),
    thread: activeThread,
    threadSlot: threadSlot,
    content: opened && (
      <Assistant
        active={visible}
        workspaces={workspaces.filter((w) => w.id !== '@default')}
        state={state}
        jobsLoaded={jobsLoaded}
        error={error}
        name={name}
        label={label}
        rename={(value) => {
          rename(value);
          writeOptionalPreference(prefs + ':name', value);
        }}
        viewState={viewState}
        wasPersisted={persistedRef.current}
        updateViewState={updateViewState}
        missingTaskNotice={missingTaskNotice}
        clearMissingTaskNotice={() => setMissingTaskNotice('')}
        onThreadSlotChange={setThreadSlot}
        openTask={openTask}
        refresh={refresh}
      />
    ),
  };
}

type Props = {
  name: string;
  label: string;
  rename(value: string): void;
  active: boolean;
  workspaces: Workspace[];
  state: State;
  jobsLoaded: boolean;
  error: string;
  viewState: AssistantViewState;
  wasPersisted: boolean;
  updateViewState(updater: (prev: AssistantViewState) => AssistantViewState): void;
  missingTaskNotice: string;
  clearMissingTaskNotice(): void;
  onThreadSlotChange(node: HTMLElement | null): void;
  openTask(job?: Job): void;
  refresh(): Promise<void>;
};

function Assistant({
  name,
  label,
  rename,
  active,
  workspaces,
  state,
  jobsLoaded,
  error,
  viewState,
  wasPersisted,
  updateViewState,
  missingTaskNotice,
  clearMissingTaskNotice,
  onThreadSlotChange,
  openTask,
  refresh,
}: Props) {
  const { panelOpen, tab, goalId: viewGoal, taskId: detailTaskId, archive = false } = viewState;
  const [reply, setReply] = useState<{ id: string; summary: string }>();
  const [goal, choose] = useState<Goal>();
  const [models, update] = useState<Model[]>([]),
    [options, configure] = useState<Options>(readOptions),
    [loaded, setLoaded] = useState(false),
    [catalogVersion, reloadCatalog] = useState(0),
    [settings, setSettings] = useState(false),
    [settingsReady, setSettingsReady] = useState(false),
    [review, setReview] = useState(false),
    [text, draft] = useState(''),
    [files, attach] = useState<{ id: string; file: File; name: string; size: number; mimeType: string }[]>([]),
    [material, refer] = useState<string>();
  const [busy, lock] = useState(false),
    [issue, fail] = useState(''),
    [modelIssue, modelFail] = useState('');
  const [older, prepend] = useState<Message[]>([]),
    [end, atStart] = useState(false),
    [source, readSource] = useState<{ text: string; id: string }[]>(),
    [evidenceModalJobId, setEvidenceModalJobId] = useState<string>();
  const scroll = useRef<HTMLDivElement>(null),
    follow = useRef(true),
    attempt = useRef<{ key: string; id: string } | undefined>(undefined),
    root = useRef<HTMLDivElement>(null),
    initialLayoutResolved = useRef(wasPersisted);
  const [referencing, setReferencing] = useState(false);
  const [continuing, resume] = useState<string>();

  const setPanelOpen = useCallback(
    (open: boolean) => updateViewState((prev) => ({ ...prev, panelOpen: open })),
    [updateViewState],
  );
  const switchTab = useCallback(
    (next: AssistantWorkbenchTab) => updateViewState((prev) => ({ ...prev, panelOpen: true, tab: next })),
    [updateViewState],
  );
  const inspectGoal = useCallback(
    (nextGoalId?: string) => {
      updateViewState(({ goalId: _old, ...prev }) => (nextGoalId ? { ...prev, goalId: nextGoalId } : prev));
    },
    [updateViewState],
  );
  const setArchive = useCallback(
    (next: boolean) => {
      updateViewState(({ archive: _old, ...prev }) => (next ? { ...prev, archive: true } : prev));
    },
    [updateViewState],
  );

  const job = state.jobs.find((j) => j.id === continuing),
    detailJob = detailTaskId ? state.jobs.find((j) => j.id === detailTaskId) : undefined,
    evidenceJob = evidenceModalJobId ? state.jobs.find((j) => j.id === evidenceModalJobId) : undefined,
    names = Object.fromEntries(workspaces.map((w) => [w.id, w.name]));

  const assistant = models.find(
    (m) => m.chat && m.id === options.assistant?.model && m.identity === options.assistant.identity,
  );
  const defaultExecution = assistant?.executors[0];
  const executionChoice =
    options.executor ??
    (assistant && defaultExecution
      ? { model: assistant.id, identity: assistant.identity, connection: defaultExecution.id }
      : undefined);
  const executor = models.find(
    (m) =>
      m.id === executionChoice?.model &&
      m.identity === executionChoice.identity &&
      m.executors.some((e) => e.id === executionChoice?.connection),
  );
  const selectedModel = models.find(
    (m) => m.id === options.assistant?.model && m.identity === options.assistant.identity,
  );
  const chatError =
    selectedModel?.issue ||
    (loaded && !models.some((m) => m.chat)
      ? '没有可用于主聊的模型。请在账号设置启用可用模型。'
      : loaded && options.assistant && !selectedModel
        ? '原主聊模型不可用，请重新选择。'
        : '');
  const image = files.some((f) => f.mimeType.startsWith('image/'));
  const metadataOnly = files.filter(
    (f) => !f.mimeType.startsWith('image/') && !f.mimeType.startsWith('text/') && f.mimeType !== 'application/json',
  );
  const mode = goal && !canEdit(goal) ? 'chat' : review ? 'review' : 'auto';
  const uploaded = useRef(new Set<string>());
  const suggestion =
    loaded && (!assistant || (image && !assistant.images))
      ? (models.find((m) => m.chat && (!image || m.images) && selectedModel && m.modelId === selectedModel.modelId) ??
        models.find((m) => m.chat && m.images) ??
        models.find((m) => m.chat && !image))
      : undefined;
  const acceptFiles = async (added: File[]) => {
    const incoming = added.map((file) => ({
      file,
      id: crypto.randomUUID(),
      name: file.name,
      size: file.size,
      mimeType: attachmentMimeType(file),
    }));
    const next = [...files, ...incoming];
    if (material) return fail('请先移除已选的目标资料。');
    if (incoming.some((f) => f.mimeType.startsWith('video/')))
      return fail('助手支持图片和文档，视频请在直接对话中添加。');
    const issue = imageSelectionError(
      next.map((f) => f.file),
      0,
    );
    if (issue) return fail(issue);
    fail('');
    attach(next);
  };
  const saveOptions = (next: Options) => {
    configure(next);
    writeOptionalPreference(prefs, JSON.stringify(next));
  };
  const selectAssistant = (assistant: Combo) => {
    fail('');
    saveOptions({ ...options, assistant });
  };
  const events = [...older.filter((e) => e.seq < (state.messages[0]?.seq ?? Infinity)), ...state.messages];
  const select = (item?: Goal) => {
    setReply(undefined);
    if (item?.id !== goal?.id) {
      setReview(false);
      resume(undefined);
      refer(undefined);
    }
    choose(item);
  };
  const projected = Math.max(
    0,
    ...state.jobs.filter((j) => j.goal === goal?.id).map((j) => j.closedRevision ?? j.goalRevision),
  );
  useEffect(() => {
    if (!active || !goal || goal.revision >= projected || material) return;
    const controller = new AbortController();
    void get<Goal>('tasks/' + goal.id, controller.signal)
      .then((next) => {
        if (
          !controller.signal.aborted &&
          next.revision === projected &&
          next.title === goal.title &&
          next.expected === goal.expected
        )
          choose(next);
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(problem(e));
      });
    return () => controller.abort();
  }, [goal, projected, active, material]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void get<{ models: Model[] }>('assistant/choices', controller.signal)
      .then((v) => {
        if (!controller.signal.aborted) {
          update(v.models);
          configure((previous) => initialOptions(previous, v.models));
          setLoaded(true);
          modelFail('');
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) modelFail(problem(e));
      });
    return () => controller.abort();
  }, [active, settings, catalogVersion]);
  useEffect(() => {
    const surface = root.current;
    if (!active || !surface) return;
    // Choose the initial layout only once when no view state has been persisted yet.
    if (!initialLayoutResolved.current) {
      const observer = new ResizeObserver(([entry]) => {
        const width = entry?.contentRect.width;
        if (!width) return;
        observer.disconnect();
        initialLayoutResolved.current = true;
        if (width <= 680) setPanelOpen(false);
      });
      observer.observe(surface);
      surface.querySelector('textarea')?.focus();
      return () => observer.disconnect();
    }
    surface.querySelector('textarea')?.focus();
  }, [active, setPanelOpen]);
  useEffect(() => {
    if (active && follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [active, events.at(-1)?.seq, state.pending]);
  const perform = async (fn: () => Promise<void>) => {
    if (busy) return;
    lock(true);
    fail('');
    try {
      await fn();
    } catch (e) {
      fail(problem(e));
    } finally {
      lock(false);
      await refresh();
    }
  };
  const submit = () => {
    if (referencing || (!text.trim() && !files.length)) return;
    return perform(async () => {
      if (!loaded) throw Error(modelIssue || '模型正在加载，请稍后发送。');
      if (job && mode === 'auto' && (job.cancelled || job.archived || job.paused))
        throw Error('原任务已暂停或结束，请重新选择。');
      if (!assistant) {
        setSettings(true);
        throw Error(chatError || '请先选择主聊模型。');
      }
      if (continuing && !job) throw Error('未找到原执行任务，未改派。');
      if (!executor && (material || review) && !job) {
        setSettings(true);
        throw Error('请先配置新执行任务模型。');
      }
      for (const item of files) {
        if (uploaded.current.has(item.id)) continue;
        await uploadAttachment(item);
        uploaded.current.add(item.id);
      }
      const body = {
        text: text.trim() ? text : '请解读附件。',
        mode,
        routing: 'task',
        scopes: [],
        replyTo: reply?.id,
        goal: goal?.id,
        goalRevision: goal?.revision,
        material,
        assistant: options.assistant,
        executor: executor ? executionChoice : undefined,
        task: mode === 'auto' && job && goal?.id === job.goal ? job.id : undefined,
        attachmentIds: files.length ? files.map((f) => f.id) : undefined,
      };
      const key = JSON.stringify(body);
      if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
      await post('messages', { ...body, id: attempt.current!.id });
      writeOptionalPreference(prefs, JSON.stringify(options));
      attempt.current = undefined;
      uploaded.current.clear();
      draft('');
      attach([]);
      select();
      follow.current = true;
      requestAnimationFrame(() => root.current?.querySelector('textarea')?.focus());
    });
  };
  const control = (item: Job, action: string, request?: string, answer?: unknown) =>
    perform(async () => {
      await post('control', { id: item.id, version: item.version, action, request, answer });
    });
  const earlier = () =>
    perform(async () => {
      const page = await get<State>('assistant/state?before=' + events[0]?.seq);
      follow.current = false;
      prepend((old) => [...page.messages, ...old]);
      atStart(!page.earlier);
    });
  const tasks = state.jobs.filter((j) => !!j.archived === archive).sort((a, b) => b.updated - a.updated);
  const waitingTaskCount = state.jobs.filter((j) => !j.archived && j.requests.length > 0).length;
  const chooseJob = async (item: Job) => {
    const target = await get<Goal>('tasks/' + item.goal);
    select(target);
    setReview(false);
    resume(item.id);
    if ((root.current?.clientWidth ?? 0) <= 680) setPanelOpen(false);
    else requestAnimationFrame(() => root.current?.querySelector('textarea')?.focus());
  };

  const mainPane = (
    <section className="bot-main">
      <header className="bot-bar">
        <b title={name}>{name}</b>
        <div className="bot-line">
          {!panelOpen && (
            <Button type="text" size="small" onClick={() => setPanelOpen(true)}>
              {name}工作台
            </Button>
          )}
        </div>
      </header>
      <div
        className="bot-feed"
        ref={scroll}
        role="log"
        aria-label="助手消息"
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {state.earlier && !end && (
          <Button type="link" onClick={earlier}>
            更早消息
          </Button>
        )}
        {!events.length && (
          <div className="bot-welcome">
            <RobotOutlined />
            <h2>想完成什么？</h2>
            <p>直接提问、粘贴截图，或告诉我想完成的工作。</p>
          </div>
        )}
        {events
          .filter((event) => event.role !== 'notice' || (!event.task && !event.goal))
          .map((event) => (
            <div key={event.id} className={'bubble-row ' + event.role}>
              <article className={'bot-message ' + event.role}>
                {event.reference && (
                  <div className="bot-quote">
                    {event.reference.role === 'user' ? '你' : '助手'}：{event.reference.text}{' '}
                    {event.reference.files.join('、')}
                  </div>
                )}
                {event.quote && <div className="bot-quote">你：{event.quote}</div>}
                <div className="bubble-content">
                  {event.role === 'assistant' ? <WorkbenchMarkdown text={event.text} /> : event.text}
                </div>
                {event.attachments?.length ? (
                  <MessageAttachments messageId={event.id} attachments={event.attachments} />
                ) : (
                  event.fileName && <small>附件：{event.fileName}</small>
                )}
              </article>
              {event.role !== 'notice' && (
                <BubbleActions
                  item={event}
                  disabled={busy || referencing}
                  inspect={() => {
                    inspectGoal(event.goal);
                    switchTab('goals');
                  }}
                  reply={(summary) =>
                    void perform(async () => {
                      const target = event.goal ? await get<Goal>('tasks/' + event.goal) : undefined;
                      select(target);
                      resume(undefined);
                      refer(undefined);
                      setReview(false);
                      setReply({ id: event.id, summary });
                      requestAnimationFrame(() => root.current?.querySelector('textarea')?.focus());
                    })
                  }
                />
              )}
            </div>
          ))}
      </div>
      {state.jobs.some((j) => j.requests.length && !j.archived) && (
        <div className="bot-requests">
          {state.jobs
            .filter((j) => !j.archived)
            .flatMap((item) =>
              item.requests.map((request) => (
                <div key={item.id + request.id}>
                  <button className="bot-source" onClick={() => openTask(item)}>
                    {names[item.scope]} · {item.title} ↗
                  </button>
                  <HarnessRequestCard
                    request={request}
                    provider={item.connection}
                    busy={busy || !!item.stopping}
                    onReply={(answer) => void control(item, 'reply', request.id, answer)}
                  />
                </div>
              )),
            )}
        </div>
      )}
      {(error || issue || state.issue || modelIssue) && (
        <Alert type="warning" message={issue || error || state.issue || modelIssue} />
      )}
      {state.activity && !error && (
        <div role="status" className="bot-activity">
          {
            {
              thinking: '思考中…',
              answer: '正在生成回答…',
              report: '正在整理结果…',
            }[state.activity]
          }
        </div>
      )}
      <div
        className="bot-composer"
        onPasteCapture={(e) => {
          if (!(e.target instanceof HTMLTextAreaElement) || busy) return;
          const restore = copiedBubble(e.clipboardData);
          if (!restore) return;
          e.preventDefault();
          e.stopPropagation();
          const { selectionStart, selectionEnd } = e.target;
          void perform(async () => {
            const item = await restore();
            await acceptFiles(item.files);
            draft(text.slice(0, selectionStart) + item.text + text.slice(selectionEnd));
            requestAnimationFrame(() => root.current?.querySelector('textarea')?.focus());
          });
        }}
      >
        {reply && (
          <div className="bot-line message-preview">
            <CommentOutlined aria-hidden="true" />
            <span className="preview-text">{reply.summary}</span>
            <Button
              size="small"
              type="text"
              aria-label="取消引用消息"
              disabled={busy}
              icon={<CloseOutlined />}
              onClick={() => select()}
            />
          </div>
        )}
        {(chatError || modelIssue) && (
          <div className="bot-line">
            {chatError && <small role="alert">{chatError}</small>}
            <Button type="link" size="small" onClick={() => reloadCatalog((v) => v + 1)}>
              刷新模型
            </Button>
          </div>
        )}
        {image && assistant && !assistant.images && (
          <small>当前模型不能看图，只能看到图片名称。可换用支持图片的模型。</small>
        )}
        {suggestion && (
          <Button
            className="bot-quick-model"
            type="link"
            size="small"
            disabled={busy}
            onClick={() => selectAssistant({ model: suggestion.id, identity: suggestion.identity })}
          >
            使用 {suggestion.label}
            {suggestion.images ? ' · 可看图' : ''}
          </Button>
        )}
        {goal && !reply && (
          <div className="bot-line goal-reference">
            <span title={goal.title}>
              引用目标：{goal.title}
              {job && job.goal === goal.id && mode === 'auto' ? ' · 续办 ' + job.title : ''}
            </span>
            <Button
              size="small"
              type="text"
              onClick={() => {
                inspectGoal(goal.id);
                switchTab('goals');
              }}
            >
              {mode === 'chat' ? '仅讨论 · 查看目标' : '查看目标'}
            </Button>
            <Button
              size="small"
              type="text"
              aria-label="取消引用"
              disabled={busy || referencing}
              icon={<CloseOutlined />}
              onClick={() => select()}
            />
          </div>
        )}
        {material && (
          <button
            className="bot-source"
            disabled={busy}
            onClick={() => {
              refer(undefined);
              fail('');
            }}
          >
            {goal?.materials?.find((m) => m.id === material)?.label} ×
          </button>
        )}
        {!!metadataOnly.length && (
          <small>助手只能看到文件名：{metadataOnly.map((f) => f.name).join('、')}。执行任务可按需读取原件。</small>
        )}
        {review && (
          <Button size="small" onClick={() => setReview(false)}>
            本次独立复核 · 取消
          </Button>
        )}
        <ConversationComposer
          images={files}
          materialDisabled={busy}
          addDisabled={busy || !!material}
          addLabel="添加附件"
          attachmentAccept={assistantAttachmentAccept}
          onAdd={acceptFiles}
          onBlocked={() => fail('正在发送，请稍后再添加附件。')}
          onRemove={(id) => {
            if (uploaded.current.delete(id)) void post('discard', { id }).catch((e) => fail(problem(e)));
            attach((prev) => prev.filter((f) => f.id !== id));
            fail('');
          }}
          input={{
            'aria-label': '给助手发消息',
            variant: 'borderless',
            autoSize: { minRows: 2, maxRows: 9 },
            value: text,
            disabled: busy,
            onChange: (e) => draft(e.target.value),
            placeholder: job
              ? '补充要求或说明需要调整的地方'
              : goal
                ? '围绕这个目标提问，或说明下一步要做什么'
                : '提出问题，或说明要在哪个工作空间完成什么任务',
            onKeyDown: (e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            },
          }}
          access={
            <Button
              type="text"
              size="small"
              id="assistant-settings"
              aria-label="助手设置"
              title="配置助手主聊和新执行任务"
              disabled={busy}
              icon={<SettingOutlined />}
              onClick={() => setSettings(true)}
            >
              {selectedModel?.label || (!loaded && !modelIssue ? '加载模型…' : '助手设置')}
            </Button>
          }
          execution={
            <Button
              type="primary"
              shape="circle"
              icon={<ArrowUpOutlined />}
              aria-label="发送给助手"
              disabled={referencing || !loaded || (!text.trim() && !files.length) || !!chatError}
              loading={busy}
              onClick={() => void submit()}
            />
          }
        />
      </div>
    </section>
  );

  const taskActionsMenu = (item: Job) => {
    const items = [
      { key: 'source', label: '要求原文' },
      { key: 'goal', label: '所属目标' },
      { key: 'evidence', label: '详情与证据' },
      ...(!item.archived && !item.cancelled && !item.stopping
        ? [
            ...(item.conversation ? [{ key: 'continue', label: '指定续办' }] : []),
            ...(item.canRecheck ? [{ key: 'recheck', label: '重新复核' }] : []),
            { key: 'toggle-pause', label: item.paused ? '继续跟进' : '暂停跟进' },
            { type: 'divider' as const },
            { key: 'cancel', label: '取消任务', danger: true },
          ]
        : []),
      ...(!item.archived && ['blocked', 'cancelled', 'delivered', 'restored'].includes(item.phase)
        ? [{ key: 'archive', label: '归档记录' }]
        : []),
    ];
    return {
      items,
      onClick: ({ key }: { key: string }) => {
        if (key === 'source') {
          void perform(async () => readSource(await get('assistant/sources?id=' + item.id)));
        } else if (key === 'goal') {
          inspectGoal(item.goal);
          switchTab('goals');
        } else if (key === 'evidence') {
          setEvidenceModalJobId(item.id);
        } else if (key === 'continue') {
          void perform(() => chooseJob(item));
        } else if (key === 'recheck') {
          Modal.confirm({
            title: '重新复核原回执？',
            content: '助手会核对已有成果，必要时仅在原对话、原授权内补办。',
            okText: '确认复核',
            cancelText: '取消',
            onOk: () => control(item, 'recheck'),
          });
        } else if (key === 'toggle-pause') {
          void control(item, item.paused ? 'resume' : 'pause');
        } else if (key === 'cancel') {
          Modal.confirm({
            title: '停止此执行对话的全部运行与排队输入？',
            okText: '确认取消',
            okButtonProps: { danger: true },
            cancelText: '返回',
            onOk: () => control(item, 'cancel'),
          });
        } else if (key === 'archive') {
          void control(item, 'archive');
        }
      },
    };
  };

  const workbenchTitle = `${name}工作台`;
  const workbenchPane = (
    <aside className="bot-panel" aria-label={workbenchTitle}>
      <header className="bot-bar bot-workbench-header">
        <b title={workbenchTitle}>{workbenchTitle}</b>
        <Button
          className="bot-panel-close"
          type="text"
          size="small"
          aria-label="收起工作台"
          title="收起工作台"
          icon={<CloseOutlined />}
          onClick={() => setPanelOpen(false)}
        />
      </header>
      <div role="tablist" aria-label={workbenchTitle} className="goal-tabs bot-workbench-tabs">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'goals'}
          onClick={() => switchTab('goals')}
        >
          目标
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'tasks'}
          onClick={() => switchTab('tasks')}
        >
          任务
          {waitingTaskCount > 0 && <small>{waitingTaskCount}</small>}
        </button>
      </div>
      <div className="bot-workbench-body" hidden={tab !== 'goals'} role="tabpanel" aria-label="目标">
        <GoalPanel
          busy={busy}
          setReferencing={setReferencing}
          id={viewGoal}
          inspect={inspectGoal}
          jobs={state.jobs}
          messages={events}
          focus={openTask}
          open={openTask}
          workspaces={workspaces}
          target={(next, materialId, independent) => {
            if (materialId && files.length) return fail('请先移除待发送附件。');
            select(next);
            resume(undefined);
            setReview(!!independent);
            refer(materialId);
            if (viewGoal && (root.current?.clientWidth ?? 0) <= 680) setPanelOpen(false);
            requestAnimationFrame(() => root.current?.querySelector('textarea')?.focus());
          }}
          onUpdated={(next) => {
            if (next.id === goal?.id) select(['active', 'todo'].includes(next.status) ? next : undefined);
          }}
        />
      </div>
      <div className="bot-workbench-body" hidden={tab !== 'tasks'} role="tabpanel" aria-label="任务">
        {/* 任务列表 */}
        <div className="bot-tasks-list-view" hidden={!!detailTaskId}>
          <div className="bot-task-toolbar">
            <span>{archive ? '已归档任务' : '当前任务'} · {tasks.length}</span>
            <Button type="text" size="small" onClick={() => setArchive(!archive)}>
              {archive ? '返回当前' : '查看归档'}
            </Button>
          </div>
          {missingTaskNotice && (
            <Alert
              className="bot-task-notice"
              type="info"
              showIcon
              closable
              message={missingTaskNotice}
              onClose={clearMissingTaskNotice}
            />
          )}
          <div className="bot-goals bot-tasks-list">
            {!tasks.length && <p className="bot-muted">{archive ? '暂无归档任务' : '暂无执行任务'}</p>}
            {tasks.map((item) => (
              <div key={item.id} className="bot-task">
                <button type="button" className="bot-row" onClick={() => openTask(item)}>
                  <b>
                    {item.review ? '复核 · ' : ''}
                    {item.title}
                  </b>
                  <small>
                    {phase(item)} · {names[item.scope] || item.scope}
                    {item.requests.length > 0 ? ` · ${item.requests.length} 待处理` : ''}
                  </small>
                  {item.detail && <span>{item.detail}</span>}
                  {item.idleReview && <small className="bot-idle-hint">已静置满 24 小时，可复核是否归档。</small>}
                </button>
              </div>
            ))}
          </div>
        </div>
        {/* 任务详情（默认且当前唯一视图：对话）。保持 threadSlot 挂载以避免 Portal 卸载重挂载。 */}
        <div className="bot-task-detail-view" hidden={!detailTaskId}>
          <div className="bot-task-detail-head">
            <Button
              type="text"
              size="small"
              icon={<ArrowLeftOutlined />}
              onClick={() => openTask(undefined)}
            >
              返回列表
            </Button>
            <div className="bot-task-detail-title">
              <strong title={detailJob?.title}>
                {detailJob ? `${detailJob.review ? '复核 · ' : ''}${detailJob.title}` : '任务详情'}
              </strong>
              {detailJob && (
                <small>
                  {phase(detailJob)} · {names[detailJob.scope] || detailJob.scope}
                </small>
              )}
            </div>
            {detailJob && (
              <Dropdown trigger={['click']} menu={taskActionsMenu(detailJob)}>
                <Button type="text" size="small" aria-label="任务操作" icon={<EllipsisOutlined />} />
              </Dropdown>
            )}
          </div>
          <div role="tablist" aria-label="任务详情" className="goal-tabs bot-task-detail-tabs">
            <button type="button" role="tab" aria-selected={true}>
              对话
            </button>
          </div>
          {detailJob?.idleReview && (
            <Alert className="bot-task-notice" type="info" message="已静置满 24 小时，可复核是否归档。" />
          )}
          <div className="bot-task-detail-content">
            {detailTaskId && !detailJob && !jobsLoaded && (
              <div className="bot-task-thread-fallback" role="status">
                正在读取任务…
              </div>
            )}
            {detailJob && !detailJob.conversation && (
              <div className="bot-goals bot-task-no-thread">
                <small>
                  {detailJob.connection} · {detailJob.model}
                </small>
                {detailJob.detail && <p>{detailJob.detail}</p>}
                {!detailJob.detail && <p className="bot-muted">该任务暂未绑定执行对话。</p>}
                {detailJob.links.map((link) => (
                  <EngineeringEvidence
                    key={link.workspaceId + ':' + link.taskId}
                    {...link}
                    name={names[link.workspaceId] || link.workspaceId}
                  />
                ))}
                {detailJob.result && (
                  <details>
                    <summary>执行方原始答复</summary>
                    <WorkbenchMarkdown text={detailJob.result} />
                  </details>
                )}
              </div>
            )}
            {/* Keep the portal host DOM node stable while inside the assistant workbench. */}
            <div
              ref={onThreadSlotChange}
              className="bot-task-thread-slot"
              hidden={!detailJob?.conversation}
            />
          </div>
        </div>
      </div>
    </aside>
  );

  return (
    <div
      className={'bot-work' + (panelOpen ? ' with-panel' : '') + (tab === 'tasks' && detailTaskId ? ' with-task-detail' : '')}
      ref={root}
      aria-label="助手模式"
    >
      <ResizablePanels
        className="bot-split"
        direction="horizontal"
        initialRatio={ASSISTANT_DEFAULT_RATIO}
        minFirst={300}
        minSecond={300}
        secondHidden={!panelOpen}
        storageKey={ratioStorageKey}
        separatorLabel="调整助手与工作台宽度"
        first={mainPane}
        second={workbenchPane}
      />
      <Modal
        title="助手设置"
        open={settings}
        afterOpenChange={setSettingsReady}
        footer={
          <Button type="primary" onClick={() => setSettings(false)}>
            完成
          </Button>
        }
        onCancel={() => setSettings(false)}
      >
        <div className="bot-model-settings">
          <section>
            <Input
              aria-label="助手显示名称"
              addonBefore="显示名称"
              placeholder="助手"
              value={label}
              maxLength={32}
              onChange={(event) => rename(event.target.value)}
            />
            <strong>{name}主聊</strong>
            <p>负责聊天、安排任务和核对结果，不直接操作工作空间。</p>
            <ModelChoice
              busy={busy || !settingsReady}
              models={models}
              value={options.assistant}
              select={selectAssistant}
            />
            {chatError && <Alert type="warning" message={chatError} />}
          </section>
          <section>
            <strong>新执行任务</strong>
            <p>用于工作空间中的新对话。已开始的任务沿用原模型。</p>
            <div className="bot-execution bot-line">
              <ModelChoice
                execution
                busy={busy || !settingsReady}
                models={models}
                value={executionChoice}
                select={(next) => {
                  fail('');
                  saveOptions({ ...options, executor: next });
                }}
              />
            </div>
            {!options.executor && executor && <small>跟随主聊模型，单独选择后固定。</small>}
            {!executor && <Alert type="warning" message="尚无可用执行组合，仍可使用主聊。" />}
            {options.executor && (
              <Button type="link" size="small" onClick={() => saveOptions({ assistant: options.assistant })}>
                恢复跟随主聊
              </Button>
            )}
          </section>
          <Button type="text" onClick={() => reloadCatalog((i) => i + 1)}>
            刷新模型
          </Button>
        </div>
      </Modal>
      <Modal title="要求原文" open={!!source} footer={null} onCancel={() => readSource(undefined)}>
        {source?.map((item) => (
          <p key={item.id} style={{ whiteSpace: 'pre-wrap' }}>
            {item.text}
          </p>
        ))}
      </Modal>
      <Modal
        title={evidenceJob ? `详情与证据 · ${evidenceJob.title}` : '详情与证据'}
        open={!!evidenceJob}
        footer={null}
        width={640}
        onCancel={() => setEvidenceModalJobId(undefined)}
      >
        {evidenceJob && (
          <div className="bot-detail">
            <small>
              {evidenceJob.connection} · {evidenceJob.model}
            </small>
            {evidenceJob.detail && <p>{evidenceJob.detail}</p>}
            {evidenceJob.links.map((link) => (
              <EngineeringEvidence
                key={link.workspaceId + ':' + link.taskId}
                {...link}
                name={names[link.workspaceId] || link.workspaceId}
              />
            ))}
            {evidenceJob.result && (
              <details open>
                <summary>执行方原始答复</summary>
                <WorkbenchMarkdown text={evidenceJob.result} />
              </details>
            )}
            {!evidenceJob.links.length && !evidenceJob.result && !evidenceJob.detail && (
              <p className="bot-muted">暂无额外详情与证据。</p>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
