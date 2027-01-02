import { observeQuestions } from '../domain/task-question.ts';
import { onlyReleased, retainedWorkPending, reviewPageSize, stopPending } from './assistant-receipts.ts';
import { turnBinding } from './assistant-model.ts';
import { boundCompletion, completionSources } from './assistant-lifecycle.ts';
import { searchTasks } from './assistant-task-search.ts';
import { afterStop } from './assistant-cancel-cleanup.ts';
import { discuss, type DiscussionAction } from './assistant-discussion.ts';
import type { DiscussionEvidence } from '../domain/assistant.ts';
import { usageReport } from './assistant-usage.ts';
import { assistantWindows } from './assistant-window.ts';
import { generationPolicy, validateAttachmentBytes, attachmentLimits } from '@buildr-ai/buildr-harness';
import { workTaskId } from './development-workbench.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { AssistantPort, Incoming, Goals, Job, Event } from './assistant-contract.ts';
import { selection, choice, activityPriority, chatIssue, diagnostic, incoming, modelBudget, requireThat } from './assistant-contract.ts';
import { assistantStore } from '../persistence/assistant-store.ts';
import { bindDirectory } from './assistant-routing.ts';

export type AssistantAction = {
  decisionModel?: string;
  action: 'assessDelivery' | 'reconcileReply' | 'retryReply' | 'recheck' | 'pause' | 'resume' | 'cancel' | 'archive' | 'reply';
  id: string;
  version: number;
  goalRevision?: number;
  request?: string;
  answer?: unknown;
};
export function assistantCore(
  root: () => string,
  goals: Goals,
  scopes: () => string[],
  connect: () => Promise<AssistantPort>,
  names: () => Record<string, string> = () => ({}),
  descriptions: () => Record<string, string> = () => ({}),
  bind: (port: AssistantPort) => AssistantPort = port => port,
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
  let stopped = false, issue = '';
  const accept = (raw: Incoming, v2 = false, evidence?: DiscussionEvidence, preview?: string) => {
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
        if (job) input.executor ??= job.selection;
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
        // The task-routed client supplies no scope list. Pin only this
        // goal's readable evidence, not the whole execution directory.
        // The catalogue is checked again when composing the answer.
        if (input.mode === 'chat' && input.routing === 'task' && !input.discussion) {
          const available = new Set(scopes());
          input.catalog = true;
          input.scopes = goal.workspaceIds?.filter(id => available.has(id)) ?? [];
        }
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
    }, evidence && input.mode === 'auto'
      ? { title: evidence.title, truncated: evidence.truncated, preview } : undefined);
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
          const resident = policy.routes.filter(c => policy.resolve(c.id, {images:false,session:true}).mode==='restricted');
          const issue = policy.routeIssue ?? chatIssue(m, policy.required) ??
            (port.workspaceDirectory && !resident.length ? '当前模型缺少支持常驻原生会话的 Harness。' : undefined);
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
            inputBudget: modelBudget(m),
            requiresConnection: !!policy.required,
            routeIssue: policy.routeIssue,
            images: !issue && (port.workspaceDirectory
              ? resident.some(c => policy.resolve(c.id,{images:true,session:true}).mode==='restricted')
              : policy.resolve(policy.required, { images: false, session: false }).images),
            defaultEffort: m.defaultReasoningEffort,
            defaultServiceTier: m.defaultServiceTier,
            serviceTiers: m.serviceTiers,
            efforts: m.reasoningEfforts ?? [],
            executors,
          };
        }),
    };
  }
  function reviewableGoal(job: Job, peers: Job[], delivery=false) {
    const goal = goals.read(job.goal);
    if (goal.status !== 'active' || goal.attention || goal.delivery === 'keep' ||
        (delivery ? !!goal.delivery || job.phase!=='delivered' || job.closeout!=='manual' ||
          !peers.every(j=>j.phase==='delivered' && !!j.lastReport && j.lastReport.run===j.run &&
            !j.taskDelivery && !j.deliveryCheck && !j.management && !j.replyRecovery) : job.phase !== 'blocked') ||
        !peers.length || !peers.every(j => ['blocked', 'delivered'].includes(j.phase) && !j.discussion &&
          !j.stopping && !j.cleanup && !j.paused && !j.lifecycle && !j.requests.length && j.conversation &&
          j.run && j.checkedRun === j.run && goal.workspaceIds?.includes(j.scope) && scopes().includes(j.scope))) return;
    const receipts = peers.map(j => store.receipt(j, j.run!));
    if (!peers.every((j, i) => boundCompletion(j, receipts[i]))) return;
    const sources = completionSources(peers, receipts);
    const links = peers.flatMap(j => j.links);
    // The old assignment may predate the message handled by another worker.
    // Only accept a newer baseline from a bound, same-scope assignment with
    // its own committed goal input. Never promote a stale job by revision alone.
    const direct = goal.revision === job.goalRevision || goal.revision === job.progressRevision ||
      goals.reviewChange(goal.id, job.goalRevision, goal.revision, links);
    const anchor = job.sources.at(-1);
    if (!direct && !(anchor && peers.some((j, i) => j.scope === job.scope && j.goalRevision > job.goalRevision &&
        (j.goalRevision === goal.revision || goals.reviewChange(goal.id, j.goalRevision, goal.revision, links)) &&
        store.laterSource(job.goal, anchor, j.sources.filter(id => !job.sources.includes(id) && receipts[i]!.sources.includes(id)))))) return;
    return {goal, receipts, sources, direct};
  }
  function recheckPeers(jobs: Job[], goal: string) {
    return jobs.filter(j => j.goal === goal && !j.archived && !j.cancelled && !j.replacedBy && !j.discussion);
  }
  function view(before?: number) {
    const { messages, jobs, pending, earlier, thinking } = store.view(before);
    const revisions = new Map<string, number>();
    const deliveryRevisions=new Map<string,number>();
    const recovery = new Map<string,'match'|'write'>();
    for (const job of jobs) {
      if (!job.executionCompleted || job.discussion || job.archived || job.replacedBy || job.cancelled) continue;
      const peers=recheckPeers(jobs,job.goal);
      if (job.phase==='delivered' && job.closeout==='manual') {
        const available=reviewableGoal(job,peers,true);
        if (available) deliveryRevisions.set(job.id,available.goal.revision);
      }
      const review = reviewableGoal(job,peers);
      if (review) {
        revisions.set(job.id, review.goal.revision);
        const r=store.receipt(job,job.run!);
        if (job.goalSummary && r?.receivedAt && job.reviewBlockedRun===job.run && job.lastReport?.run!==job.run &&
            !job.reviewIssue && !job.reviewBlocked && !job.rejectedReview && !job.management)
          recovery.set(job.id,store.replyCandidates(job,Date.parse(r.receivedAt)).length?'match':'write');
      }
    }
    const titles = goals.titles([...new Set([
      ...messages.flatMap(m => [m.goal, m.input?.goal].filter((id): id is string => !!id)),
      ...jobs.map(j => j.goal),
    ])]);
    // Old releases did not store a review notice id. Only recognize the
    // exact host-generated suffix on task notices, never user content.
    const byTask = new Map(jobs.map(j=>[j.id,j]));
    for (const m of messages) {
      if (m.role !== 'notice' || !m.task || !m.visible || m.reviewRun ||
          !m.text.endsWith('，结果未确认。原执行回报已保留，未自动重发。请在任务详情核对后选择「重新复核」。')) continue;
      const owner = byTask.get(m.task);
      if (owner && (!owner.reviewInterrupted || owner.phase !== 'blocked' || owner.reviewAlert || owner.cancelled || owner.archived)) {
        m.visible = false;
        m.confirmation = true;
      }
    }
    const executorPreference = store.currentExecutor();
    const taskModelPrefs = store.taskModels();
    return {
      messages: messages.map(({ input, discussionHandoff, operation: _operation, controlResult: _controlResult, lastError: _lastError, inFlight: _inFlight, ...event }) => ({
        ...event,
        ...(event.reviewRun && event.task && byTask.get(event.task)?.reviewAlert === event.id && revisions.has(event.task) &&
          {noticeSummary:event.text + (byTask.get(event.task)?.pendingReply ? ' 可在任务详情重新整理答复。' : ' 可在任务详情重新复核。')}),
        ...(discussionHandoff && { discussionHandoff: {
          title: discussionHandoff.title, truncated: discussionHandoff.truncated,
          ...(discussionHandoff.summary && { summary: discussionHandoff.summary }), hasPreview: !!discussionHandoff.preview,
        } }),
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
      ...(executorPreference ? { executorPreference } : {}),
      jobs: jobs.map(
        ({
          cleanup,
          stopContext,
          stoppedFor,
          stopNoticeRun,
          stoppedRun,
          resumeStopped,
          prompt,
          promptGoalDigest,
          assignment,
          selection,
          binding,
          verifier,
          appendRun,
          handoffRun,
          proposedTurn,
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
          reviewError, rejectedReview, rejectedCount, reviewCheckpoint, replyRecovery, pendingReply, reviewRetryRun,
          reviewBasis, actions,
          archivePlan,
          taskDelivery, desktopWake, signalWake,
          lastReport,
          waitingFor,
          ...job
        }) => ({
          ...job,
          goalTitle: titles.get(job.goal),
          questionTask: job.requests.some(r => r.kind === 'question')
            ? [titles.get(job.goal), priorRequest ? priorAssignment : assignment].filter((text, i, all) => text && text !== job.title && all.indexOf(text) === i)
                .map(text => text!.length > 180 ? text!.slice(0, 180) + '…' : text).join(' · ') : undefined,
          deliveryReviewRevision:deliveryRevisions.get(job.id),
          assignmentSettled: !!taskDelivery && taskDelivery.run === job.run,
          canRecheck: revisions.has(job.id),
          replyRecovery: recovery.get(job.id),
          replyIssue: revisions.has(job.id) ? pendingReply?.reason : undefined,
          recheckRevision: revisions.get(job.id),
          model: selection.model,
          requestedModel: binding?.requested,
          verificationModel: verifier?.modelId,
          serviceTier: selection.serviceTier,
          connection: selection.connection,
          ...(taskModelPrefs[job.id] ? { manualModelPreference: taskModelPrefs[job.id] } : {}),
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
        priorRequest:undefined, lifecycle:undefined, idleReview:false, attempts:0, actions:undefined, failures:0, closings:0, detail}, detail);
    } catch (error) {
      await c.update(job.scope, v.id, {expectedRevision:restored.revision, archived:true, hidden:true});
      throw error;
    }
    return goal;
  }
  async function control(input: AssistantAction, currentInput = () => true, relay?: Event) {
    requireThat(input && typeof input.id === 'string', '请选择执行任务。');
    const job = store.get(input.id);
    requireThat(job.version === input.version && !job.archived, '执行任务已变化，请核对。', 409);
    requireThat(!job.cleanup || job.cancelled || input.action === 'reply' || (input.action === 'cancel' && job.phase === 'blocked'), '正在核对取消收尾，请先处理原会话。', 409);
    requireThat(!job.discussion || input.action === 'archive', '请在原讨论中处理问题或停止讨论。', 409);
    requireThat(!job.discussion?.handedOff, '已交办讨论仅随所属目标归档。', 409);
    if (input.action === 'assessDelivery' || input.action === 'recheck' || input.action === 'retryReply' || input.action === 'reconcileReply') {
      const delivery=input.action==='assessDelivery';
      requireThat(input.decisionModel===undefined || (delivery && !relay && typeof input.decisionModel==='string' && !!input.decisionModel),'仅允许为本次交付核对选择模型。',409);
      if (input.decisionModel) choice((await (await connect()).catalog()).models,{...job.assistant,model:input.decisionModel},true);
      const match=input.action==='reconcileReply';
      const retry = input.action === 'retryReply';
      const recover=match || (retry && !job.pendingReply);
      const inbox = store.inbox();
      const peers = recheckPeers(store.jobs(), job.goal);
      const review = reviewableGoal(job, peers,delivery);
      requireThat(review && (input.goalRevision === review.goal.revision ||
        (input.goalRevision === undefined && review.direct)), '目标或范围已变化，请按最新目标处理。', 409);
      const {goal, receipts, sources} = review;
      requireThat(peers.some(j => j.id === job.id && j.version === job.version) &&
        (relay ? relay.operation === (delivery ? 'assessDeliveryTask' : match ? 'reconcileReplyTask' : retry ? 'retryReplyTask' : 'recheckTask') && inbox.events.length === 1 && inbox.events[0]?.id === relay.id :
          !inbox.events.length) && !inbox.awaitingRelay, '只能重新复核已确认完成且没有在途操作的阻塞回报。', 409);
      const conversations = (await connect()).conversations;
      for (const peer of peers) {
        const issue = store.requirementConflict(peer, sources, undefined, relay?.id);
        requireThat(!issue, `后续要求尚未核对：${issue?.message} ${issue?.reason}`, 409);
        const v = await conversations.read(peer.scope, peer.conversation!, {
          limit: peer.releaseEvidence ? reviewPageSize : 1, compactTools: true,
        });
        // The harness can release a finished run between an interrupted review
        // and the click. Adopt only the same snapshot used by whole review.
        if (v.revision !== peer.revision && onlyReleased(peer, v)) {
          peer.revision = v.revision;
          peer.releaseEvidence = undefined;
        }
        requireThat(v.workspaceId === peer.scope && v.id === peer.conversation && !v.archived &&
          v.revision === peer.revision && v.run?.id === peer.run && v.run?.status === 'completed' && v.run.accepted &&
          !v.requests.length && !v.pendingSend && !retainedWorkPending(v, true) && !stopPending(v) &&
          v.run.tools.every(t => t.status === 'completed'), '原执行或目标已变化，未重审。', 409);
      }
      if (retry && !recover) {
        const r=store.receipt(job,job.run!);
        requireThat(!r?.receivedAt || !store.replyCandidates(job,Date.parse(r.receivedAt)).length,
          '已有主聊答复待核对，请先关联已有答复。',409);
      }
      if (recover) {
        const r=store.receipt(job,job.run!);
        requireThat(job.goalSummary && r?.receivedAt && job.reviewBlockedRun===job.run && job.lastReport?.run!==job.run &&
          !job.reviewIssue && !job.reviewBlocked && !job.rejectedReview && !job.management &&
          peers.every(j=>j.id===job.id || j.phase==='delivered') &&
          (store.replyCandidates(job,Date.parse(r.receivedAt)).length>0)===match,
          '已有答复或核对依据不匹配，未变更原任务。',409);
      }
      const updates = peers.map((j, i) => recover || delivery ? ({
        ...j,phase:'checking' as const,checkedRun:undefined,
        replyRecovery:{model:input.decisionModel,mode:delivery?'delivery' as const:match?'match' as const:'write' as const,run:j.run!,revision:goal.revision,
          roster:JSON.stringify(peers.map(p=>[p.id,p.run,p.revision,p.version+Number(p.id===job.id)]).sort())},
        detail:delivery?'正在核对目标交付条件。':match?'正在核对已有答复，不重复发送。':'正在核对历史回报，仅整理答复。',
      }) : ({
        ...j, goalRevision: goal.revision === j.progressRevision ? goal.revision : j.goalRevision,
        reviewFailure: undefined, rejectedReview: undefined, rejectedCount: undefined, reviewRetryRun: undefined, desktopWake: undefined, signalWake: undefined, recheckRun: j.run, phase: 'checking' as const, failures: 0, checkedRun: undefined,
        reviewBlockedRun: undefined, reviewBlocked: undefined, reviewInterrupted: undefined, reviewIssue: undefined, reviewError: undefined, result: receipts[i]!.final,
        pendingReply: retry && job.id===j.id ? {...job.pendingReply!,requested:true} : undefined,
        detail: retry ? '仅重新整理已复核的答复。' : '已请求重新复核原回报，未重发执行。',
      })).filter((_, i) => delivery ? peers[i]!.id===job.id : peers[i]!.phase === 'blocked');
      requireThat(currentInput() && goals.read(job.goal).revision === goal.revision && peers.every(j => scopes().includes(j.scope)),
        '输入或任务已变化，未重审。', 409);
      if (relay) {
        const observed = recheckPeers(store.jobs(), job.goal);
        requireThat(observed.length === peers.length && peers.every(p=>observed.some(o=>o.id===p.id && o.version===p.version)) &&
          store.batch(inbox.stamp, [{...relay, reviewRequest:{goal:job.goal, task:job.id, run:job.run!}}], true, () => [],
            {goal:job.goal,task:job.id,visible:!recover && !delivery,confirmation:true,text:updates[0]!.detail}, updates),
          '输入或任务已变化，未重审。', 409);
        return {id:job.id};
      }
      requireThat(store.settle(inbox.stamp, peers, updates, {goal: job.goal, task: job.id, role: 'notice', text: recover || delivery?'':updates[0]!.detail}),
        '输入或任务已变化，未重审。', 409);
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
        observeQuestions(job, after);
        job.requests = job.requests.filter(r => r.id !== req.id);
        job.detail = job.requests[0]?.title || '正在核对执行状态。';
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
  const discussion = async (raw: DiscussionAction, v2: boolean) => {
    const port = bind(await ready());
    const result = await discuss(raw, store, goals, port, scopes(), names(), v2,
      (message, evidence, preview) => accept(message, v2, evidence, preview));
    changed();
    return result;
  };
  async function modelForTurn(input: {task:string; scope:string; conversation:string; run:string; text:string;
    model:string; account:string; identity:string; connection:string; tier?:string; effort?:string}) {
    requireThat(input && typeof input.text === 'string' && input.text.trim() && Buffer.byteLength(input.text) <= 32768 &&
      typeof input.task === 'string' && workTaskId.test(input.task), '请核对当前会话及本轮输入。');
    const job = store.get(input.task);
    requireThat(job.scope === input.scope && job.conversation && job.conversation === input.conversation &&
      job.run && job.run === input.run && scopes().includes(job.scope) && !job.archived && !job.cancelled &&
      !job.stopping && !job.cleanup && !job.replacedBy && !job.discussion?.handedOff && !['queued','sending','unknown'].includes(job.phase),
      '原任务或轮次已变化，未发送。', 409);
    const port = bind(await ready());
    const selected = (await port.catalog()).models.find(m => m.modelId === input.model && m.accountId === input.account && m.accountIdentity === input.identity);
    requireThat(selected && typeof input.connection === 'string' && input.connection, '请先选择可用的模型来源。', 409);
    const binding = await turnBinding(port, {model:selected.id, identity:selected.accountIdentity, connection:input.connection,
      serviceTier:input.tier, effort:input.effort}, input.text, true);
    const current = store.get(job.id);
    requireThat(current.run === job.run && current.request === job.request && current.conversation === job.conversation &&
      current.scope === job.scope && current.lastSequence === job.lastSequence && !current.archived && !current.stopping &&
      !current.cancelled && !current.discussion?.handedOff, '原任务已变化，请刷新后核对。', 409);
    if (!binding) return {};
    current.proposedTurn = {binding, textDigest:createHash('sha256').update(input.text).digest('hex'), run:job.run, after:current.lastSequence};
    requireThat(store.save(current), '原执行已变化，请重新核对。', 409);
    return {model:binding.modelId, modelAccountId:binding.accountId, modelAccountIdentity:binding.selection.identity,
      serviceTier:binding.selection.serviceTier, reasoningEffort:binding.selection.effort, connectionId:binding.selection.connection};
  }
  const app = {
    async selectAssistant(raw:Incoming['assistant']) {
      const pick = selection(raw,false,true);
      choice((await (await connect()).catalog()).models,pick,true);
      store.selectAssistant(pick);
      return {selected:true};
    },
    async selectExecutor(raw:Incoming['executor']) {
      const pick = selection(raw!,true);
      choice((await (await connect()).catalog()).models,pick);
      const preference = store.selectExecutor(pick);
      changed();
      return { preference };
    },
    async selectTaskModel(input:{task:string; scope:string; conversation:string; selection:Incoming['executor']}) {
      requireThat(input && typeof input.task === 'string' && workTaskId.test(input.task) &&
        typeof input.scope === 'string' && typeof input.conversation === 'string', '请核对当前任务与会话。');
      const job = store.get(input.task);
      requireThat(job.scope === input.scope && job.conversation === input.conversation &&
        scopes().includes(job.scope) && !job.discussion && !job.archived && !job.cancelled && !job.replacedBy,
        '任务归属或状态已变化，未保存选模。', 409);
      const pick = selection(input.selection!,true);
      choice((await (await connect()).catalog()).models,pick);
      const preference = store.selectTaskModel(job.id, pick);
      changed();
      return { task: job.id, preference };
    },
    modelForTurn,
    discuss: (raw: DiscussionAction) => discussion(raw, true),
    searchTasks: (query: string, workspace?: string) => searchTasks(store.managedJobs(), scopes(), connect, query, workspace),
    timeline: store.timeline,
    location: store.location,
    view,
    waitForActivity,
    choices,
    accept: (raw: Incoming) => accept(raw, true),
    discussionPreview: store.discussionPreview,
    attachment: (message: string, index: number) => store.attachment(message, index),
    operationReceipt: store.operationReceipt,
    operationStatus: store.operationStatus,
    reconcileHandoff: store.reconcileHandoff,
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
    usageReport: (range: '1h' | 'today' | '7d') => usageReport(store, range),
    cacheTotals: store.cacheTotals,
    bindings: store.bindings,
    sources: (id: string) => store.events(store.get(id).sources).map(({ id, text, at }) => ({ id, text, at })),
    stop() {
      stopped = true;
      changed();
      windows.clear();
    },
  };
  return { app, discussion, acceptV2: (raw: Incoming) => accept(raw, true), ready, changed, problem, activity, resume: () => { stopped = false; } };
}
