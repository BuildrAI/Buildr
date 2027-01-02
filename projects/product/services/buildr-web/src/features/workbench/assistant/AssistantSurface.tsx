import { currentReviewNotice } from './feed-pages';
import { ConfirmBubble, QuestionDock, QuestionSummary, promptOf } from './TaskQuestion';
import { createQuestionDraft, pruneDrafts, type QuestionDraft } from './question-draft';
import { DeleteAssistant } from './DeleteAssistant';
import { usePlans } from '../plans/Plans';
import { discussionKey, openKey, receiptView } from './operations';
import { DiscussionActions } from './DiscussionActions';
import { DiscussionHeader } from './DiscussionHeader';
import { DiscussionLabel } from './DiscussionLabel';
import { createPortal } from 'react-dom';
import { AssistantWorkArea } from '../../../app/AssistantWorkArea';
import { AppShellContext } from '../../../app/AppShellContext';
import { DiscussionDialog, type DiscussionEntry } from './DiscussionDialog';
import { atFeedBottom } from './feed-scroll';
import { useHistoryDisclosure, useBotObserver, BotPicker, useBot, botLabel, useBotSwitchGuard } from './BotPicker';
import {
  parseOptions, type Options, initialOptions, mainChoice, availableEfforts, chooseAssistantModel,
  assistantModelIssue, withAssistant, withExecutor, discussionChoice,
  resolveTaskModelPreference, pickNewerModelPreference, selectionToConversationChoice, conversationChoiceToSelection,
} from './model-choice';
import { modelRoutes } from '../../../../../buildr-harness-web/src/conversation';
import { CacheCaption } from './CacheCaption';
import { PendingOperation, readyGeneration } from './api';
import {exited,reconnecting} from '../../../../../buildr-harness-web/src/http.ts';
import { useDiscussionDraft } from './useDiscussionDraft';
import { readDraft, saveDraft, changeFiles, restoreFiles, snapshotFiles, type Attachment, type Draft } from './draft';
import { checkReceipt, queued } from './outbox';
import { useOutbox } from './useOutbox';
import { observeRead, outage } from './recovery';
import { AssistantReply, ReadingPreview, type Preview } from './AssistantReply';
import { DiscussionSummary } from './AssistantDocuments';
import { copyDraftFile, pastedDraftFile } from './draft-clipboard';
import { useNewOutput, useWindowFocus, windowFocused, readTail } from './useNewOutput';
import { BubbleActions, copiedBubble } from './BubbleActions';
import { MessageAttachments } from './MessageAttachments';
import { useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, Button, Dropdown, Input } from 'antd';
import {
  AimOutlined,
  ArrowDownOutlined,
  ArrowUpOutlined,
  CloseOutlined,
  BulbOutlined,
  CommentOutlined,
  RobotOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { Drawer, Select } from 'antd';
import { effortSettingOptions } from '../../../lib/model-picker';
import { TaskNotice } from './TaskActions';
import { EngineeringEvidence } from './EngineeringEvidence';
import {
  EmbeddedConversation,
  HarnessModelPicker,
  catalogSourceName,
  magpieModelLabel,
  isAcceleratedTier,
  nextServiceTier,
  tierReasoningEffort,
  ConversationComposer,
  ConversationWorkspacePicker,
  ComposerFooter,
  UsageFooter,
  attachmentMimeType,
  imageSelectionError,
  assistantAttachmentAccept,
  readConversationModelPreference, readModelDefault,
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
import { TaskHeading, TaskSessions, TaskSource } from './TaskSessions';
import {
  ASSISTANT_DEFAULT_RATIO,
  discussionOpening, discussionScope, visibleDiscussions,
  pendingCards, sidebarSelection, taskWorkspaceNames,
  taskActions, taskNote,
  assistantRatioStorageKey,
  readAssistantViewState,
  reconcileRestoredTaskSelection,
  writeAssistantViewState,
  type AssistantViewState, type TaskOrigin, currentOrigin, leaveTask,
  type AssistantWorkbenchTab,
} from './assistant-view-state';
import {
  problem,
  type Binding,
  type Combo,
  type Goal,
  type Job,
  type Message,
  type Model,
  type ModelSelectionPreference,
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

function EffortSetting({ label, follow, efforts, value, disabled, onChange }: {
  label: string; follow: string; efforts: Model['efforts']; value?: string; disabled: boolean;
  onChange(value?: string): void;
}) {
  return (
    <div className="bot-effort-setting">
      {label}
      <Select aria-label={label} disabled={disabled} value={value ?? ''}
        onChange={(next: string) => onChange(next || undefined)}
        options={effortSettingOptions(efforts, follow)} />
    </div>
  );
}
function sourceName(m: Model) {
  return m.provider ? catalogSourceName({ ...m, accountLabel: m.account }) : m.account;
}
function modelName(m: Model) {
  return m.provider === 'magpie' ? magpieModelLabel(m.name) : `${sourceName(m)} / ${m.name}`;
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
  select(v: Combo, model: Model): void;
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
    if (m && next) select(mainChoice(m, next, !!id && !execution && !value, value), m);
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
        summaryLabel={composer ? model?.name : undefined}
        modelLabel={model ? modelName(model) : (execution ? '选择执行模型' : '选择主聊模型')}
        popupPlacement={composer ? 'topRight' : 'bottomLeft'}
        id={execution ? (composer?'discussion-model':'assistant-executor') : composer ? 'assistant-chat-model' : 'assistant-model'}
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
          select(mainChoice(model, { ...value, serviceTier, effort: tierReasoningEffort(next, model.efforts, value.effort) }, false, value), model);
        }}
        reasoning={reasoning}
        onSelectModel={id => choose(id)}
        onSelectEffort={(effort) => {
          if (value && model) select({ ...value, effort }, model);
        }}
      />
    </>
  );
}

const empty: State = { jobs: [], messages: [], earlier: false, pending: 0 };
type HostContext = ReturnType<typeof useAgentConversations>;

export function useAssistantSurface(
  workspaces: Workspace[],
  host: HostContext,
): HarnessConversationHost['workSurface'] {
  const {id, prefs, profile, get, switching, target, turnModel, selectExecutorModel, selectTaskModel}=useBot();
  const catalogRef = useRef<Model[]>([]);
  const clientOrderRef = useRef(0);
  const modelWritesRef = useRef(Promise.resolve());
  const localExecutorRef = useRef<{ preference: ModelSelectionPreference; order: number; pending: boolean } | undefined>(undefined);
  const localTasksRef = useRef<Record<string, { preference: ModelSelectionPreference; order: number; pending: boolean }>>({});
  const serverExecutorRef = useRef<ModelSelectionPreference | undefined>(undefined);
  const serverTasksRef = useRef<Record<string, ModelSelectionPreference>>({});
  const [, bumpModelPrefs] = useState(0);
  useEffect(() => {
    localExecutorRef.current = undefined;
    localTasksRef.current = {};
    serverExecutorRef.current = undefined;
    serverTasksRef.current = {};
    catalogRef.current = [];
    clientOrderRef.current = 0;
    modelWritesRef.current = Promise.resolve();
    bumpModelPrefs(n => n + 1);
  }, [id]);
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
  const [recheckSlot, setRecheckSlot] = useState<HTMLSpanElement | null>(null);

  const area = useContext(AssistantWorkArea);
  const register = area?.register, reveal = area?.reveal;
  const active = !!id && viewState.active && (!!area || (host.open && host.full));
  const visible = active && !area?.navigation?.page?.active && (host.open || !!area?.assistantTabSelected);
  const generation = useRef(0);
  const [initialTail] = useState(() => id ? readTail(profile) : undefined);
  const lastSeen = useRef(initialTail);
  const connection = useMemo(()=>outage(visible?'state':'bindings',fail,reconnecting),[visible]);
  const activityRevision = useRef<string | undefined>(undefined);
  const refreshing=useRef<AbortController|null>(null);
  const load = useCallback(async (snapshot?: State) => {
    if(!id || exited.aborted)return;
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
        if (next.executorPreference) {
          serverExecutorRef.current = pickNewerModelPreference(serverExecutorRef.current, next.executorPreference);
        }
        for (const item of next.jobs) {
          if (item.manualModelPreference) {
            serverTasksRef.current[item.id] = pickNewerModelPreference(serverTasksRef.current[item.id], item.manualModelPreference)!;
          }
        }
        setJobsLoaded(true);
        bind(
          next.jobs.flatMap((j) =>
            j.conversation ? [{ scope: j.scope, conversation: j.conversation, waiting: !!j.requests.length }] : [],
          ),
        );
        const previous = viewStateRef.current;
        const reconciled = reconcileRestoredTaskSelection(previous, next.jobs, true);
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
    if (!id) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, exited]);
    const poll = followFeed({
      signal, visible, hidden: () => document.hidden,
      read: async snapshot => {
        await load(snapshot);
        return activityRevision.current;
      },
      wait: (revision, signal) => get('assistant/activity?revision=' + encodeURIComponent(revision) + '&includeState=1', signal),
      snapshots: true,
    });
    const resume = () => { if (!document.hidden) void poll(); };
    if (visible) {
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
  useLayoutEffect(() => {
    if (viewStateRef.current.entry) updateViewState(({ entry, ...rest }) => rest);
  }, [area?.workspaceId, profile, updateViewState]);
  const openTask = useCallback(
    (job?: Job, origin?: TaskOrigin) => {
      setMissingTaskNotice('');
      if (job?.discussion && (!origin || origin.kind === 'chat')) {
        updateViewState(prev => sidebarSelection(prev, job.id));
        return;
      }
      reveal?.();
      if (!job) {
        updateViewState(prev => leaveTask(prev, !!prev.archive));
        return;
      }
      const nextThread = !job.discussion && job.conversation
        ? { workspaceId: job.scope, conversationId: job.conversation }
        : undefined;
      updateViewState(({ taskId: _oldTask, thread: _oldThread, ...rest }) => ({
        ...rest,
        panelOpen: true,
        tab: 'tasks',
        taskId: job.id,
        discussionId: rest.discussionId === job.id ? undefined : rest.discussionId,
        entry: origin ? { profile, scope: job.scope, task: job.id, origin } : undefined,
        restore: undefined,
        archive: !!job.archived,
        ...(nextThread ? { thread: nextThread } : {}),
      }));
      if (nextThread) {
        void host.openConversation(nextThread.workspaceId, nextThread.conversationId, {
          preserveSurface: true,
        });
      }
    },
    [host.openConversation, updateViewState, reveal, profile],
  );

  const activeThread =
    viewState.panelOpen && viewState.tab === 'tasks' ? viewState.thread : undefined;

  const selectedJob = state.jobs.find(job => job.id === viewState.taskId);
  const visitGoal = (goalId: string) => {
    reveal?.();
    updateViewState(prev => ({ ...prev, panelOpen: true, tab: 'goals', goalId }));
  };
  const origin = currentOrigin(viewState, profile, selectedJob);
  const leave = (source?: TaskOrigin) => updateViewState(prev =>
    leaveTask(prev, selectedJob ? !!selectedJob.archived : !!prev.archive, source));
  const heading = <TaskHeading job={selectedJob} origin={origin} back={() => leave(origin)}
    list={() => leave()} inspect={visitGoal} recheckRef={setRecheckSlot} />;
  const discussion = !!viewState.discussionId;
  const {operations} = useBot();
  const unresolved = useSyncExternalStore(operations.subscribe, operations.snapshot);
  const questionCount = state.jobs.flatMap(item => item.openQuestions ?? []).filter(d => d.status === 'pending' && !unresolved.includes(d.id)).length;
  const pendingCount = new Set(pendingCards(state.jobs).filter(c => c.request.kind !== 'question').map(card => card.item.id)).size;
  useLayoutEffect(() => {
    if (!register || !id) return;
    register({
      active, name, discussion, threadScope: activeThread?.workspaceId, waiting: pendingCount, questions:questionCount, ratioKey: assistantRatioStorageKey(profile),
      tab: viewState.panelOpen ? viewState.tab : undefined,
      select(tab) {
        // Only entering the assistant should change the conversation pane, not switching its tabs.
        if (!active || !host.open) {
          host.setOpen(true);
          host.setView('conversation');
          visit(true);
        }
        updateViewState(prev => ({...prev, active: true, panelOpen: true, tab,
          ...(tab === 'tasks' && questionCount ? {taskId:undefined, thread:undefined} : {})}));
        reveal?.();
      },
      hide() { updateViewState(prev => ({...prev, panelOpen: false})); },
    });
    return () => register(null);
  }, [register, reveal, active, name, discussion, pendingCount, questionCount, profile, viewState.panelOpen,
      viewState.tab, activeThread?.workspaceId, host.open, host.setOpen, host.setView, updateViewState]);

  const handleModelsChange = useCallback((nextModels: Model[]) => {
    catalogRef.current = nextModels;
    bumpModelPrefs(n => n + 1);
  }, []);
  const recordExecutorModel = useCallback((selection: Combo) => {
    if (!id) return;
    const order = ++clientOrderRef.current;
    const owner = id;
    const optimistic: ModelSelectionPreference = { selection, updatedAt: Date.now(), seq: Number.MAX_SAFE_INTEGER };
    localExecutorRef.current = { preference: optimistic, order, pending: true };
    bumpModelPrefs(n => n + 1);
    modelWritesRef.current = modelWritesRef.current.then(async () => {
      const result = await selectExecutorModel(selection);
      if (result?.preference) {
        serverExecutorRef.current = pickNewerModelPreference(serverExecutorRef.current, result.preference);
      }
      if (localExecutorRef.current?.order === order) localExecutorRef.current = undefined;
      bumpModelPrefs(n => n + 1);
    }).catch(err => {
      if (owner !== id) return;
      if (localExecutorRef.current?.order === order) localExecutorRef.current = undefined;
      fail('任务模型配置保存失败。' + problem(err));
      bumpModelPrefs(n => n + 1);
    });
  }, [id, selectExecutorModel]);
  const resolveManagedTaskModel = useCallback((thread: { workspaceId: string; id: string }) => {
    const job = state.jobs.find(j => j.scope === thread.workspaceId && j.conversation === thread.id && !j.discussion);
    if (!job) return undefined;
    const localExec = localExecutorRef.current;
    const localTask = localTasksRef.current[job.id];
    let winner: ReturnType<typeof resolveTaskModelPreference>;
    if (localExec?.pending && localTask?.pending) {
      winner = localTask.order >= localExec.order
        ? { source: 'manual', preference: localTask.preference }
        : { source: 'config', preference: localExec.preference };
    } else if (localTask?.pending) {
      winner = { source: 'manual', preference: localTask.preference };
    } else if (localExec?.pending) {
      winner = { source: 'config', preference: localExec.preference };
    } else {
      const execPref = pickNewerModelPreference(serverExecutorRef.current, state.executorPreference);
      const taskPref = pickNewerModelPreference(serverTasksRef.current[job.id], job.manualModelPreference);
      winner = resolveTaskModelPreference(execPref, taskPref);
    }
    if (!winner) return undefined;
    const choice = selectionToConversationChoice(winner.preference.selection, catalogRef.current);
    if (!choice) return undefined;
    return { choice, source: winner.source, seq: winner.preference.seq, updatedAt: winner.preference.updatedAt };
  }, [state.jobs, state.executorPreference]);
  const recordTaskModel = useCallback((thread: { workspaceId: string; id: string }, choice: Parameters<typeof conversationChoiceToSelection>[0]) => {
    if (!id) return;
    const job = state.jobs.find(j => j.scope === thread.workspaceId && j.conversation === thread.id && !j.discussion);
    if (!job) return;
    const selection = conversationChoiceToSelection(choice, catalogRef.current);
    if (!selection) return;
    const order = ++clientOrderRef.current;
    const owner = id;
    const optimistic: ModelSelectionPreference = { selection, updatedAt: Date.now(), seq: Number.MAX_SAFE_INTEGER };
    localTasksRef.current[job.id] = { preference: optimistic, order, pending: true };
    bumpModelPrefs(n => n + 1);
    modelWritesRef.current = modelWritesRef.current.then(async () => {
      const result = await selectTaskModel({ task: job.id, scope: job.scope, conversation: thread.id, selection });
      if (result?.preference) {
        serverTasksRef.current[job.id] = pickNewerModelPreference(serverTasksRef.current[job.id], result.preference)!;
      }
      if (localTasksRef.current[job.id]?.order === order) delete localTasksRef.current[job.id];
      bumpModelPrefs(n => n + 1);
    }).catch(err => {
      if (owner !== id) return;
      if (localTasksRef.current[job.id]?.order === order) delete localTasksRef.current[job.id];
      fail('任务模型选择保存失败。' + problem(err));
      bumpModelPrefs(n => n + 1);
    });
  }, [id, state.jobs, selectTaskModel]);

  return {
    entry: (
      <>
        <RobotOutlined />
        {name}
        {waiting > 0 && <small>{waiting} 待处理</small>}
      </>
    ),
    historyDisclosure,
    renderEntries: (open, compact) => <BotPicker compact={compact} grouped={!!area?.navigation} selected={viewState.discussionId}
      currentDiscussions={visible && jobsLoaded ? visibleDiscussions(state.jobs) : undefined}
      navigate={task => {
        if (!task && !discussion) return;
        setMissingTaskNotice('');
        updateViewState(prev => sidebarSelection(prev, task));
        if (task) void refresh();
      }} active={visible} name={name} waiting={waiting} open={open}
    />,
    active,
    displayInSidebar: !!area,
    open() {
      if (!id) return;
      host.setOpen(true);
      if (!area) host.setFull(true);
      else if (host.full && !active) reveal?.();
      updateViewState((prev) => ({ ...prev, active: true }));
      visit(true);
    },
    dismiss() {
      updateViewState(({ thread: _thread, entry: _entry, ...prev }) => ({ ...prev, active: false }));
    },
    async resolveTurn(thread, input) {
      const job = state.jobs.find(j => j.scope === thread.workspaceId && j.conversation === thread.id);
      if (!job) return;
      return turnModel({...input, task:job.id, conversation:thread.id, scope:thread.workspaceId, run:thread.run?.id});
    },
    taskModelPreference: resolveManagedTaskModel,
    selectTaskModel: recordTaskModel,
    separate: (workspace, id) => bindings.some((b) => b.scope === workspace && b.conversation === id),
    thread: activeThread && { ...activeThread, heading },
    threadSlot: threadSlot,
    content: !!id && opened && (
      <Assistant
        outbox={outbox}
        active={visible && host.open}
        focused={discussion}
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
        visitGoal={visitGoal}
        taskHeading={heading}
        recheckSlot={recheckSlot}
        refresh={refresh}
        onModelsChange={handleModelsChange}
        onExecutorSelect={recordExecutorModel}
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
  openTask(job?: Job, origin?: TaskOrigin): void;
  visitGoal(id: string): void;
  taskHeading: React.ReactNode;
  recheckSlot: HTMLSpanElement | null;
  refresh(): Promise<void>;
  onModelsChange(models: Model[]): void;
  onExecutorSelect(selection: Combo): void;
};

function Assistant({
  outbox,
  name,
  label,
  rename,
  active,
  focused,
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
  visitGoal,
  taskHeading,
  recheckSlot,
  refresh,
  onModelsChange,
  onExecutorSelect,
}: Props) {
  const { panelOpen, tab, goalId: viewGoal, taskId: detailTaskId, archive = false } = viewState;
  const bot = useBot();
  const {id: botId, profile, prefs, get, post, selectModel, uploadAttachment, received, operations, reconcileOperations, suffix,
    dialog: discussion, setDialog: setDiscussion} = bot;
  const setBlocked = useBotSwitchGuard();
  const ratioStorageKey=assistantRatioStorageKey(profile);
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
  const previewRequest = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => () => previewRequest.current?.abort(), [botId]);
  function showReading(p: Preview) {
    previewRequest.current?.abort();
    followed.current = pauseFollowing();
    markTail(readingTail ?? events.at(-1)?.seq ?? 0);
    openPreview(p);
  }
  const followed = useRef(false);
  const [readingTail, markTail] = useState<number>();
  const area = useContext(AssistantWorkArea);
  const reveal = area?.reveal;
  const foreground = useWindowFocus();
  const readingChat = active && !focused && foreground;
  const { showLatest, awayFromBottom, placeUnread, pauseFollowing, scroll, content, events, onScroll, resumeFollowing, failed, retry, jump, revealed, hint } =
    useAssistantFeed(state, readingChat);
  const restore = viewState.restore;
  const openFromChat = (job?: Job, message?: string) => {
    const feed = scroll.current;
    const node = message && feed?.querySelector(`[data-message-id="${CSS.escape(message)}"]`);
    if (job) openTask(job, { kind: 'chat', message, top: feed?.scrollTop ?? 0,
      offset: node && feed ? node.getBoundingClientRect().top - feed.getBoundingClientRect().top : 0 });
  };
  useLayoutEffect(() => {
    if (!restore) return;
    const consume = () => updateViewState(prev => ({ ...prev, restore: undefined }));
    if (restore.kind !== 'chat') return consume();
    pauseFollowing();
    // The host closes the side pane in its own layout pass. Measure the
    // reflowed message, not the previous split width.
    const frame = requestAnimationFrame(() => {
      consume();
      const feed = scroll.current;
      if (!feed) return;
      const node = restore.message && feed.querySelector(`[data-message-id="${CSS.escape(restore.message)}"]`);
      if (node) {
        feed.scrollTop += node.getBoundingClientRect().top - feed.getBoundingClientRect().top - restore.offset;
        onScroll();
      } else if (restore.message) void jump({ id: restore.message }, () => {});
      else feed.scrollTop = restore.top;
    });
    return () => cancelAnimationFrame(frame);
  }, [restore]);
  const { observe: observeBot, setReading } = useBotObserver();
  useLayoutEffect(() => {
    if (!botId || !jobsLoaded || !readingChat || preview || awayFromBottom) return;
    setReading(botId);
    return () => setReading('');
  }, [readingChat, botId, jobsLoaded, preview, setReading, awayFromBottom]);
  const plans = usePlans(botId, !!botId && active && (tab === 'plans' || events.some(event=>event.planIds?.length)));
  const displayedTail = events.at(-1)?.seq ?? 0;
  useLayoutEffect(() => {
    if (!botId || !jobsLoaded || !readingChat || preview) return;
    const update = () => {
      const view = scroll.current;
      if (!view?.clientHeight || !windowFocused()) return;
      if (atFeedBottom(view)) observeBot(botId, 0, displayedTail);
      else {
        const alert = events.slice().reverse().find(alertsReader);
        if (alert) observeBot(botId, alert.seq);
      }
    };
    const frame = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frame);
  }, [readingChat, botId, displayedTail, events, jobsLoaded, observeBot, preview, scroll, awayFromBottom]);
  const { marker: newOutput, count: newCount } = useNewOutput(
    profile, readingChat, jobsLoaded ? state : undefined, events, awayFromBottom || !!preview, scroll, placeUnread,
  );
  const unread = readingTail !== undefined && events.some(e => e.seq > readingTail && alertsReader(e));
  const [continuing, resume] = useState(saved.continuing);
  async function showDiscussion(message: string, title: string) {
    const item = { title };
    showReading({ message, item });
    const { signal } = previewRequest.current = new AbortController();
    try {
      const { markdown } = await get<{ markdown: string }>(
        'assistant/discussion-preview?message=' + encodeURIComponent(message), signal,
      );
      if (!signal.aborted) openPreview({ message, item: { ...item, markdown } });
    } catch (error) {
      if (!signal.aborted) openPreview({ message, item, failure: problem(error) });
    }
  }
  const closeReading = () => {
    previewRequest.current?.abort();
    openPreview(undefined);
    if (!unread) {
      markTail(undefined);
      if (followed.current) resumeFollowing();
    }
  };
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
    note = detailJob && !detailJob.conversation && taskNote(detailJob),
    names = taskWorkspaceNames(workspaces, botId);

  const assistant = models.find(
    (m) => m.chat && m.id === options.assistant?.model && m.identity === options.assistant.identity,
  );
  const executionChoice = options.executor;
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
  const discussionOptions = executor && executionChoice ? availableEfforts(executor, executionChoice) : [];
  const invalidDiscussion = !!executor && !!options.discussionEffort &&
    !discussionOptions.some(item => item.id === options.discussionEffort);
  const decision = options.assistant?.decisionEffort;
  const invalidDecision = !!botId && !!decision && !decisionOptions.some(item => item.id === decision);
  const chatError =
    (selectedModel && assistantModelIssue(selectedModel, false)) ||
    (selectedModel?.requiresConnection && !options.assistant?.connection
      ? '请重新选择此模型以绑定所需连接。' : '') ||
    (selectedModel && options.assistant?.connection && !selectedModel.executors.some(e => e.id === options.assistant?.connection)
      ? '原主聊执行器不可用，请重新选择。' : '') ||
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
    void post('discard', { id }).catch((e) => { if (!(e instanceof PendingOperation)) fail(problem(e)); });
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
  const modelWrites = useRef(Promise.resolve());
  const selectAssistant = (assistant: Combo, model: Model) => {
    fail('');
    const next = withAssistant(options, model, assistant);
    saveOptions(next);
    if (botId) modelWrites.current = modelWrites.current.then(async () => {
      await selectModel(next.assistant);
    }).catch(error => fail('后台模型选择未确认。' + problem(error)));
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
    const refreshDefault=()=>reloadCatalog(value=>value+1);
    window.addEventListener('buildr:model-default',refreshDefault);
    return ()=>window.removeEventListener('buildr:model-default',refreshDefault);
  },[]);
  useEffect(() => {
    if (!active) return;
    return observeRead('choices',signal=>get<{models:Model[]}>('assistant/choices',signal),v=>{
      const ranked = v.models.map(m => ({ ...m, executors: modelRoutes(m, m.executors) }));
      update(ranked);
      onModelsChange(ranked);
      const sharedDefault = readModelDefault();
      const recent = sharedDefault ?? readConversationModelPreference();
      configure(previous => {
        const saved=parseOptions(readOptionalPreference(prefs));
        return initialOptions(saved.assistant?previous:saved, ranked, !!botId, recent, !!sharedDefault);
      });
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
  const unknown = useSyncExternalStore(operations.subscribe, operations.snapshot);
  const receipts = useSyncExternalStore(operations.subscribe, operations.items);
  const [showReceipts, setShowReceipts] = useState(false);
  const [, tickReceipts] = useState(0);
  const banner = receiptView(receipts);
  useEffect(() => {
    if (!receipts.length) setShowReceipts(false);
    if (!active) return;
    const { next } = receiptView(receipts);
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => tickReceipts(n => n + 1), next);
    return () => clearTimeout(timer);
  }, [active, receipts, banner.count]);
  useEffect(() => {
    if (!active || !unknown.length) return;
    const controller = new AbortController();
    let timer: number;
    const check = async () => {
      await reconcileOperations(controller.signal);
      if (!controller.signal.aborted) timer = window.setTimeout(check, receiptView(operations.items()).interval);
    };
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, operations, reconcileOperations, unknown]);
  const perform = useCallback(async (fn: () => Promise<void>) => {
    if (busy || inFlight.current) return;
    inFlight.current = true;
    lock(true);
    fail('');
    try {
      await fn();
    } catch (e) {
      if (!(e instanceof PendingOperation)) fail(problem(e));
    } finally {
      inFlight.current = false;
      lock(false);
      await refresh();
    }
  }, [busy, refresh]);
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
      if(!readModelDefault()||parseOptions(readOptionalPreference(prefs)).assistant)writeOptionalPreference(prefs, JSON.stringify(options));
      markTail(undefined);
      clearSent(keepMissing);
      requestAnimationFrame(() => root.current?.querySelector('textarea')?.focus({ preventScroll: true }));
    });
  };
  const control = (item: Job, action: string, request?: string, answer?: unknown) =>
    perform(async () => {
      await post('control', { id: item.id, version: item.version, action, request, answer,
        ...(action==='assessDelivery' && {goalRevision:item.deliveryReviewRevision}),
        ...((action === 'recheck' || action === 'retryReply' || action === 'reconcileReply') && {goalRevision: item.recheckRevision}) });
    });
  const cards = pendingCards(state.jobs).filter(c => c.request.kind !== 'question');
  const [questionId, selectQuestion] = useState<string>();
  const [questionCollapsed, setQuestionCollapsed] = useState(false);
  const [questionDrafts, setQuestionDrafts] = useState<Record<string, QuestionDraft>>({});
  const questions = state.jobs.flatMap(item =>
    (item.openQuestions ?? [])
      .filter(record => record.status === 'pending' || record.status === 'unknown')
      .map(record => ({ item, record })),
  );
  const waitingQuestions = questions.filter(({ record }) => record.status === 'pending' && !unknown.includes(record.id));
  const questionIdsKey = questions.map(({ record }) => record.id).join('\0');
  useEffect(() => {
    const activeIds = new Set(questionIdsKey ? questionIdsKey.split('\0') : []);
    setQuestionDrafts(prev => pruneDrafts(prev, activeIds));
    if (!activeIds.size) setQuestionCollapsed(false);
  }, [questionIdsKey]);
  const updateQuestionDraft = useCallback(
    (id: string, updater: (prev: QuestionDraft) => QuestionDraft) => {
      setQuestionDrafts(prev => ({
        ...prev,
        [id]: updater(prev[id] ?? createQuestionDraft()),
      }));
    },
    [],
  );
  const focusQuestion = useCallback(
    (id: string) => {
      selectQuestion(id);
      setQuestionCollapsed(false);
      if (!area && (root.current?.clientWidth ?? 0) <= 680) setPanelOpen(false);
    },
    [area, setPanelOpen],
  );
  const submitQuestion = async (item: Job, record: NonNullable<Job['openQuestions']>[number], answer: unknown) => {
    if (busy || inFlight.current || operations.snapshot().includes(record.id)) return false;
    inFlight.current = true;
    lock(true);
    let succeeded = false;
    try {
      await post(
        'control',
        { id: item.id, version: item.version, action: 'reply', request: record.request.id, answer },
        record.id,
      );
      succeeded = true;
    } finally {
      try {
        await refresh();
        if (succeeded) resumeFollowing();
      } finally {
        inFlight.current = false;
        lock(false);
        setQuestionDrafts(prev =>
          prev[record.id] ? { ...prev, [record.id]: { ...prev[record.id], submitting: false } } : prev,
        );
      }
    }
    return true;
  };
  const waitingTaskCount = new Set(cards.map(card => card.item.id)).size;
  const discussions = visibleDiscussions(state.jobs);
  const openWorkspaceAddition = useContext(AppShellContext)?.openWorkspaceAddition;
  const starting = viewState.discussionId === 'new';
  const { question, editQuestion, discussionFiles, addFiles, removeFile: removeDiscussionFile, chooseScope, scope,
    quote, quoteMessage, resolvingScope, scopeWarning, restoring, missingFiles, discardMissing, storageWarning,
    clearDiscussion } = useDiscussionDraft(profile, suffix, get, workspaces, starting);
  // Pass one set of handlers to all rows. A sidebar toggle must not rebuild
  // the tooltip trees for the whole loaded message history.
  const discussMessage = useCallback((event: Message) => {
    fail('');
    quoteMessage(event);
    updateViewState(prev => ({...prev, discussionId: 'new'}));
  }, [quoteMessage, updateViewState]);
  const inspectMessageGoal = useCallback((id?: string) => {
    inspectGoal(id);
    switchTab('goals');
  }, [inspectGoal, switchTab]);
  const replyToMessage = useCallback((id: string, summary: string) => {
    void perform(async () => {
      // Quoting only supplies message context; never bind the source message's goal.
      choose(undefined);
      resume(undefined);
      refer(undefined);
      setReview(false);
      setReply({ id, summary });
      requestAnimationFrame(() => root.current?.querySelector('textarea')?.focus());
    });
  }, [perform]);
  const draftBlocked = resolvingScope || restoring || missingFiles.length > 0;
  const [temporaryChoice, chooseModel] = useState<Combo>();
  const discussionModel = discussionChoice(options, temporaryChoice);
  const selectedSpace = discussionScope(scope, botId, workspaces);
  const discussionSpaceName = resolvingScope ? '正在读取…' : !selectedSpace ? '工作空间不可用'
    : selectedSpace === botId ? '助手工作空间' : names[selectedSpace];
  const selectedDiscussion = state.jobs.find(j=>j.discussion && j.id===viewState.discussionId);
  const [draftKey, setDraftKey] = useState('');
  useEffect(() => {
    let current = true;
    setDraftKey('');
    if (starting && !resolvingScope && selectedSpace && question.trim() && unknown.some(key => key.startsWith('open:'))) {
      void openKey(selectedSpace, question, discussionFiles, quote?.id).then(key => { if (current) setDraftKey(key); });
    }
    return () => { current = false; };
  }, [starting, resolvingScope, selectedSpace, question, discussionFiles, quote?.id, unknown]);
  const openingPending = !!draftKey && unknown.includes(draftKey);
  const handoffPending = selectedDiscussion && unknown.includes(discussionKey('handoff', selectedDiscussion.id));
  const dialogPending = !!discussion && unknown.includes(discussionKey(discussion.action, discussion.job.id));
  const discussionWarning = '正在核对本次操作，请勿重复提交。';
  const startDiscussion = (entry: DiscussionEntry) => { fail(''); setDiscussion(entry); };
  const returnToChat = useCallback(() => {
    updateViewState(prev=>({...prev,discussionId:undefined}));
  },[updateViewState]);
  useEffect(()=>{
    if (!focused || discussion || settings || !active) return;
    const close = (event: KeyboardEvent) => {
      if (event.key==='Escape' && !event.defaultPrevented && !document.querySelector('.ant-modal-wrap:not([style*="display: none"]), .ant-select-open, .ant-dropdown:not(.ant-dropdown-hidden)')) returnToChat();
    };
    window.addEventListener('keydown',close);
    return ()=>window.removeEventListener('keydown',close);
  },[focused,discussion,settings,active,returnToChat]);
  const begin = () => void perform(async()=>{
    if (!starting || draftBlocked || !question.trim() || openingPending) return;
    if (!temporaryChoice && invalidDiscussion) throw Error('原讨论推理强度不可用，请重新选择。');
    if (!selectedSpace || !discussionModel?.connection || !options.assistant) throw Error('请核对讨论空间和模型。');
    const target = await openKey(selectedSpace, question, discussionFiles, quote?.id);
    if (operations.snapshot().includes(target)) return;
    for (const item of discussionFiles) await uploadAttachment(item);
    const id = crypto.randomUUID();
    const result = await post('discussion',{action:'open',id,text:question,scope:selectedSpace,replyTo:quote?.id,
      attachmentIds:discussionFiles.length ? discussionFiles.map(f=>f.id) : undefined,
      assistant:options.assistant,executor:discussionModel}, target) as {id:string};
    if (result.id !== id) throw Error('请从侧栏核对原讨论。');
    clearDiscussion();
    chooseModel(undefined);
    updateViewState(prev=>prev.discussionId==='new'?{...prev,discussionId:id}:prev);
  });
  const submitDiscussion = (value:string) => void perform(async()=>{
    if (!discussion || dialogPending) return;
    if (!assistant || chatError || (!executor && discussion.action !== 'ask')) throw Error(chatError || '请先选择助手与任务模型。');
    await post('discussion',{id:crypto.randomUUID(),text:value,action:discussion.action,
      task:discussion.job.id,version:discussion.job.version,assistant:options.assistant,executor:executionChoice}, discussionKey(discussion.action, discussion.job.id));
    setDiscussion(undefined);
    if (discussion.initial===text && value===text && !files.length && !material && !reply && !goal) draft('');
    returnToChat();
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const onDiscussionArchived = (id: string) => {
    updateViewState(prev => prev.discussionId === id ? {...prev, discussionId:undefined} : prev);
    void refresh();
  };
  const rowDiscussionActions = (job: Job, dismiss?: () => void) => (
    <DiscussionActions client={bot} job={job} busy={busy} dismiss={dismiss}
      start={entry => startDiscussion({...entry, initial:text})} archived={() => onDiscussionArchived(job.id)} />
  );
  const discussionMenu = [
    { key: 'new', label: <DiscussionLabel />, onClick: () => updateViewState(prev=>({...prev,discussionId:'new'})) },
    ...(discussions.length ? [{ type: 'divider' as const }] : []),
    ...discussions.map(item => ({
      key: item.id,
      onClick: () => openTask(item.job),
      label: <div className="bot-discussion-option">
        <DiscussionLabel title={item.title} handedOff={item.handedOff} />
        {rowDiscussionActions(item.job, () => setMenuOpen(false))}
      </div>,
    })),
  ];
  const pending = outbox.items.filter(item => !events.some(event => event.id === item.id));
  const mainHeader = (
    <header className="bot-bar">
      <div className="bot-bar-title">
        <b title={name}>{name}</b>
        {waitingQuestions.length > 0 && (
          <button
            type="button"
            className="bot-pending-pill"
            onClick={() => focusQuestion(waitingQuestions[0].record.id)}
          >
            {waitingQuestions.length} 个待回答
          </button>
        )}
      </div>
      <div className="bot-line">
        {receipts.length > 0 && <Button size="small" type="text" aria-expanded={showReceipts}
          onClick={() => setShowReceipts(value => !value)}>待核对 {receipts.length}</Button>}
        {failed && (
          <Button type="link" size="small" onClick={retry}>
            历史加载失败，重试
          </Button>
        )}
        <Dropdown trigger={['click']} placement="bottomRight" open={menuOpen} onOpenChange={setMenuOpen} menu={{items: discussionMenu, className: 'bot-discussion-menu', onClick: () => setMenuOpen(false)}}>
          <Button type="text" disabled={busy} aria-label="深度讨论" title="深度讨论" icon={<BulbOutlined aria-hidden />} />
        </Dropdown>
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
        {area?.headerAction}
      </div>
    </header>
  );
  const chatContent = (
    <div className="bot-chat-content" inert={focused}>
      <div className="bot-notices" aria-label="主聊提醒" role="region">
        {[error,state.issue,modelIssue,goalIssue].map((message,index)=>message && <Alert key={index} type="warning" message={message} />)}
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
        {banner.count > 0 && !showReceipts && <Alert type="warning" message={`${banner.count} 项操作结果尚未确认，正在核对回执，请勿重复操作。`} />}
        {showReceipts && receipts.length > 0 && <section className="bot-receipts" aria-label="待核对操作">
          <strong>结果仍未知，系统会继续核对。请勿重复提交。</strong>
          {receipts.map(item => <div key={item.id}>{item.label} · {item.registered === false ? '未找到回执' :
            item.registered === true ? '已登记，尚未确认' : '待确认'} <code>{item.id}</code></div>)}
        </section>}
        {issue && <Alert type="warning" message={issue} />}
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
      </div>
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
            .filter((event) => event.id === revealed || (inChat(event) && currentReviewNotice(event, state.jobs)))
            .map((event) => (
              <div
                key={event.id}
                data-message-id={event.id}
                className={'bubble-row ' + (event.decision && event.confirmation ? 'user' : event.role)}
              >
                {event.id === newOutput && <div className="bot-new-output" role="separator" aria-label="新消息">
                  <span>NEW</span>
                </div>}
                {event.decision && event.confirmation ? (
                  <ConfirmBubble record={event.decision} at={event.at} />
                ) : event.decision ? (
                  <QuestionSummary
                    record={
                      unknown.includes(event.decision.id) && event.decision.status === 'pending'
                        ? { ...event.decision, status: 'unknown' }
                        : event.decision
                    }
                    source={
                      state.jobs.some(j => j.id === event.task)
                        ? () => openFromChat(state.jobs.find(j => j.id === event.task), event.id)
                        : undefined
                    }
                    open={
                      event.decision.status === 'pending'
                        ? () => focusQuestion(event.decision!.id)
                        : undefined
                    }
                  />
                ) : <article className={'bot-message ' + event.role}>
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
                  {event.executionQuote && <button type="button" className="bot-quote" disabled={!state.jobs.some(j=>j.id===event.task)}
                    onClick={()=>openFromChat(state.jobs.find(j=>j.id===event.task), event.id)}>你 · 执行对话：{event.executionQuote}</button>}
                  {(event.quote || event.quoteId) && (
                    <button type="button" className="bot-quote" title="定位原消息" onClick={() => locate({ id: event.quoteId ?? '' })}>
                      你：{quoteSummary(events, event)}
                    </button>
                  )}
                  {event.role === 'assistant' && event.discussionHandoff && (
                    <div className="bot-handoff">
                      <span>来自深度讨论</span>
                      <strong>{event.discussionHandoff.title}</strong>
                      {event.discussionHandoff.truncated && <small>讨论较长，以下仅依据部分内容整理。</small>}
                    </div>
                  )}
                  {event.role === 'assistant' && event.userQuestion && (
                    <strong className="bot-user-question">{event.userQuestion === 'decision' ? '请你决定' : '请你补充'}</strong>
                  )}
                  <div className="bubble-content">
                    {event.role === 'assistant' ? <AssistantReply event={event} open={showReading} /> : event.role === 'notice' ? <span role="status">
                      {!event.confirmation && !event.planIds && !event.informational && <strong className="bot-warning">请注意：</strong>}{event.noticeSummary ?? event.text}
                      {!event.confirmation && !event.informational && (event.task && state.jobs.some(j => j.id === event.task) ? (
                        <Button type="link" size="small" onClick={() => openFromChat(state.jobs.find(j => j.id === event.task), event.id)}>查看任务</Button>
                      ) : event.goal && (
                        <Button type="link" size="small" onClick={() => { inspectGoal(event.goal); switchTab('goals'); }}>查看目标</Button>
                      ))}
                    </span> : event.text}
                  </div>
                  {event.planIds && plans.cards(event.planIds)}
                  {event.discussionHandoff && <DiscussionSummary event={event} open={showDiscussion} />}
                  {event.attachments?.length ? (
                    <MessageAttachments messageId={event.id} attachments={event.attachments} />
                  ) : (
                    event.fileName && <small>附件：{event.fileName}</small>
                  )}
                </article>}
                {event.role !== 'notice' && !event.decision && (
                  <BubbleActions
                    item={event}
                    disabled={busy || referencing}
                    discuss={discussMessage}
                    inspect={inspectMessageGoal}
                    reply={replyToMessage}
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
      {cards.length > 0 && (
        <div className="bot-requests">
          {cards.map(({item, request, key}) => (
            <div key={key}>
              <button className="bot-source" onClick={() => openFromChat(item)}>{names[item.scope]} · {item.title} ↗</button>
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
      <QuestionDock
        items={questions}
        activeId={questionId}
        onSelect={selectQuestion}
        collapsed={questionCollapsed}
        onToggleCollapsed={setQuestionCollapsed}
        drafts={questionDrafts}
        onUpdateDraft={updateQuestionDraft}
        busy={busy}
        unknownIds={unknown}
        onSubmit={submitQuestion}
      />
      <div className="bot-activity bot-activity-strip">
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
      <div
        className="bot-composer"
        onPasteCapture={(e) => {
          if (!(e.target instanceof HTMLTextAreaElement) || busy) return;
          const file = pastedDraftFile(e.clipboardData);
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
        {suggestion && (
          <Button
            className="bot-quick-model"
            type="link"
            size="small"
            disabled={busy}
            onClick={() => selectAssistant({ model: suggestion.id, identity: suggestion.identity, connection: suggestion.executors[0]?.id }, suggestion)}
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
          attachmentMenu={id => ({
            items: [{ key: 'cut', label: '剪切' }, { key: 'copy', label: '复制' }],
            onClick: ({key}) => void transferFile(id, key === 'cut'),
          })}
          input={{
            'aria-label': '给助手发消息',
            className: 'ac-message-input',
            variant: 'borderless',
            autoSize: { minRows: 2, maxRows: 9 },
            value: text,
            disabled: working || !!unrestored.length,
            onChange: (e) => draft(e.target.value),
            placeholder: job
              ? '补充要求，或说明哪里要改'
              : goal
                ? '这个目标下一步做什么？'
                : '想问什么，或想让我做什么？',
            onKeyDown: (e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            },
          }}
          access={null}
          execution={<>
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
        <ComposerFooter>
          <CacheCaption key={botId} visible={active} revision={state.activityRevision} />
        </ComposerFooter>
      </div>
    </div>
  );
  const discussionThread = (item: Job, visible: boolean, close: () => void, task = false) => item.conversation && (
    <div className="bot-focus-thread" data-discussion-history={item.discussion?.handedOff || item.archived ? true : undefined}>
      <EmbeddedConversation formatOpening={text => discussionOpening(text, task)} key={item.id} workspaceId={item.scope} id={item.conversation}
        revision={item.revision ?? ''} visible={visible} close={close} workspaces={workspaces.map(w=>({rootPath:'',...w}))}/>
    </div>
  );
  const discussionLayer = focused && (
    <div className="bot-focus-layer">
      <button type="button" tabIndex={-1} aria-label="关闭讨论遮罩" className="bot-focus-shade" onClick={returnToChat}/>
      <section className="bot-focus-sheet" role="dialog" aria-label="深度讨论">
        <DiscussionHeader job={selectedDiscussion} starting={starting} busy={busy} handoffPending={handoffPending}
          start={startDiscussion} inspect={visitGoal} close={returnToChat} archived={onDiscussionArchived} />
        {!discussion && (starting ? openingPending : handoffPending) && <Alert type="warning" message={discussionWarning}/>}
        {!discussion && (issue || error) && <Alert type="warning" message={issue || error}/>}
        {starting ? <>
          <div className="bot-focus-welcome"><BulbOutlined/><b>想专注聊点什么？</b>
            <div className="ac-welcome">
              <div className="ac-location-settings">
                <ConversationWorkspacePicker label="讨论工作空间" disabled={busy || resolvingScope}
                  workspaces={scope === botId ? [...workspaces, {id: botId, name: '助手工作空间'}] : workspaces}
                  value={scope} onChange={chooseScope} onMenuAdd={openWorkspaceAddition} />
                {resolvingScope && <small role="status">正在读取目标工作空间…</small>}
                {scopeWarning && <Alert type="warning" message={scopeWarning} />}
                {!selectedSpace && <Alert type="warning" message="原工作空间不可用，请重新选择或清空以使用助手默认工作空间。" />}
              </div>
            </div>
          </div>
          <div className="bot-composer">
            {quote && <div className="bot-line goal-reference message-preview">
              <CommentOutlined aria-hidden="true" />
              <button type="button" className="preview-text" title="定位原消息" onClick={() => {
                returnToChat();
                locate({id: quote.id});
              }}>{quote.summary}</button>
              <Button size="small" type="text" aria-label="取消讨论引用" disabled={busy}
                icon={<CloseOutlined />} onClick={() => quoteMessage()} />
            </div>}
            {storageWarning && <Alert type="warning" message={storageWarning}/>}
            {restoring && <div role="status">正在恢复讨论附件…</div>}
            {!!missingFiles.length && <Alert type="warning" message={`附件未恢复：${missingFiles.map(f=>f.name).join('、')}。请移除后重新添加。`}
              action={<Button size="small" onClick={discardMissing}>移除未恢复附件</Button>}/>}
            <ConversationComposer images={discussionFiles} materialDisabled={busy || restoring} addDisabled={busy || restoring} attachmentAccept={assistantAttachmentAccept}
              onAdd={async added=>{
                const issue=imageSelectionError([...discussionFiles.map(f=>f.file),...added],0);
                if(issue) return fail(issue);
                await addFiles(added.map(file=>({file,id:crypto.randomUUID(),name:file.name,size:file.size,mimeType:attachmentMimeType(file)})));
              }} onRemove={removeDiscussionFile} onBlocked={()=>fail('发送中，请稍候。')}
              input={{autoFocus:true,className:'ac-message-input','aria-label':'讨论问题',variant:'borderless',autoSize:{minRows:2,maxRows:9},disabled:busy,
                placeholder:'想深入聊什么？',value:question,onChange:e=>editQuestion(e.target.value),onKeyDown:e=>{
                  if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();begin();}
                }}} access={null} execution={<>
                  <ModelChoice execution composer models={models} value={discussionModel} busy={busy || !loaded} select={chooseModel}/>
                  <Button type="primary" shape="circle" icon={<ArrowUpOutlined/>} aria-label="开始讨论" loading={busy}
                    disabled={draftBlocked || !selectedSpace || !question.trim() || !loaded || openingPending} onClick={begin}/>
                </>}/>
            <ComposerFooter location={<span>
              <span className="ac-workspace-prefix">所属工作空间：</span>
              <span className="bot-discussion-space" title={discussionSpaceName}>{discussionSpaceName}</span>
            </span>}>
              <UsageFooter cacheLabel="—" cacheDetails="讨论开始后，收到原生缓存报告时显示命中率。"
                contextDetails="讨论开始后，收到上下文报告时显示窗口用量。" />
            </ComposerFooter>
          </div>
        </> : selectedDiscussion?.conversation ? discussionThread(selectedDiscussion, active, returnToChat) : <div role="status" className="bot-focus-welcome">{selectedDiscussion?.detail || (!selectedDiscussion && jobsLoaded && !busy ? '正在读取讨论，请稍候。' : '正在准备讨论…')}</div>}
        {selectedDiscussion?.discussion?.handedOff && <small className="bot-muted">已交给助手执行，本次讨论仅供回顾</small>}
      </section>
    </div>
  );
  const mainPane = (
    <section className="bot-main">
      {mainHeader}
      {plans.drawer}
      <div className="bot-focus-host">
        {chatContent}
        {discussionLayer}
      </div>
    </section>
  );

  const workbenchTitle = name;
  const panelVisible = area ? area.assistantTabSelected && area.open : active && panelOpen;
  const taskPane = (
      <div className="bot-workbench-body" hidden={tab !== 'tasks'} role="tabpanel" aria-label="任务">
        {/* 任务列表 */}
        <div className="bot-tasks-list-view" hidden={!!detailTaskId}>
          {waitingQuestions.length > 0 && <section className="decision-list" aria-label="待回答问题">
            {waitingQuestions.map(({item,record}) => <button key={record.id} onClick={() => focusQuestion(record.id)}>
              <span>{item.title} · {promptOf(record)}</span>查看并回答</button>)}
          </section>}
          <TaskSessions visible={panelVisible && tab === 'tasks' && !detailTaskId}
            discussionActions={rowDiscussionActions}
            jobs={state.jobs} names={names}
            archive={archive} setArchive={setArchive} restore={restore} open={openTask} inspect={visitGoal}
            busy={busy} control={control} locate={id => locate({ id })}
            notice={(issue || missingTaskNotice) && <Alert className="bot-task-notice" type="info" showIcon closable
              message={issue || missingTaskNotice} onClose={() => issue ? fail('') : clearMissingTaskNotice()} />}
          />
        </div>
        <div className="bot-task-detail-view" hidden={!detailTaskId}>
          {(!detailJob?.conversation || detailJob.discussion) && <div className="bot-task-detail-head">{taskHeading}</div>}
          {detailJob?.discussion && <DiscussionHeader task job={detailJob} starting={false} busy={busy}
            handoffPending={unknown.includes(discussionKey('handoff', detailJob.id))}
            start={startDiscussion} inspect={visitGoal} archived={onDiscussionArchived} />}
          {/* The conversation host renders the heading, but the assistant owns the operation lock. */}
          {recheckSlot && detailJob?.deliveryReviewRevision != null && createPortal(
            <Button size="small" disabled={busy} onClick={() => control(detailJob, 'assessDelivery')}>核对交付</Button>,recheckSlot)}
          {recheckSlot && detailJob && taskActions(detailJob).recheck && createPortal(
            <>
              {detailJob.replyRecovery==='match' ? <Button size="small" disabled={busy} onClick={() => control(detailJob, 'reconcileReply')}>关联已有答复</Button> :
               (detailJob.replyIssue || detailJob.replyRecovery==='write') && <Button size="small" disabled={busy} onClick={() => control(detailJob, 'retryReply')}>重新整理答复</Button>}
              <Button size="small" disabled={busy} onClick={() => control(detailJob, 'recheck')}>重新复核</Button>
            </>,
            recheckSlot,
          )}
          {issue && !discussion && <Alert type="warning" message={issue} />}
          {detailJob && <TaskNotice job={detailJob} busy={busy} control={control} />}
          {detailJob?.idleReview && !detailJob.archived && !taskActions(detailJob).recheck && (
            <Alert className="bot-task-notice" type="info" message={detailJob.phase === 'checking' ? '正在核对会话归档条件。' : '暂未归档，请查看复核结果。'} />
          )}
          <div className="bot-task-detail-content">
            {detailTaskId && !detailJob && !jobsLoaded && (
              <div className="bot-task-thread-fallback" role="status">
                正在读取任务…
              </div>
            )}
            {detailJob && !detailJob.conversation && (
              <div className="bot-goals bot-task-no-thread">
                {!detailJob.discussion && detailJob.sources?.length !== 0 &&
                  <TaskSource key={detailJob.id} id={detailJob.id} locate={id => locate({ id })} />}
                {note && <p>{note}</p>}
                {!note && !detailJob.result && <p className="bot-muted">{detailJob.discussion ? '正在准备讨论，接入后会自动显示对话。' : '该任务暂未绑定执行对话。'}</p>}
                {detailJob.result && (
                  <details open>
                    <summary>执行方原始答复</summary>
                    <WorkbenchMarkdown text={detailJob.result} />
                  </details>
                )}
                <EngineeringEvidence links={detailJob.links} names={names} onOpen={() => setPanelOpen(false)} />
              </div>
            )}
            {detailJob?.discussion && detailJob.conversation && viewState.discussionId !== detailJob.id &&
              discussionThread(detailJob, panelVisible && tab === 'tasks', () => openTask(undefined), true)}
            {detailJob?.discussion?.handedOff && <small className="bot-muted bot-task-review-note">已交给助手执行，本次讨论仅供回顾</small>}
            {/* Keep the portal host DOM node stable while inside the assistant workbench. */}
            <div
              ref={onThreadSlotChange}
              className="bot-task-thread-slot"
              data-task-execution={detailJob?.conversation && !detailJob.discussion ? true : undefined}
              hidden={!detailJob?.conversation || !!detailJob.discussion}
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
          onClick={() => { if (waitingQuestions.length) openTask(undefined); switchTab('tasks'); }}
        >
          任务
          {waitingQuestions.length > 0 && <small>待回答 {waitingQuestions.length}</small>}
          {waitingTaskCount > 0 && <small>{waitingTaskCount}</small>}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'plans'} onClick={() => switchTab('plans')}>计划</button>
      </div></>}
      {tab === 'plans' && <div className="bot-workbench-body" role="tabpanel" aria-label="计划">{plans.list}</div>}
      <div className="bot-workbench-body" hidden={tab !== 'goals'} role="tabpanel" aria-label="目标">
        <GoalPanel
          visible={panelVisible && tab === 'goals'}
          jump={id => locate({ id })}
          busy={busy}
          setReferencing={setReferencing}
          id={viewGoal}
          inspect={inspectGoal}
          jobs={state.jobs}
          messages={events}
          restore={restore}
          open={openTask}
          workspaces={workspaces}
          target={(next, materialId, linkText) => {
            if (materialId && files.length) return fail('请先移除待发送附件。');
            select(next);
            resume(undefined);
            setReview(false);
            if (linkText) draft(current => current ? `${current}\n${linkText}` : linkText);
            refer(materialId);
            if (!area && viewGoal && (root.current?.clientWidth ?? 0) <= 680) setPanelOpen(false);
            requestAnimationFrame(() => root.current?.querySelector('textarea')?.focus());
          }}
          onUpdated={(next) => {
            if (next.id === goal?.id) select(['active', 'todo'].includes(next.status) ? next : undefined);
          }}
        />
      </div>
      {taskPane}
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
        <div className="bot-primary">{mainPane}</div>
        {area.target && createPortal(workbenchPane, area.target)}
      </> : <ResizablePanels
        className="bot-split"
        direction="horizontal"
        initialRatio={ASSISTANT_DEFAULT_RATIO}
        minFirst={300}
        minSecond={300}
        secondHidden={!panelOpen}
        storageKey={ratioStorageKey}
        separatorLabel="调整助手与目标宽度"
        first={mainPane}
        second={workbenchPane}
      />}
      {discussion && <DiscussionDialog entry={discussion} busy={busy}
        blocked={dialogPending} error={dialogPending ? discussionWarning : issue}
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
            {assistant && options.assistant && (decisionOptions.length > 0 || invalidDecision) && (
              <EffortSetting label="决策推理强度" follow="跟随答复" efforts={decisionOptions}
                disabled={busy || !settingsReady} value={decision} onChange={decisionEffort => {
                  if (options.assistant) selectAssistant({ ...options.assistant, decisionEffort }, assistant);
                }} />
            )}
            {chatError && <Alert type="warning" message={chatError} />}
          </section>
          <section>
            <strong>讨论与任务模型</strong>
            <p>新讨论和新任务共用模型。模型栏中的推理强度用于新任务，包括从讨论交办的新任务。历史任务续办时，按此处配置与任务内手动选择中更晚的一次选模（不切换运行中的轮次）。</p>
            <div className="bot-execution">
              <ModelChoice
                execution
                busy={busy || !settingsReady}
                models={models}
                value={executionChoice}
                select={(next, model) => {
                  fail('');
                  const updated = withExecutor(options, model, next);
                  saveOptions(updated);
                  if (updated.executor) onExecutorSelect(updated.executor);
                }}
              />
            </div>
            {(discussionOptions.length > 0 || invalidDiscussion) && (
              <EffortSetting label="深度讨论推理强度" follow="跟随任务" efforts={discussionOptions}
                disabled={busy || !settingsReady} value={options.discussionEffort}
                onChange={discussionEffort => saveOptions({ ...options, discussionEffort })} />
            )}
            {invalidDiscussion && <Alert type="warning" message="原讨论推理强度不可用，请重新选择。" />}
            {!executor && <Alert type="warning" message="当前讨论与任务模型没有可用的执行器，请检查连接或重新选择。仍可使用主聊。" />}
          </section>
          <DeleteAssistant id={botId} name={name} retire={bot.retire}/>
        </div>
      </Drawer>
    </div>
  );
}

function quoteSummary(events: readonly {id:string;text:string;reference?:{text:string};fileName?:string}[], event:{quoteId?:string;quote?:string}) {
  const source = events.find(m=>m.id===event.quoteId);
  const text = event.quote || source?.text.slice(0,160) || source?.fileName || '查看原消息';
  return source?.reference?.text ? `${text} · ${source.reference.text.slice(0,80)}` : text;
}
