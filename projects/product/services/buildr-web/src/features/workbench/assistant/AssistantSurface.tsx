import { createPortal } from 'react-dom';
import { AssistantWorkArea } from '../../../app/AssistantWorkArea';
import { DiscussionDialog, type DiscussionEntry } from './DiscussionDialog';
import { atFeedBottom } from './feed-scroll';
import { sidebarSelection } from './assistant-view-state';
import { useHistoryDisclosure, useBotObserver, BotPicker, useBot, botLabel, useBotSwitchGuard } from './BotPicker';
import { pendingCards } from './assistant-view-state';
import { parseOptions, type Options, mainChoice, availableEfforts, chooseAssistantModel, assistantModelIssue } from './model-choice';
import { modelRoutes } from '../../../../../buildr-harness-web/src/conversation';
import { CacheCaption } from './CacheCaption';
import { PendingOperation, readyGeneration } from './api';
import {exited,reconnecting} from '../../../../../buildr-harness-web/src/http.ts';
import { readDraft, saveDraft, changeFiles, restoreFiles, snapshotFiles, type Attachment, type Draft } from './draft';
import { checkReceipt, queued } from './outbox';
import { useOutbox } from './useOutbox';
import { observeRead, outage } from './recovery';
import { AssistantReply, ReadingPreview, type Preview } from './AssistantReply';
import { copyDraftFile, pastedDraftFile } from './draft-clipboard';
import { useNewOutput, readTail } from './useNewOutput';
import { BubbleActions, copiedBubble } from './BubbleActions';
import { MessageAttachments } from './MessageAttachments';
import { useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Dropdown, Input, Modal } from 'antd';
import {
  AimOutlined,
  ArrowDownOutlined,
  ArrowLeftOutlined,
  ArrowUpOutlined,
  CloseOutlined,
  CommentOutlined,
  EllipsisOutlined,
  RobotOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { Drawer, Select } from 'antd';
import { reasoningEffortLabel } from '../../../lib/model-picker';
import { EngineeringEvidence } from './EngineeringEvidence';
import {
  HarnessModelPicker,
  catalogSourceName,
  magpieModelLabel,
  isAcceleratedTier,
  nextServiceTier,
  tierReasoningEffort,
  ConversationComposer,
  attachmentMimeType,
  imageSelectionError,
  assistantAttachmentAccept,
  readConversationModelPreference,
  modelPickerReasoning,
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
  phase,
  problem,
  type Binding,
  type Combo,
  type Goal,
  type Job,
  type Model,
  type State,
  type Workspace,
} from './api';
import { alertsReader, bridgeFeed, followFeed, inChat } from './feed-pages';
import { useAssistantFeed } from './useAssistantFeed';
import './assistant.css';

function readSessionStorage(): Storage | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

function initialOptions(saved: Options, models: Model[], v2: boolean): Options {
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
  return match ? { ...saved, assistant: mainChoice(match, { model: match.id, identity: match.identity, connection: (match.executors.find(e => e.id === recent.connectionId) ?? match.executors[0])?.id }, v2) } : saved;
}
function sourceName(m: Model) {
  return m.provider ? catalogSourceName({ ...m, accountLabel: m.account }) : m.account;
}
function modelName(m: Model) {
  return m.provider === 'magpie' ? magpieModelLabel(m.name) : `${sourceName(m)} / ${m.name}`;
}
function jobTier(job: Job, models: Model[]) {
  if (!job.serviceTier) return '';
  const m = models.find(item => item.id === job.model);
  const label = m?.serviceTiers?.find(item => item.id === job.serviceTier)?.label || job.serviceTier;
  return `任务档位：${label}`;
}
function jobModel(job: Job, models: Model[]) {
  const m = models.find(item => item.id === job.model);
  return [job.connection, m ? modelName(m) : job.model, jobTier(job, models)].filter(Boolean).join(' · ');
}
function ModelChoice({
  models,
  value,
  select,
  onOpen,
  composer = false,
  execution = false,
  busy,
}: {
  models: Model[];
  value?: Combo;
  select(v: Combo): void;
  onOpen?(): void;
  composer?: boolean;
  execution?: boolean;
  busy: boolean;
}) {
  const { id } = useBot();
  const model = models.find((m) => m.id === value?.model && m.identity === value.identity);
  const groups = new Map<
    string,
    { id: string; label: string; options: { label: string; value: string; disabled: boolean; title?: string }[] }
  >();
  for (const m of models) {
    if (!groups.has(m.accountId)) groups.set(m.accountId, { id: m.accountId, label: sourceName(m), options: [] });
    const issue = assistantModelIssue(m, execution);
    const capacity = m.window ? ` · ${m.window.toLocaleString()} tokens` : '';
    const description = m.name + (!execution && m.images ? ' · 可看图' : '') + capacity;
    groups.get(m.accountId)!.options.push({
      value: m.id,
      label: m.name,
      disabled: false,
      title: issue || description,
    });
  }
  function choose(key: string, requested?: string) {
    const m = models.find(item => item.id === key);
    const next = m && chooseAssistantModel(m, value, requested);
    if (m && next) select(mainChoice(m, next, !!id && !execution && !value, value));
  }
  const tiers = model?.serviceTiers;
  const tierId = value?.serviceTier ?? model?.defaultServiceTier;
  const tier = tiers?.find((item) => item.id === tierId);
  const reasoning = modelPickerReasoning(
    tier?.reasoningEfforts ?? model?.efforts ?? [],
    value?.effort,
    execution ? (tier?.defaultReasoningEffort ?? model?.defaultEffort) : undefined,
    !execution,
  );
  return (
    <>
      <HarnessModelPicker
        onOpen={onOpen}
        harness={{
          options: key => models.find(item => item.id === key)?.executors ?? [],
          selected: value?.connection,
          select: (key, connection) => choose(key, connection),
        }}
        selectedKey={model?.id || ''}
        modelLabel={model ? modelName(model) : (execution ? '选择执行模型' : '选择主聊模型')}
        popupPlacement={composer ? 'topRight' : 'bottomLeft'}
        id={execution ? 'assistant-executor' : composer ? 'assistant-chat-model' : 'assistant-model'}
        defaultLabel="选择账号与模型"
        groups={[...groups.values()]}
        disabled={busy}
        unavailable={busy}
        tierSwitchable={!!tiers && tiers.length > 1}
        tierDisabled={busy || (!execution && !model?.chat)}
        tierLabel={tier?.label}
        accelerated={isAcceleratedTier(tiers, tierId, model?.defaultServiceTier)}
        onCycleTier={() => {
          if (!model || !value) return;
          const serviceTier = nextServiceTier(tiers, value.serviceTier, model.defaultServiceTier);
          const next = tiers?.find((item) => item.id === serviceTier);
          select(mainChoice(model, { ...value, serviceTier, effort: tierReasoningEffort(next, model.efforts, value.effort) }, false, value));
        }}
        reasoning={reasoning}
        onSelectModel={id => choose(id)}
        onSelectEffort={(effort) => {
          if (value && model) select({ ...value, effort });
        }}
      />
      {!id && !composer && tier && <span className="bot-tier-value">服务档位：{tier.label}</span>}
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
  const {id, prefs, profile, get, switching, target}=useBot();
  const historyDisclosure = useHistoryDisclosure();
  const [label, rename] = useState(() => readOptionalPreference(prefs + ':name') || '');
  const name = label.trim() || botLabel(id);
  const [initialView] = useState(() => {
    const narrow = typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches;
    const initial=readAssistantViewState(readSessionStorage(), profile, !narrow);
    if (switching) {
      initial.state=sidebarSelection(initial.state, target);
      writeAssistantViewState(readSessionStorage(),profile,initial.state);
    }
    return initial;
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
      writeAssistantViewState(readSessionStorage(), profile, next);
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

  const area = useContext(AssistantWorkArea);
  const register = area?.register, reveal = area?.reveal;
  const active = viewState.active && (!!area || (host.open && host.full));
  const visible = active && (host.open || !!area?.assistantTabSelected);
  const generation = useRef(0);
  const [initialTail] = useState(() => id ? readTail(profile) : undefined);
  const lastSeen = useRef(initialTail);
  const connection = useMemo(()=>outage(visible?'state':'bindings',fail,reconnecting),[visible]);
  const activityRevision = useRef<string | undefined>(undefined);
  const refreshing=useRef<AbortController|null>(null);
  const load = useCallback(async (snapshot?: State) => {
    if(exited.aborted)return;
    refreshing.current?.abort();
    refreshing.current=new AbortController();
    const {signal}=refreshing.current;
    const seq = ++generation.current;
    activityRevision.current = undefined;
    try {
      if (visible) {
        const next = snapshot ?? await get<State>('assistant/state', signal);
        if (generation.current !== seq) return;
        const feed = await bridgeFeed(next, lastSeen.current, (before) =>
          get<State>('assistant/state?before=' + before, signal),
        );
        if (generation.current !== seq) return;
        activityRevision.current = next.activityRevision;
        lastSeen.current = next.messages.at(-1)?.seq;
        set({ ...next, messages: feed.messages, earlier: feed.earlier });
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
        const ids = await get<Binding[]>('assistant/bindings', signal);
        if (generation.current !== seq) return;
        bind(ids);
      }
      connection();
    } catch (e) {
      if (seq !== generation.current) return;
      connection(e);
    }
  }, [visible, updateViewState, host.openConversation, connection, get]);
  // A send receipt can race the change wake-up. On V2 they must both
  // re-arm the same subscription, never cancel its read behind its back.
  const activeRefresh = useRef<(() => Promise<void>) | undefined>(undefined);
  const refresh = useCallback(() => activeRefresh.current?.() ?? load(), [load]);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, exited]);
    const poll = followFeed({
      signal, visible, hidden: () => document.hidden,
      read: async snapshot => {
        await load(snapshot);
        return activityRevision.current;
      },
      wait: (revision, signal) => get('assistant/activity?revision=' + encodeURIComponent(revision) +
        (id ? '&includeState=1' : ''), signal),
      snapshots: !!id,
    });
    const resume = () => { if (!document.hidden) void poll(); };
    if (id && visible) {
      activeRefresh.current = () => poll(undefined, true);
      document.addEventListener('visibilitychange', resume);
      window.addEventListener('online', resume);
    }
    void poll();
    return () => {
      controller.abort();
      generation.current++;
      refreshing.current?.abort();
      activeRefresh.current = undefined;
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
    };
  }, [load, visible, id, get]);

  const outbox = useOutbox(profile, refresh, state.messages);
  const waiting = bindings.filter((b) => b.waiting).length;
  const openTask = useCallback(
    (job?: Job) => {
      setMissingTaskNotice('');
      if (!job?.discussion) reveal?.();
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
        archive: !!job.archived,
        ...(nextThread ? { thread: nextThread } : {}),
      }));
      if (nextThread) {
        void host.openConversation(nextThread.workspaceId, nextThread.conversationId, {
          preserveSurface: true,
        });
      }
    },
    [host.openConversation, updateViewState, reveal],
  );

  const activeThread =
    viewState.panelOpen && viewState.tab === 'tasks' ? viewState.thread : undefined;

  const discussion = viewState.panelOpen && viewState.tab === 'tasks' &&
    state.jobs.some(job => job.id === viewState.taskId && !!job.discussion);
  const pendingCount = new Set(pendingCards(state.jobs).map(card => card.item.id)).size;
  useLayoutEffect(() => {
    if (!register) return;
    register({
      active, name, discussion, threadScope: activeThread?.workspaceId, waiting: pendingCount, ratioKey: assistantRatioStorageKey(profile),
      tab: viewState.panelOpen ? viewState.tab : undefined,
      select(tab) {
        // Only entering the assistant should change the conversation pane, not switching its tabs.
        if (!active || !host.open) {
          host.setOpen(true);
          host.setView('conversation');
          visit(true);
        }
        updateViewState(prev => ({...prev, active: true, panelOpen: true, tab}));
        reveal?.();
      },
      hide() { updateViewState(prev => ({...prev, panelOpen: false})); },
    });
    return () => register(null);
  }, [register, reveal, active, name, discussion, pendingCount, profile, viewState.panelOpen,
      viewState.tab, activeThread?.workspaceId, host.open, host.setOpen, host.setView, updateViewState]);

  return {
    entry: (
      <>
        <RobotOutlined />
        {name}
        {waiting > 0 && <small>{waiting} 待处理</small>}
      </>
    ),
    historyDisclosure,
    renderEntries: open => <BotPicker selected={discussion ? viewState.taskId : undefined}
      navigate={task => {
        if (!task && !discussion && !viewState.taskId) return;
        setMissingTaskNotice('');
        updateViewState(prev => sidebarSelection(prev, task));
        if (task) void refresh();
      }} active={visible} name={name} waiting={waiting} open={open} />,
    active,
    displayInSidebar: !!area,
    open() {
      host.setOpen(true);
      if (!area) host.setFull(true);
      else if (host.full && !active) reveal?.();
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
        outbox={outbox}
        active={visible && host.open}
        focused={discussion}
        currentWorkspace={_current}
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
  outbox: ReturnType<typeof useOutbox>;
  name: string;
  label: string;
  rename(value: string): void;
  active: boolean;
  focused: boolean;
  currentWorkspace: string | null;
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
  outbox,
  name,
  label,
  rename,
  active,
  focused,
  currentWorkspace,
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
  const {id: botId, profile, prefs, get, post, received, pendingOperations, reconcileOperations, suffix}=useBot();
  const setBlocked = useBotSwitchGuard();
  const ratioStorageKey=assistantRatioStorageKey(profile);
  const [discussion, setDiscussion] = useState<DiscussionEntry>();
  const [saved] = useState(() => readDraft(profile));
  const [reply, setReply] = useState(saved.reply);
  const [goal, choose] = useState(saved.goal);
  const [models, update] = useState<Model[]>([]),
    [options, configure] = useState<Options>(()=>parseOptions(readOptionalPreference(prefs))),
    [loaded, setLoaded] = useState(false),
    [catalogVersion, reloadCatalog] = useState(0),
    [settings, setSettings] = useState(false),
    [settingsReady, setSettingsReady] = useState(false),
    [review, setReview] = useState(saved.review),
    [text, draft] = useState(saved.text),
    [files, attach] = useState<Attachment[]>([]),
    [material, refer] = useState(saved.material);
  const [working, lock] = useState(false),
    [issue, fail] = useState(''),
    [goalIssue, goalFail] = useState(''),
    [modelIssue, modelFail] = useState('');
  const [unrestored, pendingFiles] = useState(saved.files);
  const [unavailable, markUnavailable] = useState(saved.unavailable ?? []);
  const [transient, setTransient] = useState(false);
  const [storageIssue, storageFail] = useState(false);
  const volatile = useRef(new Set<string>());
  const fileIssue = files.some(f => volatile.current.has(f.id));
  const inFlight = useRef(false);
  const reading = useRef(false);
  const [preparing, prepare] = useState(false);
  const busy = preparing || working || !!unrestored.length;
  useLayoutEffect(() => {
    setBlocked(busy || fileIssue);
    return () => setBlocked(false);
  }, [busy, fileIssue, setBlocked]);
  const missing = !!unavailable.length;
  useEffect(() => {
    if (!unrestored.length) return;
    let live = true;
    void restoreFiles(unrestored, undefined, suffix).then(items => {
      if (!live) return;
      attach(prev => [...prev, ...items.available]);
      markUnavailable(prev => [...prev, ...items.missing]);
      setTransient(items.transient);
      pendingFiles([]);
    });
    return () => { live = false; };
  }, [unrestored]);
  const [preview, openPreview] = useState<Preview>();
  const followed = useRef(false);
  const [readingTail, markTail] = useState<number>();
  const area = useContext(AssistantWorkArea);
  const reveal = area?.reveal;
  const readingChat = active && !focused;
  const { showLatest, awayFromBottom, placeUnread, pauseFollowing, scroll, content, events, onScroll, resumeFollowing, failed, retry, jump, revealed, hint } =
    useAssistantFeed(state, readingChat);
  const { observe: observeBot, setReading } = useBotObserver();
  useLayoutEffect(() => {
    if (!botId || !jobsLoaded || !readingChat || preview || awayFromBottom) return;
    const sync = () => setReading(document.hidden ? '' : botId);
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      setReading('');
    };
  }, [readingChat, botId, jobsLoaded, preview, setReading, awayFromBottom]);
  const displayedTail = events.at(-1)?.seq ?? 0;
  useLayoutEffect(() => {
    if (!botId || !jobsLoaded || !readingChat || preview) return;
    const update = () => {
      const view = scroll.current;
      if (!view?.clientHeight || document.hidden) return;
      if (atFeedBottom(view)) observeBot(botId, 0, displayedTail);
      else {
        const alert = events.slice().reverse().find(alertsReader);
        if (alert) observeBot(botId, alert.seq);
      }
    };
    const frame = requestAnimationFrame(update);
    document.addEventListener('visibilitychange', update);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', update);
    };
  }, [readingChat, botId, displayedTail, events, jobsLoaded, observeBot, preview, scroll, awayFromBottom]);
  const { marker: newOutput, count: newCount } = useNewOutput(
    botId ? profile : '', readingChat, jobsLoaded ? state : undefined, events, awayFromBottom || !!preview, scroll, placeUnread,
  );
  const unread = readingTail !== undefined && events.some(e => e.seq > readingTail && alertsReader(e));
  const [continuing, resume] = useState(saved.continuing);
  const closeReading = () => {
    openPreview(undefined);
    if (!unread) {
      markTail(undefined);
      if (followed.current) resumeFollowing();
    }
  };
  const [source, readSource] = useState<{ text: string; id: string }[]>(),
    [evidenceModalJobId, setEvidenceModalJobId] = useState<string>();
  const attempt = useRef(saved.attempt),
    root = useRef<HTMLDivElement>(null),
    initialLayoutResolved = useRef(wasPersisted);
  const [referencing, setReferencing] = useState(false);
  const staged = useRef(saved.staged ?? {});
  const current: Draft = {
    staged: staged.current,
    unavailable: missing ? unavailable : undefined,
    text,
    files: [...files.map(({ id, name, mimeType, size }) => ({ id, name, mimeType, size })), ...unrestored],
    goal,
    reply,
    material,
    review,
    continuing,
  };
  const snapshot = JSON.stringify([
    text,
    [...current.files, ...unavailable].map((f) => f.id),
    goal?.id,
    reply?.id,
    material,
    review,
    continuing,
  ]);
  const persistDraft = (value: Draft) => {
    const memoryOnly = value.files.filter(f => volatile.current.has(f.id));
    return saveDraft(profile, memoryOnly.length ? {
      ...value, files: value.files.filter(f => !volatile.current.has(f.id)),
      unavailable: [...(value.unavailable ?? []), ...memoryOnly],
    } : value);
  };
  const persisted = useRef([...saved.files, ...(saved.unavailable ?? [])]);
  useLayoutEffect(() => {
    const next = [...current.files, ...unavailable];
    const ok = persistDraft({ ...current, attempt: attempt.current });
    storageFail(!ok);
    if (!ok) return;
    const removed = persisted.current.filter(old => !next.some(ref => ref.id === old.id));
    persisted.current = next;
    for (const ref of removed) volatile.current.delete(ref.id);
    if (removed.length) void changeFiles([], removed.map(ref => ref.id), suffix).catch(() => {});
  }, [text, files, unrestored, unavailable, goal, reply, material, review, continuing, working]);

  const setPanelOpen = useCallback(
    (open: boolean) => updateViewState((prev) => ({ ...prev, panelOpen: open })),
    [updateViewState],
  );
  const locate = (target: Parameters<typeof jump>[0]) => void jump(target, () => {
    if (!area && (root.current?.clientWidth ?? 0) <= 680) setPanelOpen(false);
  });
  const switchTab = useCallback(
    (next: AssistantWorkbenchTab) => {
      reveal?.();
      updateViewState(prev => ({ ...prev, panelOpen: true, tab: next }));
    },
    [updateViewState, reveal],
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
      ? { model: assistant.id, identity: assistant.identity, serviceTier: assistant.defaultServiceTier, connection: defaultExecution.id }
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
  const decisionOptions = botId && assistant && options.assistant ? availableEfforts(assistant, options.assistant) : [];
  const decision = options.assistant?.decisionEffort;
  const invalidDecision = !!botId && !!decision && !decisionOptions.some(item => item.id === decision);
  const chatError =
    (selectedModel && assistantModelIssue(selectedModel, false)) ||
    (selectedModel?.requiresConnection && !options.assistant?.connection
      ? '请重新选择此模型以绑定所需连接。' : '') ||
    (selectedModel && options.assistant?.connection && !selectedModel.executors.some(e => e.id === options.assistant?.connection)
      ? '原主聊 Harness 不可用，请重新选择。' : '') ||
    (options.assistant?.serviceTier && selectedModel &&
      !selectedModel.serviceTiers?.some((tier) => tier.id === options.assistant?.serviceTier)
      ? '主聊服务档位已变化，请重新选择。' : '') ||
    (invalidDecision ? '原决策推理强度不可用，请重新选择。' : '') ||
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
  const goalPreview = goal && (job && job.goal === goal.id && mode === 'auto' ? `${goal.title} · 续办 ${job.title}` : goal.title);

  const suggestion =
    loaded && (!assistant || (image && !assistant.images))
      ? (models.find((m) => m.chat && (!image || m.images) && selectedModel && m.modelId === selectedModel.modelId) ??
        models.find((m) => m.chat && m.images) ??
        models.find((m) => m.chat && !image))
      : undefined;
  function removeFile(id: string) {
    delete staged.current[id];
    void post('discard', { id }).catch((e) => e instanceof PendingOperation ? setUnconfirmed(pendingOperations()) : fail(problem(e)));
    attach(prev => prev.filter(f => f.id !== id));
    fail('');
  }
  async function transferFile(id: string, cut: boolean) {
    const item = files.find(f => f.id === id);
    if (!item || busy || inFlight.current) return;
    inFlight.current = true;
    prepare(true);
    try {
      await copyDraftFile(item);
      if (cut) removeFile(id);
      else fail('');
    } catch {
      fail('无法写入剪贴板，附件已保留。');
    } finally {
      inFlight.current = false;
      prepare(false);
      requestAnimationFrame(() => root.current?.querySelector('textarea')?.focus({preventScroll:true}));
    }
  }
  async function pasteFile(file: Promise<File>) {
    prepare(true);
    try {
      await acceptFiles([await file]);
    } catch {
      fail('无法读取剪贴板附件，请检查剪贴板权限。');
    } finally {
      prepare(false);
    }
  }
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
    if (reading.current) return fail('正在读取附件，请稍后再添加。');
    reading.current = true;
    prepare(true);
    try {
      const result = await snapshotFiles(incoming);
      if (result.available.length) {
        try { await changeFiles(result.available, [], suffix); }
        catch { for (const f of result.available) volatile.current.add(f.id); }
        attach(prev => [...prev, ...result.available]);
      }
      if (result.missing.length) markUnavailable(prev => [...prev, ...result.missing]);
    } finally {
      reading.current = false;
      prepare(false);
    }
  };
  const saveOptions = (next: Options) => {
    configure(next);
    writeOptionalPreference(prefs, JSON.stringify(next));
  };
  const selectAssistant = (assistant: Combo) => {
    fail('');
    // Preserve the effective task choice of older profiles that had no explicit executor.
    saveOptions({ assistant, executor: executionChoice });
  };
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
    goalFail('');
    if (!active || !goal || goal.revision >= projected || material) return;
    return observeRead('goal',signal=>get<Goal>('tasks/'+goal.id,signal),next=>{
      if(next.revision===projected && next.title===goal.title && next.expected===goal.expected)choose(next);
    },goalFail,reconnecting,0,readyGeneration);
  }, [goal, projected, active, material]);
  useEffect(() => {
    if (!active) return;
    return observeRead('choices',signal=>get<{models:Model[]}>('assistant/choices',signal),v=>{
      const ranked = v.models.map(m => ({ ...m, executors: modelRoutes(m, m.executors) }));
      update(ranked);
      configure(previous=>initialOptions(previous,ranked,!!botId));
      setLoaded(true);
    },modelFail,reconnecting,0,readyGeneration);
  }, [active, settings, catalogVersion]);
  useEffect(() => {
    const surface = root.current;
    if (!active || !surface) return;
    // Choose the initial layout only once when no view state has been persisted yet.
    if (!area && !initialLayoutResolved.current) {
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
  const [unconfirmed, setUnconfirmed] = useState(pendingOperations);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timer: number;
    const check = async () => {
      setUnconfirmed(pendingOperations());
      if (pendingOperations()) {
        const count = await reconcileOperations(controller.signal);
        if (controller.signal.aborted) return;
        setUnconfirmed(count);
      }
      timer = window.setTimeout(check, 3000);
    };
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active]);
  const perform = async (fn: () => Promise<void>) => {
    if (busy || inFlight.current) return;
    inFlight.current = true;
    lock(true);
    fail('');
    try {
      await fn();
    } catch (e) {
      if (e instanceof PendingOperation) setUnconfirmed(pendingOperations());
      else fail(problem(e));
    } finally {
      inFlight.current = false;
      lock(false);
      await refresh();
    }
  };
  const clearSent = (keepMissing = false) => {
    attempt.current = undefined;
    staged.current = {};
    pendingFiles([]);
    if (!keepMissing) markUnavailable([]);
    volatile.current.clear();
    draft('');
    attach([]);
    select();
    setReview(false);
    resume(undefined);
    refer(undefined);
    fail('');
  };
  // Legacy drafts are observation-only until the user explicitly submits.
  useEffect(() => {
    const prior = attempt.current;
    if (!active || busy || !prior) return;
    let live = true;
    const queuedHere = outbox.items.some(item => item.id === prior.id);
    void (queuedHere ? Promise.resolve(true) : received(prior.id))
      .then((ok) => {
        if (!live || !ok || inFlight.current || prior !== attempt.current) return;
        if (prior.snapshot === snapshot) clearSent(prior.keepMissing);
        else {
          attempt.current = undefined;
          persistDraft(current);
          fail(queuedHere ? '上一条已进入待发队列，已保留后续修改。' : '上一条已送达，已保留后续修改。');
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [active, busy, state, snapshot, outbox.items]);
  const submit = (keepMissing = false) => {
    if (reading.current || unrestored.length || (missing && !keepMissing) || referencing || (!text.trim() && !files.length)) return;
    return perform(async () => {
      if (!loaded) throw Error(modelIssue || '模型正在加载，请稍后发送。');
      if (job && mode === 'auto' && (job.cancelled || job.archived || job.paused))
        throw Error('原任务已暂停或结束，请重新选择。');
      if (!assistant || chatError) {
        setSettings(true);
        throw Error(chatError || '请先选择主聊模型。');
      }
      if (continuing && !job) throw Error('未找到原执行任务，未改派。');
      if (!executor && (material || review) && !job) {
        setSettings(true);
        throw Error('请先配置新执行任务模型。');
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
      const prior = attempt.current;
      if (prior && (await checkReceipt(() => received(prior.id)))) {
        if (prior.snapshot === snapshot) return clearSent(prior.keepMissing);
        attempt.current = undefined;
        throw Error('上一条已送达，请确认是否发送修改后的内容。');
      }
      if (prior?.snapshot === snapshot && prior.key !== key)
        throw Error('发送配置或目标版本已变化，请核对并修改草稿后再发送。');
      const id = prior?.key === key ? prior.id : crypto.randomUUID();
      // Persist the identity before handing ownership to the queue, not just on direct send.
      attempt.current = { id, key, snapshot, keepMissing };
      storageFail(!persistDraft({ ...current, attempt: attempt.current }));
      await outbox.enqueue(queued(id, body, files), () => {});
      writeOptionalPreference(prefs, JSON.stringify(options));
      markTail(undefined);
      resumeFollowing();
      clearSent(keepMissing);
      requestAnimationFrame(() => root.current?.querySelector('textarea')?.focus());
    });
  };
  const control = (item: Job, action: string, request?: string, answer?: unknown) =>
    perform(async () => {
      await post('control', { id: item.id, version: item.version, action, request, answer });
    });
  const tasks = state.jobs.filter(j => !!j.archived === archive && (!area || !currentWorkspace || j.scope === currentWorkspace)).sort((a, b) => b.updated - a.updated);
  const cards = pendingCards(state.jobs);
  const waitingTaskCount = new Set(cards.map(card => card.item.id)).size;
  const chooseJob = async (item: Job) => {
    const target = await get<Goal>('tasks/' + item.goal);
    select(target);
    setReview(false);
    resume(item.id);
    if (!area && (root.current?.clientWidth ?? 0) <= 680) setPanelOpen(false);
    else requestAnimationFrame(() => root.current?.querySelector('textarea')?.focus());
  };

  const discussions = state.jobs.filter(j => j.discussion && !j.archived && !j.cancelled).sort((a,b) => b.updated - a.updated);
  const startDiscussion = (entry: DiscussionEntry) => {
    fail('');
    if (entry.action === 'open' && !entry.workspace) {
      entry = { ...entry, workspace: workspaces.find(w => w.id === currentWorkspace)?.id };
    }
    setDiscussion(entry);
  };
  const returnToChat = () => {
    updateViewState(({taskId: _task, thread: _thread, ...rest}) => ({...rest, panelOpen: false}));
  };
  const submitDiscussion = (question: string, workspace: string) => void perform(async () => {
    if (!discussion || unconfirmed) return;
    if (!assistant || chatError || (!executor && discussion.action !== 'ask')) {
      throw Error(chatError || '请先在助手设置中选择主聊模型和任务模型。');
    }
    const action = discussion.action;
    const selected = discussion.action === 'open' ? discussion.goal : undefined;
    const currentGoal = selected ? await get<Goal>('tasks/' + selected) : undefined;
    const result = await post('discussion', {
      id: crypto.randomUUID(), text: question, action, assistant: options.assistant, executor: executionChoice,
      ...(discussion.action === 'open'
        ? {scope: workspace, source: discussion.source?.id, goal: currentGoal?.id, goalRevision: currentGoal?.revision}
        : {task: discussion.job.id, version: discussion.job.version}),
    }) as { id: string };
    setDiscussion(undefined);
    if (discussion.initial === text && question === text && !files.length && !material && !reply && !goal) draft('');
    if (action === 'handoff' || action === 'ask') { returnToChat(); return; }
    const updated = await get<State>('assistant/state');
    const target = updated.jobs.find(j => j.id === result.id && j.discussion);
    if (!target) throw Error('请从任务列表核对讨论，勿重复提交。');
    openTask(target);
  });
  const discussionMenu = [
    { key: 'new', label: '新建深度讨论', onClick: () => startDiscussion({action:'open', initial: text}) },
    ...discussions.map(item => ({ key: item.id, label: item.title.slice(0, 26), children: [
      { key: 'visit-' + item.id, label: '查看讨论', onClick: () => openTask(item) },
      { key: 'ask-' + item.id, label: '在主聊提问', onClick: () => startDiscussion({action:'ask', job:item, initial:text}) },
      ...(!item.discussion?.handedOff && item.phase === 'restored' ? [
        { key: 'more-' + item.id, label: '带着问题继续讨论', onClick: () => startDiscussion({action:'continue', job:item, initial:text}) },
        { key: 'execute-' + item.id, label: '交给助手执行', onClick: () => startDiscussion({action:'handoff', job:item, initial:text}) },
      ] : []),
    ]})),
  ];
  const pending = outbox.items.filter(item => !events.some(event => event.id === item.id));
  const mainPane = (
    <section className="bot-main">
      <header className="bot-bar">
        <b title={name}>{name}</b>
        <div className="bot-line">
          {failed && (
            <Button type="link" size="small" onClick={retry}>
              历史加载失败，重试
            </Button>
          )}
          <Dropdown trigger={['click']} menu={{items: discussionMenu}}>
            <Button size="small" type="text" disabled={busy} aria-label="深度讨论" icon={<CommentOutlined aria-hidden />}>深度讨论</Button>
          </Dropdown>
          {!(area?.open ?? panelOpen) && <>
            <Button type="text" size="small" aria-label="目标" title="目标" icon={<AimOutlined />} onClick={() => area ? switchTab('goals') : setPanelOpen(true)} />
            {area?.headerAction}
          </>}
          <Button
            type="text"
            id="assistant-settings"
            aria-label="助手设置"
            aria-haspopup="dialog"
            title="助手设置"
            disabled={busy}
            icon={<SettingOutlined />}
            onClick={() => setSettings(true)}
          />
        </div>
      </header>
      {[error,state.issue,modelIssue,goalIssue].map((message,index)=>message && <Alert key={index} type="warning" message={message} />)}
      <div
        className="bot-feed"
        ref={scroll}
        role="log"
        aria-label="助手消息"
        onScroll={onScroll}
      >
        <div ref={content}>
          {!events.length && !pending.length && (
            <div className="bot-welcome">
              <RobotOutlined />
              <h2>想完成什么？</h2>
              <p>直接提问、粘贴截图，或告诉我想完成的工作。</p>
            </div>
          )}
          {events
            .filter((event) => event.id === revealed || inChat(event))
            .map((event) => (
              <div key={event.id} data-message-id={event.id} className={'bubble-row ' + event.role}>
                {event.id === newOutput && <div className="bot-new-output" role="separator" aria-label="新消息">
                  <span>NEW</span>
                </div>}
                <article className={'bot-message ' + event.role}>
                  {event.goalReference && (
                    <button type="button" className="bot-quote" title="查看引用目标" onClick={() => {
                      inspectGoal(event.goalReference!.id);
                      switchTab('goals');
                    }}>
                      引用目标：{event.goalReference.title || '目标不可用'}
                    </button>
                  )}
                  {event.reference && (
                    <button type="button" className="bot-quote" title="定位原消息" onClick={() => locate({ id: event.reference!.id })}>
                      {event.reference.role === 'user' ? '你' : '助手'}：{event.reference.text}{' '}
                      {event.reference.files.join('、')}
                    </button>
                  )}
                  {(event.quote || event.quoteId) && (
                    <button type="button" className="bot-quote" title="定位原消息" onClick={() => locate({ id: event.quoteId ?? '' })}>
                      你：{event.quote || '附件消息'}
                    </button>
                  )}
                  <div className="bubble-content">
                    {event.role === 'assistant' ? <AssistantReply event={event} open={p=>{
                      followed.current = pauseFollowing();
                      markTail(readingTail ?? events.at(-1)?.seq ?? 0);
                      openPreview(p);
                    }} /> : event.role === 'notice' ? <span role="status">
                      {!event.confirmation && <strong className="bot-warning">请注意：</strong>}{event.noticeSummary ?? event.text}
                      {!event.confirmation && event.task && state.jobs.some(j => j.id === event.task) ? (
                        <Button type="link" size="small" onClick={() => openTask(state.jobs.find(j => j.id === event.task))}>查看任务</Button>
                      ) : !event.confirmation && event.goal && (
                        <Button type="link" size="small" onClick={() => { inspectGoal(event.goal); switchTab('goals'); }}>查看目标</Button>
                      )}
                    </span> : event.text}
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
                    discuss={() => {
                      const existing = discussions.find(j => !j.discussion?.handedOff && (j.discussion?.source === event.id || (event.goal && j.goal === event.goal)));
                      if (existing) return openTask(existing);
                      const owner = state.jobs.find(j => j.goal === event.goal && event.goal && !j.archived && !j.cancelled);
                      startDiscussion({action:'open', source:event, goal:owner?.goal, workspace:owner?.scope,
                        initial: text || (event.role === 'user' ? event.text : '请围绕这条回复继续深入讨论。')});
                    }}
                    disabled={busy || referencing}
                    inspect={() => {
                      inspectGoal(event.goal);
                      switchTab('goals');
                    }}
                    reply={(summary) =>
                      void perform(async () => {
                        // Quoting only supplies message context; never bind the source message's goal.
                        select(undefined);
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
          {pending.map(item => (
            <div key={item.id} className="bubble-row user">
              <article className="bot-message user">
                <div className="bubble-content">{item.body.text}</div>
                {!!item.files.length && <small>附件：{item.files.map(f => f.name).join('、')}</small>}
                <div role="status" className="bot-line">
                  <small>{({queued: '等待发送', uploading: '正在上传附件', sending: '发送中', waiting: item.attempted ? '正在核对送达回执' : item.retryUploadAt ? '附件上传中断，等待重试' : '等待连接，恢复后自动发送', failed: (item.attempted ? '发送未确认：' : '未发送：') + item.error})[item.phase]}</small>
                  {item.phase === 'failed' && <Button size="small" type="link" onClick={() => void outbox.action(item, true)}>重试</Button>}
                  {item.phase !== 'sending' && <Button size="small" type="text" onClick={() => void outbox.action(item, false)}>{item.attempted ? '停止重试并移除' : '取消发送'}</Button>}
                </div>
              </article>
            </div>
          ))}
        </div>
      </div>
      {botId && !preview && showLatest && (
        <div className="bot-latest-anchor">
          <Button size="small" shape={newCount ? 'round' : 'circle'} icon={<ArrowDownOutlined />}
            title="返回底部" aria-label={newCount ? `返回底部，${newCount} 条新消息` : '返回底部'}
            onClick={() => { markTail(undefined); resumeFollowing(); }}>
            {newCount ? `${newCount} 条新消息` : null}
          </Button>
        </div>
      )}
      {preview && <ReadingPreview key={preview.index ?? preview.item.path} preview={preview} change={openPreview}
        close={closeReading} unread={unread} />}
      {!botId && !preview && unread && <Button onClick={() => { markTail(undefined); resumeFollowing(); }}>查看新消息 ↓</Button>}
      {cards.length > 0 && (
        <div className="bot-requests">
          {cards.map(({item, request, key}) => (
            <div key={key}>
              <button className="bot-source" onClick={() => openTask(item)}>
                {names[item.scope]} · {item.title} ↗
              </button>
              {request.kind === 'question' && (
                <div className="bot-question-context">
                  {item.questionTask && <div>任务：{item.questionTask}</div>}
                  {request.progress || (!request.description && '本次提问未附进展说明。')}
                </div>
              )}
              <HarnessRequestCard
                request={request}
                provider={item.connection}
                busy={busy || !!item.stopping}
                onReply={(answer) => void control(item, 'reply', request.id, answer)}
              />
            </div>
          ))}
        </div>
      )}
      {outbox.error && <Alert type="warning" message={outbox.error} />}
      {storageIssue && <Alert type="warning" message="无法保存草稿，刷新前请复制内容。" />}
      {fileIssue && !!files.length && <Alert type="warning" message="无法保存附件，刷新后需重新添加。" />}
      {missing && (
        <div className="bot-line" role="status">
          <span>{transient ? '暂时无法读取' : '待恢复附件'}：{unavailable.map(f => f.name).join('、')}</span>
          <Button size="small" disabled={busy} onClick={() => {
            pendingFiles(unavailable);
            markUnavailable([]);
          }}>重试读取</Button>
          <Button size="small" disabled={busy} onClick={() => markUnavailable([])}>移除未恢复附件</Button>
          {(text.trim() || files.length > 0) && <Button size="small" disabled={busy || referencing || !loaded || !!chatError}
            onClick={() => void submit(true)}>仅发送可用内容</Button>}
        </div>
      )}
      {unconfirmed > 0 && <Alert type="warning" message={`${unconfirmed} 项操作结果尚未确认，正在核对回执，请勿重复操作。`} />}
      {issue && <Alert type="warning" message={issue} />}
      {(botId || (state.activity && !error)) && (
        <div className={botId ? 'bot-activity bot-activity-strip' : 'bot-activity'}>
          <span role="status">
            {!error && state.activity && {
              waiting: '等待处理…',
              thinking: '正在思考…',
              decision: '正在安排工作…',
              check: '正在核对结果…',
              answer: '正在生成回答…',
              report: '正在整理结果…',
            }[state.activity]}
          </span>
        </div>
      )}
      <div
        className="bot-composer"
        onPasteCapture={(e) => {
          if (!(e.target instanceof HTMLTextAreaElement) || busy) return;
          const file = botId && pastedDraftFile(e.clipboardData);
          if (file) {
            e.preventDefault();
            e.stopPropagation();
            void pasteFile(file);
            return;
          }
          const restore = copiedBubble(e.clipboardData, get);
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
          <div className="bot-line goal-reference message-preview">
            <CommentOutlined aria-hidden="true" />
            <button type="button" className="preview-text" title="定位原消息" onClick={() => locate({ id: reply.id })}>{reply.summary}</button>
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
            onClick={() => selectAssistant({ model: suggestion.id, identity: suggestion.identity, connection: suggestion.executors[0]?.id })}
          >
            使用 {suggestion.label}
            {suggestion.images ? ' · 可看图' : ''}
          </Button>
        )}
        {goal && !reply && (
          <div className="bot-line goal-reference goal-preview">
            <CommentOutlined aria-hidden="true" />
            <button
              type="button"
              className="preview-text"
              title={`定位目标最新进展：${goalPreview}`}
              aria-label={`定位目标最新进展：${goalPreview}`}
              onClick={() => locate({ goal: goal.id })}
            >
              <span className="goal-preview-label">引用目标：</span>{goalPreview}
            </button>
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
          onRemove={removeFile}
          attachmentMenu={botId ? id => ({
            items: [{ key: 'cut', label: '剪切' }, { key: 'copy', label: '复制' }],
            onClick: ({key}) => void transferFile(id, key === 'cut'),
          }) : undefined}
          input={{
            'aria-label': '给助手发消息',
            variant: 'borderless',
            autoSize: { minRows: 2, maxRows: 9 },
            value: text,
            disabled: botId ? working || !!unrestored.length : busy,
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
          access={null}
          execution={<>
            <CacheCaption visible={active} revision={state.activityRevision} />
            <ModelChoice
              composer
              onOpen={() => reloadCatalog(v => v + 1)}
              busy={busy || !loaded}
              models={models}
              value={options.assistant}
              select={selectAssistant}
            />
            <Button
              type="primary"
              shape="circle"
              icon={<ArrowUpOutlined />}
              aria-label="发送给助手"
              disabled={missing || referencing || !loaded || (!text.trim() && !files.length) || !!chatError}
              loading={busy}
              onClick={() => void submit()}
            />
          </>}
        />
      </div>
    </section>
  );

  const taskActionsMenu = (item: Job) => {
    const items = [
      ...(!item.discussion ? [{ key: 'source', label: '要求原文' }, ...(!item.archived && !item.cancelled ? [{ key:'discuss', label:'深入讨论' }] : [])] : []),
      { key: 'goal', label: '所属目标' },
      { key: 'evidence', label: '详情与证据' },
      ...(!item.discussion && !item.archived && !item.cancelled && !item.stopping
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
        if (key === 'discuss') {
          startDiscussion({action:'open', goal:item.goal, workspace:item.scope, initial:text || item.title});
        } else if (key === 'source') {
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

  const workbenchTitle = name;
  const taskPane = (
      <div className="bot-workbench-body" hidden={tab !== 'tasks'} role="tabpanel" aria-label="任务">
        {/* 任务列表 */}
        <div className="bot-tasks-list-view" hidden={!!detailTaskId}>
          <div className="bot-task-toolbar">
            {!archive && <Button size="small" disabled={busy} onClick={() => startDiscussion({action:'open'})}>新建深度讨论</Button>}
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
                    {item.discussion && <span className="bot-discussion-badge">深度讨论</span>}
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
                {detailJob?.discussion && <span className="bot-discussion-badge">深度讨论</span>}
                {detailJob ? `${detailJob.review ? '复核 · ' : ''}${detailJob.title}` : '任务详情'}
              </strong>
              {detailJob && (
                <small title={jobModel(detailJob, models)}>
                  {[phase(detailJob), jobTier(detailJob, models), names[detailJob.scope] || detailJob.scope].filter(Boolean).join(' · ')}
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
          {focused && detailJob && <div className="bot-discussion-bar">
            <Button type="text" size="small" aria-label="返回主聊" icon={<ArrowLeftOutlined aria-hidden />} onClick={returnToChat}>返回主聊</Button>
            {area?.headerAction}
            <small>{detailJob.discussion?.handedOff ? '已交办 · 在主聊查看进展' : '讨论内容不自动同步到主聊'}</small>
            {!detailJob.discussion?.handedOff && !detailJob.archived && <Button type="primary" size="small"
              disabled={busy || detailJob.phase !== 'restored' || !!unconfirmed}
              onClick={() => startDiscussion({action:'handoff', job:detailJob})}>交给助手执行</Button>}
          </div>}
          {focused && issue && !discussion && <Alert type="warning" message={issue} />}
          {detailJob?.paused && <Alert type="info" message="已暂停助手跟进，原执行可能仍在进行。" />}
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
                  {jobModel(detailJob, models)}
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
              data-discussion-history={detailJob?.discussion?.handedOff ? true : undefined}
              hidden={!detailJob?.conversation}
            />
          </div>
        </div>
      </div>
  );
  const workbenchPane = (
    <aside className="bot-panel" aria-label={workbenchTitle}>
      {!area && <><header className="bot-bar bot-workbench-header">
        <b title={workbenchTitle}><AimOutlined aria-hidden /> {workbenchTitle}</b>
        <Button
          className="bot-panel-close"
          type="text"
          size="small"
          aria-label="收起目标"
          title="收起目标"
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
      </div></>}
      <div className="bot-workbench-body" hidden={tab !== 'goals'} role="tabpanel" aria-label="目标">
        <GoalPanel
          scope={area ? currentWorkspace : null}
          jump={id => locate({ id })}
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
            if (!area && viewGoal && (root.current?.clientWidth ?? 0) <= 680) setPanelOpen(false);
            requestAnimationFrame(() => root.current?.querySelector('textarea')?.focus());
          }}
          onUpdated={(next) => {
            if (next.id === goal?.id) select(['active', 'todo'].includes(next.status) ? next : undefined);
          }}
        />
      </div>
      {(!area || !focused) && taskPane}
    </aside>
  );

  return (
    <div
      className={'bot-work' + (!area && panelOpen ? ' with-panel' : '') + (tab === 'tasks' && detailTaskId ? ' with-task-detail' : '')}
      ref={root}
      aria-label="助手模式"
    >
      {hint && <small className="bot-locate-status" role="status">{hint}</small>}
      {area ? <>
        <div className="bot-primary" hidden={focused}>{mainPane}</div>
        {focused && <aside className="bot-panel" aria-label="深度讨论">{taskPane}</aside>}
        {area.target && createPortal(workbenchPane, area.target)}
      </> : <ResizablePanels
        className="bot-split"
        direction="horizontal"
        initialRatio={ASSISTANT_DEFAULT_RATIO}
        minFirst={300}
        minSecond={300}
        firstHidden={focused}
        secondHidden={!panelOpen}
        storageKey={ratioStorageKey}
        separatorLabel="调整助手与目标宽度"
        first={mainPane}
        second={workbenchPane}
      />}
      {discussion && <DiscussionDialog entry={discussion} workspaces={workspaces} busy={busy}
        error={unconfirmed ? '正在核对上次操作，请勿重复提交。' : issue}
        close={() => { if (!busy) { setDiscussion(undefined); fail(''); } }} submit={submitDiscussion} />}
      <Drawer
        title="助手设置"
        aria-label="助手设置"
        placement="right"
        width="min(460px, 100vw)"
        destroyOnHidden
        open={settings}
        afterOpenChange={setSettingsReady}
        footer={
          <div className="bot-settings-actions">
            <Button onClick={() => reloadCatalog((i) => i + 1)}>刷新模型</Button>
            <Button type="primary" onClick={() => setSettings(false)}>完成</Button>
          </div>
        }
        onClose={() => setSettings(false)}
      >
        <div className="bot-model-settings">
          <section>
            <label htmlFor="assistant-display-name"><strong>显示名称</strong></label>
            <Input
              aria-label="助手显示名称"
              id="assistant-display-name"
              placeholder="助手"
              value={label}
              maxLength={32}
              onChange={(event) => rename(event.target.value)}
            />
          </section>
          <section>
            <strong>主聊模型</strong>
            <p>负责聊天、安排任务和核对结果，不直接操作工作空间。</p>
            <ModelChoice
              busy={busy || !settingsReady}
              models={models}
              value={options.assistant}
              select={selectAssistant}
            />
            {options.assistant && (decisionOptions.length > 0 || invalidDecision) && (
              <div style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 10}}>
                决策推理强度
                <Select aria-label="决策推理强度" style={{minWidth: 132}} disabled={busy || !settingsReady}
                  value={decision ?? ''} onChange={(value: string) => {
                    if (options.assistant) selectAssistant({...options.assistant, decisionEffort: value || undefined});
                  }} options={[{value: '', label: '跟随答复'}, ...decisionOptions.map(item => ({
                    value: item.id, label: reasoningEffortLabel(item),
                  }))]} />
              </div>
            )}
            {chatError && <Alert type="warning" message={chatError} />}
          </section>
          <section>
            <strong>任务模型</strong>
            <p>仅用于新任务。已开始的任务沿用原模型和档位。</p>
            <div className="bot-execution">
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
            {!executor && <Alert type="warning" message="当前任务模型没有可用的 Harness，请检查连接或重新选择。仍可使用主聊。" />}
          </section>
        </div>
      </Drawer>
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
              {jobModel(evidenceJob, models)}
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
