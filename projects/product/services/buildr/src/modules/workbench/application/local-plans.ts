import { planStore } from '../persistence/plan-store.ts';
import { nextTime, scheduleOf, type Plan, type PlanRun, type Settings } from '../domain/local-plans.ts';
import { generationPolicy } from '@buildr-ai/buildr-harness';
import { chatIssue, diagnostic, requireThat, type AssistantPort } from './assistant-contract.ts';
import { workTaskId } from './development-workbench.ts';
import { inspectPlan, type planInputs } from './plan-execution.ts';
import type { Bots } from './bot-instances.ts';

export type Plans = ReturnType<typeof localPlans>;
export function localPlans(
  root: () => string,
  bots: Bots,
  names: () => Record<string, string>,
  connect: () => Promise<AssistantPort>,
  inputs: ReturnType<typeof planInputs>,
  clock = Date.now,
  onMutation?: () => void,
) {
  const store = planStore(root);
  let timer: NodeJS.Timeout | undefined;
  const active = new Set<Promise<void>>();
  function settings(raw: any, owner: string | null, now: number, previous?: Plan): Settings {
    requireThat(
      typeof raw?.name === 'string' &&
        raw.name.trim() &&
        raw.name.length <= 100 &&
        typeof raw.instruction === 'string' &&
        raw.instruction.trim() &&
        raw.instruction.length <= 3000,
      '请填写计划名称和工作要求。',
    );
    requireThat(raw.mode === 'due' || raw.mode === 'read', '请选择到期处理方式。');
    const zone = previous?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    requireThat(!raw.zone || raw.zone === zone, '时区已变化，请刷新核对。', 409);
    const value: Settings = {
      name: raw.name.trim(),
      instruction: raw.instruction.trim(),
      zone,
      mode: raw.mode,
      schedule: scheduleOf(raw.schedule, now, previous?.schedule),
      notify: !owner ? 'never' : raw.mode === 'read' && raw.notify === 'findings' ? 'findings' : 'always',
      scope: undefined,
      model: undefined,
      source: undefined,
      site: undefined,
    };
    if (raw.mode === 'read') {
      requireThat(
        typeof raw.scope === 'string' && Object.hasOwn(names(), raw.scope) && ['tasks', 'audit'].includes(raw.source),
        '请选择可用工作空间和只读资料。',
      );
      const pick = raw.model;
      requireThat(
        typeof pick?.model === 'string' &&
          pick.model &&
          typeof pick.identity === 'string' &&
          pick.identity &&
          !pick.connection,
        '请选择可独立使用的无工具模型。',
      );
      const site = inputs.site(raw.scope);
      requireThat(
        !previous || previous.scope !== raw.scope || previous.site === site,
        '工作空间目录已变化，请新建计划重新授权。',
        409,
      );
      Object.assign(value, {
        scope: raw.scope,
        site,
        source: raw.source,
        model: { model: pick.model, identity: pick.identity },
      });
    }
    return value;
  }
  const available = (plan: Plan) => !plan.owner || !bots.frozen(plan.owner);
  function deliver(run: PlanRun) {
    if (run.delivery !== 'pending') return;
    let delivered = false;
    try {
      const { assistant } = bots.open(run.plan.owner!);
      assistant.planNotice(run);
      delivered = true;
    } catch {
      /* Delivery is not part of execution. Never rerun to resend. */
    }
    store.update(run, { delivery: delivered ? 'sent' : 'failed' });
  }
  function finish(run: PlanRun, state: PlanRun['state'], summary: string, findings = false) {
    const { plan } = run;
    const notify = plan.owner && (plan.notify === 'always' || findings || state !== 'success');
    const result = store.update(run, { state, summary, findings, delivery: notify ? 'pending' : 'none' });
    if (result.goal && plan.owner) {
      try {
        bots.open(plan.owner).assistant.planResult(result);
      } catch {
        console.warn('计划已保存，但助手目标已变化或不可用。');
      }
    }
    deliver(result);
  }
  async function execute(run: PlanRun) {
    const { plan } = run;
    if (run.state !== 'running') return;
    if (plan.mode === 'due') return finish(run, 'success', plan.instruction);
    let result;
    try {
      const bot = plan.owner ? bots.open(plan.owner) : undefined;
      if (bot) {
        const goal = bot.goals.create({
          title: `计划 · ${plan.name}`,
          expected: plan.instruction,
          requestId: `plan:${run.id}`,
          status: 'active',
          workspaceIds: [plan.scope!],
        });
        run = store.update(run, { goal: goal.id });
      }
      requireThat(Object.hasOwn(names(), plan.scope!), '所选工作空间已不可用。', 409);
      result = await inspectPlan(run, await connect(), inputs, bot);
    } catch (error) {
      return finish(run, 'failed', diagnostic(error));
    }
    finish(run, 'success', result.summary, result.findings);
  }
  function launch(run: PlanRun) {
    const work = execute(run)
      .catch(() => {
        console.warn('计划回执无法核实，未重复执行。');
      })
      .finally(() => active.delete(work));
    active.add(work);
    return work;
  }
  function tick() {
    return Promise.all(store.due(clock(),available).map(launch));
  }
  function mutate(raw: any, owner?: string) {
    requireThat(typeof raw?.id === 'string' && workTaskId.test(raw.id), '请核对计划身份。');
    const now = clock();
    if (raw.action === 'create') {
      const selected = owner ?? raw.owner ?? null;
      requireThat(
        (!owner || raw.owner === undefined || raw.owner === owner) &&
          (selected === null || bots.list().includes(selected)),
        '请选择有效助手。',
      );
      return store.create(raw.id, selected, settings(raw, selected, now), now);
    }
    const plan = store.get(raw.id, owner);
    requireThat(available(plan), '助手正在删除。',409);
    requireThat(raw.owner === undefined || raw.owner === plan.owner, '不支持迁移归属。');
    requireThat(raw.action !== 'end' || raw.confirm === true, '请确认结束计划。');
    const edited = raw.action === 'edit' ? settings(raw, plan.owner, now, plan) : undefined;
    const changed = store.change(raw.id, owner, raw.version, raw.action, now, edited);
    if (changed.run) void launch(changed.run);
    return changed.plan;
  }
  return {
    hasEditable: (owner?:string) => store.hasEditable(owner && !bots.frozen(owner) ? owner : undefined),
    list: (owner?:string) => store.list(owner).filter(available),
    detail(id:string, owner?:string) {
      const item = store.detail(id,owner);
      requireThat(available(item.plan), '助手正在删除。',409);
      return item;
    },
    mutate(raw:any, owner?:string) {
      const result = mutate(raw,owner);
      onMutation?.();
      return result;
    },
    tick,
    context: () => ({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone, workspaces: names() }),
    preview: (raw: any) => {
      const now = clock(),
        previous = raw.id ? store.get(raw.id, raw.owner ?? undefined) : undefined;
      const zone = previous?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      return { zone, next: nextTime(scheduleOf(raw.schedule, now, previous?.schedule), zone, now) };
    },
    async models() {
      const { models } = await (await connect()).catalog();
      return models
        .filter((m) => generationPolicy(m).direct && !chatIssue(m))
        .map((m) => ({ model: m.id, identity: m.accountIdentity, label: `${m.accountLabel} · ${m.label}` }));
    },
    start() {
      if (timer) return;
      const wake = () => {
        try {
          void tick().catch(() => console.warn('计划调度暂不可用。'));
        } catch {
          console.warn('无法读取计划。');
        }
      };
      timer = setInterval(wake, 5000);
      timer.unref();
      for (const run of store.unfinished()) {
        if (!available(run.plan)) continue;
        if (run.state === 'running') finish(run, 'unknown', '后台中断，未取得完整回执，未自动重试。');
        else deliver(run);
      }
      wake();
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
    async drain() {
      clearInterval(timer);
      timer = undefined;
      if (!active.size) return;
      let timeout: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          Promise.allSettled(active),
          new Promise((resolve) => {
            timeout = setTimeout(resolve, 30000);
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}
