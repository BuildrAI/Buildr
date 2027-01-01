import { botPolicy } from '../modules/workbench/application/bot-workspace.ts';
import { retireLegacyAgentData } from '../modules/installation/infrastructure/retire-legacy-agent-data.ts';
import { publishPackageResources, ensurePackageResources, observeSharedResourcePublication } from '../infrastructure/product-resources/shared-resources.ts';
import { AGENT_ASSETS_SOURCE_MODULE } from '../modules/agent-assets/source/module.ts';
import { createConnectionSkillsModule, CONNECTION_SKILLS_APPLICATION } from '../modules/connection-skills/module.ts';
import { SERVICE_RUNTIME_MODULE } from '../modules/service-runtime/module.ts';
import { createMySqlQueryModule } from '../modules/mysql-query/module.ts';
import { createCodeModule, CODE_GENERATION_APPLICATION, CODE_SOURCE_CONTROL_OBSERVATIONS } from '../modules/code/module.ts';
import { AGENT_SERVICE_APPLICATION, createAgentServiceModule } from '../modules/agent-service/module.ts';
import { createWorkbenchModule, WORKBENCH_APPLICATION } from '../modules/workbench/module.ts';
import { createKnowledgeModule } from '../modules/knowledge/module.ts';
import { createRuntimeInfrastructure } from './runtime-infrastructure.ts';
import { createDevelopmentCliModule } from './cli/dev.ts';
import {
  AGENT_ASSETS_CAPABILITY_QUERY,
  AGENT_ASSETS_DIAGNOSTICS_BINDER,
  AGENT_ASSETS_INTERNAL,
  AGENT_ASSETS_DIAGNOSTICS_READ,
  AGENT_ASSETS_RUNTIME,
  createAgentAssetsModule,
  createAgentAssetsRuntimeModule,
} from '../modules/agent-assets/module.ts';
import {
  TASK_RUNTIME_PORT,
  TASK_CHANGE_BINDER,
  TASK_QUERY_APPLICATION,
  TASK_MODULE,
  TASK_REVIEW_RUNTIME_PORT,
  TASK_REVIEW_MODULE,
  TASK_VERIFICATION_APPLICATION,
  TASK_VERIFICATION_RUNTIME_PORT,
  PARENT_COORDINATION_RUNTIME_PORT,
  createWorktreeProviderModule,
  createTaskVerificationModule,
  createParentCoordinationModule,
} from '../modules/task/module.ts';
import { createModuleRegistry } from './module-registry.ts';
import { createWebModule, WEB_INSTANCE_LIFECYCLE, readLocalBuildrWebInstance, verifiedBuildrWebOrigin } from '../web/module.ts';
import { createWorkspaceModule, WORKSPACE_AGENT_ASSETS_BINDER, WORKSPACE_APPLICATION, WORKSPACE_QUERY } from '../modules/workspace/module.ts';
import { createSystemInstallationModule, readCurrentProductIdentity, SYSTEM_INSTALLATION_APPLICATION, SYSTEM_INSTALLATION_WEB_BINDER } from '../modules/installation/module.ts';
import { createSystemDoctorModule, SYSTEM_DOCTOR_APPLICATION } from '../modules/diagnostics/module.ts';
import { createPublicationModule } from '../modules/publication/module.ts';
import { createOpenSpecModule } from '../modules/openspec/module.ts';
import { ARTIFACT_LIFECYCLE_APPLICATION, createArtifactLifecycleModule } from '../modules/artifact-lifecycle/module.ts';
import { CHANGE_APPLICATION, createChangeModule } from '../modules/task/change/module.ts';
import { TASK_COMMITS_APPLICATION, TASK_COMMITS_MODULE } from '../modules/task/commits/module.ts';
import { TASK_CHANGED_FILES_MODULE } from '../modules/task/changed-files/module.ts';
import { TASK_MATERIALS_MODULE } from '../modules/task/materials/module.ts';
import { VERIFICATION_DECLARATION, createVerificationModule } from '../modules/project-testing/module.ts';
import * as webProfileContract from '../modules/installation/contracts/web-profile.ts';

const RUNTIME_CONTEXT = new WeakMap();

function warnRecoveryFailure(error: unknown): void {
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && /^[a-z][a-z0-9_]{0,79}$/iu.test(error.code) ? error.code : null;
  console.warn('中断执行恢复检查未完成，已有工作记录保留。', ...(code ? [code] : []));
}

export function createRuntime(options: { agentRuntime?: import('@buildr-ai/buildr-harness').AgentRuntimeUnit } = {}): any  {
  const runtime = createRuntimeInfrastructure();
  const registry = createModuleRegistry();
  let profileProductIdentity: ReturnType<typeof readCurrentProductIdentity> | undefined;
  const readProfileProductIdentity = () => (profileProductIdentity ??= readCurrentProductIdentity({ includeRuntimeIdentity: false }));
  registry.install(createDevelopmentCliModule());
  registry.install(createAgentAssetsRuntimeModule());
  registry.install(createWorkspaceModule(runtime, {
    readProductIdentity: readProfileProductIdentity,
    webProfileContract,
    agentRuntimeCapability: AGENT_ASSETS_RUNTIME,
  }));
  registry.install(createAgentAssetsModule(runtime));
  registry.provide(WORKSPACE_AGENT_ASSETS_BINDER).bindAgentAssets(registry.provide(AGENT_ASSETS_INTERNAL));
  registry.install(createKnowledgeModule());
  registry.install(createOpenSpecModule(runtime));
  registry.install(TASK_MODULE);
  const workbenchProfile = () => webProfileContract.resolveWebProfile(readProfileProductIdentity());
  registry.install(createWorkbenchModule(() => workbenchProfile().dataRoot, () => verifiedBuildrWebOrigin(workbenchProfile()),
    () => registry.provide(AGENT_SERVICE_APPLICATION).assistantPort(),
    (root, taskId) => registry.provide(TASK_COMMITS_APPLICATION).inspectTaskCommits(root, taskId),
    (root, taskId) => registry.provide(TASK_VERIFICATION_APPLICATION).inspectTaskVerification(root, taskId)?.slot?.reportDigest ?? undefined));
  registry.install(createWorktreeProviderModule(runtime));
  registry.install(TASK_COMMITS_MODULE);
  registry.install(TASK_CHANGED_FILES_MODULE);
  registry.install(TASK_MATERIALS_MODULE);
  registry.install(createPublicationModule(runtime));
  registry.install(AGENT_ASSETS_SOURCE_MODULE);
  registry.install(createChangeModule(runtime));
  registry.install(createAgentServiceModule({ botWorkspace: id => {
    const rootPath = registry.provide(WORKBENCH_APPLICATION).bots.workspace(id);
    return rootPath ? {rootPath, systemInstructions:botPolicy} : undefined;
  }, readLocalInstance: readLocalBuildrWebInstance, readProductIdentity: readCurrentProductIdentity, resolveWebProfile: webProfileContract.resolveWebProfile, excludedActivityConversations: () => registry.provide(WORKBENCH_APPLICATION).bots.bindings().map((b: { scope: string; conversation: string }) => ({ workspaceId: b.scope, id: b.conversation })), ...(options.agentRuntime ? { runtime: options.agentRuntime } : {}) }));
  registry.install(createCodeModule({generateModel: input => registry.provide(AGENT_SERVICE_APPLICATION).generate(input)}));
  registry.install(createConnectionSkillsModule({ readProductIdentity: readProfileProductIdentity, resolveWebProfile: webProfileContract.resolveWebProfile }));
  registry.install(SERVICE_RUNTIME_MODULE);
  registry.install(createMySqlQueryModule());
  registry.provide(TASK_CHANGE_BINDER).bindChangeResolver(registry.provide(CHANGE_APPLICATION));
  registry.install(createVerificationModule(runtime));
  registry.install(TASK_REVIEW_MODULE);
  registry.install(createTaskVerificationModule(runtime, { verificationDeclaration: VERIFICATION_DECLARATION }));
  registry.install(createParentCoordinationModule(runtime));
  registry.install(createArtifactLifecycleModule(runtime));
  registry.install(createSystemInstallationModule(runtime));
  registry.install(createWebModule(runtime, { maintainArtifacts: () => {
    const { workspaces } = registry.provide(WORKSPACE_APPLICATION).listRegisteredWorkspaces();
    for (const entry of workspaces) {
      if (entry.registryScope !== 'local' || entry.status !== 'ready') continue;
      try {
        const removed = registry.provide(ARTIFACT_LIFECYCLE_APPLICATION).collectAutomaticArtifacts(entry.rootPath);
        if (removed.length) console.info('已回收到期的本机过程产物：', entry.rootPath, removed);
      } catch { console.warn('本机过程产物清理未完成：', entry.rootPath); }
    }
  }, httpContributions: registry.contributions('http'), agentRuntimeStatus: async () => {
    // Health must stay responsive while the backend activates a pinned runtime;
    // a slow or failing status read reports null instead of blocking readiness.
    try {
      const status = registry.provide(AGENT_SERVICE_APPLICATION).runtimeStatus();
      const timeout = new Promise<null>((resolve) => { const timer = setTimeout(() => resolve(null), 500); timer.unref?.(); });
      return await Promise.race([Promise.resolve(status).catch(() => null), timeout]);
    } catch { return null; }
  }, onReady: async () => {
    // Publish readiness only after the backend retains the package bytes. An npm
    // update may replace this source installation immediately after the receipt.
    try { await registry.provide(AGENT_SERVICE_APPLICATION).start(); }
    catch (error) { warnRecoveryFailure(error); }
    try { registry.provide(WORKBENCH_APPLICATION).bots.start(); }
    catch { console.warn('助手实例恢复失败。'); }
    try {
      const profile=webProfileContract.resolveWebProfile(readCurrentProductIdentity());
      const roots=registry.provide(WORKSPACE_APPLICATION).listRegisteredWorkspaces().workspaces.filter((entry:any)=>entry.registryScope!=='shared'&&entry.workspace?.id).map((entry:any)=>entry.rootPath);
      const result=retireLegacyAgentData(profile.dataRoot,roots);
      for(const diagnostic of result.diagnostics)console.warn('旧智能体接入清理未完成：',diagnostic.path,diagnostic.message);
    } catch { console.warn('旧智能体接入清理未完成，其他功能可继续使用。'); }
  }, closeResources: async () => {
    await registry.provide(WORKBENCH_APPLICATION).bots.drain();
    registry.provide(WORKBENCH_APPLICATION).bots.stop();
    await registry.provide(CODE_SOURCE_CONTROL_OBSERVATIONS).close();
    registry.provide(CODE_GENERATION_APPLICATION).close();
    registry.provide(CONNECTION_SKILLS_APPLICATION).close();
    await Promise.all([registry.provide(AGENT_SERVICE_APPLICATION).close()]);
  } }));
  registry.provide(SYSTEM_INSTALLATION_WEB_BINDER).bindWorkspaceUpdates({
    observeResources: observeSharedResourcePublication,
    prepareResources: (expectedId?: string | null) => {try{return expectedId === undefined ? ensurePackageResources() : publishPackageResources(undefined,{expectedId});}catch(error:any){throw Object.assign(new Error('新版工作内容尚未准备好，已安装的软件会保留。请重试。',{cause:error}),{code:'update_resources_failed',diagnostic:error.message});}},
    list: () => registry.provide(WORKSPACE_APPLICATION).listRegisteredWorkspaces().workspaces.filter((entry: any) => entry.registryScope !== 'shared').map((entry: any) => ({ rootPath: entry.rootPath, workspaceId: entry.workspace?.id || null, name: entry.workspace?.name || entry.rootPath, status: 'pending', error: null })),
    prepare: (entry: any,options: any) => registry.provide(WORKSPACE_APPLICATION).prepareRegisteredWorkspace(entry,options),
  });
  registry.provide(SYSTEM_INSTALLATION_WEB_BINDER).bindWebUpdates(registry.provide(WEB_INSTANCE_LIFECYCLE));
  registry.install(createSystemDoctorModule(runtime, {
    diagnosticContributions: registry.contributions('diagnostics'),
    agentRuntimeCapability: AGENT_ASSETS_RUNTIME,
    agentCapabilityQuery: AGENT_ASSETS_CAPABILITY_QUERY,
    agentAssetsInternal: AGENT_ASSETS_DIAGNOSTICS_READ,
    verificationDeclaration: VERIFICATION_DECLARATION,
    workspaceQuery: WORKSPACE_QUERY,
    installationApplication: SYSTEM_INSTALLATION_APPLICATION,
    workspaceApplication: WORKSPACE_APPLICATION,
  }));
  registry.provide(AGENT_ASSETS_DIAGNOSTICS_BINDER).bindDiagnostics(registry.provide(SYSTEM_DOCTOR_APPLICATION));
  RUNTIME_CONTEXT.set(runtime, Object.freeze({ registry }));
  Object.defineProperty(runtime, '__bootstrapContributions', {
    enumerable: false,
    configurable: false,
    value: (type: any) => registry.contributions(type),
  });
  return runtime;
}

function context(runtime: any): any  {
  const value = RUNTIME_CONTEXT.get(runtime);
  if (!value) {
    const error: Error & Record<string, any> = new Error('Runtime is not owned by the Buildr Bootstrap.');
    error.code = 'bootstrap_runtime_not_owned';
    throw error;
  }
  return value;
}

export function runtimeProvide(runtime: any, capability: any): any  {
  return context(runtime).registry.provide(capability);
}

export function runtimeContributions(runtime: any, type: any): any  {
  return context(runtime).registry.contributions(type);
}

export function runtimeModuleSnapshot(runtime: any): any  {
  return context(runtime).registry.snapshot();
}

export function startRuntime(runtime: any): any  {
  return context(runtime).registry.start();
}

export function stopRuntime(runtime: any): any  {
  return context(runtime).registry.stop();
}
