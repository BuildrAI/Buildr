import type { AssistantAction } from './assistant.ts';
import type { AssistantStore } from '../persistence/assistant-store.ts';
import { diagnostic, requireThat, type Event, type Goals, type Job, type Input } from './assistant-contract.ts';
import { isGoalHint, type WorkControl } from '../domain/assistant.ts';

export type Control = (input: AssistantAction, current: () => boolean) => Promise<unknown>;
type Request = { message: string; action: 'cancel' | 'pause' | 'resume'; goal: string; task?: string };
export const controlRules = `仅 current 明确要求控制已有工作时返回 control:{message:本条消息ID,action:"cancel|pause|resume",goal:可见目标ID,task:指定任务ID}。整目标才省略 task。pause/resume 只暂停/恢复跟进，不停止执行或恢复归档。取消目标及其任务只填整目标 cancel。通常 actions:[]；明确取消重复工作并继续原任务时，同时填一个不同原任务的 continue，brief 只写续办内容。不得用派发代替控制。引用、否定、提问、开发取消功能均不是控制授权。不明确请用 question 澄清。`;

// Only expose a matching operation for direct requests. The model must still resolve intent and target.
export function controlIntent(input: Input) {
  if (input.mode !== 'auto' || input.previousTasks || input.material) return;
  const text = input.text.replace(/[“「‘"《][^”」’"》]*[”」’"》]/gu, '');
  if (
    /不要|不用|无需|暂不|不能|不可|不取消|不停止|别(?:再)?(?:取消|停止|暂停|恢复)|为什么|为啥|为何|怎么|如何|是否|是不是|了吗|能否|例如|比如|[?？]|(?:开发|实现|修复|添加|支持|提供).*(取消|暂停|恢复)|(?:取消|暂停|恢复).*(功能|能力|按钮|接口|菜单)|\b(?:don't|do not|why|how)\b/i.test(
      text,
    )
  )
    return;
  if (/(?:取消(?!归档|引用)|停止|终止|撤销)(?!要求|指令|跟进)|\b(?:cancel|stop)\b/i.test(text)) return 'cancel';
  if (/暂停|\bpause\b/i.test(text)) return 'pause';
  if (/恢复.*跟进|继续跟进|\bresume tracking\b/i.test(text)) return 'resume';
}

export function quotedCancellation(input: Input) {
  return isGoalHint(input) && !input.replyTo && /^(?:取消|取消目标|取消这个目标)[。！!]?$/u.test(input.text.trim());
}

export async function beginControl(
  store: AssistantStore,
  goals: Goals,
  control: Control,
  event: Event,
  stamp: number,
  request: Request,
  visible: Map<string, Job>,
  revisions: Map<string, number>,
  next?: WorkControl['next'],
) {
  const input = event.input!;
  const { goal, task, action } = request;
  const revision = revisions.get(goal);
  requireThat(
    request.message === event.id &&
      action &&
      controlIntent(input) === action &&
      revision !== undefined &&
      (!input.goal || isGoalHint(input) || input.goal === goal) &&
      (!input.task || task === input.task) &&
      (task === undefined ? /目标|\bgoal\b/i.test(input.text) || (quotedCancellation(input) && goal === input.goal) : typeof task === 'string' && task.length > 0) &&
      (!next || action === 'cancel'),
    '未核实本条控制授权，请明确动作和对象。',
    409,
  );
  const target = goals.read(goal);
  const jobs = store.jobs().filter((j) => j.goal === goal && !j.archived && (!task || task === j.id));
  requireThat(
    ['active', 'todo'].includes(target.status) &&
      target.revision === revision &&
      jobs.length &&
      jobs.every(
        (j) =>
          visible.get(j.id)?.version === j.version &&
          !j.replacedBy && (!j.cleanup || j.cancelled || (action === 'cancel' && j.phase === 'blocked')) &&
          j.id !== next?.id &&
          !['sending', 'unknown'].includes(j.phase) &&
          (!j.stopping || action === 'cancel'),
      ),
    '目标或任务已变化、范围不完整或执行结果未知，未控制。',
    409,
  );
  const current = () => store.currentInput(event) && store.inbox().stamp === stamp && goals.read(goal).revision === revision;
  if (action !== 'cancel') {
    const paused = action === 'pause';
    const active = jobs.filter((j) => !j.cancelled);
    requireThat(active.length, '没有可切换跟进的任务。', 409);
    store.batch(
      stamp,
      [event],
      true,
      () => [],
      { visible: true, confirmation: true, goal, text: paused ? '已暂停助手跟进；原对话仍可工作。' : '已恢复助手跟进，将核对原执行。' },
      active.map((j) => ({ ...j, paused })),
    );
    return;
  }
  // Checkpoint before the first external operation. Recovery observes only; it never sends another stop.
  event.control = {
    goal,
    revision,
    whole: !task,
    tasks: jobs.map(({ id, conversation, run }) => ({ id, conversation, run })),
    next,
  };
  if (!store.batch(stamp, [event], false, () => [])) return;
  for (const job of jobs) {
    if (job.cancelled || job.stopping) continue;
    requireThat(current(), '控制要求已变化。', 409);
    try {
      await control({ action, id: job.id, version: job.version }, current);
    } catch (error) {
      if (!store.get(job.id).stopping) throw error;
    }
  }
}

export async function settleControl(
  store: AssistantStore,
  goals: Goals,
  control: Control,
  event: Event,
  stamp: number,
  resume: (next: NonNullable<WorkControl['next']>) => Job[],
) {
  const { goal, revision, tasks, whole, next } = event.control!;
  const current = () => {
    const inbox = store.inbox();
    return (
      store.currentInput(event) && inbox.stamp === stamp &&
      inbox.events.length === 1 &&
      inbox.events[0]?.id === event.id &&
      goals.read(goal).revision === revision
    );
  };
  let outcome = '';
  try {
    requireThat(current(), '输入或目标已变化，未继续旧决定。', 409);
    const jobs = tasks.map((t) => {
      const job = store.get(t.id);
      requireThat(
        job.goal === goal &&
          !job.replacedBy &&
          job.conversation === t.conversation &&
          (job.run === t.run || (job.cleanup?.message === event.id && job.cleanup.original === t.run)) &&
          (job.stopping || job.cancelled || (job.cleanup?.message === event.id && job.phase !== 'blocked')),
        job.cleanup?.message === event.id && job.phase === 'blocked' && job.detail
          ? `取消尚未完成：${job.detail}` : '未确认原任务取消，未重发停止。',
        409,
      );
      return job;
    });
    if (jobs.some((j) => j.stopping || !j.cancelled)) return;
    const note = jobs.some(j => j.cleanup?.result === 'shared')
      ? '其他目标仍在使用的工程任务、工作树和改动已保留。'
      : jobs.some(j => j.cleanup) ? '已按取消收尾回执处理。' : '未发现需要清理的执行资源。';
    outcome = '已取消指定任务。' + note;
    if (whole) {
      for (const job of jobs)
        if (!job.archived) {
          requireThat(current(), '要求已变化，未继续归档。', 409);
          await control({ action: 'archive', id: job.id, version: job.version }, current);
        }
      requireThat(current(), '要求已变化，未关闭目标。', 409);
      const closed = goals.update(goal, {
        expectedRevision: revision,
        status: 'abandoned',
        result: { summary: '用户明确取消。' + note },
      });
      outcome = `已取消目标「${closed.title}」及关联任务。${note}`;
    }
    store.batch(stamp, [event], true, () => (next ? resume(next) : []), {
      visible: true, confirmation: true, goal,
      text: outcome + (next ? '原任务已排队续办。' : ''),
    });
  } catch (error) {
    store.batch(stamp, [event], true, () => [], { visible: true, goal, text: outcome + diagnostic(error) + '请核对任务状态。' + (next ? '未派发续办。' : '') });
  }
}
