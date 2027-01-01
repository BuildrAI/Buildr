import type { Job } from '../domain/assistant.ts';
import type { DeliveryPlan, DeliveryTask, SpaceConditions } from '../domain/goal-delivery.ts';
import { desktopPlatforms, desktopRepository } from '../infrastructure/desktop-publication.ts';
import type { WorkTask, FormalTaskKey } from './development-workbench.ts';
import type { Progression } from './assistant-progression.ts';

export type ReadCommits = (key: FormalTaskKey) => Pick<DeliveryTask, 'commits' | 'complete'>;
const strings = (v: unknown): string[] =>
  Array.isArray(v) && v.length <= 24 && v.every((s) => typeof s === 'string' && s.trim() && s.length <= 500) ? v : [];
const runs = (jobs: Job[]) => jobs.map(({ id, run, request }) => ({ id, run, request }));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function goalDelivery(root: (scope: string) => string, readCommits?: ReadCommits) {
  function repository(scope: string) {
    try {
      return desktopRepository(root(scope));
    } catch {
      return;
    }
  }
  function snapshot(
    goal: WorkTask,
    peers: Job[],
    requirements: string[],
    progression: (Progression & { scope: string })[],
    conditions?: unknown,
  ): DeliveryPlan {
    const tasks: DeliveryTask[] = [];
    for (const { workspaceId, taskId } of [...(goal.formalTasks ?? []), ...peers.flatMap((j) => j.links)]) {
      if (tasks.some((t) => t.workspaceId === workspaceId && t.taskId === taskId)) continue;
      const key = { workspaceId, taskId };
      try {
        if (readCommits) {
          tasks.push({ ...key, ...readCommits(key) });
          continue;
        }
      } catch {
        /* Missing evidence is not a missing task. */
      }
      tasks.push({ ...key, complete: false, commits: [] });
    }
    const spaces = progression.map(({ scope, revision, supplement }): SpaceConditions => {
      const c = Array.isArray(conditions) && conditions.find((item) => item?.scope === scope);
      const desktop = !!repository(scope);
      const remaining = strings(c?.remaining);
      return {
        scope,
        revision,
        desktop,
        platforms: desktop ? desktopPlatforms : strings(c?.platforms),
        remaining: remaining.length
          ? remaining
          : [desktop ? '三端预发布公开并回读所有资产' : supplement || '按工作空间要求核对交付条件'],
        upgradeRequired: c?.upgradeRequired === true,
        needsAcceptance: c?.needsAcceptance === true,
        keep: c?.keep === true,
      };
    });
    return {
      expected: goal.expected,
      requirements: [
        ...new Set([
          ...requirements,
          ...peers
            .flatMap((j) => [j.direct, ...(j.interventions ?? []).map((i) => i.text)])
            .filter((v): v is string => !!v),
        ]),
      ],
      tasks,
      spaces,
      runs: runs(peers),
    };
  }
  function inspect(
    goal: WorkTask,
    peers: Job[],
    requirements: string[],
    progression: (Progression & { scope: string })[],
  ) {
    if (goal.status !== 'active' || goal.delivery !== 'ready' || goal.attention) return;
    const old = goal.deliveryPlan;
    if (old && (old.expected !== goal.expected || !same(old.runs, runs(peers)))) return;
    for (const { scope } of progression) {
      const repo = repository(scope);
      const release = repo?.latest();
      if (!repo || !release) continue;
      const { inputs: _inputs, ...publication } = release;
      const policyChanged = old?.spaces.some(
        (s) => !progression.some((p) => s.scope === p.scope && s.revision === p.revision),
      );
      if (!policyChanged && old?.checked === publication.identity && (!old.retryAt || old.retryAt > Date.now())) return;
      const current = snapshot(goal, peers, requirements, progression, old?.spaces);
      // Never silently drop a task or commit because the backing ref has disappeared.
      const plan = old ? { ...old, spaces: current.spaces } : current;
      const tasks = current.tasks.filter((t) => t.workspaceId === scope);
      let history: ReturnType<typeof repo.history> | undefined;
      let gap: string | undefined;
      let retry = false;
      if (
        old?.tasks.some(
          (t) =>
            !current.tasks.some(
              (next) =>
                t.workspaceId === next.workspaceId &&
                t.taskId === next.taskId &&
                t.commits.every((c) =>
                  next.commits.some((n) => n.hash === c.hash && n.repositoryId === c.repositoryId),
                ),
            ),
        )
      ) {
        gap = '原任务或提交范围无法核实';
        retry = true;
      } else {
        plan.tasks = current.tasks;
        try {
          if (!tasks.length || current.tasks.some((t) => t.workspaceId !== scope)) throw Error('无法核实跨空间交付');
          history = repo.history(release, tasks);
          if (history.missing.length) gap = history.missing.join('；').slice(0, 2000);
        } catch {
          gap = '任务、制包提交或标签证据不足，将自动补查';
          retry = true;
        }
      }
      return { scope, plan, publication, history, gap, retry };
    }
  }
  return { snapshot, inspect };
}
