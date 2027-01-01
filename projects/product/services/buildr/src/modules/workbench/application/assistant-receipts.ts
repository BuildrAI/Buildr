import type { ConversationView } from "@buildr-ai/buildr-harness";
import { createHash } from "node:crypto";
import { diagnostic, requireThat, type Job } from "./assistant-contract.ts";
import type { Host } from "./assistant-goal-loop.ts";

// Release updates the conversation revision and activity clock after the
// terminal result. Keep the run clock, tools, entries, links and controls.
// This is a one-way equivalence check, never a substitute for a write CAS.
export const reviewPageSize = 80;

// An isolated, released stop is historical evidence. It cannot certify success
// or authorize cleanup, but it must not suppress a later turn's own reply.
function isolatedStop(view: ConversationView, old: NonNullable<ConversationView['run']>) {
  return view.run && old.id !== view.run.id && old.participantId !== view.run.participantId &&
    old.stopRequested && old.resourcesReleased && old.status === 'unknown' &&
    old.executionState !== 'active' && old.tools.every(t => t.status !== 'running');
}

export function stopPending(view: ConversationView) {
  const stop = view.stopRequest;
  if (!stop) return false;
  // Only a fully accounted-for historical stop can be ignored by a later turn.
  return !!stop.cancelledSend || !stop.runIds?.length ||
    stop.runIds.some(id => !view.retainedRuns?.some(old => old.id === id && isolatedStop(view, old)));
}

export function retainedWorkPending(view: ConversationView, requireClearHistory = false) {
  return view.retainedRuns?.some(old => {
    if (isolatedStop(view, old)) return false;
    return requireClearHistory || !['completed','stopped','failed'].includes(old.status) || old.tools.some(t => t.status !== 'completed');
  });
}
function reviewEvidence(view: ConversationView) {
  const { revision, updatedAt, activity, run, ...snapshot } = view;
  if (!run?.accepted || run.status !== "completed" || view.pendingSend ||
      view.requests.length || retainedWorkPending(view) || stopPending(view) ||
      run.tools.some(t => t.status !== "completed")) return;
  return createHash("sha256").update(JSON.stringify({
    ...snapshot, run: { ...run, resourcesReleased: undefined },
  })).digest("hex");
}

export function rememberRelease(job: Job, view: ConversationView) {
  job.releaseEvidence = view.run?.resourcesReleased ? undefined : reviewEvidence(view);
}

export function onlyReleased(job: Job, view: ConversationView) {
  return !!job.releaseEvidence && view.run?.resourcesReleased === true &&
    job.run === view.run.id && job.releaseEvidence === reviewEvidence(view);
}

// Never infer a final result from a progress message or from a new turn starting.
export async function collect(
  host: Host,
  job: Job,
  view: ConversationView,
  runId: string,
  prior = false,
) {
  const { store, port } = host;
  if (store.receipt(job, runId)) return false;
  const current = view.run?.id === runId ? view.run : undefined;
  async function unchanged() {
    const latest = await port.conversations.read(job.scope, view.id, {
      limit: 1,
      compactTools: true,
    });
    return (
      latest.workspaceId === job.scope &&
      latest.id === view.id &&
      latest.revision === view.revision &&
      latest.run?.id === runId &&
      store.get(job.id).version === job.version
    );
  }
  let reply;
  try {
    reply = await port.conversations.readRunFinalReply(
      job.scope,
      view.id,
      runId,
    );
    requireThat(reply.runId === runId, "结果不属于原执行。", 409);
  } catch (error) {
    if (!current || job.run !== runId || job.phase === "queued") throw error;
    if (!(await unchanged())) return false;
    job.failures++;
    if (job.failures >= 3) {
      job.phase = "blocked";
      job.checkedRun = runId;
      job.detail = `连续三次读取回报失败，请核对原执行。${diagnostic(error)}`;
      store.save(job, job.detail, undefined, 'alert');
    } else store.save(job);
    return false;
  }
  if (current && !(await unchanged())) return false;
  const external = runId !== job.run;
  if (!current && !reply.finalReply.trim()) return false;
  if (
    current?.status === "completed" &&
    current.accepted &&
    reply.runId === runId &&
    !reply.finalReply.trim()
  ) {
    const text = "执行已结束，尚未收到完整回报，将按原轮补查，不重复执行。";
    job.failures = 0;
    if (!job.missingSince) {
      job.phase = "waiting";
      job.missingSince = Date.now();
      job.detail = text;
      store.save(job, text);
    } else store.save(job);
    return false;
  }
  job.missingSince = undefined;
  const entries = view.entries.filter((e) => e.runId === runId && !e.subagent);
  const valid =
    current?.status === "completed" &&
    current.accepted &&
    reply.finalReply.trim();
  if (current) {
    if (store.lane === "execution") rememberRelease(job, view);
    job.phase = valid && prior && job.handoffRun === runId ? "queued" : "checking";
    job.checkedRun = undefined;
    job.result = reply.finalReply;
    job.detail = valid
      ? "正在核对目标结果"
      : current.diagnostic || "执行未确认完成，缺少结果证据。";
  }
  const request = prior ? (job.priorRequest ?? job.request) : job.request;
  return store.collect(job, {
    receivedAt: new Date().toISOString(),
    modelEvidence: job.modelEvidence?.run === runId ? job.modelEvidence : undefined,
    workspaceName: job.workspaceName,
    task: job.id,
    goal: job.goal,
    scope: job.scope,
    conversation: view.id,
    run: runId,
    requests: external ? [] : (job.runRequests ?? [request]),
    sources: external
      ? []
      : prior
        ? (job.priorSources ?? job.sources)
        : job.sources,
    assignment: (prior ? job.priorAssignment : job.assignment) ?? job.title,
    status: valid
      ? "completed"
      : current?.status === "completed"
        ? "unconfirmed"
        : (current?.status ?? "historical"),
    final: reply.finalReply,
    steps: entries
      .filter((e) => e.kind === "tool")
      .slice(-24)
      .map((e) => ({ name: e.name, status: e.status })),
    files: entries.flatMap((e) => e.presentedFiles?.map((f) => f.path) ?? []),
  });
}
