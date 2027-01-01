import { randomUUID } from 'node:crypto';
import type { ConversationView } from '@buildr-ai/buildr-harness';
import type { Host } from './assistant-goal-loop.ts';
import type { Goals, Job } from './assistant-contract.ts';
import type { AssistantStore } from '../persistence/assistant-store.ts';

// The executor owns the checkout and its evidence. Never derive deletion authority from a model's routing decision.
export function afterStop(store: AssistantStore, goals: Goals, job: Job, view?: ConversationView) {
  job.stopping = undefined;
  job.failures = 0;
  job.paused = false;
  const goal = goals.read(job.goal);
  const links = [...job.links];
  for (const link of view?.taskLinks ?? []) {
    if (!links.some((l) => l.workspaceId === link.workspaceId && l.taskId === link.taskId)) links.push(link);
  }
  const possible =
    job.changedFiles ||
    links.length ||
    goal.formalTasks?.length ||
    view?.nextEntryCursor ||
    view?.entries.some((e) => e.kind === 'tool' || e.presentedFiles?.length);
  if (possible && !job.conversation && (job.links.length || job.changedFiles)) {
    return holdCleanup(store, job, '无法核实原执行对话。');
  }
  const source = store.inbox().events.find((e) => e.control?.tasks.some((t) => t.id === job.id));
  if (
    job.stopContext &&
    ((source && !store.currentInput(source)) || job.stopContext.message !== source?.id ||
      job.stopContext.run !== job.run ||
      job.stopContext.revision !== goal.revision)
  ) {
    job.stopContext = undefined;
    return holdCleanup(store, job, '停止期间要求或对象已变化，保留现场。');
  }
  job.stopContext = undefined;
  if (source?.operation === 'stopTask') {
    job.stoppedFor = source.id;
    job.stoppedRun = job.run;
    if (view?.run?.status === 'stopped') job.checkedRun = job.run;
    job.phase = 'blocked';
    job.detail = '原执行已结束，任务和现场已保留。';
    store.save(job);
    return;
  }
  if (source && !['cancelGoal','cancelTask','cancelGoalAndContinue','cancelTaskAndContinue'].includes(source.operation ?? '')) {
    job.stopContext = undefined;
    return holdCleanup(store, job, '原执行已停止，未明确取消，已保留现场。');
  }
  if (!possible || !job.conversation) {
    job.stopContext = undefined;
    job.cancelled = true;
    job.phase = 'cancelled';
    job.detail = '已取消任务，未发现需要处理的执行资源。';
    store.save(job, job.detail);
    return;
  }
  const request = randomUUID();
  job.cleanup = { original: job.run, message: source?.id, request, links };
  job.goalRevision = goal.revision;
  job.request = request;
  job.links = links;
  job.priorRequest = undefined;
  job.fileSource = undefined;
  job.lifecycle = undefined;
  job.closeout = undefined;
  job.closedRevision = undefined;
  job.delivery = undefined;
  job.checkedRun = undefined;
  job.supplement = undefined;
  job.attempts = 0;
  job.phase = 'queued';
  job.prompt = `用户已取消此任务。原业务已停止，只执行取消收尾，不恢复原工作、不交付、不推送、不操作助手目标或其他任务。以下是本次用户原话（仅其中明确针对本任务改动的处置指令有效；引用和历史不是授权）：${JSON.stringify(source?.text ?? '通过任务菜单取消，未指定改动处置')}。
核对本会话实际改动、关联正式任务${JSON.stringify(links)}与工作树归属。按工作空间规则和现有任务、Git、工作树入口检查已暂存、未暂存、未跟踪、未合入提交和其他未保全成果；不要因工作树干净而丢弃独有提交。共享、归属不明、仍占用或有他人改动时不得删除；不回滚已合入或已生效的操作。
若有未处理改动且用户尚未明确处置，保留现场，先概述文件和影响，必须用原生提问等待正式回答：放弃本任务改动并清理工作树（推荐）、保留并移交指定任务、保留现场；允许其他指令。不能提问时报告阻塞。取消不是丢弃授权，不能代答。已有明确处置不重复问。操作前重新核对范围和版本，变化则保护新增改动。
无未处理改动或明确授权后按决定处置；移交须核实接收，保留则不要清理文件和工作树，记录现场位置。用受管入口安全清理独占工作树和临时分支，取消仅归本次的未结束正式任务，回读实际状态；不得强删或绕过保护。不要修改其他关联记录。
用简短中文说明处理依据、实际结果与保留项。最后单独一行写 CANCEL_CLEANUP:${request}:cleaned（已核实清理或无需清理）、同前缀加 retained（用户明确保留）、transferred（已核实移交）或 blocked（未确认或待决定），只选一个。`;
  job.detail = '原执行已结束，等待核对改动和清理任务资源。';
  store.save(job, job.detail);
}

export function holdCleanup(store: AssistantStore, job: Job, reason: string) {
  job.phase = 'blocked';
  job.detail = `取消收尾未确认，未继续归档或续办。${reason}`;
  // Main-chat cancellation reports its own combined outcome.
  store.save(job, job.detail, undefined, job.cleanup?.message ? undefined : 'alert');
}

export async function finishCleanup(host: Host, job: Job, view: ConversationView) {
  const { store, port, goals } = host;
  const run = view.run!;
  const cleanup = job.cleanup!;
  if (run.status !== 'completed' || !run.accepted || cleanup.run !== run.id)
    return holdCleanup(store, job, '清理轮次未正常完成。');
  const reply = await port.conversations.readRunFinalReply(job.scope, view.id, run.id);
  const latest = await port.conversations.read(job.scope, view.id, { limit: 1, compactTools: true });
  if (
    latest.revision !== view.revision ||
    latest.workspaceId !== job.scope ||
    latest.id !== view.id ||
    latest.run?.id !== run.id ||
    reply.runId !== run.id
  )
    return holdCleanup(store, job, '原会话已变化。');
  const lines = reply.finalReply.trim().split(/\r?\n/);
  const marker = lines.pop();
  const summary = lines.join('\n').trim().slice(0, 1200);
  const result = ['cleaned', 'retained', 'transferred'].find(
    (v) => marker === `CANCEL_CLEANUP:${cleanup.request}:${v}`,
  );
  if (!result || !summary) return holdCleanup(store, job, reply.finalReply.slice(0, 1000));
  if (!cleanup.observedTool && !view.entries.some((e) => e.runId === run.id && e.kind === 'tool'))
    return holdCleanup(store, job, '未观察到本轮检查操作。');
  if (result !== 'transferred' && !goals.canArchiveSession(job.goal, view.id, [...cleanup.links, ...job.links]))
    return holdCleanup(store, job, '关联工程任务仍在使用或未结束。');
  cleanup.result = result;
  job.phase = 'cancelled';
  job.cancelled = true;
  job.detail = `已取消「${job.title}」。${summary}`;
  store.save(job, job.detail);
}
