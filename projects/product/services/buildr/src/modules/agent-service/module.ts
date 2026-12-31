import { createProgrammaticHttpContribution, createAgentServiceHttpContribution, agentRuntimeStatus } from '@buildr-ai/buildr-harness';
import { createAgentCliContributions } from './interfaces/cli/agent.ts';
import { createParticipationSourceObserver } from './application/participation-source.ts';
import { AGENT_ASSETS_SOURCE_QUERY } from '../agent-assets/source/module.ts';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { connectHarnessProcess as connectAgentProcess, restartAgentProcess, prepareAgentRuntime, AgentServiceError } from '@buildr-ai/buildr-harness';
import type { AgentHostCapabilities, AgentProcessConnection, AgentOperations, AgentRuntimeUnit } from '@buildr-ai/buildr-harness';
import { WORKSPACE_APPLICATION } from '../workspace/module.ts';
import { TASK_QUERY_APPLICATION } from '../task/module.ts';
import { defaultWorkspaceRoot } from './infrastructure/default-workspace.ts';
import { GROKBOT_CREDENTIAL_ID, readLegacyGlobalWebhook } from './persistence/legacy-webhook-migration.ts';

export const AGENT_SERVICE_APPLICATION = 'agent-service.application';

/** A task preview pins the candidate digest it prepared in the worktree. The host
 * must run exactly that unit; a mismatch fails closed instead of accepting stale code. */
function readPreviewCandidateDigest(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.BUILDR_PREVIEW_AGENT_DIGEST;
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : null;
}

export function createAgentServiceModule(options: { botWorkspace?(id:string): {rootPath:string;systemInstructions:string} | undefined; readLocalInstance?(): unknown; readProductIdentity(): unknown; resolveWebProfile(identity: unknown): { dataRoot: string; profile?: string; overridden?: boolean }; excludedActivityConversations?: () => Array<{ workspaceId: string; id: string }>; runtime?: AgentRuntimeUnit }) {
  return {
    id: 'agent-service', requires: [WORKSPACE_APPLICATION, TASK_QUERY_APPLICATION, AGENT_ASSETS_SOURCE_QUERY],
    create(requires: Record<string, any>) {
      let connection: Promise<AgentProcessConnection> | undefined;
      let closed = false;
      const initialization = new AbortController();
      // The process connection and its default scope must share one profile binding.
      // Directory identity is still checked on every use below.
      let boundProfile: ReturnType<typeof options.resolveWebProfile> | undefined;
      const profile = () => boundProfile ??= options.resolveWebProfile(options.readProductIdentity());
      const defaultWorkspace = () => {
        const rootPath = defaultWorkspaceRoot(profile());
        return { rootPath: fs.existsSync(rootPath) ? fs.realpathSync(rootPath) : rootPath };
      };
      // 默认工作空间的对话同样落在私有交互库中，纳入全空间查询范围。
      const registeredWorkspaceIds = () => ['@default', ...requires[WORKSPACE_APPLICATION].listRegisteredWorkspaces().workspaces.filter((entry: any) => entry.workspace?.id && entry.status !== 'identity_conflict').map((entry: any) => entry.workspace.id)];
      const assertSource = (sourceId: string) => { if(sourceId !== 'buildr')throw new AgentServiceError('agent_host_source_mismatch','工作对象不属于此接入来源。',409); };
      const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
      function executionWorkspace(id:string) {
        if (id === '@default') return defaultWorkspace();
        const bot = options.botWorkspace?.(id);
        if (!bot) return requires[WORKSPACE_APPLICATION].resolveRegisteredWorkspace(id);
        if (requires[WORKSPACE_APPLICATION].listRegisteredWorkspaces().workspaces.some((e:any) => e.workspace?.id === id))
          throw new AgentServiceError('agent_scope_binding_changed','助手与工作空间身份冲突。',409);
        return bot;
      }
      const host: AgentHostCapabilities = {
        async resolveExecutionScope({ ref, expectedRevision }) {
          assertSource(ref.sourceId);
          const workspace = executionWorkspace(ref.id);
          const rootPath = fs.realpathSync(workspace.rootPath), info = fs.statSync(rootPath);
          // The observation version identifies the directory, not the mount it sits on:
          // device numbers change across restarts and must not invalidate stored conversations.
          const systemInstructions = workspace.systemInstructions;
          const revision = digest([ref,rootPath,info.ino,info.birthtimeMs,...(systemInstructions ? [systemInstructions] : [])]);
          if(expectedRevision && revision !== expectedRevision)throw new AgentServiceError('agent_scope_binding_changed','执行环境已变化。',409);
          return { ref, rootPath, revision, ...(systemInstructions ? {systemInstructions} : {}) };
        },
        async verifyWorkObject({ ref, expectedRevision }) {
          assertSource(ref.sourceId);
          if(ref.kind !== 'work-item' || ref.scopeId === '@default')throw new AgentServiceError('agent_work_object_invalid','此范围不支持该关联对象。',409);
          const workspace = requires[WORKSPACE_APPLICATION].resolveRegisteredWorkspace(ref.scopeId);
          // Identity verification needs the authoritative record and digest only.
          // Full inspection also resolves project/change/worktree diagnostics,
          // which can exceed the callback deadline and block unrelated execution.
          const result = requires[TASK_QUERY_APPLICATION].inspectTaskSummaryView(workspace.rootPath, ref.id);
          if(!result?.record || result.record.taskId !== ref.id)throw new AgentServiceError('agent_task_missing','任务身份不可用。',404);
          const revision = result.recordDigest ?? digest(result.record);
          if(expectedRevision && revision !== expectedRevision)throw new AgentServiceError('agent_work_object_changed','关联对象已变化。',409);
          return { ref, revision };
        },
        observeParticipation:createParticipationSourceObserver({
          root(ref){assertSource(ref.sourceId);return executionWorkspace(ref.id).rootPath;},
          query:requires[AGENT_ASSETS_SOURCE_QUERY],identity:options.readProductIdentity,
        }),
        async listExecutionScopes({ sourceId }) {
          assertSource(sourceId);
          const refs=registeredWorkspaceIds().map(id=>({sourceId,id}));
          const labels:Record<string,string>={'@default':'默认工作空间'};
          const rootPaths:Record<string,string>={'@default':defaultWorkspace().rootPath};
          for(const entry of requires[WORKSPACE_APPLICATION].listRegisteredWorkspaces().workspaces){
            if(!entry.workspace?.id||entry.status==='identity_conflict')continue;
            if(entry.workspace.name)labels[entry.workspace.id]=entry.workspace.name;
            rootPaths[entry.workspace.id]=entry.rootPath;
          }
          return {refs,labels,rootPaths,revision:digest({refs,labels,rootPaths})};
        },
      };
      const candidateDigest = readPreviewCandidateDigest();
      let pinnedRuntime: AgentRuntimeUnit | undefined;
      const runtimeOptions = (dataRoot: string): { runtime?: AgentRuntimeUnit; requireRuntime?: boolean } => {
        if (options.runtime) return { runtime: options.runtime, requireRuntime: true };
        if (!candidateDigest) return {};
        pinnedRuntime ??= prepareAgentRuntime({ dataRoot });
        if (pinnedRuntime.digest !== candidateDigest) throw new AgentServiceError('preview_candidate_digest_mismatch', '候选执行运行单元与预览期望不一致，未接管后台。', 409);
        return { runtime: pinnedRuntime, requireRuntime: true };
      };
      let connected: Awaited<ReturnType<typeof connectAgentProcess>> | undefined;
      const connect = () => {
        if(closed)throw new AgentServiceError('agent_process_client_closed','本机主程序连接已释放。',503);
        if(!connection){
          const bound=profile();
          connection=connectAgentProcess({dataRoot:bound.dataRoot,profileId:bound.profile??(bound.overridden?'preview':'released'),sourceId:'buildr',caller:{kind:'first-party-user',product:'buildr-development'},legacySourceId:'buildr',host,autoContinueInterrupted:true,signal:initialization.signal,...runtimeOptions(bound.dataRoot)}).then(value=>{connected=value;return value;}).catch(error=>{connection=undefined;connected=undefined;throw error;});
        }
        return connection;
      };
      const resolve = async (): Promise<AgentOperations> => (await connect()).operations;
      let legacyMigration: Promise<void> | undefined;
      const migrateLegacyWebhook = () => legacyMigration ??= (async () => {
        const legacy = readLegacyGlobalWebhook();
        if (!legacy) return;
        try { await (await resolve()).pushback.migrateGlobal(GROKBOT_CREDENTIAL_ID, legacy); }
        catch { console.warn('[agent_pushback_migration] 既有全局通知配置迁移未完成，保留原配置等待重试。'); }
      })();
      let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
      const observationInterval = 15_000;
      let retryDelay = 0;
      const scheduleReconnect = (delay: number) => {
        clearTimeout(reconnectTimer);
        if (closed) return;
        reconnectTimer = setTimeout(() => void maintainHostConnection(), delay);
        reconnectTimer.unref();
      };
      const maintainHostConnection = async () => {
        clearTimeout(reconnectTimer);
        try {
          // The independent Harness does not call Buildr Web. Observing the
          // coordinator here also registers the host after a generation change.
          await (await connect()).lifecycle.identity();
          retryDelay = 0;
          await migrateLegacyWebhook();
        } catch {
          if (closed) return;
          if (retryDelay === 0) console.warn('执行后台连接未完成，将自动重试。已有工作记录保留。');
          retryDelay = retryDelay === 0 ? 1_000 : Math.min(retryDelay * 2, observationInterval);
        }
        scheduleReconnect(retryDelay || observationInterval);
      };
      const start = async () => {
        clearTimeout(reconnectTimer);
        try {
          await (await connect()).lifecycle.identity();
          retryDelay = 0;
          await migrateLegacyWebhook();
          scheduleReconnect(observationInterval);
        } catch (error) {
          if (!closed) {
            retryDelay = 1_000;
            scheduleReconnect(retryDelay);
          }
          throw error;
        }
      };
      // 运行单元不一致或存在待切换单元时，响应契约差异来自版本对齐窗口而非违约。
      const runtimeAligning = async () => {
        const connection = await connect();
        const status = await connection.lifecycle.status();
        return !!status.pendingRuntime || status.identity.runtime.digest !== connection.runtime.digest;
      };
      const runtimeStatus = async () => {
        // Health must never trigger a new synchronous connection or pinned
        // runtime preparation. Report null until the background is connected;
        // callers retry without blocking the web event loop.
        if (!connected) return null;
        const status = await connected.lifecycle.status();
        return agentRuntimeStatus(status);
      };
      let restarting = false;
      const restartRuntime = async (input: {expectedGeneration:string}) => {
        if (closed) throw new AgentServiceError('agent_process_client_closed', '网页服务正在退出。', 503);
        if (restarting) throw new AgentServiceError('agent_process_busy', '执行服务正在重启，请等待后重新读取。', 409);
        restarting = true;
        let previous: AgentProcessConnection | undefined;
        try {
          previous = await connect();
          if (closed) throw new AgentServiceError('agent_process_client_closed', '网页服务正在退出。', 503);
          const bound = profile();
          const pending = restartAgentProcess({dataRoot:bound.dataRoot,profileId:bound.profile??(bound.overridden?'preview':'released'),sourceId:'buildr',caller:{kind:'first-party-user',product:'buildr-development'},legacySourceId:'buildr',host,autoContinueInterrupted:true,expectedGeneration:input.expectedGeneration,...runtimeOptions(bound.dataRoot)});
          // Busy/stale refusal leaves the existing host and its active work intact.
          connection = pending.catch(() => previous!);
          connection.then(value => { connected = value; }, () => { connected = undefined; });
          await pending;
          await previous.disconnect();
          return await runtimeStatus();
        } finally { restarting = false; }
      };
      const close = async () => {
        closed=true;
        clearTimeout(reconnectTimer);
        initialization.abort(new AgentServiceError('agent_process_client_closed','本机主程序连接已释放。',503));
        const active=connection;connection=undefined;connected=undefined;
        try { await active?.then(value=>value.disconnect()); }
        catch(error) { if(error!==initialization.signal.reason)throw error; }
      };
      const agentHttp = createAgentServiceHttpContribution(resolve, { defaultWorkspace, registeredWorkspaceIds, excludedActivityConversations: options.excludedActivityConversations, executionScopeKeys:async()=>{try{return (await (await connect()).scopeCatalog()).scopes.map(value=>value.key);}catch(error){if(error instanceof AgentServiceError&&error.code==='agent_capability_unavailable')return registeredWorkspaceIds();throw error;}}, runtimeStatus, restartRuntime, runtimeAligning, prepareDefaultWorkspace: () => {fs.mkdirSync(defaultWorkspace().rootPath,{recursive:true});} });
      const programmaticHttp = createProgrammaticHttpContribution(resolve, agentHttp, {
        dataRoot: () => profile().dataRoot,
        scopeKeys:async()=>(await (await connect()).scopeCatalog()).scopes.map(value=>value.key),
        version: () => String((options.readProductIdentity() as {version?:string})?.version ?? 'unknown'),
        buildId: () => {
          try {
            const instance = options.readLocalInstance?.() as { launcherIdentity?: { buildId?: unknown }; productIdentity?: { buildId?: unknown } } | undefined;
            const local = instance?.launcherIdentity?.buildId ?? instance?.productIdentity?.buildId;
            if (typeof local === 'string' && local) return local;
            const identity = options.readProductIdentity() as { buildId?: unknown; sourceCommit?: unknown; applicationPayloadDigest?: unknown };
            if (typeof identity?.buildId === 'string' && identity.buildId) return identity.buildId;
            if (typeof identity?.sourceCommit === 'string' && identity.sourceCommit) return identity.sourceCommit.slice(0, 12);
            if (typeof identity?.applicationPayloadDigest === 'string' && identity.applicationPayloadDigest) return identity.applicationPayloadDigest.replace(/^sha256-/, '').slice(0, 12);
          } catch { /* A missing local instance keeps discovery usable; buildId stays unknown rather than blocking reads. */ }
          return 'unknown';
        },
        workspaces: () => requires[WORKSPACE_APPLICATION].listRegisteredWorkspaces().workspaces
          .filter((entry: any) => entry.workspace?.id && entry.status !== 'identity_conflict')
          .map((entry: any) => ({ id: entry.workspace.id, name: entry.workspace.name ?? entry.workspace.id })),
      });
      const assistantPort = async () => {
        const ops = await resolve();
        return { conversations:ops.conversations, subscribe:ops.conversations.subscribe, connections:ops.connections, catalog:() => ops.models.catalog.list(), generate:ops.models.generate };
      };
      return { provides: { [AGENT_SERVICE_APPLICATION]: { start, close, assistantPort, status:async()=>(await connect()).lifecycle.status(), runtimeStatus, generate: async (input: Parameters<AgentOperations['models']['generate']>[0]) => (await resolve()).models.generate(input) } }, contributions: { cli: createAgentCliContributions(options.readLocalInstance), http: [agentHttp, programmaticHttp] }, lifecycle: { start: async () => { void maintainHostConnection(); }, stop: close } };
    },
  };
}
