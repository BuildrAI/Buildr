import { inspectSharedResources, readResourceAdoption } from '../../../infrastructure/product-resources/shared-resources.ts';
import path from 'node:path';
import { resolveRuntimeSelection } from '../../agent-assets/infrastructure/runtime/adapter-contract.ts';

import { observeGitCheckoutIdentity } from '../../../infrastructure/git/checkout-identity.ts';
import { DOCTOR_DIAGNOSTIC_PROFILE } from './result-model.ts';

export type DoctorInput = {
  targetRoot: string;
  scope?: string | null;
  agent?: string | null;
  adapterId?: string | null;
  includeInfo?: boolean;
  skipRuntime?: boolean;
  releaseAwarenessOptions?: Record<string, unknown>;
};

export interface DoctorDependencies {
  discoverDoctorScopes: (...args: any[]) => any;
  diagnoseProjectRegistry: (...args: any[]) => any;
  diagnoseWorkspace: (...args: any[]) => any;
  diagnoseLegacyPractices: (...args: any[]) => any;
  diagnoseHierarchy: (...args: any[]) => any;
  diagnoseServices: (...args: any[]) => any;
  diagnoseRuntime: (...args: any[]) => any;
  detectManagedRuntimeAgents: (...args: any[]) => any;
  diagnoseCommands: (...args: any[]) => any;
  diagnoseComponents: (...args: any[]) => any;
  diagnoseSkillsManifestSchemas: (...args: any[]) => any;
  diagnoseSkillCapabilities: (...args: any[]) => any;
  diagnoseProjectVerification: (...args: any[]) => any;
  inspectPackageBuiltins: (...args: any[]) => any;
  inspectOrphanGitWorktreeEvidence?: ((workspaceRoot: string) => {
    items: Array<{
      taskId: string;
      file: string;
      relativePath?: string | null;
      disposition: 'cleanable' | 'retained';
      reasons: string[];
    }>;
    diagnostics: Array<{
      code: string;
      message: string;
      path?: string | null;
      relativePath?: string | null;
      taskId?: string | null;
    }>;
  }) | null;
  finalizeDoctorResult: (...args: any[]) => any;
  releaseAwareness: (...args: any[]) => any;
  assertAgentId: (...args: any[]) => any;
  addDoctorFinding: (...args: any[]) => any;
  diagnoseRules: (...args: any[]) => any;
  diagnoseWorkspaceMetadata: (...args: any[]) => any;
  diagnoseMutations: (...args: any[]) => any;
  buildInstallationInventory: (...args: any[]) => any;
  inspectWorkspaceStructuredStore: (...args: any[]) => any;
  RUNTIME_ADAPTERS: typeof import('../../agent-assets/infrastructure/runtime/adapter-contract.ts').RUNTIME_ADAPTERS;
  SUPPORTED_AGENT_IDS: typeof import('../../agent-assets/infrastructure/runtime/adapter-contract.ts').SUPPORTED_AGENT_IDS;
  isSupportedAgent: typeof import('../../agent-assets/infrastructure/runtime/adapter-contract.ts').isSupportedAgent;
}

export function registerSystemDoctorApplication(dependencies: DoctorDependencies) {
  const { RUNTIME_ADAPTERS, SUPPORTED_AGENT_IDS, isSupportedAgent } = dependencies;
  const discoverDoctorScopes = dependencies.discoverDoctorScopes;
  const diagnoseProjectRegistry = dependencies.diagnoseProjectRegistry;
  const diagnoseWorkspace = dependencies.diagnoseWorkspace;
  const diagnoseLegacyPractices = dependencies.diagnoseLegacyPractices;
  const diagnoseHierarchy = dependencies.diagnoseHierarchy;
  const diagnoseServices = dependencies.diagnoseServices;
  const diagnoseRuntime = dependencies.diagnoseRuntime;
  const detectManagedRuntimeAgents = dependencies.detectManagedRuntimeAgents;
  const diagnoseCommands = dependencies.diagnoseCommands;
  const diagnoseComponents = dependencies.diagnoseComponents;
  const diagnoseSkillsManifestSchemas = dependencies.diagnoseSkillsManifestSchemas;
  const diagnoseSkillCapabilities = dependencies.diagnoseSkillCapabilities;
  const diagnoseProjectVerification = dependencies.diagnoseProjectVerification;
  const inspectPackageBuiltins = (targetRoot: string) => dependencies.inspectPackageBuiltins(targetRoot);
  const finalizeDoctorResult = dependencies.finalizeDoctorResult;
  const releaseAwareness = dependencies.releaseAwareness;
  const assertAgentId = dependencies.assertAgentId;
  const addDoctorFinding = dependencies.addDoctorFinding;
  const diagnoseRules = dependencies.diagnoseRules;
  const diagnoseWorkspaceMetadata = dependencies.diagnoseWorkspaceMetadata;
  const diagnoseMutations = dependencies.diagnoseMutations;

  function diagnoseProductInstallation(result: any) {
    result.productInstallation = dependencies.buildInstallationInventory();
  }

  function diagnoseReleaseAwareness(result: any, options: any = {}) {
    try {
      result.releaseAwareness = releaseAwareness({
        allowDevelopmentQuery: false,
        persistState: true,
        notify: true,
        ...options,
      });
      result.notices = result.releaseAwareness.notices.filter((notice: any) => notice.notify === true);
    } catch (error: any) {
      result.releaseAwareness = {
        schemaVersion: 'buildr.release-awareness/v1',
        status: 'blocked',
        freshness: { status: 'unavailable', source: 'doctor', checkedAt: null },
        blockingReasons: [`版本发布感知暂不可用：${error.message}`],
        notices: [],
      };
      result.notices = [];
    }
  }

  function diagnoseWorkspaceStructuredStore(result: any, targetRoot: any, includeInfo: any = false) {
    if (observeGitCheckoutIdentity(targetRoot)?.linkedWorktree) {
      result.structuredStore = { status: 'not-applicable', version: null, integrity: null };
      if (includeInfo) addDoctorFinding(result, 'info', 'workspace.structured_store_not_applicable', 'Linked task worktree 不持有 Workspace structured store；数据库只属于 canonical Workspace。');
      return;
    }
    try {
      const observation = dependencies.inspectWorkspaceStructuredStore(targetRoot);
      result.structuredStore = observation;
      if (observation.status === 'uninitialized' && includeInfo) {
        addDoctorFinding(result, 'info', 'workspace.structured_store_uninitialized', 'Workspace structured store 尚未初始化；首次合法结构化写入会创建数据库。');
      }
    } catch (error: any) {
      result.structuredStore = { status: 'unavailable', version: null, integrity: null };
      addDoctorFinding(result, 'error', error.code || 'workspace.structured_store_failed', error.message, {
        suggestion: error.nextAction || '保留数据库现场并检查 migration 与 integrity 诊断；不要自动删除或从旧 Task 文件恢复。',
        userActionRequired: true,
      });
    }
  }

  function diagnoseTaskWorktreeEvidence(result: any, targetRoot: string) {
    if (!result.workspace?.initialized || observeGitCheckoutIdentity(targetRoot)?.linkedWorktree) return;
    if (typeof dependencies.inspectOrphanGitWorktreeEvidence !== 'function') return;
    try {
      const observation = dependencies.inspectOrphanGitWorktreeEvidence(targetRoot);
      for (const item of observation?.items || []) {
        const findingPath = item.relativePath || item.file;
        if (item.disposition === 'cleanable') {
          addDoctorFinding(result, 'warning', 'worktree.orphan_evidence', `任务 ${item.taskId} 的工作树目录、Git 登记与本地分支均已不存在，仅残留提供者证据文件。`, {
            path: findingPath,
            taskId: item.taskId,
            suggestion: '运行 buildr worktree prune 安全清理已确认孤立的任务工作树证据。',
            command: `buildr worktree prune --target ${targetRoot}`,
            userActionRequired: true,
          });
        } else {
          addDoctorFinding(result, 'warning', 'worktree.dangling_evidence', `任务 ${item.taskId} 的工作树证据指向缺失目录，但仍保留关联分支、Git 登记或其余成员（${item.reasons.join(', ')}），不能自动清理。`, {
            path: findingPath,
            taskId: item.taskId,
            reasons: item.reasons,
            suggestion: `先运行 buildr worktree inspect ${item.taskId} 核对分支与登记状态，再按正规流程处理，不要直接删枝或强制清理。`,
            command: `buildr worktree inspect ${item.taskId} --target ${targetRoot} --json`,
            userActionRequired: true,
          });
        }
      }
      for (const diagnostic of observation?.diagnostics || []) {
        const findingPath = diagnostic.relativePath || diagnostic.path || undefined;
        addDoctorFinding(result, 'warning', diagnostic.code || 'worktree.evidence_invalid', diagnostic.message, {
          ...(findingPath ? { path: findingPath } : {}),
          ...(diagnostic.taskId ? { taskId: diagnostic.taskId } : {}),
          suggestion: '保留现场并手工核对重复、符号链接或损坏的工作树证据文件，不要静默删除。',
          userActionRequired: true,
        });
      }
    } catch (error: any) {
      addDoctorFinding(result, 'warning', error?.code || 'worktree.evidence_inspect_failed', `任务工作树证据检查未完成：${error?.message || String(error)}`, {
        suggestion: '核对工作树证据目录权限及仓库注册表后重新运行 doctor。',
        userActionRequired: false,
      });
    }
  }

  function doctor(input: DoctorInput) {
    const targetRoot = path.resolve(input.targetRoot);
    const requestedScope = input.scope ?? null;
    const requestedAgent = input.agent ?? null;
    if (requestedAgent !== null) assertAgentId(requestedAgent);
    const requestedSelection = resolveRuntimeSelection({ runtimeId: requestedAgent, adapterId: input.adapterId ?? null });
    const explicitSelection = requestedAgent !== null || input.adapterId != null;
    const includeInfo = input.includeInfo === true;
    const result: any = {
      targetRoot,
      scope: requestedScope || null,
      agentRuntime: {
        requested: requestedAgent,
        runtimeId: requestedSelection.runtimeId,
        selected: requestedSelection.runtimeId,
        adapterId: requestedSelection.adapterId,
        reason: requestedSelection.reason,
        supported: true,
        supportedAgents: SUPPORTED_AGENT_IDS,
        supportedAdapters: SUPPORTED_AGENT_IDS,
        host: requestedSelection.host,
      },
      ok: true,
      summary: { ok: 0, info: 0, warning: 0, error: 0 },
      workspace: null,
      structuredStore: null,
      projectRegistry: null,
      projectVerification: [],
      projectEnvironmentPreparation: [],
      organizations: [],
      projects: [],
      services: [],
      components: { items: [], ownership: {}, findings: [] },
      capabilities: { structurallyRoutableOnly: true, graphs: [], items: [] },
      builtins: { items: [] },
      commandLineTools: null,
      productInstallation: null,
      releaseAwareness: null,
      notices: [],
      runtime: Object.fromEntries(SUPPORTED_AGENT_IDS.map((agent: any) => [RUNTIME_ADAPTERS[agent].traits.checker.resultKey ?? agent.replace(/-([a-z])/g, (_match: any, letter: any) => letter.toUpperCase()), []])),
      mutations: { blocked: false, lock: null, transactions: [] },
      diagnosticProfile: DOCTOR_DIAGNOSTIC_PROFILE,
      health: { workspaceValid: false, ready: false, actionRequired: false, actionableCount: 0 },
      domainHealth: [],
      findings: [],
      repairPlan: [],
      nextSteps: [],
    };

    diagnoseWorkspace(result, targetRoot);
    diagnoseProductInstallation(result);
    diagnoseReleaseAwareness(result, input.releaseAwarenessOptions);
    if (result.workspace?.initialized) diagnoseWorkspaceMetadata(result, targetRoot);
    if (result.workspace?.initialized) diagnoseWorkspaceStructuredStore(result, targetRoot, includeInfo);
    diagnoseMutations(result, targetRoot);
    if (result.workspace?.initialized) diagnoseRules(result, targetRoot);
    const registry = diagnoseProjectRegistry(result, targetRoot);
    const scopes = discoverDoctorScopes(targetRoot, requestedScope, registry);
    let detectedAgents: string[] = [];
    let detectionFailed = false;
    if (result.workspace?.initialized) {
      try { detectedAgents = detectManagedRuntimeAgents(targetRoot); }
      catch (error: any) {
        detectionFailed = true;
        addDoctorFinding(result, explicitSelection ? 'warning' : 'error', 'runtime.inventory_unchecked', `无法读取运行时受管证据：${error.message}`, { path: '.buildr/agent-runtime', userActionRequired: !explicitSelection });
      }
    }
    const selections = explicitSelection ? [requestedSelection]
      : detectionFailed ? []
        : detectedAgents.length ? detectedAgents.map(adapterId => ({ ...resolveRuntimeSelection({ adapterId }), reason: 'workspace-detected' }))
          : [requestedSelection];
    const onlySelection = selections.length === 1 ? selections[0] : null;
    Object.assign(result.agentRuntime, {
      adapterId: onlySelection?.adapterId ?? null,
      reason: onlySelection?.reason ?? (detectionFailed ? 'inventory-unavailable' : 'managed-runtime-inventory'),
      detectedAgents,
      checkedAgents: selections.map(selection => selection.runtimeId ?? selection.adapterId),
      detectedAdapters: detectedAgents,
      checkedAdapters: selections.map(selection => selection.adapterId),
      diagnosticMode: explicitSelection ? 'selected-runtime' : 'managed-runtime-inventory',
    });
    if (result.workspace?.initialized && scopes.length === 0) {
      addDoctorFinding(result, 'warning', 'workspace.empty', 'Buildr root 尚未创建项目。', {
        path: targetRoot,
        suggestion: '按需创建项目；共享或基础服务也应放入某个项目，例如 foundation。',
      });
    }
    diagnoseLegacyPractices(result, targetRoot, scopes, includeInfo);
    diagnoseHierarchy(result, targetRoot, scopes, registry);
    diagnoseProjectVerification(result, targetRoot, registry);
    diagnoseServices(result, targetRoot, scopes, registry);
    diagnoseTaskWorktreeEvidence(result, targetRoot);
    diagnoseSkillsManifestSchemas(result, targetRoot, scopes);
    if (result.workspace?.initialized) diagnoseSkillCapabilities(result, targetRoot, scopes, onlySelection ?? requestedSelection);
    if (result.workspace?.initialized) {
      try {
        const adopted = readResourceAdoption(targetRoot);
        const shared = inspectSharedResources();
        if (!adopted || adopted.resourceSet !== shared.id) addDoctorFinding(result, 'warning', 'workspace.resources_outdated', '此工作空间的本机入口尚未刷新到当前共享资源。', { path: '.buildr/local/package-resources.json', suggestion: '在 Buildr 中重试准备此工作空间。', userActionRequired: false });
        if (adopted && !adopted.ready) addDoctorFinding(result, 'warning', 'workspace.resources_pending', '工作空间尚未按固定共享目录完成入口检查。', { path: '.buildr/local/package-resources.json', userActionRequired: false });
      } catch (error: any) { addDoctorFinding(result, 'warning', 'workspace.resources_invalid', error.message, { path: '.buildr/local/package-resources.json', suggestion: '在 Buildr 中重试准备此工作空间。', userActionRequired: false }); }
      try {
        const builtinStatus = inspectPackageBuiltins(targetRoot);
        result.builtins.items = builtinStatus.findings;
        for (const finding of builtinStatus.findings.filter((item: any) => !item.component)) {
          if (finding.status === 'customized' || (finding.status === 'installed' && !finding.converge) || (finding.status === 'uninstalled' && !includeInfo)) continue;
          if(finding.type==='contract'&&finding.status==='modified'){addDoctorFinding(result,'warning','workspace.contract_modified','此工作空间保留了本地方法约定，尚未确认采用方式。',{path:finding.path,suggestion:'在 Buildr 中准备此工作空间并核对是否保留定制。',userActionRequired:true});continue;}
          if (finding.status === 'installed' && finding.converge) { addDoctorFinding(result, 'warning', 'builtin.outdated', `工作内容 ${finding.id} 尚未更新到当前 Buildr。`, {path:finding.path,suggestion:'在 Buildr 中重新准备此工作空间。',userActionRequired:false}); continue; }
          const status = finding.status === 'uninstalled' ? 'info' : 'warning';
          addDoctorFinding(result, status, `builtin.${finding.status}`, `Buildr builtin ${finding.type}:${finding.id} 状态为 ${finding.status}。`, {
            path: finding.path,
            suggestion: finding.status === 'uninstalled' ? '这是显式卸载状态；需要恢复时运行 builtin restore。' : `检查差异；确认放弃本地内容时运行 buildr builtin restore ${finding.id} --target ${targetRoot}。`,
            command: finding.status === 'uninstalled' ? `buildr builtin restore ${finding.id} --target ${targetRoot}` : undefined,
            userActionRequired: finding.status !== 'uninstalled',
          });
        }
      } catch (error: any) {
        addDoctorFinding(result, 'error', 'builtin.receipt_invalid', `Builtin 安装回执无效：${error.message}`, {
          path: '.buildr/builtin-receipts.json',
          suggestion: '保留回执与 live 资产并检查损坏；无法证明安装状态前不要继续 sync。',
          userActionRequired: true,
        });
      }
    }
    diagnoseComponents(result, targetRoot, includeInfo, explicitSelection ? requestedSelection : null, detectedAgents);
    diagnoseCommands(result, targetRoot, requestedScope && requestedScope.startsWith('projects/') ? [requestedScope.split('/')[1]] : []);
    if (input.skipRuntime !== true) diagnoseRuntime(result, targetRoot, scopes, { includeInfo, selections, explicitSelection, detectedAgents });
    finalizeDoctorResult(result);

    return result;
  }


  return Object.freeze({ doctor, diagnoseWorkspaceStructuredStore });
}
