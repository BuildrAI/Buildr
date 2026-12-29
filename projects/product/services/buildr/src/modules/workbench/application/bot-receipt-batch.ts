import { createHash, randomUUID } from 'node:crypto';
import { requireThat, type AssistantPort } from './assistant-contract.ts';
import type { openRestrictedSession } from '@buildr-ai/buildr-harness';

export type ReceiptTurn = {
  request: Parameters<AssistantPort['generate']>[0];
  start: AssistantPort['generate'];
  review?: () => boolean;
  budget: number;
  scope?: string;
  canSteer: boolean;
  join?: Parameters<NonNullable<AssistantPort['onJoin']>>[0];
} & ReturnType<typeof Promise.withResolvers<string>>;

function route(item: ReceiptTurn) {
  const r = item.request;
  return JSON.stringify([
    item.scope,
    r.agentId,
    r.harnessId,
    r.modelId,
    r.accountId,
    r.expectedIdentity,
    r.reasoningEffort,
    r.serviceTier,
  ]);
}

// A second whole-goal receipt can share a turn only within the same authorized
// workspace. Keep its materials out of future single-goal contexts.
export function receiptBatches(session: ReturnType<typeof openRestrictedSession>) {
  // A mixed turn cannot be resumed by a future single-goal request, even
  // after the Web host restarts while the native process remains alive.
  const rotations = new Map<string, string>();
  const epoch = randomUUID();
  return async (first: ReceiptTurn, queue: ReceiptTurn[]) => {
    const input = first.request;
    const original = input.restricted!.visibility!;
    const visibility = createHash('sha256')
      .update(epoch + original + (rotations.get(original) ?? ''))
      .digest('hex');
    const request = { ...input, restricted: { ...input.restricted!, visibility } };
    let pending = Promise.resolve();
    let joined: ReceiptTurn | undefined;
    let failed = false;
    const append = async () => {
      const other = queue[0];
      if (
        !other?.join ||
        !other.request.restricted ||
        !other.canSteer ||
        route(first) !== route(other) ||
        !first.review?.() ||
        !other.review?.() ||
        first.request.signal.aborted
      )
        return;
      const prompt =
        '追加第二份独立目标回报，两个目标不得相互引用证据或授权。最终只返回 {"decisions":[{"goalId":"首项目标ID","result":原格式完整判断},{"goalId":"第二项目标ID","result":原格式完整判断}]}。两项均须覆盖。第二项数据：\n' +
        other.request.prompt.slice(other.request.prompt.lastIndexOf('\n') + 1);
      if (Buffer.byteLength(input.prompt) + Buffer.byteLength(prompt) > Math.min(first.budget, other.budget)) return;
      other.join.claim();
      joined = queue.shift();
      rotations.set(original, createHash('sha256').update(randomUUID()).digest('hex'));
      const status = await session.steerTurn(input.runId, other.request.runId, prompt);
      if (status === 'not-active') {
        other.join.release();
        queue.unshift(other);
        joined = undefined;
      }
    };
    const timer = setTimeout(() => {
      pending = append().catch(() => {
        failed = !!joined;
      });
    }, 2000);
    let raw: string;
    try {
      try {
        raw = await session.startTurn(first.start, request);
      } finally {
        clearTimeout(timer);
        await pending;
      }
      requireThat(!failed, '追加结果未确认，未派发。', 409);
      if (!joined) return raw;
      let parts: unknown;
      try {
        parts = JSON.parse(
          raw
            .trim()
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/\s*```$/, ''),
        ).decisions;
      } catch {
        /* reject below; no guessed positional association */
      }
      const select = (item: ReceiptTurn) => {
        const id = JSON.parse(item.request.prompt.slice(item.request.prompt.lastIndexOf('\n') + 1)).goalId;
        const matches = Array.isArray(parts) && parts.length === 2 && parts.filter((p) => p?.goalId === id);
        requireThat(matches && matches.length === 1 && matches[0].result?.verdict, '批次缺少唯一对应目标的决定。');
        return JSON.stringify(matches[0].result);
      };
      const a = select(first),
        b = select(joined);
      first.resolve(a);
      joined.resolve(b);
      return a;
    } catch (error) {
      joined?.reject(error);
      throw error;
    }
  };
}
