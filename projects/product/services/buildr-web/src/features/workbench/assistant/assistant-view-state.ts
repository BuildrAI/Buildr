import { readOptionalPreference, writeOptionalPreference } from '../../../lib/optional-preferences.ts';
import type { Job, Message } from './api';
const initials = new Intl.Segmenter(undefined, {granularity: 'grapheme'});
export function assistantInitial(name: string) {
  const characters = initials.segment(name.trim())[Symbol.iterator]();
  const first = characters.next().value?.segment;
  return first ? first + (characters.next().value?.segment ?? '') : '助手';
}

export type AssistantWorkbenchTab = 'goals' | 'tasks' | 'plans';

export type AssistantThreadRef = {
  workspaceId: string;
  conversationId: string;
};

export type TaskOrigin =
  | { kind: 'tasks'; archive: boolean; top: number }
  | { kind: 'chat'; message?: string; offset: number; top: number }
  | { kind: 'goals'; anchor: string; pinned: boolean; peekTop?: number; offset: number; top: number }
  | { kind: 'detail'; goal: string; tab: string; inner: number; top: number };

export function taskNavigation(origin?: TaskOrigin) {
  const labels = { tasks: '返回任务列表', chat: '返回主聊', goals: '返回目标列表', detail: '返回目标详情' };
  const kind = origin?.kind ?? 'tasks';
  return { label: labels[kind], shortcut: kind !== 'tasks' };
}

export type AssistantViewState = {
  // Ephemeral: session storage deliberately omits both fields.
  entry?: { profile: string; task: string; scope: string; origin: TaskOrigin };
  restore?: TaskOrigin;
  active: boolean;
  panelOpen: boolean;
  tab: AssistantWorkbenchTab;
  goalId?: string;
  discussionId?: string;
  taskId?: string;
  archive?: boolean;
  thread?: AssistantThreadRef;
};

export function currentOrigin(view: AssistantViewState, profile: string, job?: AssistantJobRef) {
  const entry = view.entry;
  if (entry && job && entry.profile === profile && entry.task === job.id && entry.scope === job.scope) return entry.origin;
}

export function leaveTask(view: AssistantViewState, archived: boolean, restore?: TaskOrigin): AssistantViewState {
  const { taskId, thread, entry, ...rest } = view;
  const goals = restore?.kind === 'goals' || restore?.kind === 'detail';
  return { ...rest, restore, tab: goals ? 'goals' : 'tasks', panelOpen: restore?.kind !== 'chat',
    goalId: goals ? restore.kind === 'detail' ? restore.goal : undefined : view.goalId,
    archive: restore?.kind === 'tasks' ? restore.archive : archived };
}

export type AssistantJobRef = {
  id: string;
  scope: string;
  conversation?: string;
  discussion?: Job['discussion'];
  archived?: boolean;
};

export const ASSISTANT_DEFAULT_RATIO = 0.46;

export function assistantViewStorageKey(profile: string | null | undefined): string {
  return 'buildr.assistant.view:' + (profile || 'local');
}

export function assistantRatioStorageKey(profile: string | null | undefined): string {
  return 'buildr.assistant.layout.ratio:' + (profile || 'local');
}

export function defaultAssistantViewState(panelOpen = true): AssistantViewState {
  return {
    active: false,
    panelOpen,
    tab: 'goals',
  };
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function parseThread(value: unknown): AssistantThreadRef | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Record<string, unknown>;
  const workspaceId = nonEmptyString(candidate.workspaceId);
  const conversationId = nonEmptyString(candidate.conversationId);
  return workspaceId && conversationId ? { workspaceId, conversationId } : undefined;
}

export function parseAssistantViewState(
  raw: string | null | undefined,
  fallbackPanelOpen = true,
): { state: AssistantViewState; persisted: boolean } {
  if (!raw) return { state: defaultAssistantViewState(fallbackPanelOpen), persisted: false };
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') {
      return { state: defaultAssistantViewState(fallbackPanelOpen), persisted: false };
    }
    const tab: AssistantWorkbenchTab = parsed.tab === 'plans' ? 'plans' : parsed.tab === 'tasks' ? 'tasks' : 'goals';
    const taskId = nonEmptyString(parsed.taskId);
    const goalId = nonEmptyString(parsed.goalId);
    const thread = taskId ? parseThread(parsed.thread) : undefined;
    return {
      state: {
        active: parsed.active === true,
        panelOpen: typeof parsed.panelOpen === 'boolean' ? parsed.panelOpen : fallbackPanelOpen,
        tab,
        ...(nonEmptyString(parsed.discussionId) ? {discussionId:nonEmptyString(parsed.discussionId)} : {}),
        ...(goalId ? { goalId } : {}),
        ...(taskId ? { taskId } : {}),
        ...(parsed.archive === true ? { archive: true } : {}),
        ...(thread ? { thread } : {}),
      },
      persisted: true,
    };
  } catch {
    return { state: defaultAssistantViewState(fallbackPanelOpen), persisted: false };
  }
}

export function serializeAssistantViewState(state: AssistantViewState): string {
  const payload: AssistantViewState = {
    active: state.active,
    panelOpen: state.panelOpen,
    tab: state.tab,
    ...(state.discussionId && state.discussionId !== 'new' ? {discussionId:state.discussionId} : {}),
    ...(state.goalId ? { goalId: state.goalId } : {}),
    ...(state.taskId ? { taskId: state.taskId } : {}),
    ...(state.archive ? { archive: true } : {}),
    ...(state.taskId && state.thread ? { thread: state.thread } : {}),
  };
  return JSON.stringify(payload);
}

export function readAssistantViewState(
  storage: Pick<Storage, 'getItem'> | undefined,
  profile: string | null | undefined,
  fallbackPanelOpen = true,
): { state: AssistantViewState; persisted: boolean } {
  if (!storage) return { state: defaultAssistantViewState(fallbackPanelOpen), persisted: false };
  try {
    return parseAssistantViewState(storage.getItem(assistantViewStorageKey(profile)), fallbackPanelOpen);
  } catch {
    return { state: defaultAssistantViewState(fallbackPanelOpen), persisted: false };
  }
}

export function writeAssistantViewState(
  storage: Pick<Storage, 'setItem'> | undefined,
  profile: string | null | undefined,
  state: AssistantViewState,
): void {
  if (!storage) return;
  try {
    storage.setItem(assistantViewStorageKey(profile), serializeAssistantViewState(state));
  } catch {
    /* Storage may be unavailable or full; in-memory state stays usable. */
  }
}

/**
 * Reconcile a restored task selection once the authoritative job list has loaded.
 * If the previously opened task no longer exists, stay inside the assistant workbench
 * on the tasks list rather than leaving the assistant surface.
 */
export function reconcileRestoredTaskSelection(
  state: AssistantViewState,
  jobs: AssistantJobRef[],
  jobsLoaded: boolean,
): { next: AssistantViewState; missingTask: boolean } {
  if (!jobsLoaded || !state.taskId) return { next: state, missingTask: false };
  const matched = jobs.find((job) => job.id === state.taskId);
  if (!matched) {
    const { taskId: _taskId, thread: _thread, entry: _entry, ...rest } = state;
    return { next: rest, missingTask: true };
  }
  // Discussions render the original embedded conversation, never the execution portal.
  const desiredThread = !matched.discussion && matched.conversation
    ? { workspaceId: matched.scope, conversationId: matched.conversation }
    : undefined;
  const sameThread =
    desiredThread?.workspaceId === state.thread?.workspaceId &&
    desiredThread?.conversationId === state.thread?.conversationId;
  if (sameThread) return { next: state, missingTask: false };
  const { thread: _old, ...rest } = state;
  return {
    next: desiredThread ? { ...rest, thread: desiredThread } : rest,
    missingTask: false,
  };
}

export type DiscussionRow = { id: string; title: string; handedOff?: boolean };

// Directory snapshots already arrive newest first. Keep that order within each group.
export function byHandoff(a: DiscussionRow, b: DiscussionRow) {
  return Number(!!a.handedOff) - Number(!!b.handedOff);
}

export function visibleDiscussions(jobs: Job[]) {
  return jobs.filter(job => job.discussion && !job.archived && !job.cancelled)
    .map(job => ({ id:job.id, title:job.title, handedOff:!!job.discussion?.handedOff, job }))
    .sort((a, b) => byHandoff(a, b) || b.job.updated - a.job.updated);
}

export function taskWorkspaceNames(workspaces: {id: string; name: string}[], botId: string): Record<string, string> {
  const names = Object.fromEntries(workspaces.filter(w => w.name.trim() && w.name !== w.id).map(w => [w.id, w.name]));
  if (botId) names[botId] = '助手工作空间';
  return names;
}

function taskPriority(job: Job) {
  if (job.cancelled || job.replacedBy || job.phase === 'cancelled') return 7;
  if (job.discussion?.handedOff) return 5;
  if (job.stopping) return 2;
  if (job.paused) return 4;
  if (job.requests?.length || job.phase === 'waiting') return 0;
  switch (job.phase) {
    case 'running': case 'sending': case 'checking': return 1;
    case 'queued': return 2;
    case 'restored': return 4;
    case 'delivered': return 6;
    default: return 3; // blocked, unknown or an unrecognized state needing review
  }
}

// Stable sort retains creation order when only progress or timestamps change.
export function taskGroups(jobs: Job[], workspace?: string | null) {
  const active: Job[] = [], archived: Job[] = [];
  for (const job of jobs) {
    if (workspace && job.scope !== workspace) continue;
    (job.archived ? archived : active).push(job);
  }
  active.sort((a, b) => taskPriority(a) - taskPriority(b));
  return { active, archived };
}

export function goalJobs(jobs: Job[], goal: string) {
  const rows = jobs.filter(job => job.goal === goal);
  let latest: Job | undefined;
  const executions = rows.filter(job => !job.discussion);
  for (const job of executions) {
    if (!job.archived && (!latest || job.updated > latest.updated)) latest = job;
  }
  return { rows, executions, latest };
}

function hasReviewReply(job: Job) {
  return job.phase === 'blocked' && !!job.executionCompleted && !!job.summaryMessage &&
    !!job.conversation && !job.reviewInterrupted && !job.reviewIssue && !job.paused && !job.stopping && !job.archived;
}

export function taskNotice(job: Job) {
  const actions = taskActions(job);
  // The heading already owns the action and the review explanation. Do
  // not filter unrelated alerts by text (including unknown send results).
  if (actions.recheck && job.phase === 'blocked' && job.executionCompleted && !job.requests.length &&
      (job.reviewInterrupted || job.reviewIssue || (job.run && job.reviewBlockedRun === job.run))) return;
  const note = job.conversation && taskNote(job);
  const paused = job.paused && !job.archived && !job.cancelled && !job.stopping;
  const completed = job.executionCompleted && !job.archived && !hasReviewReply(job) && !actions.recheck;
  if (note || paused || completed) return { actions, note, paused, completed };
}

// A dispatch note can be the reply itself or its trailing excerpt, not a second diagnostic.
export function taskNote(job: Job) {
  if (hasReviewReply(job)) return;
  const note = job.detail?.trim();
  if (!note || job.result?.trim().endsWith(note)) return;
  if (!job.conversation) return note;
  if (job.stopping || ['blocked', 'unknown', 'cancelled'].includes(job.phase) ||
      (job.phase === 'waiting' && !job.requests.length)) return note;
}

// Visibility only. The control endpoint still checks the job version and live conversation.
export function taskActions(job: Job) {
  const active = !job.archived && !job.stopping;
  const manage = active && !job.discussion && !job.cancelled && !job.replacedBy;
  const follow = manage && job.phase !== 'sending';
  const ongoing = ['queued', 'running', 'waiting', 'checking'].includes(job.phase);
  return {
    recheck: manage && !job.paused && !!job.canRecheck,
    pause: follow && ongoing && !job.paused,
    resume: follow && !!job.paused,
    archive: active && !job.requests.length && ['blocked', 'cancelled', 'delivered', 'restored'].includes(job.phase),
    cancel: follow && (ongoing || (job.phase === 'blocked' && !job.executionCompleted)),
  };
}

export function discussionActions(job: Job) {
  const actions: { key: 'ask' | 'handoff' | 'archive'; label: string }[] = [];
  if (!job.discussion || job.archived || job.cancelled || job.stopping || !job.conversation) return actions;
  if (!job.paused) {
    actions.push({key: 'ask', label: '在主聊提问'});
    if (!job.discussion.handedOff && job.phase === 'restored' && !job.requests.length)
      actions.push({key: 'handoff', label: '交给助手执行'});
  }
  if (!job.discussion.handedOff && taskActions(job).archive) actions.push({key: 'archive', label: '结束讨论'});
  return actions;
}

export function discussionHeaderState(job?: Job) {
  const handedOff = !!job?.discussion?.handedOff;
  const status = job?.archived ? '已归档' : handedOff ? '已交办' :
    job?.requests.length ? '待处理' : job?.phase === 'running' ? '讨论中' : undefined;
  const actions = job ? discussionActions(job) : [];
  // Keep the toolbar stable during a turn without granting any extra actions.
  const waiting = !!job?.discussion && !!job.conversation && !job.archived && !job.cancelled && !job.stopping &&
    (job.phase === 'running' || !!job.requests.length);
  return {
    status,
    showGoal: handedOff && !!job?.goal,
    archive: actions.some(a => a.key === 'archive') ? 'ready' : waiting && !handedOff ? 'disabled' : 'hidden',
    handoff: actions.some(a => a.key === 'handoff') ? 'ready' : waiting && !handedOff && !job?.paused ? 'disabled' : 'hidden',
  };
}

export type ReviewStateSummary = {
  kind: 'checking' | 'interrupted' | 'waiting' | 'blocked' | 'none';
  label: string;
  detail?: string;
};

type ReviewJobLike = Pick<Job, 'phase' | 'archived' | 'cancelled' | 'replacedBy' | 'paused' | 'stopping' | 'executionCompleted' | 'run' | 'reviewBlockedRun' | 'reviewBlocked' | 'reviewInterrupted' | 'reviewFailure' | 'reviewIssue' | 'replyIssue'>;

export function reviewState(job: ReviewJobLike): ReviewStateSummary {
  if (job.phase === 'checking') return { kind: 'checking', label: '核对中' };
  if (job.phase !== 'blocked') return { kind: 'none', label: '' };
  if (job.reviewInterrupted) {
    const label = job.reviewFailure === 'timeout' ? '核对超时'
      : job.reviewFailure === 'cancelled' ? '核对已中止'
      : job.reviewFailure === 'unconfirmed' ? '核对结果未确认'
      : job.reviewFailure === 'incomplete' ? '核对未完成'
      : '核对中断';
    const detail = job.reviewFailure === 'incomplete'
      ? '复核未能完成，原执行未受影响，回报已保留，可在任务详情重新复核。'
      : label + '，原回报已保留，可在任务详情重新复核。';
    return { kind: 'interrupted', label, detail };
  }
  if (job.reviewIssue) {
    return { kind: 'waiting', label: '等待核对', detail: job.reviewIssue.reason };
  }
  if (job.replyIssue && !job.reviewBlocked) {
    return { kind: 'waiting', label: '答复待整理', detail: '复核已完成，答复暂未整理，原回报已保留，可在任务详情重新整理答复。' };
  }
  const outcome = job.reviewBlocked ?? (job.executionCompleted && job.run && job.reviewBlockedRun === job.run ? { kind: 'blocked' as const, summary: '' } : undefined);
  if (outcome) {
    const label = job.reviewBlocked?.resumeCondition?.kind === 'desktop-ready' ? '等待新版桌面端' : outcome.kind === 'decision'
      ? '已核对 · 待决定'
      : outcome.kind === 'verification'
        ? '已核对 · 待补充验证'
        : outcome.kind === 'external'
          ? '已核对 · 待外部条件'
          : '已核对受阻';
    const parts = [
      'resumeCondition' in outcome && outcome.resumeCondition?.summary ? `恢复条件：${outcome.resumeCondition.summary}` :
        outcome.kind === 'decision' ? '请在主聊答复待决定事项。' : '请查看任务详情，补充依据后重新复核。',
      'missingRequired' in outcome && outcome.missingRequired?.length ? `待补充：${outcome.missingRequired.join('、')}` : '',
    ].filter(Boolean);
    return { kind: 'blocked', label, ...(parts.length ? { detail: parts.join('\n') } : {}) };
  }
  return { kind: 'waiting', label: '等待核对' };
}

export function goalNeedsCheck(jobs: readonly { phase: string; archived?: boolean; cancelled?: boolean; replacedBy?: string; paused?: boolean; stopping?: unknown }[]) {
  const current = jobs.filter(j => !j.archived && !j.cancelled && !j.replacedBy);
  return current.some(j => j.phase === 'blocked' && !j.paused) &&
    current.every(j => !j.stopping && ['blocked', 'delivered', 'restored'].includes(j.phase));
}

export function goalReviewNeedsUser(jobs: readonly ReviewJobLike[]): boolean {
  if (!goalNeedsCheck(jobs)) return false;
  return jobs.some(j => !j.archived && !j.cancelled && !j.replacedBy && j.phase === 'blocked' && !j.paused &&
    j.reviewBlocked?.kind === 'decision');
}

export function goalReviewStatus(jobs: readonly ReviewJobLike[]): ReviewStateSummary | undefined {
  if (!goalNeedsCheck(jobs)) return undefined;
  const blocked = jobs.filter(j => !j.archived && !j.cancelled && !j.replacedBy && j.phase === 'blocked' && !j.paused);
  const decision = blocked.find(j => j.reviewBlocked?.kind === 'decision');
  if (decision) return reviewState(decision);
  const states = blocked.map(reviewState);
  return states.find(s => s.kind === 'interrupted')
    ?? states.find(s => s.kind === 'waiting')
    ?? states.find(s => s.kind === 'blocked')
    ?? { kind: 'waiting', label: '等待核对' };
}

// The original decision remains actionable. Never substitute a neighbouring reply.
export function blockedReview(goal: {id: string; revision: number; attention?: {kind: string} | null}, job: Job | undefined, messages: Message[]) {
  if (!goal.attention && job?.goal === goal.id && job.phase === 'blocked' && job.executionCompleted &&
      job.reviewBlocked?.assignmentOnly && job.reviewBlocked.run === job.run && job.goalRevision === goal.revision)
    return job.reviewBlocked.summary;
  if (goal.attention?.kind !== 'decision' || !job?.executionCompleted || job.phase !== 'blocked' ||
      !job.summaryMessage || job.goal !== goal.id || job.goalRevision !== goal.revision) return;
  return messages.find(m => m.id === job.summaryMessage && m.role === 'assistant' &&
    m.goal === goal.id && m.task === job.id)?.text;
}

// Requests are a live projection, not additional timeline events.
export function pendingCards(jobs: Job[]) {
  const cards = new Map<string, {item: Job; request: Job['requests'][number]}>();
  for (const item of jobs) {
    if (item.archived || item.replacedBy || item.cancelled) continue;
    for (const request of item.requests) {
      if (request.workspaceId !== item.scope || request.conversationId !== item.conversation) continue;
      const identity = JSON.stringify([item.id, item.scope, item.conversation, request.runId,
        request.participantId, request.generation, request.id]);
      cards.set(identity, {item, request});
    }
  }
  return [...cards].map(([identity, {item, request}]) => ({item, request,
    key: JSON.stringify([identity, request.kind, request.title, request.description, request.questions, request.options]),
  }));
}

// Resolve the thread only from the destination assistant's own jobs snapshot.
export function sidebarSelection(state: AssistantViewState, discussionId?: string): AssistantViewState {
  const next = discussionId && discussionId === state.taskId ? leaveTask(state, !!state.archive) : state;
  return { ...next, active: true, discussionId };
}

export function sidebarDisclosure(profile: string, section: string, choices: Map<string, boolean>,
  remember: (update: (current: Map<string, boolean>) => Map<string, boolean>) => void) {
  const key = `buildr.sidebar:${encodeURIComponent(profile)}:${section}`;
  const expanded = choices.get(key) ?? (readOptionalPreference(key) !== 'closed');
  return { expanded, toggle() {
    remember(previous => new Map(previous).set(key, !expanded));
    writeOptionalPreference(key, expanded ? 'closed' : 'open');
  }};
}

export function discussionWorkspaceKey(profile: string) {
  return 'buildr.assistant.discussion-workspace:' + profile;
}

export function blankDiscussionWorkspace(remembered: string | null, workspaces: readonly {id: string}[]) {
  return workspaces.find(w => w.id === remembered && w.id !== '@default')?.id;
}

export function discussionWorkspace(ids?: readonly string[]) {
  // Count the goal's full membership before considering local availability.
  return ids?.length === 1 ? ids[0] : undefined;
}

export function discussionScope(selection: string | undefined, botId: string, workspaces: readonly {id: string}[]) {
  if (selection === undefined || selection === botId) return botId;
  return workspaces.find(w => w.id === selection)?.id;
}

// Read the workbench opening envelope only; leave the original message intact.
export function discussionOpening(text: string, task = false) {
  const marker = '\n\n讨论问题：\n';
  if (!text.startsWith('【Buildr 深度讨论】')) return;
  const boundary = text.indexOf(marker);
  if (boundary < 0) return;
  const body = text.slice(boundary + marker.length);
  if (body.trim()) return { body, note: task ? '' : text.slice(0, boundary) };
}

export function headingTone(job: Job, status: string, review?: ReviewStateSummary) {
  if (status === 'archived' || (status === 'delivered' && job.delivery !== 'ready') ||
      (status === 'running' && job.conversation)) return 'hidden';
  if (status === 'waiting') return 'attention';
  if (status === 'checking' || review?.kind === 'waiting') return 'quiet';
  return 'normal';
}
