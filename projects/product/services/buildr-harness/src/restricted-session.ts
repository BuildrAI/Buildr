import type { AgentOperations } from './process/operations.ts';
import { AgentServiceError } from './domain/agent-state.ts';

type Generate = AgentOperations['models']['generate'];
type Request = Parameters<Generate>[0];
type Role = NonNullable<Request['restricted']>['role'];
type State = { phase: 'idle' | 'closed' } | { phase: 'running' | 'completed' | 'unconfirmed'; run: string };

/** Logical, tool-free session. The remote owner rechecks credentials and opens
 * or resumes the native resource lazily; an observation here is not a receipt. */
export function openRestrictedSession(instance: string, role: Role, lifetime: AbortSignal) {
  let state: State = { phase: 'idle' };
  let active: { request: Request; controller: AbortController; generate: Generate } | undefined;
  const listeners = new Set<(state: State) => void>();
  function publish(next: State) {
    state = Object.freeze(next);
    for (const listener of listeners) {
      try { listener(state); } catch { /* observers cannot affect a turn */ }
    }
  }
  function close() {
    lifetime.removeEventListener('abort', close);
    active?.controller.abort();
    publish({phase:'closed'});
    listeners.clear();
  }
  if (lifetime.aborted) close();
  else lifetime.addEventListener('abort', close, {once:true});
  return {
    observe: () => state,
    subscribe(listener: (state: State) => void) {
      if (state.phase !== 'closed') listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async startTurn(generate: Generate, input: Request) {
      const run = input.runId;
      if (active || state.phase === 'closed' || !run || input.restricted?.instance !== instance ||
          input.restricted.role !== role || input.restricted.steerRun || input.conversationId !== `assistant:${role}:${run}`)
        throw new AgentServiceError('agent_session_invalid', '会话或轮次不匹配。', 409);
      const controller = new AbortController();
      const request = { ...input, signal: AbortSignal.any([controller.signal, input.signal, lifetime]) };
      request.signal.throwIfAborted();
      active = { request, controller, generate };
      publish({phase:'running',run});
      let completed = false;
      try {
        const result = await generate(request);
        request.signal.throwIfAborted();
        completed = true;
        return result;
      } finally {
        active = undefined;
        if (stateIsOpen()) publish({phase: completed ? 'completed' : 'unconfirmed',run});
      }
    },
    async steerTurn(expectedRun: string, runId: string, prompt: string) {
      if (!active || active.request.runId !== expectedRun || active.request.signal.aborted)
        return 'not-active';
      const { request, generate } = active;
      const result = await generate({
        // Only the main turn reports usage. The steer is an acknowledgement.
        ...request, imageDataUrl: undefined, imageDataUrls: undefined, runId, prompt, onUsage: undefined, conversationId: `assistant:${role}:${runId}`,
        restricted: { ...request.restricted!, steerRun: expectedRun },
      });
      if (result === 'not-active') return result;
      if (result !== `accepted:${runId}`) throw new AgentServiceError('agent_session_unconfirmed','未核实追加回执。',409);
      return 'accepted';
    },
    interrupt(run: string) {
      if (!active || active.request.runId !== run) return false;
      active.controller.abort();
      return true;
    },
    close,
  };
  function stateIsOpen() { return state.phase !== 'closed'; }
}
