import { assistantWindows } from './assistant-window.ts';
import { validateAttachmentBytes, attachmentLimits } from '@buildr-ai/buildr-harness';
import { workTaskId } from './development-workbench.ts';
import { randomUUID } from 'node:crypto';
import type { AssistantPort, Incoming, Goals } from './assistant-contract.ts';
import { chatIssue, diagnostic, incoming, modelBudget, promptReserve, requireThat } from './assistant-contract.ts';
import { assistantStore } from '../persistence/assistant-store.ts';
import { planBatch } from './assistant-planner.ts';
import { mentions, taskScopes } from './assistant-routing.ts';
import { advance } from './assistant-execution.ts';

export type AssistantAction = {
  action: 'pause' | 'resume' | 'cancel' | 'archive' | 'reply';
  id: string;
  version: number;
  request?: string;
  answer?: unknown;
};
export function createAssistant(
  root: () => string,
  goals: Goals,
  scopes: () => string[],
  connect: () => Promise<AssistantPort>,
  names: () => Record<string, string> = () => ({}),
) {
  const store = assistantStore(root);
  const windows = assistantWindows();
  let timer: NodeJS.Timeout | undefined;
  let planning: Promise<void> | undefined,
    cursor = 0,
    stopped = false,
    issue = '';
  const polling = new Map<string, Promise<void>>();
  const accept = (raw: Incoming) => {
    const input = incoming(raw);
    const chunks = (raw.files ?? (raw.file ? [raw.file] : [])).map(({ data }) => {
      const bytes = Buffer.from(data, 'base64');
      requireThat(bytes.length && bytes.toString('base64') === data, '附件为空或编码无效。');
      requireThat(bytes.length <= 4 * 1024 * 1024, '附件超过 4 MiB。');
      return bytes;
    });
    const data = chunks.length ? Buffer.concat(chunks) : undefined;
    requireThat(!data || data.length <= 12 * 1024 * 1024, '附件总计不能超过 12 MiB。');
    store.accept(input, data, () => {
      // Derive destinations only on first acceptance. A retry remains bound to
      // the original message even if the workspace directory has since changed.
      if (input.routing === 'task' && !input.goal && input.mode !== 'chat') {
        // Only an explicitly named and unambiguous target may supply defaults.
        const candidates = goals.list({ status: 'open', limit: 100 });
        const named = candidates.tasks.filter(
          (g) =>
            input.text.includes(g.id) ||
            ['「' + g.title + '」', '“' + g.title + '”', '目标：' + g.title + '。'].some((label) =>
              input.text.includes(label),
            ),
        );
        if (named.length === 1 && candidates.tasks.length < 100) {
          input.goal = named[0]!.id;
          input.goalRevision = named[0]!.revision;
        }
      }
      if (input.routing === 'task' && input.mode !== 'chat') {
        const job = input.task ? store.get(input.task) : undefined;
        const goal = input.goal ? goals.read(input.goal) : undefined;
        const directory = names();
        input.scopes = taskScopes(input, directory, goal, job);
        if (
          !goal &&
          input.mode === 'auto' &&
          !input.file &&
          !input.scopes.length &&
          mentions(input.text, directory) !== null
        ) {
          // A bare follow-up can address the preceding work, never start work in
          // an inferred workspace. A previous discussion is not authorization.
          const previous = store
            .view()
            .messages.reverse()
            .find((e) => e.input)?.input;
          if (previous?.routing === 'task' && previous.assistant.identity === input.assistant.identity) {
            const candidates = store
              .jobs()
              .filter(
                (j) =>
                  j.sources.at(-1) === previous.id &&
                  (j.conversation || j.phase === 'queued') &&
                  !j.cancelled &&
                  !j.archived &&
                  !j.paused &&
                  !j.stopping &&
                  directory[j.scope],
              );
            if (candidates.length) {
              input.previousTasks = candidates.map((j) => j.id);
              input.scopes = [...new Set(candidates.map((j) => j.scope))];
            }
          }
        }
        if (job) input.executor = job.selection;
        if (input.file || input.material)
          requireThat(input.executor && input.scopes.length === 1, '请先在模型设置中配置新执行任务的模型。');
      }
      requireThat(
        input.scopes.every((id) => scopes().includes(id)),
        '只能使用已登记且可用的工作空间。',
      );
      if (input.goal) {
        const goal = goals.read(input.goal);
        requireThat(goal.revision === input.goalRevision, '目标已变化，请刷新。', 409);
        if (input.material)
          requireThat(
            goal.materials?.some((m) => m.id === input.material && m.workspaceId === input.scopes[0]),
            '所选资料不属于目标工作空间。',
          );
      }
      if (input.task) {
        const job = store.get(input.task);
        requireThat(
          job.goal === input.goal && input.scopes.length === 1 && job.scope === input.scopes[0],
          '执行范围与原任务不一致。',
          409,
        );
      }
    });
    return { id: input.id };
  };
  async function choices() {
    const port = await connect();
    const [{ models }, { connections }] = await Promise.all([port.catalog(), port.connections.list()]);
    return {
      models: models
        .filter((m) => m.available)
        .map((m) => ({
          id: m.id,
          modelId: m.modelId,
          identity: m.accountIdentity,
          label: `${m.accountLabel} · ${m.label}`,
          chat: !chatIssue(m),
          issue: chatIssue(m),
          account: m.accountLabel,
          accountId: m.accountId,
          name: m.label,
          window: m.contextWindow,
          inputBudget: modelBudget(m) - promptReserve,
          images: m.images,
          defaultEffort: m.defaultReasoningEffort,
          efforts: m.reasoningEfforts ?? [],
          executors: connections
            .filter((c) => {
              if (!c.enabled || c.sendGate?.state === 'paused' || !c.capabilities.text) return false;
              const declared = m.executorCompatibility?.find((item) => item.connectionId === c.id);
              if (declared) return declared.compatible;
              if (m.sharing?.kind === 'executor-exclusive') return m.sharing.executors.includes(c.id);
              return (
                c.modelPolicy?.native?.sourceProviders.includes(m.provider) ||
                (!c.modelPolicy?.native?.exclusive && !!c.modelPolicy?.gateway && m.inference !== 'none')
              );
            })
            .map((c) => ({ id: c.id, label: c.label })),
        })),
    };
  }
  function view(before?: number) {
    const { messages, jobs, pending, earlier } = store.view(before);
    return {
      messages: messages.map(({ input, ...event }) => ({
        ...event,
        fileName: input?.files?.map((f) => f.name).join('、') ?? input?.file?.name,
      })),
      pending,
      earlier,
      issue,
      jobs: jobs.map(({ prompt, assignment, selection, assistant, request, fileSource, fileIndexes, ...job }) => ({
        ...job,
        model: selection.model,
        connection: selection.connection,
      })),
    };
  }
  async function control(input: AssistantAction) {
    requireThat(input && typeof input.id === 'string', '请选择执行任务。');
    const job = store.get(input.id);
    requireThat(job.version === input.version && !job.archived, '执行任务已变化，请核对。', 409);
    if (input.action === 'pause' || input.action === 'resume') {
      requireThat(
        !job.cancelled && !job.stopping && job.phase !== 'sending' && !!job.paused !== (input.action === 'pause'),
        '当前无法切换跟进状态。',
        409,
      );
      job.paused = input.action === 'pause';
      store.save(job, job.paused ? '已暂停助手跟进；原对话仍可工作。' : '已恢复跟进，将先核对原执行。');
    } else if (input.action === 'cancel' || input.action === 'archive') {
      requireThat(
        !job.stopping && !['sending', 'unknown'].includes(job.phase),
        '原操作结果待核对，未发起新操作。',
        409,
      );
      const c = (await connect()).conversations;
      const current = job.conversation ? await c.read(job.scope, job.conversation) : undefined;
      // Stop finalization can advance the revision after the last poll. A cancelled
      // job is no longer polled. Only allow archival of that same terminal run,
      // with no subsequent entries; never relax the guard on a stop or reply.
      const finalized =
        input.action === 'archive' &&
        job.cancelled &&
        current?.run?.status === 'stopped' &&
        current.run.id === job.run &&
        current.entries.at(-1)?.sequence === job.lastSequence;
      requireThat(
        !current ||
          ((current.revision === job.revision || finalized) &&
            current.workspaceId === job.scope &&
            current.id === job.conversation),
        '原对话已变化，未处理。',
        409,
      );
      const busy =
        current &&
        (current.requests.length ||
          current.pendingSend ||
          [current.run, ...(current.retainedRuns ?? [])].some(
            (r) =>
              r &&
              (!['stopped', 'failed', 'completed'].includes(r.status) || r.tools.some((t) => t.status !== 'completed')),
          ));
      if (input.action === 'archive') {
        requireThat(
          !busy && ['delivered', 'cancelled', 'blocked'].includes(job.phase),
          '请先核对在途执行与待答问题。',
          409,
        );
        if (current) job.revision = current.revision;
        job.archived = true;
        store.save(job, '已归档执行记录，原对话与工作空间成果保留。');
      } else if (current && busy) {
        job.stopping = randomUUID();
        job.paused = false;
        job.detail = '已请求停止，等待原对话确认。';
        store.save(job, job.detail);
        await c.stopAll(job.scope, current.id, { expectedRevision: current.revision, clientRequestId: job.stopping });
      } else {
        job.cancelled = true;
        job.phase = 'cancelled';
        job.detail = '已取消助手任务，未删除成果。';
        store.save(job, job.detail);
      }
    } else {
      const req = job.requests.find((r) => r.id === input.request);
      requireThat(
        input.action === 'reply' &&
          !job.stopping &&
          req &&
          job.conversation &&
          req.conversationId === job.conversation &&
          req.workspaceId === job.scope &&
          job.revision,
        '请在原问题卡片回答。',
        409,
      );
      const c = (await connect()).conversations;
      const current = await c.read(job.scope, job.conversation);
      requireThat(
        current.revision === job.revision &&
          current.requests.some(
            (r) =>
              r.id === req.id &&
              r.runId === req.runId &&
              r.participantId === req.participantId &&
              r.generation === req.generation,
          ),
        '原问题已变化，未提交回答。',
        409,
      );
      await c.reply(job.scope, job.conversation, req.id, {
        expectedRevision: job.revision,
        runId: req.runId,
        participantId: req.participantId,
        generation: req.generation,
        answer: input.answer,
      });
    }
    return { id: job.id };
  }
  const problem = (error: unknown) => {
    issue = diagnostic(error);
  };
  const ready = async () => {
    const port = await connect();
    issue = '';
    return { ...port, windows };
  };
  const observed = new Map<string, number>();
  // One writer per task, independently of the main reply, with a rotating read
  // cursor so a long-running or waiting job cannot starve other conversations.
  function tick() {
    if (stopped) return;
    try {
      if (!store.exists()) return;
      const inbox = store.inbox();
      if (!planning && inbox.events.length)
        planning = ready()
          .then((port) => (stopped ? undefined : planBatch(store, goals, port, names())))
          .catch(problem)
          .finally(() => {
            planning = undefined;
          });
      const jobs = store.jobs().filter((j) => !j.archived && !j.paused && (!j.cancelled || j.stopping));
      let slots = 4 - jobs.filter((j) => ['sending', 'running', 'unknown'].includes(j.phase)).length;
      for (let n = 0; n < jobs.length && polling.size < 4; n++) {
        const job = jobs[cursor++ % jobs.length]!;
        if (polling.has(job.id)) continue;
        if (job.phase === 'queued' && (inbox.events.length || (!job.conversation && slots-- <= 0))) continue;
        if (!job.stopping && (job.closeout || job.phase === 'blocked') && !inbox.events.length) {
          const last = observed.get(job.id) ?? 0;
          if (Date.now() - last < 30000 && timer) continue;
          observed.set(job.id, Date.now());
        }
        polling.set(
          job.id,
          ready()
            .then((port) => (stopped ? undefined : advance({ store, goals, port, scopes }, job)))
            .catch(problem)
            .finally(() => polling.delete(job.id)),
        );
      }
    } catch (error) {
      problem(error);
    }
  }
  return {
    view,
    choices,
    accept,
    discard: store.discard,
    upload(id: string, name: string, mimeType: string, bytes: Buffer, size: number) {
      requireThat(
        workTaskId.test(id) &&
          name &&
          !mimeType.startsWith('video/') &&
          Number.isSafeInteger(size) &&
          size > 0 &&
          size <= bytes.length,
        '附件信息无效。',
      );
      const original = validateAttachmentBytes({ name, mimeType, bytes: bytes.subarray(0, size) });
      const preview = bytes.length > size ? bytes.subarray(size) : undefined;
      if (preview) {
        requireThat(mimeType.startsWith('image/') && preview.length <= 1024 * 1024, '附件预览无效。');
        validateAttachmentBytes({ mimeType: 'image/jpeg', bytes: preview });
      }
      return store.stage(id, name, mimeType, original, preview);
    },
    limits: attachmentLimits,
    control,
    diagnostics: windows.diagnostics,
    bindings: store.bindings,
    sources: (id: string) => store.events(store.get(id).sources).map(({ id, text, at }) => ({ id, text, at })),
    start() {
      if (!timer) {
        stopped = false;
        timer = setInterval(tick, 2000);
        timer.unref();
        tick();
      }
    },
    stop() {
      stopped = true;
      observed.clear();
      windows.clear();
      clearInterval(timer);
      timer = undefined;
    },
    async step() {
      tick();
      await Promise.all([planning, ...polling.values()]);
    },
  };
}
