import { createHash } from 'node:crypto';
import type { Job } from '../domain/assistant.ts';
import type { DeliveryPlan, DeliveryTask, SpaceConditions } from '../domain/goal-delivery.ts';
import { deliveryRepository } from '../infrastructure/delivery-events.ts';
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
      return deliveryRepository(root(scope));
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
      const remaining = strings(c?.remaining);
      return {
        scope,
        revision,
        platforms: strings(c?.platforms),
        remaining: remaining.length
          ? remaining
          : [supplement || '按工作空间要求核对交付条件'],
        upgradeRequired: c?.upgradeRequired === true,
        needsAcceptance: c?.needsAcceptance === true,
        // Retention protects the records after delivery, not the engineering phase.
        keep: goal.delivery === 'keep' || goal.deliveryPlan?.spaces.some(s => s.scope === scope && s.keep) === true || c?.keep === true,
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
    verification?: (workspaceId:string, taskId:string)=>string | undefined,
  ) {
    if (goal.status !== 'active' || goal.delivery !== 'ready' || goal.attention) return;
    const old = goal.deliveryPlan;
    const probes = peers.filter(j => j.deliveryCheck);
    if (old && (old.expected !== goal.expected || !same(old.runs, runs(peers.filter(j => !j.deliveryCheck))))) return;
    if (probes.length) {
      // A user instruction selects the goal. Only independent workspace
      // receipts can substantiate delivery, never the instruction itself.
      const check = probes[0]!.deliveryCheck!;
      if (check.revision !== goal.revision || probes.length !== check.scopes.length ||
          !check.scopes.every(scope => probes.some(j => j.scope === scope)) ||
          probes.some(j => !j.review || j.deliveryCheck!.source !== check.source ||
            j.deliveryCheck!.revision !== goal.revision || j.deliveryCheck!.request !== j.request ||
            !j.sources.includes(check.source) || !j.run || j.direct || j.interventions?.length)) return;
      const current = snapshot(goal, peers, requirements, progression, old?.spaces);
      const plan = old ? {...old, runs:current.runs, spaces:current.spaces} : current;
      const publication = {identity:check.source, source:check.source, method:'工作空间核查',
        version:'按核查回执', tag:'交付核查', publishedAt:new Date(Math.max(...probes.map(j=>j.updated))).toISOString()};
      return {scope:probes[0]!.scope, plan, publication, history:undefined, gap:undefined, retry:false};
    }
    for (const { scope } of progression) {
      const repo = repository(scope);
      const publication = repo?.latest();
      if (!repo || !publication) continue;
      // A migration is not an event. Preserve settled legacy decisions
      // until a real trigger, and allow already scheduled checks to run.
      if (old?.checked===publication.identity && !old.checkedSources &&
          (!old.retryAt || old.retryAt>Date.now()) && old.spaces.length===progression.length &&
          old.spaces.every(s=>progression.some(p=>s.scope===p.scope && s.revision===p.revision))) return;
      const current = snapshot(goal, peers, requirements, progression, old?.spaces);
      // Only external inputs participate. A prior model summary, a new
      // database revision or the passing of time is not fresh evidence.
      let reports;
      try {
        reports=current.tasks.map(({workspaceId,taskId})=>verification?.(workspaceId,taskId));
      } catch {
        // A failed read cannot supersede the last known facts.
        return;
      }
      const checkedSources = createHash('sha256').update(JSON.stringify([publication,current,reports])).digest('hex');
      if (old?.checked === publication.identity && old.checkedSources === checkedSources &&
          (!old.retryAt || old.retryAt > Date.now())) return;
      // Never silently drop a task or commit because the backing ref has disappeared.
      const plan = { ...(old ?? current), spaces: current.spaces, checkedSources };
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
          if (!tasks.length) throw Error('目标尚未关联正式任务，无法确认提交纳入情况');
          if (current.tasks.some((t) => t.workspaceId !== scope)) throw Error('无法核实跨空间交付');
          history = repo.history(publication, tasks);
          if (history.missing.length) gap = history.missing.join('；').slice(0, 2000);
        } catch (error) {
          const reason = error instanceof Error && error.message.trim()
            ? error.message.trim().slice(0, 500)
            : '任务、交付提交或标签证据不足';
          const staticMissing = !tasks.length || tasks.some((t) => t.complete && !t.commits.length);
          gap = reason;
          retry = !staticMissing;
        }
      }
      return { scope, plan, publication, history, gap, retry };
    }
  }
  function classifyGoalPublication(
    goal: WorkTask,
    scope: string,
    publicationIdentity: string,
  ): 'included' | 'partial' | 'excluded' | 'unknown' {
    const repo = repository(scope);
    const publication = repo?.latest();
    if (!repo || !publication || publication.identity !== publicationIdentity) return 'unknown';
    const tasks = goal.deliveryPlan?.tasks;
    if (!tasks?.length || tasks.some((t) => t.workspaceId !== scope || !t.complete || !t.commits.length)) return 'unknown';
    return repo.classifyInclusion(publication, tasks);
  }
  return { snapshot, inspect, classifyGoalPublication, currentPublication:(scope:string)=>repository(scope)?.latest()?.identity };
}
