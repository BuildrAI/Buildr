import { createHash, randomUUID } from 'node:crypto';
import type { ConnectionApplication } from './connection-application.ts';
import type { ModelAccess } from '../model-access/application.ts';
import type { AgentRuntime, RestrictedTurn } from '../contracts.ts';
import { AgentServiceError } from '../domain/agent-state.ts';

type Binding = { slot?: string; runtime: AgentRuntime; identity: string; model: string; routes: Set<string>; credential: string; selection?: string; run?: string };
export function restrictedSessions(models: ModelAccess, connections: ConnectionApplication) {
  // A diagnostic epoch for this in-memory registry, never a cache key or credential.
  const owner = randomUUID().slice(0,8);
  const sessions = new Map<string, Binding>();
  const busy = new Set<string>();
  const runningSlots = new Set<string>();
  async function release(key: string, session: Binding, retainedLease?: string) {
    if (sessions.get(key) !== session) return;
    sessions.delete(key);
    if (session.identity !== retainedLease) models.leases.release(session.identity);
    await connections.releaseGatewayRuntime(session.runtime).catch(() => {});
  }
  async function generate(connection: string, accountId: string, turn: RestrictedTurn, record?: (value: unknown) => void) {
    const { key, run, steerRun } = turn;
    const previous = sessions.get(key);
    const selection = JSON.stringify([turn.model,turn.tier,turn.effort]);
    if (steerRun) {
      if (!previous || previous.selection !== selection || previous.run !== steerRun || !previous.runtime.restrictedTurn) return 'not-active';
      return previous.runtime.restrictedTurn({ ...turn, model: previous.model });
    }
    const slot = turn.residentSlot;
    if (busy.has(key) || (slot && runningSlots.has(slot))) throw new AgentServiceError('agent_session_busy', '受限会话仍在工作。', 409);
    const started = performance.now();
    busy.add(key);
    if (slot) runningSlots.add(slot);
    try {
      let reason: import('../contracts.ts').NativeTurnStats['reason'];
      if (previous?.runtime.closed) reason = 'closed';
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
        textOnly: true, turnModel:turn.turnModel, leaseConfiguration:turn.leaseConfiguration,
      }, turn.timings, record);
      if (slot) for (const [other, binding] of sessions) {
        if (binding.slot === slot && other !== key) {
          reason = 'configuration';
          await release(other, binding);
        }
      }
      let session = sessions.get(key);
      const credential = createHash('sha256').update(lease.apiKey ?? '').digest('hex');
      if (session && (session.identity !== lease.identity || session.credential !== credential || !session.routes.has(lease.model))) {
        reason = 'configuration';
        // A rotated key or a new capability may require a fresh native
        // catalog without revoking the lease just issued for this turn.
        await release(key, session, lease.identity);
        session = undefined;
      }
      if (!session) {
        try {
          const catalog = [{...lease.offering,id:lease.model}, ...(lease.turnCatalog ?? []).filter(m=>m.id !== lease.model)];
          const runtime = await connections.runtime(connection, {
            identity: lease.identity,
            restrictedGeneration: true,
            baseUrl: lease.baseUrl,
            apiKey: lease.apiKey,
            models: catalog.map(m=>({...m, tools:false, vision:!!m.images, isDefault:m.id===lease.model})),
          });
          session = { slot, runtime, credential, routes:new Set(catalog.map(m=>m.id)), identity: lease.identity, model: lease.model };
          sessions.set(key, session);
        } catch (error) {
          models.leases.release(lease.identity);
          throw error;
        }
      }
      if (turn.timings) turn.timings.runtimeMs = Math.round(performance.now() - started);
      session.model = lease.model;
      session.selection = selection;
      session.run = run;
      if (!session.runtime.restrictedTurn) throw Error('agent_session_unsupported');
      return await session.runtime.restrictedTurn({ ...turn, model: session.model,
        onReuse:(bytes, stats) => turn.onReuse?.(bytes, {
          ...stats, ...(turn.keepWarm && {owner}), ...(reason && {reason}),
        }) });
    } finally {
      busy.delete(key);
      if (slot) runningSlots.delete(slot);
      const session = sessions.get(key);
      if (session) {
        delete session.run;
        delete session.selection;
        // A resident thread belongs to this application lifetime, regardless
        // of idleness or how many other assistants have done work. A one-off
        // authorization is never cached after its turn.
        if (!turn.keepWarm) await release(key, session);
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
      sessions.clear();
    },
  };
}
