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
  checkPeer?: (job: Job) => boolean;
}) {
  const { goal, peers, mode, expectedGoalRevision, allowedPhases, checkPeer } = input;
  requireThat(
    goal.status === 'active' &&
      goal.revision === expectedGoalRevision &&
      goal.attention?.kind !== 'decision' &&
      peers.length > 0 &&
      peers.every(
        (j) =>
          (checkPeer ? checkPeer(j) : true) &&
          j.conversation &&
          j.run &&
          !j.paused &&
          !j.stopping &&
          !j.requests.length &&
          allowedPhases.includes(j.phase) &&
          !j.priorRequest &&
          (!j.lifecycle || j.phase === 'blocked'),
      ),
    `目标「${goal.title}」有不可用、待核对或范围外的执行，未开始归档。`,
    409,
  );
  requireThat(
    !(mode === 'archive' && peers.some((j) => j.phase === 'running')),
    `目标「${goal.title}」仍有执行中任务，未归档。`,
    409,
  );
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
