import type { AssistantAction } from './assistant.ts';
import type { AssistantStore } from '../persistence/assistant-store.ts';
import { diagnostic, requireThat, type Event, type Goals, type Job } from './assistant-contract.ts';
import type { WorkControl } from '../domain/assistant.ts';

export type Control = (input: AssistantAction, current: () => boolean) => Promise<unknown>;
type Request = { message: string; action: 'stop' | 'cancel' | 'pause' | 'resume'; goal: string; task?: string };
export const controlRules = `仅 current 明确要求控制已有工作时返回 control:{message:本条消息ID,action:"stop|cancel|pause|resume",goal:可见目标ID,task:指定任务ID}。整目标才省略 task。pause/resume 只暂停/恢复跟进，不停止执行或恢复归档。取消目标及其任务只填整目标 cancel。只停执行时填 stop 和 task，宿主按 stopTask 保留现场。通常 actions:[]；明确取消重复工作并继续原任务时，同时填一个不同原任务的 continue，brief 只写续办内容。不得用派发代替控制。引用、否定、提问、开发取消功能均不是控制授权。不明确请用 question 澄清。`;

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
      input.mode === 'auto' && !input.previousTasks && !input.material &&
      ['stop', 'cancel', 'pause', 'resume'].includes(action) &&
      event.operation === `${action}${task === undefined ? 'Goal' : 'Task'}${next ? 'AndContinue' : ''}` &&
      revision !== undefined &&
      (!input.goal || input.goal === goal) &&
      (!input.task || task === input.task) &&
      (task === undefined || (typeof task === 'string' && task.length > 0)) &&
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
          (action !== 'stop' || (!!j.run && !!j.conversation && !j.cancelled && ['running', 'waiting'].includes(j.phase))) &&
          !j.replacedBy && (!j.cleanup || j.cancelled || (action === 'cancel' && j.phase === 'blocked')) &&
          j.id !== next?.id &&
          !['sending', 'unknown'].includes(j.phase) &&
          (!j.stopping || action === 'cancel'),
      ),
    '目标或任务已变化、范围不完整或执行结果未知，未控制。',
    409,
  );
  const current = () => store.currentInput(event) && store.inbox().stamp === stamp && goals.read(goal).revision === revision;
  if (action === 'pause' || action === 'resume') {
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
      await control({ action: 'cancel', id: job.id, version: job.version }, current);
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
          (job.stopping || (event.operation === 'stopTask' && job.stoppedFor === event.id) || job.cancelled || (job.cleanup?.message === event.id && job.phase !== 'blocked')),
        job.cleanup?.message === event.id && job.phase === 'blocked' && job.detail
          ? `取消尚未完成：${job.detail}` : '未确认原任务取消，未重发停止。',
        409,
      );
      return job;
    });
    if (jobs.some(j => j.stopping)) return;
    if (event.operation === 'stopTask') {
      requireThat(jobs.length === 1 && jobs[0]!.stoppedFor === event.id, '停止结果未确认。', 409);
      store.batch(stamp, [event], true, () => [], {
        visible: true, confirmation: true, goal, text: '原执行已结束，任务和现场已保留。',
      });
      return;
    }
    if (jobs.some(j => !j.cancelled)) return;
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
