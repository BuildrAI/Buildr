import { createHash } from 'node:crypto';
import { isProcessSwitching, type AssistantPort, type Job } from './assistant-contract.ts';
import type { AssistantStore } from '../persistence/assistant-store.ts';

/** Only the existing, private receipt consumer can resume generated text.
 * No caller-supplied claims, answers or model-supplied IDs are accepted. */
export function checkpointTurn(
  port: AssistantPort,
  store: AssistantStore,
  job: Job,
  stamp: number,
  stage: 'decision' | 'answer',
  basis: string,
): AssistantPort {
  if (store.lane !== 'execution') return port;
  let reused = false;
  return {
    ...port,
    reusedTurn: () => reused,
    async generate(request) {
      const key = createHash('sha256')
        .update(
          JSON.stringify([
            basis,
            job.goal,
            job.run,
            job.conversation,
            request.accountId,
            request.expectedIdentity,
            request.modelId,
            request.harnessId,
            request.reasoningEffort,
            request.serviceTier,
            request.restricted?.visibility,
            request.prompt,
          ]),
        )
        .digest('hex');
      const turn = store.turn(job, stage, key);
      const saved = turn.read();
      if (saved) {
        if (saved.result === null)
          throw Object.assign(Error('上次生成未确认。'), { code: 'agent_operation_result_unknown', status: 409 });
        reused = true;
        return saved.result;
      }
      let submitted = false;
      const claim = () => {
        if (port.draining?.() || port.lifetime?.aborted) throw new Handoff();
        turn.claim(request.runId, stamp);
        submitted = true;
      };
      if (stage === 'decision' && port.onSubmit)
        port.onJoin?.({
          claim() {
            claim();
            // The original turn reports the combined provider usage. Its
            // second receipt is not another call with missing counters.
            reused = true;
          },
          release: () => {
            turn.releaseUnsent(request.runId);
            submitted = false;
            reused = false;
          },
        });
      if (port.onSubmit) port.onSubmit(request.runId, claim);
      else claim();
      const raw = await port.generate(request).catch((error) => {
        if (isProcessSwitching(error)) {
          if (submitted) {
            turn.releaseUnsent(request.runId);
            submitted = false;
          }
          throw new Handoff();
        }
        if (!submitted && (port.lifetime?.aborted || port.draining?.())) throw new Handoff();
        throw error;
      });
      turn.complete(request.runId, raw);
      return raw;
    },
  };
}
export class Handoff extends Error { override name = 'Handoff'; }
