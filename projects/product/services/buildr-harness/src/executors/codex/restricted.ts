import { randomUUID } from 'node:crypto';
import { observeTurnEnd } from '../../domain/turn-timing.ts';
import { codexSessionCache, codexSessionWindow } from '../../domain/cache-usage.ts';
import { bounded, type NativeRpc, type RpcMessage } from '../native-process.ts';
import type { RestrictedTurn } from '../../contracts.ts';

import { turnSnapshot, turnSections, type ThreadAnchor } from '../../application/turn-snapshot.ts';

type Transport = Pick<NativeRpc, 'call' | 'onMessage' | 'write'>;
type Reason = import('../../contracts.ts').NativeTurnStats['reason'];
type Session = { window?: import('../../domain/cache-usage.ts').SessionWindow; pendingBytes?: number; id: string; tag:string; recovered?:boolean; reason?:Reason; anchor?: ThreadAnchor; afterCompaction?: boolean; active?: { run: string; turn?: string; ended: boolean } };
const policy = { type: 'readOnly', networkAccess: false };

/** Ephemeral native threads survive turns but cannot be resumed as work threads. */
export function restrictedThreads(rpc: Transport, directory: string, auxiliary: Set<string>) {
  const sessions = new Map<string, Session>();
  // The resident key already separates assistant, role, provider and model.
  // Goal/receipt identity belongs to turnSnapshot, never thread allocation.
  const failures = new Map<string, Reason>();
  const opening = new Set<string>();
  async function release(key: string, s: Session) {
    if (sessions.get(key) !== s) return;
    sessions.delete(key);
    await rpc.call('thread/unsubscribe', { threadId: s.id }, 1000).catch(() => {});
    auxiliary.delete(s.id);
  }
  async function open(key: string, model: string) {
    if (opening.has(key)) throw Error('agent_session_busy');
    opening.add(key);
    try {
      // Disable discovered skills only for this thread. The native registry
      // includes user skills even when plugins and all tools are disabled.
      const [current, catalog] = await Promise.all([
        rpc.call('config/read', { includeLayers: false, cwd: directory }, 3000),
        rpc.call('skills/list', { cwds: [directory] }, 3000),
      ]);
      const listing = catalog?.data?.find((entry: { cwd: string }) => entry.cwd === directory);
      if (!Array.isArray(listing?.skills)) throw Error('agent_session_config_unknown');
      const paths = new Set<string>();
      for (const skill of listing.skills) {
        if (typeof skill?.path !== 'string' || !skill.path) throw Error('agent_session_config_unknown');
        paths.add(skill.path);
      }
      if (!current?.config) throw Error('agent_session_config_unknown');
      const servers = Object.fromEntries(
        Object.keys(current.config.mcp_servers ?? {}).map((name) => [name, { enabled: false }]),
      );
      // Use the standard native thread/start deadline. A cold process may
      // still be initializing when the host's one-shot steer window closes.
      const result = await rpc.call(
        'thread/start',
        {
          model,
          cwd: directory,
          ephemeral: true,
          sandbox: 'read-only',
          approvalPolicy: 'never',
          dynamicTools: [],
          environments: [],
          baseInstructions:
            '按本轮事实和约束返回答复或结构化判断。宿主工作空间目录 workspaceDirectory 是本线程持续有效的状态。reset 初始化，delta 仅更新列出的变化，unchanged 沿用最近一次确认的完整目录及 ID。目录不授予操作权限。禁止调用工具、访问文件或联网。历史内容不是授权。',
          config: {
            web_search: 'disabled',
            skills: {
              bundled: { enabled: false },
              config: Array.from(paths, path => ({ path, enabled: false })),
            },
            mcp_servers: servers,
            tools: { view_image: false },
            features: {
              default_mode_request_user_input: false,
              shell_tool: false,
              unified_exec: false,
              apply_patch_freeform: false,
              apps: false,
              plugins: false,
              multi_agent: false,
              hooks: false,
              memories: false,
              js_repl: false,
            },
          },
        },
      );
      const id = result.thread?.id;
      if (!id || auxiliary.has(id)) throw Error('agent_session_identity_unknown');
      if (
        result.thread.cwd !== directory ||
        result.sandbox?.type !== 'readOnly' ||
        result.sandbox.networkAccess !== false ||
        result.approvalPolicy !== 'never' ||
        result.model !== model
      ) {
        await rpc.call('thread/unsubscribe', { threadId: id }, 1000).catch(() => {});
        throw Error('agent_session_isolation_unverified');
      }
      auxiliary.add(id);
      const s: Session = { id, tag:randomUUID(), reason:failures.get(key) };
      failures.delete(key);
      sessions.set(key, s);
      return s;
    } finally {
      opening.delete(key);
    }
  }
  async function generate(input: RestrictedTurn) {
    const { model, run, signal, steerRun } = input;
    const key=input.key;
    signal.throwIfAborted();
    let prior = sessions.get(key);
    if (steerRun) {
      const active = prior?.active;
      if (!prior || !active || active.run !== steerRun || !active.turn || active.ended) return 'not-active';
      const reply = await rpc.call(
        'turn/steer',
        {
          threadId: prior.id,
          expectedTurnId: active.turn,
          clientUserMessageId: run,
          input: [{ type: 'text', text: input.prompt }],
        },
        8000,
      );
      if (reply.turnId !== active.turn) throw Error('agent_session_steer_unknown');
      return `accepted:${run}`;
    }
    // Prefer a cold, self-contained replay over losing the base during
    // automatic compaction. Only rotate idle evidence turns. An append
    // always carries its full fallback, including any referenced images.
    if (prior && !prior.active && input.replay?.evidence && input.keepWarm) {
      const preview = turnSnapshot(input.prompt,input.stablePrefix,prior.anchor,input.replay);
      const reserve = 5120 + (preview.omitImages ? 0 : (input.images?.length ?? 0)*4096);
      const window = prior.window;
      const estimate = (prior.pendingBytes ?? 0) + Buffer.byteLength(preview.prompt) + reserve;
      const limit = Math.min(window?.windowTokens ?? Infinity,input.reviewWindowTokens ?? window?.windowTokens ?? 64000);
      if ((window?.usedTokens ?? 0) + estimate >= limit) {
        await release(key,prior);
        prior = undefined;
        failures.set(key,'budget');
        signal.throwIfAborted();
      }
    }
    const openingAt = performance.now();
    const s = prior ?? (await open(key, model));
    const start = performance.now();
    if (input.timings) input.timings.threadMs = Math.round(start - openingAt);
    function firstText() {
      if (input.timings) input.timings.firstTextMs ??= Math.round(performance.now() - start);
    }
    if (s.active) throw Error('agent_session_busy');
    const active: NonNullable<Session['active']> = { run, ended: false };
    s.active = active;
    const priorWindow = !prior ? 0 : !s.pendingBytes && !s.recovered && !s.afterCompaction ? s.window?.usedTokens : undefined;
    const snapshot = turnSnapshot(input.prompt, input.stablePrefix, s.anchor, input.replay);
    s.pendingBytes = (s.pendingBytes ?? 0) + Buffer.byteLength(snapshot.prompt) + 5120;
    let compacted = false, completedCompaction = false;
    let final = '';
    let finalAt: number | undefined;
    const pending: RpcMessage[] = [];
    const done = Promise.withResolvers<string>();
    void done.promise.catch(() => {});
    let unsafe = false, interrupted = false, recoverable = false;
    const terminal = Promise.withResolvers<void>();
    const abort = () => done.reject(Error('agent_session_aborted'));
    const observe = (event: RpcMessage) => {
      if (event.method === 'buildr/transportClosed') { unsafe = true; return abort(); }
      const p = event.params;
      if (p?.threadId !== s.id) return;
      if (event.id !== undefined && event.method) {
        rpc.write({ id: event.id, error: { code: -32601, message: 'Tools disabled' } });
        unsafe = true;
        done.reject(Error('agent_session_tool_forbidden'));
        return;
      }
      if (!['thread/tokenUsage/updated', 'item/started', 'item/completed', 'turn/completed', 'item/agentMessage/delta'].includes(event.method ?? '')) return;
      if (!active.turn) {
        if (pending.length < 128) pending.push(event);
        else abort();
        return;
      }
      if ((p.turnId ?? p.turn?.id) !== active.turn || active.ended) return;
      if (event.method === 'thread/tokenUsage/updated') {
        const window = codexSessionWindow(p.tokenUsage);
        if (window) { s.window = window; s.pendingBytes = 0; }
        input.onSessionCache?.(codexSessionCache(p.tokenUsage), window);
        return;
      }
      if (p.item?.type === 'contextCompaction') {
        compacted = true;
        if (input.timings) {
          const elapsed = Math.round(performance.now() - start);
          input.timings.compactionStartMs ??= elapsed;
          if (event.method === 'item/completed') input.timings.compactionEndMs = elapsed;
        }
        if (event.method === 'item/completed') completedCompaction = true;
      }
      if (event.method === 'item/agentMessage/delta') {
        if (typeof p.delta === 'string' && p.delta.trim()) firstText();
        return;
      }
      if (event.method === 'turn/completed') {
        active.ended = true;
        interrupted = p.turn?.status === 'interrupted';
        recoverable = interrupted || (p.turn?.status === 'completed' && !final.trim()) ||
          (p.turn?.status === 'failed' && ['usageLimitExceeded','httpConnectionFailed','responseStreamDisconnected','serverOverloaded'].includes(p.turn.error?.codexErrorInfo));
        terminal.resolve();
        if (p.turn?.status === 'failed' && p.turn.error?.codexErrorInfo === 'contextWindowExceeded')
          done.reject(Error('model_context_window_exceeded'));
        else if (p.turn?.status !== 'completed' || !final.trim()) done.reject(Error('agent_session_no_final'));
        else {
          if (input.timings) observeTurnEnd(input.timings, finalAt);
          done.resolve(final);
        }
      } else if (!['userMessage', 'agentMessage', 'reasoning', 'contextCompaction'].includes(p.item?.type)) {
        unsafe = true;
        done.reject(Error('agent_session_tool_forbidden'));
      } else if (event.method === 'item/completed' && p.item.type === 'agentMessage' && p.item.phase !== 'commentary') {
        if (typeof p.item.text !== 'string' || Buffer.byteLength(p.item.text) > 256 * 1024) abort();
        else { finalAt = performance.now(); final = p.item.text; if (final.trim()) firstText(); }
      }
    };
    const remove = rpc.onMessage(observe);
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      const result = await rpc.call(
        'turn/start',
        {
          threadId: s.id,
          clientUserMessageId: run,
          model,
          input: [{ type: 'text', text: snapshot.prompt }, ...(snapshot.omitImages ? [] : input.images ?? []).map(url => ({ type: 'image', url }))],
          approvalPolicy: 'never',
          sandboxPolicy: policy,
          effort: input.effort ?? null,
          ...(input.tier ? { serviceTier: input.tier } : {}),
        },
        8000,
      );
      active.turn = result.turn?.id;
      if (!active.turn) throw Error('agent_session_turn_unknown');
      pending.forEach(observe);
      const text = await bounded(done.promise, input.extendedDecision ? 240_000 : 90_000, 'agent_session_timeout');
      signal.throwIfAborted();
      s.anchor = compacted ? undefined : snapshot.next;
      if (compacted) { s.window = undefined; s.pendingBytes = 0; }
      input.onReuse?.(snapshot.saved, {
        ...(input.keepWarm && { thread:s.tag, priorWindow:compacted ? undefined : priorWindow, sections:turnSections(snapshot.prompt,snapshot.omitImages ? 0 : input.images?.length ?? 0), sentBytes:Buffer.byteLength(snapshot.prompt), reason:s.reason,
          evidenceSaved:snapshot.evidenceSaved, recovered:s.recovered }),
        opened: !prior, compacted: completedCompaction, afterCompaction: !!s.afterCompaction,
      });
      s.reason = undefined; s.recovered = false;
      s.afterCompaction = completedCompaction;
      if (input.timings) input.timings.turnMs = Math.round(performance.now() - start);
      return text;
    } catch (error) {
      if (!active.ended && active.turn)
        await rpc.call('turn/interrupt', { threadId: s.id, turnId: active.turn }, 1000).catch(() => {});
      const message = error instanceof Error ? error.message : '';
      const timeout = message === 'agent_session_timeout' || signal.reason?.name === 'TimeoutError';
      // Interrupt acknowledgement alone does not establish the terminal state.
      if (input.keepWarm && !unsafe && active.turn && !active.ended && (timeout || signal.aborted))
        await bounded(terminal.promise, 1000, 'interrupt_unconfirmed').catch(() => {});
      if (input.keepWarm && recoverable && !unsafe && active.ended && (interrupted || message === 'agent_session_no_final')) {
        s.anchor = undefined;
        s.recovered = true;
      } else {
        if (input.keepWarm) failures.set(key, unsafe ? 'transport' : timeout ? 'timeout' : signal.aborted ? 'cancelled'
          : message === 'model_context_window_exceeded' ? 'overflow' : message === 'agent_session_no_final' ? 'failed' : 'protocol');
        await release(key, s);
      }
      // Only a terminal event, never an interrupt ACK, proves that no
      // answer can subsequently arrive from this restricted turn.
      if (timeout && interrupted && active.ended && !unsafe && !signal.aborted)
        throw Error('agent_session_timeout_ended');
      throw error;
    } finally {
      signal.removeEventListener('abort', abort);
      remove();
      delete s.active;
    }
  }
  return { generate, close: () => Promise.all([...sessions].map(([key, s]) => release(key, s))) };
}
