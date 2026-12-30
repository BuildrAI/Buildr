import { afterStop } from './assistant-cancel-cleanup.ts';
import { discuss, type DiscussionAction } from './assistant-discussion.ts';
import { startSlots, blocksGoal, type DiscussionEvidence } from '../domain/assistant.ts';
import { assistantWindows } from './assistant-window.ts';
import { generationPolicy, validateAttachmentBytes, attachmentLimits } from '@buildr-ai/buildr-harness';
import { workTaskId } from './development-workbench.ts';
import { randomUUID } from 'node:crypto';
import type { AssistantPort, Incoming, Goals, Job } from './assistant-contract.ts';
import { activityPriority, chatIssue, diagnostic, incoming, modelBudget, promptReserve, requireThat } from './assistant-contract.ts';
import { assistantStore } from '../persistence/assistant-store.ts';
import { planBatch } from './assistant-planner.ts';
import { bindDirectory } from './assistant-routing.ts';
import { advance } from './assistant-execution.ts';

export type AssistantAction = {
  action: 'recheck' | 'pause' | 'resume' | 'cancel' | 'archive' | 'reply';
  id: string;
  version: number;
  request?: string;
  answer?: unknown;
};
export function createAssistant(...args: Parameters<typeof assistantCore>) {
  return assistantCore(...args).app;
}

export function assistantCore(
  root: () => string,
  goals: Goals,
  scopes: () => string[],
  connect: () => Promise<AssistantPort>,
  names: () => Record<string, string> = () => ({}),
  descriptions: () => Record<string, string> = () => ({}),
) {
  const store = assistantStore(root);
  const windows = assistantWindows(store);
  const active = new Map<symbol, typeof activityPriority[number]>();
  const listeners = new Set<() => void>();
  let activityRevision = randomUUID();
  function changed() {
    activityRevision = randomUUID();
    for (const wake of listeners) wake();
  }
  async function waitForActivity(revision: string, signal: AbortSignal) {
    if (revision === activityRevision && !signal.aborted && !stopped) {
      await new Promise<void>(resolve => {
        const wake = () => {
          clearTimeout(timeout);
          listeners.delete(wake);
          signal.removeEventListener('abort', wake);
          resolve();
        };
        const timeout = setTimeout(wake, 1800);
        listeners.add(wake);
        signal.addEventListener('abort', wake, { once: true });
      });
    }
    return { changed: activityRevision !== revision };
  }
  function activity(phase: typeof activityPriority[number]) {
    const token = Symbol();
    active.set(token, phase);
    changed();
    return () => {
      if (active.delete(token)) changed();
    };
  }
  let timer: NodeJS.Timeout | undefined;
  let planning: Promise<void> | undefined,
    cursor = 0,
    stopped = false,
    issue = '';
  const polling = new Map<string, Promise<void>>();
  const accept = (raw: Incoming, v2 = false, evidence?: DiscussionEvidence) => {
    const input = incoming(raw, v2);
    if (evidence) input.discussion = evidence;
    const chunks = (raw.files ?? (raw.file ? [raw.file] : [])).map(({ data }) => {
      const bytes = Buffer.from(data, 'base64');
      requireThat(bytes.length && bytes.toString('base64') === data, '附件为空或编码无效。');
      requireThat(bytes.length <= 4 * 1024 * 1024, '附件超过 4 MiB。');
      return bytes;
    });
    const data = chunks.length ? Buffer.concat(chunks) : undefined;
    requireThat(!data || data.length <= 12 * 1024 * 1024, '附件总计不能超过 12 MiB。');
    store.accept(input, data, () => {
      // Derive destinations only on first acceptance. A retry remains bound to
      // the original message even if the workspace directory has since changed.
      if (input.routing === 'task' && input.mode !== 'chat') {
        const job = input.task ? store.get(input.task) : undefined;
        const goal = input.goal ? goals.read(input.goal) : undefined;
        bindDirectory(input, scopes(), goal, job);
        if (job) input.executor = job.selection;
        if (input.file || input.material)
          requireThat(input.executor && input.scopes.length === 1, '请先在模型设置中配置新执行任务的模型。');
      }
      requireThat(
        input.scopes.every((id) => scopes().includes(id)),
        '只能使用已登记且可用的工作空间。',
      );
      if (input.goal) {
        const goal = goals.read(input.goal);
        requireThat(goal.revision === input.goalRevision, '目标已变化，请刷新。', 409);
        requireThat(input.mode === 'chat' || !['completed','abandoned'].includes(goal.status), '目标已结束，仅可查阅。请新建目标。', 409);
        if (input.material)
          requireThat(
            goal.materials?.some((m) => m.id === input.material && m.workspaceId === input.scopes[0]),
            '所选资料不属于目标工作空间。',
          );
      }
      if (input.task) {
        const job = store.get(input.task);
        requireThat(
          !job.discussion && (!job.archived || input.mode === 'chat') && job.goal === input.goal && input.scopes.length === 1 && job.scope === input.scopes[0],
          '执行范围与原任务不一致。',
          409,
        );
      }
    });
    changed();
    return { id: input.id };
  };
  async function choices() {
    const port = await connect();
    const [{ models }, { connections }] = await Promise.all([port.catalog(), port.connections.list()]);
    return {
      models: models
        .filter((m) => m.available && m.enabled !== false)
        .map((m) => {
          const policy = generationPolicy(m, connections);
          const executors = policy.routes.map(({id,label})=>({id,label}));
          const issue = policy.routeIssue ?? chatIssue(m, policy.required);
          return {
            id: m.id,
            modelId: m.modelId,
            identity: m.accountIdentity,
            label: `${m.accountLabel} · ${m.label}`,
            chat: !issue,
            issue,
            account: m.accountLabel,
            provider: m.provider,
            presentation: m.presentation,
            accountId: m.accountId,
            name: m.label,
            window: m.contextWindow,
            inputBudget: modelBudget(m) - promptReserve,
            requiresConnection: !!policy.required,
            routeIssue: policy.routeIssue,
            images: !issue && policy.resolve(policy.required, { images: false, session: false }).images,
            defaultEffort: m.defaultReasoningEffort,
            defaultServiceTier: m.defaultServiceTier,
            serviceTiers: m.serviceTiers,
            efforts: m.reasoningEfforts ?? [],
            executors,
          };
        }),
    };
  }
  function reviewableGoal(job: Pick<Job, 'goal' | 'goalRevision' | 'progressRevision' | 'scope' | 'links'>) {
    const goal = goals.read(job.goal);
    return goal.status === 'active' && !goal.attention && goal.workspaceIds?.includes(job.scope) &&
      scopes().includes(job.scope) && (goal.revision === job.goalRevision || goal.revision === job.progressRevision ||
        goals.reviewChange(goal.id, job.goalRevision, goal.revision, job.links)) ? goal : undefined;
  }
  function view(before?: number) {
    const { messages, jobs, pending, earlier, thinking } = store.view(before);
    const titles = goals.titles([...new Set([
      ...messages.flatMap(m => [m.goal, m.input?.goal].filter((id): id is string => !!id)),
      ...jobs.map(j => j.goal),
    ])]);
    return {
      messages: messages.map(({ input, operation: _operation, lastError: _lastError, inFlight: _inFlight, ...event }) => ({
        ...event,
        // A quoted goal belongs to the input even if planning fails or routes elsewhere.
        goalReference: input?.goal ? { id: input.goal, revision: input.goalRevision, title: titles.get(input.goal) } : undefined,
        goalTitle: event.goal ? titles.get(event.goal) : undefined,
        attachments: input?.files ?? (input?.file ? [input.file] : undefined),
        fileName: input?.files?.map((f) => f.name).join('、') ?? input?.file?.name,
      })),
      activityRevision,
      activity: activityPriority.find(phase => [...active.values()].includes(phase)) ?? (thinking ? 'waiting' : undefined),
      pending,
      earlier,
      issue,
      jobs: jobs.map(
        ({
          cleanup,
          stopContext,
          stoppedFor,
          prompt,
          promptGoalDigest,
          assignment,
          selection,
          assistant,
          request,
          fileSource,
          fileIndexes,
          runRequests,
          priorRequest,
          priorSources,
          priorAssignment,
          lifecycle,
          releaseEvidence,
          readOnlyRun,
          goalSummary,
          reviewError,
          archivePlan,
          taskDelivery,
          lastReport,
          waitingFor,
          ...job
        }) => ({
          ...job,
          goalTitle: titles.get(job.goal),
          questionTask: job.requests.some(r => r.kind === 'question')
            ? [titles.get(job.goal), priorRequest ? priorAssignment : assignment].filter((text, i, all) => text && text !== job.title && all.indexOf(text) === i)
                .map(text => text!.length > 180 ? text!.slice(0, 180) + '…' : text).join(' · ') : undefined,
          canRecheck:
            job.executionCompleted &&
            !job.paused &&
            !job.replacedBy &&
            !priorRequest &&
            !job.requests.length &&
            !!job.run &&
            job.checkedRun === job.run &&
            !!job.result && !!reviewableGoal(job),
          model: selection.model,
          serviceTier: selection.serviceTier,
          connection: selection.connection,
        }),
      ),
    };
  }
  // Both entry points use the same identity, revision and archive checks.
  async function restore(input: {goal: string; revision: number; task?: string; version?: number}, current = () => true) {
    requireThat(current(), '输入已变化，已停止恢复。', 409);
    requireThat(input && workTaskId.test(input.goal) && Number.isSafeInteger(input.revision), '请核对要恢复的目标。');
    if (input.task === undefined) return goals.restoreGoal(input.goal, input.revision);
    const job = store.get(input.task);
    const goal = goals.read(input.goal);
    requireThat(!job.discussion?.handedOff, '已交办的讨论仅供查阅，请在主聊继续跟进。', 409);
    requireThat(goal.status === 'active' && goal.revision === input.revision && job.goal === goal.id &&
      job.archived && job.sealed && !job.replacedBy && job.version === input.version && job.conversation &&
      job.revision && goal.workspaceIds?.includes(job.scope) && scopes().includes(job.scope), '请先恢复目标，并核对原会话。', 409);
    const c = (await connect()).conversations;
    const v = await c.read(job.scope, job.conversation, {limit:1, compactTools:true});
    requireThat(current() && scopes().includes(job.scope) && v.archived && v.id === job.conversation && v.workspaceId === job.scope && v.revision === job.revision &&
      v.run?.id === job.run && goals.read(job.goal).revision === goal.revision && store.get(job.id).version === job.version,
      '原会话或目标已变化，未恢复。', 409);
    const restored = await c.update(job.scope, v.id, {expectedRevision:v.revision, archived:false, hidden:false});
    requireThat(restored.archived === false && restored.id === v.id && restored.workspaceId === job.scope, '未确认原会话恢复。', 409);
    try {
      requireThat(goals.read(job.goal).revision === goal.revision, '目标已变化。', 409);
      const detail = (job.discussion ? '已恢复深度讨论。' : '用户已恢复原会话，等待新要求。') + (restored.nativeArchiveNotice ?? '');
      store.save({...job, revision:restored.revision, goalRevision:goal.revision, archived:false, sealed:false,
        cleanup:undefined, cancelled:false, paused:false, phase:'restored', checkedRun:job.run, closeout:undefined, closedRevision:undefined,
        priorRequest:undefined, lifecycle:undefined, idleReview:false, attempts:0, failures:0, closings:0, detail}, detail);
    } catch (error) {
      await c.update(job.scope, v.id, {expectedRevision:restored.revision, archived:true, hidden:true});
      throw error;
    }
    return goal;
  }
  async function control(input: AssistantAction, currentInput = () => true) {
    requireThat(input && typeof input.id === 'string', '请选择执行任务。');
    const job = store.get(input.id);
    requireThat(job.version === input.version && !job.archived, '执行任务已变化，请核对。', 409);
    requireThat(!job.cleanup || job.cancelled || input.action === 'reply' || (input.action === 'cancel' && job.phase === 'blocked'), '正在核对取消收尾，请先处理原会话。', 409);
    requireThat(!job.discussion || input.action === 'archive', '请在原讨论中处理问题或停止讨论。', 409);
    if (input.action === 'recheck') {
      const goal = reviewableGoal(job);
      const inbox = store.inbox();
      requireThat(
        job.phase === 'blocked' &&
          !job.cancelled &&
          !job.stopping &&
          !job.paused &&
          !job.replacedBy &&
          !job.priorRequest &&
          !job.requests.length &&
          job.conversation &&
          job.run &&
          job.checkedRun === job.run &&
          store.receipt(job, job.run)?.status === 'completed' &&
          !inbox.events.length &&
          !store.superseded(job),
        '只能重新复核已确认完成且没有新要求的阻塞回报。',
        409,
      );
      requireThat(goal, '目标或范围已变化，请按最新目标处理。', 409);
      const v = await (
        await connect()
      ).conversations.read(job.scope, job.conversation, { limit: 1, compactTools: true });
      requireThat(
        v.workspaceId === job.scope &&
          v.id === job.conversation &&
          v.revision === job.revision &&
          v.run?.id === job.run &&
          v.run.status === 'completed' &&
          !v.requests.length &&
          !v.pendingSend &&
          !v.retainedRuns?.length &&
          !v.run.tools.some((t) => t.status !== 'completed') &&
          goals.read(job.goal).revision === goal.revision,
        '原执行或目标已变化，未重审。',
        409,
      );
      if (goal.revision === job.progressRevision) job.goalRevision = goal.revision;
      job.recheckRun = job.run;
      job.phase = 'checking';
      job.failures = 0;
      job.checkedRun = undefined;
      job.detail = '已请求重新复核原回报，未重发执行。';
      requireThat(store.save(job, job.detail, inbox.stamp), '输入已变化，未重审。', 409);
    } else if (input.action === 'pause' || input.action === 'resume') {
      requireThat(
        !job.cancelled && !job.stopping && job.phase !== 'sending' && !!job.paused !== (input.action === 'pause'),
        '当前无法切换跟进状态。',
        409,
      );
      job.paused = input.action === 'pause';
      store.save(job, job.paused ? '已暂停助手跟进；原对话仍可工作。' : '已恢复跟进，将先核对原执行。');
    } else if (input.action === 'cancel' || input.action === 'archive') {
      requireThat(
        !job.stopping && !['sending', 'unknown'].includes(job.phase),
        '原操作结果待核对，未发起新操作。',
        409,
      );
      const c = (await connect()).conversations;
      const current = job.conversation ? await c.read(job.scope, job.conversation) : undefined;
      requireThat(currentInput(), '控制要求已变化。', 409);
      // Stop finalization can advance the revision after the last poll. A cancelled
      // job is no longer polled. Only allow archival of that same terminal run,
      // with no subsequent entries; never relax the guard on a stop or reply.
      const finalized =
        input.action === 'archive' &&
        job.cancelled &&
        current?.run?.status === 'stopped' &&
        current.run.id === job.run &&
        current.entries.at(-1)?.sequence === job.lastSequence;
      requireThat(
        !current ||
          ((current.revision === job.revision || finalized) &&
            current.workspaceId === job.scope &&
            current.id === job.conversation),
        '原对话已变化，未处理。',
        409,
      );
      const busy =
        current &&
        (current.requests.length ||
          current.pendingSend ||
          [current.run, ...(current.retainedRuns ?? [])].some(
            (r) =>
              r &&
              (!['stopped', 'failed', 'completed'].includes(r.status) || r.tools.some((t) => t.status !== 'completed')),
          ));
      requireThat(input.action !== 'cancel' || !job.cancelled, '任务已取消。', 409);
      requireThat(!job.cleanup || !busy, '清理执行仍在进行，未重发。', 409);
      if (input.action === 'archive') {
        requireThat(
          !busy && ['delivered', 'cancelled', 'blocked', 'restored'].includes(job.phase),
          '请先核对在途执行与待答问题。',
          409,
        );
        if (job.discussion) requireThat(scopes().includes(job.scope) && current && !current.retainedRuns?.length &&
          !job.requests.length && store.get(job.id).version === job.version, '讨论已变化或仍有待处理事项。', 409);
        const sealed = current && !current.archived ? await c.update(job.scope, current.id, {
          expectedRevision: current.revision, hidden: true, archived: true,
        }) : current;
        requireThat(!current || (sealed?.archived && sealed.id === job.conversation && sealed.workspaceId === job.scope), '未确认执行会话归档。', 409);
        if (sealed) job.revision = sealed.revision;
        job.archived = true;
        job.sealed = true;
        try {
          if (job.discussion) requireThat(currentInput(), '讨论关闭要求已变化。', 409);
          store.save(job, '执行会话已归档，仅供查阅。');
        } catch (error) {
          if (current && !current.archived && sealed) await c.update(job.scope, current.id, {
            expectedRevision: sealed.revision, hidden: !!current.hidden, archived: false,
          });
          throw error;
        }
        // Only legacy discussions could create an empty goal at opening.
        if (job.discussion?.createdGoal && !job.discussion.handedOff && job.goal && job.goalRevision === 1 &&
            !store.managedJobs().some(other => other.goal === job.goal && other.id !== job.id)) {
          const goal = goals.read(job.goal);
          if (goal.status === 'active' && goal.revision === job.goalRevision && !goal.attention && !goal.delivery &&
              !goal.formalTasks?.length && !goal.executionSessions?.length && goal.workspaceIds?.length === 1 && goal.workspaceIds[0] === job.scope) {
            try {
              goals.update(goal.id, {expectedRevision:goal.revision, status:'completed', result:{summary:'深度讨论已结束，记录已归档，未交办执行。'}});
            } catch {
              requireThat(false, '讨论已归档，关联目标的结束状态未确认，请核对。', 409);
            }
          }
        }
      } else if (current && busy) {
        job.stopContext = {
          message: store.inbox().events.find(e => e.control?.tasks.some(t => t.id === job.id))?.id,
          run: job.run,
          revision: goals.read(job.goal).revision,
        };
        job.stopping = randomUUID();
        job.paused = false;
        job.detail = '已请求停止，等待原对话确认。';
        store.save(job, job.detail);
        await c.stopAll(job.scope, current.id, { expectedRevision: current.revision, clientRequestId: job.stopping });
      } else {
        afterStop(store, goals, job, current);
      }
    } else {
      const req = job.requests.find((r) => r.id === input.request);
      requireThat(
        input.action === 'reply' &&
          !job.stopping && !job.cancelled && !job.replacedBy &&
          req &&
          job.conversation &&
          req.conversationId === job.conversation &&
          req.workspaceId === job.scope &&
          job.revision,
        '请在原问题卡片回答。',
        409,
      );
      const c = (await connect()).conversations;
      const current = await c.read(job.scope, job.conversation);
      requireThat(
        current.revision === job.revision && store.get(job.id).version === job.version &&
          current.requests.some(
            (r) =>
              r.id === req.id &&
              r.runId === req.runId &&
              r.participantId === req.participantId &&
              r.generation === req.generation,
          ),
        '原问题已变化，未提交回答。',
        409,
      );
      const after = await c.reply(job.scope, job.conversation, req.id, {
        expectedRevision: job.revision,
        runId: req.runId,
        participantId: req.participantId,
        generation: req.generation,
        answer: input.answer,
      });
      // Retire only the confirmed card. Leave revision and new entries for normal polling.
      if (after?.id === job.conversation && after.workspaceId === job.scope &&
          !after.requests.some(r => r.id === req.id) && store.get(job.id).version === job.version) {
        job.requests = job.requests.filter(r => r.id !== req.id);
        job.detail = job.requests[0]?.title || '已回答，正在核对执行状态。';
        if (!job.requests.length && job.phase === 'waiting' && !after.pendingSend) job.phase = 'running';
        store.save(job);
      }
    }
    return { id: job.id };
  }
  const problem = (error: unknown) => {
    issue = diagnostic(error);
  };
  const ready = async () => {
    const port = await connect();
    issue = '';
    return { ...port, windows, activity };
  };
  const observed = new Map<string, number>();
  // Older versions hid conversations without sealing them. Verify the exact original
  // run before migrating; never seal a thread that has since been reused.
  async function sealLegacy(job: Job) {
    if (!job.conversation || !scopes().includes(job.scope)) return;
    const c = (await connect()).conversations;
    const current = await c.read(job.scope, job.conversation, { limit: 1, compactTools: true });
    requireThat(current.id === job.conversation && current.workspaceId === job.scope && current.run?.id === job.run &&
      (current.archived || current.revision === job.revision) && !current.requests.length && !current.pendingSend &&
      !current.retainedRuns?.length && current.run && ['completed','stopped','failed'].includes(current.run.status) &&
      current.run.tools.every(t => t.status === 'completed'), '历史执行会话已有变化，未自动封存。', 409);
    const latest = store.get(job.id);
    if (latest.version !== job.version || stopped) return;
    const sealed = current.archived ? current : await c.update(job.scope, job.conversation, {
      expectedRevision: current.revision, hidden: true, archived: true, localOnly: true,
    });
    requireThat(sealed.archived && sealed.id === job.conversation && sealed.workspaceId === job.scope, '未确认历史执行封存。', 409);
    store.save({ ...job, archived: true, sealed: true, revision: sealed.revision });
  }
  // One writer per task, independently of the main reply, with a rotating read
  // cursor so a long-running or waiting job cannot starve other conversations.
  function tick() {
    if (stopped) return;
    try {
      if (!store.exists()) return;
      const inbox = store.inbox();
      if (!planning && inbox.events.length) {
        const prepared = activity('thinking');
        planning = ready()
          .finally(prepared)
          .then((port) => (stopped ? undefined : planBatch(store, goals, port, restore, control, names(), descriptions())))
          .catch(problem)
          .finally(() => {
            planning = undefined;
            changed();
          });
      }
      const roster = store.managedJobs();
      const closed = new Set<string>();
      for (const goal of new Set(roster.filter(j => !j.archived).map(j => j.goal))) {
        if (goal && ['completed','abandoned'].includes(goals.read(goal).status)) closed.add(goal);
      }
      for (const job of roster) {
        if (polling.size >= 2) break;
        if ((!job.archived && !closed.has(job.goal)) || job.sealed || !job.conversation || polling.has(job.id)) continue;
        const key = `archive:${job.id}`;
        if (observed.has(key) && Date.now() - observed.get(key)! < 60000) continue;
        observed.set(key, Date.now());
        polling.set(job.id, sealLegacy(job).catch(problem).finally(() => polling.delete(job.id)));
      }
      const jobs = roster
        .filter((j) => !closed.has(j.goal) && !j.archived && !j.replacedBy && !j.paused && (!j.cancelled || j.stopping));
      const canStart = startSlots(jobs);
      for (let n = 0; n < jobs.length && polling.size < 5; n++) {
        const job = jobs[cursor++ % jobs.length]!;
        if (polling.has(job.id)) continue;
        if (job.phase === 'queued' && !job.cleanup && ((job.goal && blocksGoal(inbox.events, job.goal)) || !canStart(job))) continue;
        if (!job.stopping && (job.closeout || job.phase === 'blocked') && !inbox.events.length) {
          const last = observed.get(job.id) ?? 0;
          if (Date.now() - last < 30000 && timer) continue;
          observed.set(job.id, Date.now());
        }
        polling.set(
          job.id,
          ready()
            .then((port) => (stopped ? undefined : advance({ store, goals, port, scopes, names, descriptions }, job)))
            .catch(problem)
            .finally(() => polling.delete(job.id)),
        );
      }
    } catch (error) {
      problem(error);
    }
  }
  const discussion = async (raw: DiscussionAction, v2: boolean) => {
    const port = await connect();
    const result = await discuss(raw, store, goals, port, scopes(), names(), v2,
      (message, evidence) => accept(message, v2, evidence));
    changed();
    return result;
  };
  const app = {
    discuss: (raw: DiscussionAction) => discussion(raw, false),
    timeline: store.timeline,
    location: store.location,
    view,
    waitForActivity,
    choices,
    accept: (raw: Incoming) => accept(raw),
    attachment: (message: string, index: number) => store.attachment(message, index),
    operationReceipt: store.operationReceipt,
    operation: store.operation,
    accepted: store.accepted,
    discard: store.discard,
    upload(id: string, name: string, mimeType: string, bytes: Buffer, size: number) {
      requireThat(
        workTaskId.test(id) &&
          name &&
          !mimeType.startsWith('video/') &&
          Number.isSafeInteger(size) &&
          size > 0 &&
          size <= bytes.length,
        '附件信息无效。',
      );
      const original = validateAttachmentBytes({ name, mimeType, bytes: bytes.subarray(0, size) });
      const preview = bytes.length > size ? bytes.subarray(size) : undefined;
      if (preview) {
        requireThat(mimeType.startsWith('image/') && preview.length <= 1024 * 1024, '附件预览无效。');
        validateAttachmentBytes({ mimeType: 'image/jpeg', bytes: preview });
      }
      return store.stage(id, name, mimeType, original, preview);
    },
    limits: attachmentLimits,
    control,
    restore,
    diagnostics: windows.diagnostics,
    cacheTotals: store.cacheTotals,
    bindings: store.bindings,
    sources: (id: string) => store.events(store.get(id).sources).map(({ id, text, at }) => ({ id, text, at })),
    start() {
      if (!timer) {
        stopped = false;
        timer = setInterval(tick, 2000);
        timer.unref();
        tick();
      }
    },
    stop() {
      stopped = true;
      changed();
      observed.clear();
      windows.clear();
      clearInterval(timer);
      timer = undefined;
    },
    async step() {
      tick();
      await Promise.all([planning, ...polling.values()]);
    },
  };
  return { app, discussion, acceptV2: (raw: Incoming) => accept(raw, true), ready, changed, problem, activity, resume: () => { stopped = false; } };
}
