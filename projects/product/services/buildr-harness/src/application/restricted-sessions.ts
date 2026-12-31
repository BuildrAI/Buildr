import { createHash } from 'node:crypto';
import type { ConnectionApplication } from './connection-application.ts';
import type { ModelAccess } from '../model-access/application.ts';
import type { AgentRuntime, RestrictedTurn } from '../contracts.ts';
import { AgentServiceError } from '../domain/agent-state.ts';

type Binding = { runtime: AgentRuntime; identity: string; model: string; timer?: NodeJS.Timeout; run?: string };
export function restrictedSessions(models: ModelAccess, connections: ConnectionApplication) {
  const sessions = new Map<string, Binding>();
  const busy = new Set<string>();
  async function release(key: string, session: Binding) {
    if (sessions.get(key) !== session) return;
    sessions.delete(key);
    clearTimeout(session.timer);
    models.leases.release(session.identity);
    await connections.releaseGatewayRuntime(session.runtime).catch(() => {});
  }
  async function generate(connection: string, accountId: string, turn: RestrictedTurn, record?: (value: unknown) => void) {
    const { key, run, steerRun } = turn;
    const previous = sessions.get(key);
    if (steerRun) {
      if (!previous || previous.run !== steerRun || !previous.runtime.restrictedTurn) return 'not-active';
      return previous.runtime.restrictedTurn({ ...turn, model: previous.model });
    }
    if (busy.has(key)) throw new AgentServiceError('agent_session_busy', '受限会话仍在工作。', 409);
    const started = performance.now();
    busy.add(key);
    clearTimeout(previous?.timer);
    try {
      if (previous?.runtime.closed) await release(key, previous);
      const partition = createHash('sha256').update(key).digest('hex');
      const affinity = turn.keepWarm ? partition.slice(0, 32) : turn.promptCacheKey;
      const lease = await models.leases.create({
        accountId,
        expectedIdentity: turn.identity,
        modelId: turn.model,
        runId: run,
        agentId: connection,
        conversationId: 'restricted:' + partition,
        serviceTier: turn.tier,
        reasoningEffort: turn.effort,
        // Affinity never identifies an executable context; the lease still
        // belongs to the exact visibility partition and account above.
        ...(affinity && /^[a-f0-9]{32}$/.test(affinity) ? {promptCacheKey:affinity} : {}),
        textOnly: true,
      }, turn.timings, record);
      let session = sessions.get(key);
      if (session && session.identity !== lease.identity) {
        await release(key, session);
        session = undefined;
      }
      if (!session) {
        try {
          const runtime = await connections.runtime(connection, {
            identity: lease.identity,
            restrictedGeneration: true,
            baseUrl: lease.baseUrl,
            apiKey: lease.apiKey,
            models: [{ ...lease.offering, id: lease.model, tools: false, vision: false, isDefault: true }],
          });
          session = { runtime, identity: lease.identity, model: lease.model };
          sessions.set(key, session);
        } catch (error) {
          models.leases.release(lease.identity);
          throw error;
        }
      }
      if (turn.timings) turn.timings.runtimeMs = Math.round(performance.now() - started);
      session.run = run;
      if (!session.runtime.restrictedTurn) throw Error('agent_session_unsupported');
      return await session.runtime.restrictedTurn({ ...turn, model: session.model });
    } finally {
      busy.delete(key);
      const session = sessions.get(key);
      if (session) {
        delete session.run;
        sessions.delete(key);
        sessions.set(key,session);
        if (!turn.keepWarm) {
          session.timer = setTimeout(() => void release(key, session), 120000);
          session.timer.unref();
        }
        // Keep a bounded idle pool. Never evict a busy session.
        const idle = [...sessions].filter(([id]) => !busy.has(id));
        for (const [id,entry] of idle.slice(0, -12)) void release(id,entry);
      }
    }
  }
  return {
    generate,
    busy(instance: string) { return [...busy].some(key => JSON.parse(key)[1] === instance); },
    async retire(instance: string) {
      for (const [key, session] of sessions) if (JSON.parse(key)[1] === instance && !busy.has(key)) await release(key, session);
    },
    close() {
      for (const s of sessions.values()) clearTimeout(s.timer);
      sessions.clear();
    },
  };
}
