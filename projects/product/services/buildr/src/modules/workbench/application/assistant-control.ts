import type { AssistantAction } from './assistant.ts';
import type { AssistantStore } from '../persistence/assistant-store.ts';
import { diagnostic, requireThat, type Event, type Goals, type Job } from './assistant-contract.ts';
import type { WorkControl } from '../domain/assistant.ts';

export type Control = (input: AssistantAction, current: () => boolean, relay?: Event) => Promise<unknown>;
type Request = { observe?: boolean; message: string; action: 'stop' | 'cancel' | 'pause' | 'resume' | 'recheck' | 'retryReply' | 'reconcileReply' | 'assessDelivery'; goal: string; task?: string };
export const controlRules = `relayedOperation 是答复转述的动作及范围，须独立核对原话。cancelTask 取消单项，stopTask 只停止执行；不一致时澄清。仅 current 明确要求控制已有工作时返回 control:{message:本条消息ID,action:"stop|cancel|pause|resume|recheck|retryReply|reconcileReply|assessDelivery",goal:可见目标ID,task:指定任务ID}。整目标才省略 task。assessDeliveryTask 对应 assessDelivery 和 task，仅核对已答复目标交付条件，不派发、不重发答复、不验收，独立调用，不带 observe。reconcileReplyTask 对应 reconcileReply 和 task，仅核对并关联现有主聊答复，不重发或生成新答复，独立调用，不带 observe。retryReplyTask 对应 retryReply 和 task，仅重新整理已复核答复，须单独调用，不带 observe。recheckTask 对应 recheck 和 task，仅重新复核该任务所属目标的已有回报，必须单独使用，不带 observe，不重发执行。pause/resume 只暂停/恢复跟进，不停止执行或恢复归档。取消目标及其任务只填整目标 cancel。只停执行时填 stop 和 task，宿主按 stopTask 保留现场。按本条要求自主选择工具。控制与其他分工分步调用：在 control 内加 observe:true 并返回 actions:[]，宿主将工具结果 controlResult 与原话交还你再决定，可答复、讨论或按授权派发。无后续要求时省略 observe。单独控制不变更目标的 state，返回 actions:[]、state:[]，保留原目标无需填 keep；明确取消重复工作并继续原任务时，同时填一个不同原任务的 continue，brief 只写续办内容。不得用派发代替控制。引用、否定、提问、开发取消功能均不是控制授权。不明确请用 question 澄清。`;

// Consume the control permit in the same transaction that publishes its result.
// No proposed action survives across the external operation.
function finishControl(
  store: AssistantStore, stamp: number, event: Event, goal: string, tasks: string[],
  detail: string, observe?: boolean, held: Job[] = [], status: 'confirmed' | 'unknown' = 'confirmed',
) {
  if (observe) {
    event.controlResult = { operation: event.operation!, goal, tasks, detail, status };
    delete event.control;
    delete event.operation;
    delete event.lastError;
  }
  store.batch(stamp, [event], !observe, () => [], {
    visible: true, confirmation: true, goal, text: detail,
  }, held);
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
    (request.observe === undefined || (request.observe === true && !next)) &&
      request.message === event.id &&
      input.mode === 'auto' && !input.previousTasks && !input.material &&
      ['stop', 'cancel', 'pause', 'resume', 'recheck','retryReply','reconcileReply','assessDelivery'].includes(action) &&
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
  if (action === 'recheck' || action === 'retryReply' || action === 'reconcileReply' || action === 'assessDelivery') {
    requireThat(task && !request.observe && !event.controlResult && !input.files && !input.file,
      '重新复核仅接受独立的原任务核对要求。',409);
    await control({action, id:task, version:jobs[0]!.version, goalRevision:revision}, current, event);
    return;
  }
  if (action === 'pause' || action === 'resume') {
    const paused = action === 'pause';
    const active = jobs.filter((j) => !j.cancelled);
    requireThat(active.length, '没有可切换跟进的任务。', 409);
    finishControl(store, stamp, event, goal, active.map(j => j.id),
      paused ? '已暂停助手跟进；原对话仍可工作。' : '已恢复助手跟进，将核对原执行。',
      request.observe, active.map(j => ({ ...j, paused })));
    return;
  }
  // Checkpoint before the first external operation. Recovery observes only; it never sends another stop.
  event.control = {
    observe: request.observe,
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
  const { goal, revision, tasks, whole, next, observe } = event.control!;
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
    if (jobs.some(j => j.stopping)) {
      if (event.operation === 'stopTask' && tasks[0]?.run && jobs[0]?.stopNoticeRun === tasks[0].run) {
        finishControl(store, stamp, event, goal, tasks.map(t => t.id),
          '已请求停止，仍有操作结果待核对，未重新执行。', observe,
          [{ ...jobs[0]!, stopping: undefined, stopContext: undefined, phase: 'waiting' }], 'unknown');
      }
      return;
    }
    if (event.operation === 'stopTask') {
      requireThat(jobs.length === 1 && jobs[0]!.stoppedFor === event.id, '停止结果未确认。', 409);
      finishControl(store, stamp, event, goal, tasks.map(t => t.id), '原执行已结束，任务和现场已保留。', observe);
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
    if (observe) return finishControl(store, stamp, event, goal, tasks.map(t => t.id), outcome, true);
    store.batch(stamp, [event], true, () => (next ? resume(next) : []), {
      visible: true, confirmation: true, goal,
      text: outcome + (next ? '原任务已排队续办。' : ''),
    });
  } catch (error) {
    store.batch(stamp, [event], true, () => [], { visible: true, goal, text: outcome + diagnostic(error) + '请核对任务状态。' + (next ? '未派发续办。' : '') });
  }
}
