import { resourceCurrent } from './assistant-autonomy.ts';
import { observeQuestions } from '../domain/task-question.ts';
import { checkBinding, runMatchesSelection, runModel } from './assistant-model.ts';
import { discussionTitle } from './assistant-discussion.ts';
import { afterStop, finishCleanup, holdCleanup } from './assistant-cancel-cleanup.ts';
import { blocksGoal, reconsider, boundCompletion, resolveTaskModelPreference } from '../domain/assistant.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { ConversationView } from '@buildr-ai/buildr-harness';
import type { Job } from './assistant-contract.ts';
import { choice, diagnostic, isProcessSwitching, requireThat } from './assistant-contract.ts';
import { reviewGoal, type Host } from './assistant-goal-loop.ts';
import { collect, onlyReleased, rememberRelease, retainedWorkPending, stopPending, reviewPageSize } from './assistant-receipts.ts';
import type { AssistantStore } from '../persistence/assistant-store.ts';

const finished = (status: string) => ['completed', 'failed', 'stopped'].includes(status);
const active = (view: ConversationView) =>
  [view.run, ...(view.retainedRuns ?? [])].some(
    (run) => run && (!finished(run.status) || run.tools.some((tool) => tool.status !== 'completed')),
  );
// Review admission and its final pre-send checks must agree. Physical
// ownership checks for stopping, cleanup and archiving still use active().
function reviewBusy(view: ConversationView, repair = false) {
  return !view.run || !finished(view.run.status) || view.run.tools.some(t => t.status !== 'completed') ||
    retainedWorkPending(view, repair);
}
function bound(job: Job, view: ConversationView) {
  requireThat(
    view.workspaceId === job.scope && (!job.conversation || job.conversation === view.id),
    '执行对话归属不匹配。',
    409,
  );
  return view;
}
function observe(job: Job, view: ConversationView) {
  bound(job, view);
  if (job.discussion) job.title = discussionTitle(job, view);
  job.conversation = view.id;
  job.revision = view.revision;
  if (job.run !== view.run?.id) {
    job.replyRecovery = undefined;
    job.pendingReply = undefined;
    job.rejectedCount = undefined;
    job.reviewRetryRun = job.rejectedReview = job.reviewFailure = undefined;
    job.runRequests = undefined;
    job.acceptedAction = undefined;
    job.recheckRun = job.reviewBlockedRun = job.reviewBlocked = undefined;
    job.reviewBasis = job.reviewIssue = job.reviewInterrupted = undefined;
    job.missingSince = undefined;
    job.result = undefined;
    job.failures = 0;
    job.goalSummary = undefined;
    job.taskDelivery = undefined;
    job.waitingFor = undefined;
  }
  const proposed = job.proposedTurn;
  if (proposed && proposed.run === job.run && view.entries.some(e => e.runId === view.run?.id && e.sequence > proposed.after && e.role === 'user' &&
    e.kind === 'message' && !e.subagent && e.status !== 'failed' && e.status !== 'unknown' &&
    createHash('sha256').update(e.text).digest('hex') === proposed.textDigest)) {
    if (runModel(view, proposed.binding)?.matches && view.run?.accepted) {
      job.binding = proposed.binding;
      job.selection = proposed.binding.selection;
      job.proposedTurn = undefined;
    }
  }
  if (job.run !== view.run?.id && view.run?.accepted) job.proposedTurn = undefined;
  job.run = view.run?.id;
  if (job.discussion) job.modelEvidence = runModel(view, job.binding);
  if (job.cleanup) job.cleanup.observedTool ||= view.entries.some(e => e.runId === job.cleanup?.run && e.kind === 'tool');
  job.requests = view.requests.map(request => {
    if (request.kind !== 'question' || request.workspaceId !== job.scope || request.conversationId !== view.id) return request;
    const prior = job.requests.find(r => r.id === request.id && r.runId === request.runId &&
      r.generation === request.generation && r.participantId === request.participantId);
    // Freeze at first observation: later activity may belong to another pending question.
    if (prior) return { ...request, progress: prior.progress };
    if (view.requests.filter(r => r.kind === 'question' && r.runId === request.runId).length !== 1) return request;
    const entry = view.entries.findLast(e => e.runId === request.runId && !e.parentToolId && !e.subagent &&
      !e.thinking && (e.kind === 'message' || e.role === 'user' || e.id?.startsWith('retired-question-')));
    if (!entry || entry.role !== 'assistant' || entry.participantId !== request.participantId ||
        entry.kind !== 'message' || entry.status === 'failed') return request;
    const text = entry.text.trim();
    if (!text.startsWith('决策背景：') || request.description?.includes(text) ||
        (job.requests.some(r => r.runId === request.runId) && entry.sequence <= job.lastSequence)) return request;
    return { ...request, progress: text };
  });
  observeQuestions(job, view);
  job.links = view.taskLinks ?? [];
  // A tool can mutate external state even if it did not report a file change.
  job.changedFiles ||=
    view.entries.some((e) => e.kind === 'tool' || e.presentedFiles?.length) || !!view.nextEntryCursor;

  if (job.discussion) {
    job.lastSequence = view.entries.at(-1)?.sequence ?? job.lastSequence;
    // Questions belong to the live conversation, not the main chat cards.
    job.requests = [];
    return false;
  }
  const direct = view.entries.filter(
    (e) =>
      e.sequence > job.lastSequence &&
      e.role === 'user' &&
      e.kind === 'message' &&
      !e.subagent &&
      e.text !== job.prompt,
  );
  job.lastSequence = view.entries.at(-1)?.sequence ?? job.lastSequence;
  if (direct.length) {
    job.waitingFor = undefined;
    job.taskDelivery = undefined;
    (job.interventions ??= []).push(
      ...direct.map((e) => ({ sequence: e.sequence, run: e.runId, recordedAt: e.createdAt, text: e.text })),
    );
    job.direct = [job.direct, ...direct.map((e) => e.text)].filter(Boolean).join('\n');
  }
  return direct.length > 0;
}
function receipt(store: AssistantStore, job: Job, view: ConversationView) {
  if (job.cleanup) {
    bound(job, view);
    if (!view.run || view.run.id === job.cleanup.original) return holdCleanup(store,job,'未能核实清理轮次。');
    job.cleanup.run = view.run.id;
  }
  observe(job, view);
  job.modelEvidence = runModel(view, job.binding);
  job.handoffRun = undefined;
  job.appendRun = undefined;
  job.resumeStopped = undefined;
  job.acceptedAction = { kind: job.supplement ? 'supplement' : job.priorRequest ? 'continue' : 'start', run: job.run };
  job.runRequests = [...new Set([...(job.runRequests ?? []), job.request])];
  job.reviewBasis = job.reviewIssue = undefined;
  job.priorRequest = undefined;
  job.priorSources = undefined;
  job.priorAssignment = undefined;
  job.phase = view.requests.length ? 'waiting' : 'running';
  job.detail = job.discussion ? '讨论中' : view.requests[0]?.title || '已提交至执行对话，等待执行反馈。';
  store.save(job);
}
async function reconcile(host: Host, job: Job) {
  const {
    port: { conversations: c },
    store,
  } = host;
  const found = job.conversation
    ? await c.lookupRequest(job.scope, job.conversation, job.request)
    : await c.lookupDraft(job.scope, job.id, job.request);
  if (!found.found || !found.conversation || ('accepted' in found && !found.accepted && job.supplement)) {
    if (job.phase !== 'unknown') {
      job.phase = 'unknown';
      job.detail = '原请求是否送达仍未知；已保留现场，不重发。';
      store.save(job, job.detail + ' 请在任务详情核对。', undefined, 'alert');
    }
    return;
  }
  if (job.cleanup && (!('runId' in found) || found.runId !== found.conversation.run?.id))
    return holdCleanup(store,job,'清理请求与当前轮次不一致。');
  receipt(store, job, found.conversation);
}
function reviewChange(host: Host, job: Job, roster?: Map<string, Job>): Job['reviewIssue'] {
  const basis = job.reviewBasis;
  if (!resourceCurrent(host.goals, job.scope, basis?.resource)) return {reason: '依赖的资源已变化，重新核对当前条件。'};
  if (basis?.publication) {
    const original=basis.source && host.store.events([basis.source])[0];
    if (!original || original.role!=='user' || original.reviewOnly || original.input?.mode!=='auto' ||
        !original.input.scopes.includes(job.scope) || !job.sources.includes(original.id) ||
        !job.priorRequest || !job.conversation || !job.run ||
        host.goals.deliveryEvidence.currentPublication(job.scope)!==basis.publication)
      return {reason:'原执行依据或发布版本已变化'};
  }
  const repair = basis?.repair;
  if (repair) {
    const owner = repair.owner === job.id ? job : host.store.get(repair.owner);
    const prior = (j: Job) => j === job ? { ...j, request: job.priorRequest!, priorRequest: undefined } : j;
    const receipt = owner.run ? host.store.receipt(owner, owner.run) : undefined;
    if (repair.request !== job.request || repair.task !== job.id || !job.priorRequest || !job.run || job.lifecycle ||
        !basis?.peers.some(p => p.id === owner.id) || owner.goal !== job.goal || owner.scope !== job.scope ||
        !boundCompletion(prior(job), host.store.receipt(job, job.run)) || !boundCompletion(prior(owner), receipt) ||
        !owner.sources.includes(repair.message) || !receipt.sources.includes(repair.message))
      return { message: repair.message, reason: '补办要求与原回执的绑定已变化' };
  }
  const issue = host.store.requirementConflict(job, new Set(basis?.covered ?? job.lifecycle?.coveredSources), repair?.message);
  if (issue || !basis) return issue;
  if (basis.progression.some(p => host.goals.readProgression(p.scope).revision !== p.revision))
    return {reason: '工作空间推进要求已变化'};
  for (const peer of basis.peers) {
    if (peer.id === job.id) continue;
    const current = roster ? roster.get(peer.id) : host.store.get(peer.id);
    if (!current) return {reason: `关联分工 ${peer.id} 已移除`};
    // Finishing another member of this very batch is expected, not new authority.
    const sameBatch = job.lifecycle && current.lifecycle?.id === job.lifecycle.id;
    if (current.goal !== job.goal || current.cancelled || current.archived || current.paused || current.stopping ||
        current.cleanup || current.requests.length || (!sameBatch && (current.run !== peer.run ||
          current.revision !== peer.revision || current.request !== peer.request)))
      return {reason: `关联分工 ${peer.id} 的复核依据已变化`};
  }
}

async function send(host: Host, job: Job) {
  const {
    goals,
    store,
    port,
    port: { conversations: c },
  } = host;
  const model = choice((await port.catalog()).models, job.selection);
  requireThat(job.selection.connection && host.scopes().includes(job.scope), '工作空间或执行组合不可用。');
  if (job.binding) await checkBinding(port, model, job.binding);
  const current = job.conversation ? bound(job, await c.read(job.scope, job.conversation)) : undefined;
  requireThat(!job.appendRun || (current?.run?.id === job.appendRun && current.run.status === 'running' &&
    !stopPending(current) && !current.run.stopRequested), '原轮已变化或正在停止，未追加或另开执行。', 409);
  const run = current?.run;
  const resume = !!(current && run && job.resumeStopped?.request === job.request && job.resumeStopped.run === run.id &&
    !job.reviewBasis && !job.cleanup && !job.lifecycle && !job.appendRun && !job.attempts &&
    ((run.stopRequested || job.stoppedRun === run.id) && run.status === 'stopped' && run.tools.every(t => t.status === 'completed') ||
      run.stopRequested && run.status === 'unknown' && run.resourcesReleased && run.executionState !== 'active' &&
      run.tools.every(t => t.status !== 'running')));
  if (resume) {
    requireThat(!current.archived && !retainedWorkPending(current) && run.model === model.modelId &&
      run.modelAccountId === model.accountId && run.modelAccountIdentity === model.accountIdentity &&
      run.reasoningEffort === job.selection.effort && run.serviceTier === job.selection.serviceTier &&
      runModel(current)?.connection === job.selection.connection &&
      (job.stopNoticeRun === run.id || job.stoppedRun === run.id || current.revision === job.revision),
      '原执行或执行组合已变化，未接续已停止的任务。', 409);
  }
  function stale(issue: NonNullable<Job['reviewIssue']>) {
    // Rejected sends restore attempts. Bound retries separately across restarts.
    const basis = job.reviewBasis;
    if (reconsider(job, issue)) {
      // Ignore volatile snapshots, queue IDs and alternating error text.
      // A new accepted run, effective input or goal/progression revision
      // creates a new basis. A refusal alone is not execution progress.
      const identity = createHash('sha256').update(JSON.stringify([job.run, job.goalRevision,
        basis?.peers.map(p=>[p.id,p.run]).sort(),basis?.progression, job.sources])).digest('hex');
      job.rejectedCount = identity === job.rejectedReview ? (job.rejectedCount ?? 1)+1 : 1;
      if (job.rejectedCount >= 2) {
        job.reviewBlockedRun = job.run;
        job.checkedRun = job.run;
        job.phase = 'blocked';
        job.detail = '相同复核依据下补办再次被拦截，已停止重复核对。' + issue.reason;
        store.save(job,job.detail,undefined,'review');
        return;
      }
      job.rejectedReview = identity;
      store.save(job, `${job.detail} ${issue.message ?? ''}`);
      return;
    }
    job.reviewIssue = issue;
    report(store, job, `${issue.reason}，旧决定未派发。`);
  }
  if (job.reviewBasis && current && (current.revision !== job.revision || reviewBusy(current, !!job.reviewBasis.repair) || current.run?.id !== job.run ||
      (job.reviewBasis.repair && (current.archived || stopPending(current) || !current.run?.accepted ||
        current.run.status !== 'completed'))))
    return stale({reason: '复核后原执行已变化，未发送旧补办决定。'});
  if (current) {
    if (job.cleanup) requireThat(!active(current) && current.revision === job.revision, '清理前原会话已变化。',409);
    if (job.attempts > 0)
      requireThat(current.revision === job.revision && !reviewBusy(current), '复核后原执行已变化，未发送旧补办决定。', 409);
    requireThat(
      !current.requests.length && !current.pendingSend && current.run && (current.run.status !== 'unknown' || resume),
      '原对话有待答、排队或未知执行；本次未追加，请先核对。',
    );
    requireThat(
      job.run === current.run.id && !current.entries.some((e) => e.sequence > job.lastSequence && e.role === 'user'),
      '用户已直接介入执行或原轮已变化，未追加旧决定。',
    );
    // A supplement has no model parameters. Never send a switch to the old owner.
    const switching = job.binding && !runModel(current, job.binding)?.matches;
    if (switching && active(current)) {
      requireThat(job.handoffRun === current.run.id && !stopPending(current) && !current.run.stopRequested &&
        ['running','starting','completed','tools-active'].includes(current.run.status), '原执行尚未安全结束，未向旧模型追加。', 409);
      const detail = `等待原执行和工具结束，再由 ${model.modelId} 接续。`;
      if (job.detail !== detail) {
        job.detail = detail;
        store.save(job);
      }
      return;
    }
    if (switching && job.handoffRun && !resume) requireThat(current.run.status === 'completed' && current.run.accepted &&
      !stopPending(current) && !current.run.stopRequested && (!current.run.executionState || current.run.executionState === 'ended'),
      '原轮未确认完成，已保留换模要求。', 409);
    requireThat(resume || !active(current) || current.run.status === 'running' ||
      (current.run.status === 'completed' && !reviewBusy(current)), '还有未结束的工具或保留轮，未另开执行。');
    requireThat(current.run.status !== 'running' || (!current.run.stopRequested && !stopPending(current)),
      '原轮正在停止，未向旧执行追加。', 409);
    job.supplement = current.run.status === 'running';
    if (job.handoffRun && !resume && !job.supplement && !job.discussion) {
      requireThat(!current.archived && current.run.id === job.handoffRun, '原执行归属已变化，未送出换模要求。', 409);
      const prior = store.receipt(job, current.run.id);
      if (!prior) {
        job.revision = current.revision;
        await collect(host, job, current, current.run.id, true);
        return;
      }
      requireThat(prior.status === 'completed', '原轮没有有效回执，未自动换模。', 409);
    } else if (!resume && !job.supplement && job.priorRequest && !job.discussion && !store.receipt(job, current.run.id)) {
      // The prior run finished after planning. Reconsider, rather than sending a stale continuation.
      job.phase = 'checking';
      job.detail = '原轮已结束，先核对最新结果和补充要求。';
      job.revision = current.revision;
      await collect(host, job, current, current.run.id, true);
      return;
    }
  }
  const inbox = store.inbox();
  if (job.cleanup) {
    const source = inbox.events[0];
    requireThat(goals.canArchiveSession(job.goal, job.conversation!, []), '原会话仍被其他目标使用，未清理。',409);
    if (job.cleanup.message) {
      requireThat(inbox.events.length === 1 && source?.id === job.cleanup.message && source.control && store.currentInput(source), '取消要求已变化。',409);
      const peers = source.control.tasks.map(t => store.get(t.id));
      if (peers.some(p => p.stopping) || peers.find(p => !p.cancelled)?.id !== job.id) return;
    } else if (inbox.events.length) return;
    requireThat(current, '未确认原会话。', 409);
    const others = store.jobs().filter(other => other.id !== job.id && !other.cancelled && !other.archived && !other.replacedBy);
    const links = job.cleanup.links;
    const shared = links.filter(link =>
      goals.related(link).tasks.some(t => t.id !== job.goal && ['active', 'todo'].includes(String(t.status))) ||
      others.some(other => other.goal !== job.goal && other.links.some(k =>
        k.taskId === link.taskId && k.workspaceId === link.workspaceId)));
    if (shared.length) {
      const goal = goals.read(job.goal);
      requireThat(goal.revision === job.goalRevision && shared.length === links.length &&
        (goal.formalTasks ?? []).every(t => shared.some(k => k.workspaceId === t.workspaceId && k.taskId === t.taskId)),
        '共享与独占资源未能分开核实，已保留现场。', 409);
      // Cancelling this assignment does not release another goal’s ownership.
      job.cleanup.result = 'shared';
      job.cancelled = true;
      job.phase = 'cancelled';
      job.detail = '已取消本任务。其他目标仍在使用关联工程任务，已保留共享工作树和改动。';
      store.save(job, job.detail, inbox.stamp);
      return;
    }
    requireThat(!others.some(other => other.links.some(l => links.some(k =>
      k.taskId === l.taskId && k.workspaceId === l.workspaceId))), '关联工程任务仍被其他任务使用，已保留现场。', 409);
  } else if (job.goal && blocksGoal(inbox.events, job.goal)) return;
  if (!job.discussion && !job.cleanup) {
    const issue = reviewChange(host, job);
    if (issue) return stale(issue);
  }
  const independent = !!job.discussion && !job.goal;
  const goal = independent ? undefined : goals.read(job.goal);
  if (job.reviewBasis && goal?.revision !== job.goalRevision) return stale({reason: '目标版本已变化'});
  requireThat(independent || (goal && goal.revision === job.goalRevision && goal.status === 'active' && goal.workspaceIds?.includes(job.scope)),
    '目标或范围已变化，未派发旧要求。',
  );
  const draft = current ? undefined : await c.readDraft(job.scope, job.id);
  requireThat(!draft?.images.length, '原草稿已有资料，需先核对。');
  const refs = job.discussion?.attachments ?? (job.fileSource ? store.events([job.fileSource])[0]?.input?.attachmentIds : undefined);
  const source = job.fileSource && !refs ? store.files(job.fileSource) : [];
  const indexes = job.discussion?.attachments?.map((_,i) => i) ?? (job.fileSource ? (job.fileIndexes ?? source.map((_, i) => i)) : []);
  // Keep the exact submitted text for reconciliation and direct-input detection.
  // continueRunId is for empty recovery requests, never a new assignment.
  if (resume) job.prompt = '本轮是停止后的新要求。先核对当前成果、旧轮及未决操作。停止请求或资源释放不证明旧命令已经退出或成功。不要重发旧要求、重跑未知命令或与未决操作并发改写同一成果。仅按以下新授权推进，冲突时保留现场并说明。\n\n' + job.prompt;
  job.phase = 'sending';
  if (!store.save(job, undefined, independent ? undefined : inbox.stamp)) return;
  job.version++;
  const input = {
    model: model.modelId,
    modelAccountId: model.accountId,
    modelAccountIdentity: model.accountIdentity,
    ...(job.binding && { modelAccountRevision: model.accountRevision }),
    serviceTier: job.selection.serviceTier,
    reasoningEffort: job.selection.effort,
    connectionId: job.selection.connection,
    text: job.prompt,
    clientRequestId: job.request,
  };
  let submitted = false;
  try {
    let revision = current?.revision;
    let staged = draft;
    const attachmentIds: string[] = [];
    for (const i of indexes) {
      const file = refs ? store.original(job.discussion ? `discussion:${job.id}` : job.fileSource!, refs[i]!) : source[i]!;
      if (current) {
        const added = await c.addAttachment(job.scope, current.id, { ...file, expectedRevision: revision! });
        revision = added.revision;
        attachmentIds.push(added.id);
      } else {
        staged = await c.addDraftImage(job.scope, job.id, { ...file, expectedRevision: staged!.revision });
      }
    }
    // The draft/attachment calls above may have yielded. Revalidate even
    // when the incoming correction has already left the pending queue.
    if (job.reviewBasis) {
      // A sibling may have received a direct intervention before the event
      // consumer updates its job. The local receipt alone cannot fence it.
      for (const peer of job.reviewBasis.peers) {
        if (peer.id === job.id) continue;
        const other = store.get(peer.id);
        if (!other.conversation || (job.lifecycle && other.lifecycle?.id === job.lifecycle.id &&
            other.lifecycle.request && !other.priorRequest)) continue;
        const view = await c.read(other.scope, other.conversation, {limit: 1, compactTools: true});
        if (view.id !== other.conversation || view.workspaceId !== other.scope || view.revision !== peer.revision ||
            view.run?.id !== peer.run || view.run?.status !== 'completed' || !view.run.accepted ||
            view.requests.length || view.pendingSend || view.archived || reviewBusy(view, !!job.reviewBasis.repair) ||
            (job.reviewBasis.repair && stopPending(view))) {
          job.phase = 'queued'; // still before the send boundary
          return stale({reason: `关联分工 ${peer.id} 的执行现场已变化`});
        }
      }
    }
    const latest = store.get(job.id);
    if (job.reviewBasis && latest.version === job.version) {
      const issue = reviewChange(host, job) ?? (goals.read(job.goal).revision !== job.goalRevision ||
        store.inbox().stamp !== inbox.stamp ? {reason: '发送前现场或要求已变化'} : undefined);
      if (issue) {
        job.phase = 'queued'; // no send has been attempted
        return stale(issue);
      }
    }
    requireThat(
      latest.version === job.version &&
        (independent || store.inbox().stamp === inbox.stamp) &&
        (independent || goals.read(job.goal).revision === job.goalRevision) &&
        host.scopes().includes(job.scope),
      '发送前现场或要求已变化，未继续派发。',
    );
    submitted = true;
    if (!current) {
      const result = await c.startDraft(job.scope, job.id, {
        ...input,
        assistantManaged: true,
        permissionMode: 'full-access',
        expectedDraftRevision: staged!.revision,
        attachmentIds: staged!.images.map((i) => i.id),
      });
      receipt(store, job, result.conversation);
    } else if (job.supplement) {
      const { id: runId, participantId, generation } = current.run!;
      const result = await c.supplement(job.scope, current.id, {
        runId,
        participantId,
        generation,
        sameRunOnly: true,
        text: job.prompt,
        clientRequestId: job.request,
        attachmentIds,
      });
      if (result.delivery === 'rejected') {
        submitted = false;
        requireThat(false, '原执行不接受追加；请在任务中核对，未另开一轮。');
      }
      requireThat(result.delivery === 'accepted', '原执行追加结果待核对。', 503);
      receipt(store, job, result.conversation);
    } else {
      const result = await c.send(job.scope, current.id, {
        ...input,
        permissionMode: current.run?.permissionMode ?? 'full-access',
        expectedRevision: revision!,
        attachmentIds,
      });
      receipt(store, job, result.conversation);
    }
  } catch (error) {
    const status = (error as { status?: number }).status;
    job.phase = submitted && !(status && status >= 400 && status < 500) ? 'unknown' : 'blocked';
    job.detail = diagnostic(error) + (job.phase === 'unknown' ? ' 原请求待核对，不自动重发。' : ' 已保留输入。');
    store.save(job, (job.phase === 'unknown' ? '请核对原请求，勿重复提交。' : '未能开始执行，请核对任务设置。') + job.detail, undefined, 'alert');
  }
}
function report(store: AssistantStore, job: Job, text: string) {
  job.detail = text;
  job.phase = 'blocked';
  job.checkedRun = job.run;
  store.save(job, text + ' 请在任务详情核对原执行。', undefined, 'alert');
}
/** Completion is a user decision. Only project a goal delivery if every
 * sibling has delivered and the original target has not been edited. */
function closeout(host: Host, job: Job, view: ConversationView) {
  const { goals, store } = host;
  if (
    job.phase !== 'delivered' ||
    job.closeout === 'manual' ||
    (job.closeout === 'recorded' && (job.idleReview || !job.archiveAfterDelivery))
  )
    return;
  const siblings = store
    .jobs()
    .filter((item) => item.goal === job.goal && !item.archived && !item.replacedBy && !item.cancelled);
  if (
    !siblings.every((item) => item.phase === 'delivered' && !item.paused && !item.stopping) ||
    blocksGoal(store.inbox().events, job.goal)
  )
    return;
  // A pause can end, or the last outstanding job can disappear, without a new receipt.
  // Never infer a goal verdict from the remaining task deliveries.
  const partial = siblings.find((s) => s.taskDelivery);
  if (partial) {
    if (partial.id === job.id) {
      job.phase = 'checking';
      job.checkedRun = undefined;
      store.save(job);
    }
    return;
  }
  const goal = goals.read(job.goal);
  if (job.closeout === 'recorded') {
    const sessionOnly = goal.status==='completed' && goal.deliveryFact && !goal.deliveryFact.keep;
    if (!sessionOnly || goal.attention) return;
    if (
      job.closedRevision !== goal.revision ||
      view.run?.status !== 'completed' ||
      view.retainedRuns?.length
    )
      return;
    if (
      siblings[0]?.id !== job.id ||
      siblings.some(
        (j) =>
          j.closeout !== 'recorded' ||
          j.closedRevision !== goal.revision ||
          j.idleReview ||
          !j.archiveAfterDelivery || j.delivery !== 'idle' ||
          reviewChange(host, j),
      )
    )
      return;
    const inbox = store.inbox();
    if (blocksGoal(inbox.events, job.goal)) return;
    const id = randomUUID();
    store.settle(
      inbox.stamp,
      siblings,
      siblings.map((j) => ({
        ...j,
        idleReview: true,
        goalRevision: goal.revision,
        lifecycle: { id, mode: 'idle', run: j.run },
        phase: 'checking',
        checkedRun: undefined,
        closeout: undefined,
      })),
      { goal: goal.id, task: job.id, role: 'notice', text: '已完成，正在核对会话归档条件。' },
    );
    return;
  }
  if (store.lane === 'execution') {
    // One revision-checked settlement for the whole reviewed roster. A stale
    // worker may not overwrite another task's delivery or user intervention.
    if (siblings.find(j=>j.id===job.id)?.version!==job.version) return;
    const inbox=store.inbox();
    if (blocksGoal(inbox.events,goal.id)) return;
    const roster = new Map(siblings.map(j => [j.id, j]));
    for (const changed of siblings) {
      if (!changed.reviewBasis) continue;
      const issue = reviewChange(host, changed, roster);
      if (!issue) continue;
      store.settle(inbox.stamp, siblings, [{ ...changed, phase: 'checking', checkedRun: undefined,
        reviewBasis: undefined, reviewIssue: issue, detail: '交付依据已变化，重新整体复核。' }],
        { role:'notice', goal:goal.id, task:changed.id, quoteId:issue.message, text:issue.reason });
      return;
    }
    const prior=siblings.some(j=>j.closeout==='recorded' && j.closedRevision===goal.revision);
    const changes=siblings.filter(j=>j.closeout!=='recorded' || j.closedRevision!==goal.revision).map(j=>({...j}));
    const reason=goal.status!=='active' ? '目标已结束' : goal.attention?.kind==='decision' ? '仍有待决定事项' :
      !prior && changes.some(j=>j.goalRevision!==goal.revision) ? '目标版本已更新' : undefined;
    const note={role:'notice' as const,goal:goal.id,task:job.id};
    if(reason){
      store.settle(inbox.stamp,siblings,changes.map(j=>({...j,closeout:'manual' as const})),
        {...note,visible:true,text:`「${goal.title}」${reason}，已保留交付证据，请核对目标。`});
      return;
    }
    const progress=job.goalSummary??job.detail??'';
    const updateProgress=!!progress && progress!==goal.progress && (!goal.progress || siblings.some(j=>j.progressRevision===goal.revision));
    const acceptance=goal.attention?.kind==='acceptance';
    try {
      store.settle(inbox.stamp,siblings,changes,{...note,text:''},()=>{
        const saved=prior || (acceptance && !updateProgress) ? goal : goals.update(goal.id,{
          expectedRevision:goal.revision,
          ...(!job.delivery && !acceptance?{attention:{kind:'acceptance',reason:'相关执行任务已交付，请核对证据后验收。'}}:{}),
          ...(updateProgress?{progress}:{}),
        },acceptance?undefined:job.delivery,job.goalSummary?job.summaryMessage:undefined);
        for(const change of changes){
          change.closeout='recorded';change.closedRevision=saved.revision;
          if(acceptance)change.delivery=undefined;
          if(updateProgress || change.progressRevision===goal.revision)change.progressRevision=saved.revision;
        }
      });
    } catch(error){
      const attempts=Math.max(...siblings.map(j=>j.closings))+1;
      const manual=attempts>=3;
      store.settle(inbox.stamp,siblings,changes.map(j=>({...j,closings:attempts,...(manual?{closeout:'manual' as const}:{})})),
        {...note,visible:manual,text:manual?`「${goal.title}」三次收尾登记未完成，已保留成果。${diagnostic(error)}`:''});
    }
    return;
  }
  const reason = '相关执行任务已交付，请核对证据后验收。';
  const combined = job.goalSummary ?? job.detail ?? '';
  const prior = siblings.find((s) => s.closedRevision === goal.revision && s.closeout === 'recorded');
  if (goal.status !== 'active' || (!prior && (goal.revision !== job.goalRevision || goal.attention))) {
    job.closeout = 'manual';
    store.save(job, '目标已变化或已有待处理事项，保留原记录，请核对本次交付。', undefined, 'alert');
    return;
  }
  const manageProgress = !goal.progress || siblings.some((s) => s.progressRevision === goal.revision);
  try {
    const saved = prior
      ? goal
      : goals.update(goal.id, {
          expectedRevision: goal.revision,
          ...(!job.delivery ? { attention: { kind: 'acceptance', reason } } : {}),
          ...(manageProgress ? { progress: combined } : {}),
        }, job.delivery, job.goalSummary ? job.summaryMessage : undefined);
    job.closeout = 'recorded';
    job.closedRevision = saved.revision;
    if (manageProgress) job.progressRevision = saved.revision;
    store.save(job);
  } catch (error) {
    job.closings++;
    if (job.closings >= 3) {
      job.closeout = 'manual';
      store.save(job, `三次收尾登记未完成，交付仍可查，未代替验收。请核对目标状态。${diagnostic(error)}`, undefined, 'alert');
    } else store.save(job);
  }
}
// Older releases marked the run checked but left only a hidden failure notice.
// Recover only this terminal failure, never intentionally silent intermediate work.
function recoverReport(host: Host, job: Job) {
  const { store, goals } = host;
  if (!job.run || job.priorRequest || job.lastReport?.run === job.run ||
      !job.detail?.startsWith('已停止自动跟进。') || job.taskDelivery?.run === job.run) return;
  const inbox = store.inbox();
  if (blocksGoal(inbox.events, job.goal)) return;
  const goal = goals.read(job.goal);
  if (goal.status !== 'active' || !goal.workspaceIds?.includes(job.scope) || !host.scopes().includes(job.scope)) return;
  const r = store.receipt(job, job.run);
  if (!r || r.status !== 'completed' || !r.final.trim() || r.goal !== job.goal || r.scope !== job.scope ||
      r.run !== job.run || r.task !== job.id || r.conversation !== job.conversation || !r.requests.includes(job.request)) return;
  const roster = store.jobs().filter(j => j.goal === job.goal && !j.archived && !j.cancelled && !j.replacedBy);
  if (!roster.some(j => j.id === job.id && j.version === job.version)) return;
  if (store.reportHistory(goal.id, [job.id]).some(h => h.run === r.run && h.conversation === r.conversation)) return;
  const detail = '暂时无法整理答复。可在任务详情查看原回报，核对后重新复核。';
  store.settle(inbox.stamp, roster, [{ ...job, detail }], {
    task: job.id, goal: job.goal, role: 'notice', visible: true, text: detail,
  });
}
export async function advance(host: Host, job: Job, review = reviewGoal) {
  const { store, port } = host;
  try {
    if (job.archived || job.paused || job.cancelled || job.replacedBy) return;
    // A persisted idle review from older versions has no release authorization.
    if (job.lifecycle?.mode === 'idle' && !job.archiveAfterDelivery) return;
    if (job.cleanup && job.phase === 'blocked') return;
    if (job.replyRecovery && job.phase==='checking') return await review(host,job);
    if (job.phase === 'sending' || job.phase === 'unknown') return await reconcile(host, job);
    if (job.phase === 'queued') return await send(host, job);
    if (!job.conversation) return;
    const view = bound(
      job,
      await port.conversations.read(job.scope, job.conversation, { limit: reviewPageSize, compactTools: true }),
    );
    // A busy thread may have produced more than one page since the last poll.
    // Only backfill the gap when we actually missed a range.
    if (view.nextEntryCursor && ((view.entries[0]?.sequence ?? 0) > job.lastSequence + 1 ||
        (job.openQuestions?.length && view.revision !== job.revision &&
          job.openQuestions.some(d => !view.requests.some(r => r.id === d.request.id))))) {
      const complete = bound(job, await port.conversations.read(job.scope, job.conversation, { compactTools: true }));
      if (complete.revision !== view.revision) return;
      view.entries = complete.entries;
      view.nextEntryCursor = complete.nextEntryCursor;
    }
    // The read can have crossed the start of a sibling's archive writes.
    if (host.deferObservation?.(job)) return;
    const run = view.run;
    if (!run) return;
    if (job.delivery==='ready' && job.phase==='delivered' && job.closeout==='recorded') {
      const goal = host.goals.read(job.goal);
      if (goal.revision!==job.closedRevision) {
        // Recover a committed goal after interruption before the separate job
        // transaction. No generation, visibility write or announcement is replayed.
        const sync = host.goals.releaseSync(goal.id);
        const peers = store.jobs().filter(j=>j.goal===job.goal && !j.archived && !j.cancelled && !j.replacedBy);
        if (sync && sync.revision===goal.revision && sync.from===job.closedRevision && peers.length===sync.jobs.length &&
            peers.every(j=>sync.jobs.some(m=>m.id===j.id && m.run===j.run && m.version===j.version && m.request===j.request))) {
          const inbox=store.inbox();
          if (inbox.awaitingRelay || blocksGoal(inbox.events,goal.id)) return;
          const done=goal.status==='completed';
          const delivery:Job['delivery']=done ? goal.deliveryFact?.keep?'keep':'idle' : goal.delivery;
          store.settle(inbox.stamp,peers,peers.map(j=>({...j,delivery,
            ...(j.deliveryCheck && {phase:'delivered' as const,checkedRun:j.run,closeout:'recorded' as const,deliveryCheck:undefined}),
            closedRevision:goal.revision,goalRevision:goal.revision,
            archiveAfterDelivery:done && delivery==='idle',goalSummary:goal.result?.summary ?? j.goalSummary})),
            {role:'notice',goal:goal.id,task:job.id,text:''});
          return;
        }
        if (goal.status!=='active' || goal.attention) return;
        // A user edit is not a recovery. Continue observing this conversation;
        // an actual new run must not get hidden behind a stale ready marker.
        if (job.run!==run.id && !goal.delivery) job.goalRevision=goal.revision;
      }
    }
    if (job.goal && !job.discussion && host.goals.read(job.goal).status==='completed') {
      if (job.run!==run.id || view.revision!==job.revision || run.status!=='completed' || view.pendingSend ||
          view.requests.length || view.retainedRuns?.length || job.delivery!=='idle') return;
      if (job.lifecycle?.mode==='idle' && job.phase==='checking') await review(host,job);
      else closeout(host,job,view);
      return;
    }
    if (job.cleanup) {
      if (run.id !== job.cleanup.run) return holdCleanup(store,job,'原执行已变化。');
      const changed = job.revision !== view.revision;
      observe(job,view);
      if (!active(view) && !view.requests.length && !view.pendingSend) return await finishCleanup(host,job,view);
      if (changed) {
        job.phase = view.requests.length ? 'waiting' : 'running';
        job.detail = view.requests[0]?.title || '正在核对取消收尾。';
        store.save(job);
      }
      return;
    }
    if (job.discussion && !job.stopping) {
      if (!active(view) && job.binding && !job.proposedTurn && runModel(view, job.binding)?.matches === false) {
        if (job.phase !== 'blocked' || view.revision !== job.revision) {
          observe(job, view);
          job.phase = 'blocked';
          job.detail = '讨论实际执行与指定模型不符，请核对原会话。';
          store.save(job);
        }
        return;
      }
      const phase = active(view) || view.pendingSend || view.requests.length ? 'running' : 'restored';
      if (job.revision !== view.revision || job.phase !== phase || job.title !== discussionTitle(job, view)) {
        observe(job, view);
        job.phase = phase;
        job.detail = job.discussion.handedOff ? '已交办，后续进展在主聊反馈。' :
          view.requests.length ? '讨论中有待答请求' : phase === 'running' ? '讨论中' : '可继续讨论';
        store.save(job);
      }
      return;
    }
    const awaiting = reviewBusy(view);
    if (!job.stopping && !awaiting) {
      // A user can complete several runs in the task before the next poll. Only
      // use entry IDs to locate an original final reply; never infer acceptance.
      const skipped = new Set([
        job.run,
        ...view.entries
          .filter((e) => e.sequence > job.lastSequence && e.role === 'assistant' && !e.subagent && e.kind === 'message')
          .map((e) => e.runId),
      ]);
      for (const id of skipped) {
        if (id && id !== run.id && (await collect(host, job, view, id, true))) return;
      }
    }
    // A sibling may be reviewing this receipt. Don't churn its job version
    // under that reviewer; it will adopt the released revision at settlement.
    const release = store.lane === 'execution' && job.phase === 'checking' && onlyReleased(job, view);
    const changed = (view.revision !== job.revision && !release) || (!job.openQuestions && job.requests.some(r => r.kind === 'question'));
    const previousRun = job.run;
    const direct = observe(job, view);
    if (!job.priorRequest && !job.proposedTurn && job.binding && !runModel(view, job.binding)?.matches) {
      const winner = resolveTaskModelPreference(store.currentExecutor(), store.taskModel(job.id));
      if (winner && runMatchesSelection(view, winner.preference.selection)) {
        job.selection = winner.preference.selection;
        job.binding = undefined;
      }
    }
    if (!job.priorRequest) job.modelEvidence = runModel(view, job.binding);
    if (job.modelEvidence?.matches === false && !awaiting && !job.stopping) {
      if (job.phase !== 'blocked' || changed) report(store, job, '实际执行模型或账号与指定绑定不符，未确认交付。');
      return;
    }
    if (job.stopping && (previousRun !== run.id || direct)) {
      job.stopping = undefined;
      job.stopContext = undefined;
      return report(store,job,'停止期间执行已变化，未清理。');
    }
    if (direct && job.lifecycle) job.lifecycle = undefined;
    if (direct || run.id !== job.checkedRun) {
      if (job.closedRevision && job.delivery && !job.lifecycle && (direct || run.id !== previousRun)) {
        const goal = host.goals.read(job.goal);
        if (goal.revision === job.closedRevision && goal.delivery) {
          const resumed = host.goals.update(job.goal, { expectedRevision: goal.revision, status: 'active' });
          if (job.progressRevision === goal.revision) job.progressRevision = resumed.revision;
          job.goalRevision = resumed.revision;
        }
      }
      job.delivery = undefined;
      job.closeout = undefined;
      job.closedRevision = undefined;
      job.idleReview = false;
    }
    const stopUnresolved = run.stopRequested && (run.status === 'unknown' ||
      (run.status === 'stopped' && run.tools.some(tool => tool.status !== 'completed')));
    if (job.stopping) {
      if (!active(view) && !view.requests.length && !view.pendingSend) {
        afterStop(store, host.goals, job, view);
      } else if (changed) {
        if (stopUnresolved && !view.requests.length && !view.pendingSend) job.stopNoticeRun = run.id;
        job.detail = '停止尚未确认，将继续核对原执行，不重发。';
        store.save(job);
      }
      return;
    }
    if (view.requests.length || view.pendingSend || awaiting) {
      if (stopUnresolved && !view.requests.length && !view.pendingSend && !direct) {
        const notify = job.stopNoticeRun !== run.id;
        if (changed || notify || job.phase !== 'waiting') {
          job.stopNoticeRun = run.id;
          job.phase = 'waiting';
          job.idleReview = false;
          job.detail = '已请求停止，执行结果仍待核对，已有工作已保留。';
          store.save(job, notify ? job.detail : undefined, undefined, notify ? 'status' : undefined);
        }
        return;
      }
      const detail =
        view.requests[0]?.title ||
        view.pendingSend?.reason ||
        run.diagnostic ||
        (run.status === 'unknown' ? '执行结果未知，等待核对，不重发。' : '执行中');
      const phase = view.requests.length || view.pendingSend || run.status === 'unknown' ? 'waiting' : 'running';
      if (changed || job.phase !== phase || job.detail !== detail) {
        const uncertain = run.status === 'unknown' && !view.requests.length && job.detail !== detail;
        const notify = uncertain ? `执行结果未确认，请核对任务，勿重复提交。${run.diagnostic ?? ''}` : direct
          ? `执行对话有新要求：${job.direct}`
          : phase === 'waiting' && !view.requests.length && job.detail !== detail
            ? detail
            : undefined;
        job.phase = phase;
        job.detail = detail;
        job.idleReview = false;
        store.save(job, notify, undefined, uncertain ? 'alert' : undefined);
      }
      return;
    }
    if (job.checkedRun === run.id && !direct && !['running', 'waiting'].includes(job.phase)) {
      if (changed) {
        job.idleReview = false;
        store.save(job);
      } else if (job.phase === 'blocked' && run.status === 'completed' && run.accepted) recoverReport(host, job);
      else if (job.phase==='delivered' && job.closeout==='recorded' && job.delivery==='ready' && store.lane==='execution')
        await review(host,job);
      else closeout(host, job, view);
      return;
    }
    if (run.status === 'stopped' && (run.stopRequested || job.stopNoticeRun === run.id)) {
      job.phase = 'blocked';
      job.checkedRun = run.id;
      job.stoppedRun = run.id;
      job.detail = '本轮执行已停止，已有工作已保留。';
      store.save(job, job.detail, undefined, 'status');
      return;
    }
    if (run.status === 'stopped') return report(store, job, '原执行已停止，未自动继续。');
    if (job.missingSince && !changed && Date.now() - job.updated < 30000) return;
    if (!store.receipt(job, run.id)) {
      await collect(host, job, view, run.id, !!job.priorRequest);
      return;
    }
    if (direct || job.phase !== 'checking' || changed) {
      if (store.lane === 'execution') rememberRelease(job, view);
      job.phase = 'checking';
      job.detail = '正在核对实际结果';
      job.checkedRun = undefined;
      store.save(job, direct ? `执行对话有新要求：${job.direct}` : undefined);
      return;
    }
    await review(host, job);
  } catch (error) {
    if ((error as {code?:string}).code === 'assistant_reply_write_failed') throw error;
    if (host.deferObservation?.(job)) return;
    if (isProcessSwitching(error) && job.phase === 'checking') return;
    if (store.get(job.id).version !== job.version) return;
    const text = diagnostic(error);
    if (job.cleanup && !['sending','unknown','queued'].includes(job.phase) && ++job.failures >= 3)
      return holdCleanup(store,job,text);
    if (job.phase === 'queued') return report(store, job, text);
    if (job.detail !== text || job.cleanup) {
      const changed = job.detail !== text;
      job.detail = text;
      store.save(job, changed ? text : undefined);
    }
  }
}
