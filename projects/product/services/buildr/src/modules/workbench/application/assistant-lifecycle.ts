import type { Goals, Job } from './assistant-contract.ts';
import { requireThat } from './assistant-contract.ts';

export const DEFAULT_FINISH_BRIEF = '核对并完成本任务收尾；无变更无需制造提交，有未完成项或阻塞直接说明。';

export type GoalLifecycleMode = 'finish' | 'archive';

// Each key identifies a source in this review, not a durable requirement or permission.
export function coversGoal(keys: string[], coverage: unknown) {
  if (!Array.isArray(coverage) || coverage.length !== keys.length) return false;
  const remaining = new Set(keys);
  return coverage.every((item) =>
    remaining.delete(item?.key) &&
    (item.status === 'met' || item.status === 'superseded') &&
    typeof item.basis === 'string' && !!item.basis.trim(),
  );
}

export function selectFinishTasks(
  goal: ReturnType<Goals['read']>,
  peers: Job[],
  mode: GoalLifecycleMode,
  finishTasks?: unknown,
): Job[] {
  if (mode === 'archive') {
    if (finishTasks !== undefined) {
      requireThat(
        Array.isArray(finishTasks) && finishTasks.length === 0,
        '仅归档不派发工程收尾指令。',
        400,
      );
    }
    return [];
  }
  if (finishTasks === undefined) {
    return peers.filter(
      (j) =>
        j.phase !== 'delivered' ||
        (j.changedFiles && j.readOnlyRun !== j.run) ||
        j.links.length ||
        goal.formalTasks?.length,
    );
  }
  requireThat(
    Array.isArray(finishTasks) &&
      new Set(finishTasks).size === finishTasks.length &&
      finishTasks.every((id) => typeof id === 'string' && peers.some((j) => j.id === id)),
    '收尾任务列表包含无效、重复或不属于该目标的任务。',
    400,
  );
  const selected = new Set(finishTasks as string[]);
  return peers.filter((j) => selected.has(j.id));
}

export function validateGoalLifecycle(input: {
  goal: ReturnType<Goals['read']>;
  peers: Job[];
  mode: GoalLifecycleMode;
  expectedGoalRevision: number;
  allowedPhases: readonly Job['phase'][];
  userRequested?: boolean;
  checkPeer?: (job: Job) => boolean;
}) {
  const { goal, peers, mode, expectedGoalRevision, allowedPhases, checkPeer } = input;
  const check = (ok: unknown, reason: string) => requireThat(ok, `目标「${goal.title}」${reason}，未启动${mode === 'finish' ? '收尾' : '归档'}。`, 409);
  check(goal.status === 'active', '已不在进行中');
  check(goal.revision === expectedGoalRevision, '版本已变化');
  check(input.userRequested || goal.attention?.kind !== 'decision', '有待决定事项');
  check(peers.length, '没有可核对的执行');
  for (const job of peers) {
    check(!checkPeer || checkPeer(job), '执行版本已变化或不在本次范围');
    check(job.conversation && job.run, '缺少原执行会话或轮次');
    check(!job.paused, '执行已暂停');
    check(!job.stopping, '正在停止执行');
    check(!job.requests.length, '有未回答的执行请求');
    check(!job.priorRequest, '上一条派发尚未确认');
    check(!job.lifecycle || job.phase === 'blocked', '已有收尾批次');
    check(mode !== 'archive' || job.phase !== 'running', '仍有执行中任务');
    check(allowedPhases.includes(job.phase), '执行尚未就绪');
  }
}

export function buildLifecycleUpdates(input: {
  lifecycleId: string;
  mode: GoalLifecycleMode;
  goal: ReturnType<Goals['read']>;
  peers: Job[];
  sent: Job[];
  appendSources?: string[];
  coveredSources?: string[];
  userRequested?: boolean;
}): Job[] {
  const { lifecycleId, mode, goal, peers, sent, appendSources } = input;
  const sentById = new Map(sent.map((job) => [job.id, job]));
  const goalRevision = sent[0]?.goalRevision ?? goal.revision;
  return peers.map((j) => {
    const next = sentById.get(j.id);
    const lifecycle = {
      id: lifecycleId, mode,
      ...(input.coveredSources?.length && { coveredSources: input.coveredSources }),
      ...(input.userRequested ? { userRequested: true } : {}),
      request: next?.request,
      run: next ? undefined : j.run,
    };
    if (next) {
      return { ...next, lifecycle, changedFiles: j.changedFiles, lastReport: j.lastReport };
    }
    return {
      ...j,
      lifecycle,
      goalRevision,
      phase: 'checking',
      checkedRun: undefined,
      closeout: undefined,
      attempts: 0,
      sources: appendSources?.length ? [...new Set([...j.sources, ...appendSources])] : j.sources,
    };
  });
}
