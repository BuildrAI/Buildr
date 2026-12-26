import type { ConversationView } from '@buildr-ai/buildr-harness';
import { requireThat, type Job } from './assistant-contract.ts';
import type { Host } from './assistant-goal-loop.ts';

// Never infer a final result from a progress message or from a new turn starting.
export async function collect(host: Host, job: Job, view: ConversationView, runId: string, prior = false) {
  const { store, port } = host;
  if (store.receipt(job, runId)) return false;
  const current = view.run?.id === runId ? view.run : undefined;
  const reply = await port.conversations.readRunFinalReply(job.scope, view.id, runId);
  const external = runId !== job.run;
  if (!current && !reply.finalReply.trim()) return false;
  if (current?.status === 'completed' && current.accepted && reply.runId === runId && !reply.finalReply.trim()) {
    const text = '执行已结束，尚未收到完整回报，将按原轮补查，不重复执行。';
    if (!job.missingSince) {
      job.phase = 'waiting';
      job.missingSince = Date.now();
      job.detail = text;
      store.save(job, text);
    } else store.save(job);
    return false;
  }
  job.missingSince = undefined;
  requireThat(reply.runId === runId, '结果不属于原执行。', 409);
  const entries = view.entries.filter((e) => e.runId === runId && !e.subagent);
  const valid = current?.status === 'completed' && current.accepted && reply.finalReply.trim();
  if (current) {
    job.phase = 'checking';
    job.checkedRun = undefined;
    job.result = reply.finalReply;
    job.detail = valid ? '正在核对目标结果' : current.diagnostic || '执行未确认完成，缺少结果证据。';
  }
  const request = prior ? (job.priorRequest ?? job.request) : job.request;
  return store.collect(job, {
    receivedAt: new Date().toISOString(),
    workspaceName: job.workspaceName,
    task: job.id,
    goal: job.goal,
    scope: job.scope,
    conversation: view.id,
    run: runId,
    requests: external ? [] : (job.runRequests ?? [request]),
    sources: external ? [] : prior ? (job.priorSources ?? job.sources) : job.sources,
    assignment: (prior ? job.priorAssignment : job.assignment) ?? job.title,
    status: valid ? 'completed' : current?.status === 'completed' ? 'unconfirmed' : (current?.status ?? 'historical'),
    final: reply.finalReply,
    steps: entries
      .filter((e) => e.kind === 'tool')
      .slice(-24)
      .map((e) => ({ name: e.name, status: e.status })),
    files: entries.flatMap((e) => e.presentedFiles?.map((f) => f.path) ?? []),
  });
}
