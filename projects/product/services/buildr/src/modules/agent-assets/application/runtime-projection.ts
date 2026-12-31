import { adoptPackageResources, ensurePackageResources, prepareWorkspaceResourceAdoption, publishPackageResources } from '../../../infrastructure/product-resources/shared-resources.ts';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import process from 'node:process';
import { consumeRuntimeAdapterOption, runtimeCommandSelector, selectWorkspaceRuntime, validateRuntimeOperationArgs } from './runtime-selection.ts';
import { syncGitSummary } from '../../../infrastructure/git/workspace-git-observation.ts';
import { createSyncGitHandoff, readSyncGitHandoffFile, reviewSyncGitHandoff } from './sync-git-handoff.ts';
import { createSyncGitState } from './sync-git-state.ts';
import { runFinalDoctor } from '../../../infrastructure/final-doctor-process.ts';

export function blockingSyncSourceIssues(plan: any): any  {
  return (plan?.components?.errors || []).filter((item: any) => item.required === true);
}
import { resolveRuleScope } from '../infrastructure/runtime/rule-projection.ts';
import { assembleRuntimeProjection } from '../infrastructure/runtime/projection.ts';
import {
  getRuntimeAdapter,
  resolveRuntimeAdapter,
} from '../infrastructure/runtime/adapter-contract.ts';
import { reconcileRuntimePlan } from '../infrastructure/runtime/runtime-reconciler.ts';
import { buildRetiredRuntimeProjectionPlan } from '../infrastructure/runtime/retired-adapters.ts';
import { buildEffectiveSkillInventory, classifySkillCandidate } from '../infrastructure/runtime/skills/inventory.ts';
import {
  legacySkillProjectionOwnershipReceiptTarget,
  parseSkillProjectionReceipt,
  sha256Integrity,
  skillProjectionOwnershipReceiptTarget,
  skillProjectionOwnerId,
} from '../infrastructure/runtime/skills/projection-files.ts';
import { createRuntimePlan } from '../infrastructure/runtime/adapter-contract.ts';
import { observeGitCheckoutIdentity, sameFilesystemPath } from '../../../infrastructure/git/checkout-identity.ts';

export interface RuntimeProjectionDependencies {
  syncPackageBuiltins: ReturnType<typeof import('./package-maintenance.ts').registerApplicationPackageMaintenance>['syncPackageBuiltins'];
  syncPackageComponents: ReturnType<typeof import('./components.ts').registerDomainsComponents>['syncPackageComponents'];
  buildRuntimeOrphanRemovalPlan: ReturnType<typeof import('./components.ts').registerDomainsComponents>['buildRuntimeOrphanRemovalPlan'];
  optionValue: typeof import('../../../infrastructure/cli-arguments.ts').optionValue;
  withResolvedTarget: typeof import('../../../infrastructure/cli-arguments.ts').withResolvedTarget;
  withWorkspaceMutation: (...args: any[]) => any;
  assertSafeSyncMutationPaths: ReturnType<typeof import('./package-maintenance/package-assets.ts').registerAgentAssetsPackageAssets>['assertSafeSyncMutationPaths'];
  productRoot: () => string;
  toPosixRelative: (...args: any[]) => any;
  assertInitializedBuildrWorkspace: typeof import('../../../infrastructure/filesystem/workspace-identity.ts').assertInitializedBuildrWorkspace;
  workspaceMigrationPlan: import('../../workspace/module.ts').WorkspaceAssetSupport['workspaceMigrationPlan'];
  migrateWorkspaceMetadata: import('../../workspace/module.ts').WorkspaceAssetSupport['migrateWorkspaceMetadata'];
  openWorkspaceStructuredStore: (...args: any[]) => any;
  workspaceStructuredStorePath: (...args: any[]) => any;
  projectMigrationPlan: import('../../workspace/module.ts').WorkspaceAssetSupport['projectMigrationPlan'];
  migrateProjectRegistry: import('../../workspace/module.ts').WorkspaceAssetSupport['migrateProjectRegistry'];

  mutationPathFingerprint(file: string): string | null;
  readWorkspaceRecord: import('../../workspace/module.ts').WorkspaceAssetSupport['readWorkspaceRecord'];
  planProjectCapabilityCleanup: import('../../workspace/module.ts').WorkspaceAssetSupport['planProjectCapabilityCleanup'];
  cleanupProjectCapabilities: import('../../workspace/module.ts').WorkspaceAssetSupport['cleanupProjectCapabilities'];
  currentProductInvocation: typeof import('../../../infrastructure/product-invocation/index.ts').currentProductInvocation;
}

export function registerApplicationRuntime(dependencies: RuntimeProjectionDependencies) {
  const {
    syncPackageBuiltins,
    syncPackageComponents,
    buildRuntimeOrphanRemovalPlan,
    optionValue,
    withResolvedTarget,
  } = dependencies;
  const skillScopeForRuleScope = (scope: string) => {
    const parts = scope.split('/');
    return parts[0] === 'projects' && parts[1] ? `projects/${parts[1]}` : '.';
  };
  const {
    withWorkspaceMutation,
    assertSafeSyncMutationPaths,
    productRoot,
    toPosixRelative,
    assertInitializedBuildrWorkspace,
    workspaceMigrationPlan,
    migrateWorkspaceMetadata,
    openWorkspaceStructuredStore,
    workspaceStructuredStorePath,
    projectMigrationPlan,
    migrateProjectRegistry,
  } = dependencies;

  function pathIsWithin(root: any, candidate: any): any  {
    const relative = path.relative(path.resolve(root), path.resolve(candidate));
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
  }

  function assertRuntimeProjectionTarget(targetRoot: any, options: any = {}): any  {
    const source = observeGitCheckoutIdentity(productRoot());
    if (!source?.linkedWorktree) return { source, target: observeGitCheckoutIdentity(targetRoot) };
    if (options.destination === 'user' && (!options.runtimeTargetRoot || !pathIsWithin(targetRoot, options.runtimeTargetRoot))) {
      const error: Error & Record<string, any> = new Error('候选 Product checkout 不能更新共享的用户级 Agent runtime；请使用自身任务验证 Workspace。');
      error.code = 'runtime.candidate_shared_target';
      error.details = { source: source.checkoutRoot, target: options.runtimeTargetRoot || 'user' };
      throw error;
    }
    const target = observeGitCheckoutIdentity(targetRoot);
    if (target && sameFilesystemPath(source.gitCommonDirectory, target.gitCommonDirectory) && !sameFilesystemPath(source.checkoutRoot, target.checkoutRoot)) {
      const error: Error & Record<string, any> = new Error('候选 Product checkout 只能渲染自己的任务验证 Workspace；不能更新 retained Workspace 或另一个 task worktree 的 Agent runtime。');
      error.code = 'runtime.candidate_cross_checkout_target';
      error.details = { source: source.checkoutRoot, target: target.checkoutRoot };
      throw error;
    }
    return { source, target };
  }

  function assertRuntimeSyncTarget(targetRoot: any, agent: any, adapterId: string | null = null): any  {
    const authority = assertRuntimeProjectionTarget(targetRoot);
    if (!authority.source?.linkedWorktree || !authority.target || !sameFilesystemPath(authority.source.checkoutRoot, authority.target.checkoutRoot)) {
      return { ...authority, disposition: 'full-sync' };
    }
    const command = `buildr render${agent == null ? '' : ` ${agent}`}${adapterId === null ? '' : ` --adapter ${adapterId}`} --product-skill --target ${authority.target.checkoutRoot}`;
    return {
      ...authority,
      disposition: 'projection-only',
      diagnostic: [
        '候选 Product checkout 的 sync 已安全收敛为 projection-only；未迁移 Workspace store，也未同步 package builtin/Component 源资产。',
        `Source: ${authority.source.checkoutRoot}`,
        `Target: ${authority.target.checkoutRoot}`,
        `后续请直接使用：${command}`,
        '需要验证完整 sync：改用不属于同一 Git common-dir checkout 的独立验证 Workspace。',
      ].join('\n'),
      projectionCommand: command,
    };
  }

  function renderRuntime(agent: any, args: any, options: any = {}): any  {
    const parsed = consumeRuntimeAdapterOption(args);
    validateRuntimeOperationArgs(parsed.args, ['--target', '--scope', '--product-skill', '--json'], ['--product-skill', '--json']);
    const renderArgs: any[] = parsed.args;
    if (!renderArgs.includes('--scope')) {
      renderArgs.push('--scope', '.');
    }
    const renderCommand = withResolvedTarget(renderArgs);
    const { targetRoot } = renderCommand;
    const selected = options.runtimeSelection ?? selectWorkspaceRuntime(targetRoot, { runtimeId: agent ?? null, adapterId: parsed.adapterId });
    const { runtimeId, adapterId } = selected;
    assertRuntimeProjectionTarget(targetRoot);
    const requestedScope = optionValue(renderCommand.args, '--scope', '.');
    const scopeInfo = resolveRuleScope(targetRoot, requestedScope);
    const skillScope = skillScopeForRuleScope(scopeInfo.scope);
    const retirement = buildRetiredRuntimeProjectionPlan({ targetRoot, adapterId, scope: scopeInfo.scope });
    const removals = [
      ...buildRuntimeOrphanRemovalPlan(targetRoot, adapterId, skillScope, { runtimeId }).map((item: any) => ({ ...item, targetFile: item.path })),
      ...retirement.removals,
    ].filter((item: any, index: any, items: any) => items.findIndex((candidate: any) => candidate.targetFile === item.targetFile) === index);
    const assembled = assembleRuntimeProjection({ repoRoot: targetRoot, targetRoot, scope: scopeInfo.scope, runtimeId, adapterId, selection: { productSkill: options.productSkill === true, rules: true, workspaceSkills: true }, removals });
    const plan = retirement.findings.length ? createRuntimePlan({ ...assembled.plan, findings: [...assembled.plan.findings, ...retirement.findings] }) : assembled.plan;
    const guarded = options.guardWorkspaceGit ? createSyncGitState(dependencies.mutationPathFingerprint) : null;
    if (guarded) {
      const targets = [...plan.writes, ...plan.skillLinks, ...plan.removals].map((item: any) => item.targetFile);
      if (!guarded.allows(targets)) {
        return { targetRoot, files: [], rulesActions: [], warnings: [], scope: scopeInfo.scope, runtimeSelection: selected, gitBlocked: true };
      }
      guarded.verify(targets);
    }
    const filtered = options.filterPlan ? options.filterPlan(plan) : plan;
    reconcileRuntimePlan(filtered);
    return { targetRoot, files: [...filtered.writes.map((item: any) => item.targetFile), ...filtered.skillLinks.map((item: any) => item.targetFile), ...filtered.removals.map((item: any) => item.targetFile)], rulesActions: filtered.ruleActions, warnings: filtered.warnings, scope: scopeInfo.scope, runtimeSelection: selected };
  }

  function renderSkillsRuntime(agent: any, args: any): any  {
    const parsed = consumeRuntimeAdapterOption(args);
    validateRuntimeOperationArgs(parsed.args, ['--target', '--scope', '--destination', '--json'], ['--json']);
    const renderCommand = withResolvedTarget(parsed.args);
    const selected = selectWorkspaceRuntime(renderCommand.targetRoot, { runtimeId: agent ?? null, adapterId: parsed.adapterId });
    const { runtimeId, adapterId, adapter } = selected;
    const skillScope = optionValue(renderCommand.args, '--scope', '.');
    const destination = optionValue(renderCommand.args, '--destination', 'workspace');
    if (!['workspace', 'user'].includes(destination)) throw new Error(`Unsupported Skill destination: ${destination}. Use workspace or user.`);
    const runtimeTargetRoot = destination === 'workspace' ? renderCommand.targetRoot : os.homedir();
    if (!runtimeTargetRoot) throw new Error(`Cannot determine user home for Skill destination ${destination}.`);
    assertRuntimeProjectionTarget(renderCommand.targetRoot, { destination, runtimeTargetRoot });
    if (skillScope !== '.') {
      const error: Error & Record<string, any> = new Error(`Legacy Project Skill render scope is no longer supported: ${skillScope}. This Buildr version does not migrate Project Skill sources; review and move the source to workspace skills/ before using --destination ${destination}.`);
      error.code = 'skills.project_scope_unsupported';
      error.nextActions = ['Review the legacy Project Skill source without modifying it.', `buildr skills render${runtimeCommandSelector(selected)} --destination ${destination} --target ${renderCommand.targetRoot}`];
      throw error;
    }
    if (args.includes('--scope')) console.error('Warning: --scope . is deprecated for skills render; use --destination workspace or --destination user.');
    const orphanPlan = destination === 'workspace' ? buildRuntimeOrphanRemovalPlan(renderCommand.targetRoot, adapterId, '.', { runtimeId }).map((item: any) => ({ ...item, targetFile: item.path })) : [];
    const assembled = assembleRuntimeProjection({ repoRoot: renderCommand.targetRoot, targetRoot: runtimeTargetRoot, scope: '.', runtimeId, adapterId, destination, selection: { workspaceSkills: true }, removals: orphanPlan });
    let plan = assembled.plan;
    const candidates = plan.writes.filter((item: any) => item.kind === 'skill-projection-receipt').map((item: any) => {
      const receipt = parseSkillProjectionReceipt(item.content, `candidate receipt ${item.skillId}`);
      return { skillId: receipt.skillId, assetIdentity: receipt.assetIdentity, sourceIdentity: receipt.sourceIdentity, sourceWorkspaceId: receipt.sourceWorkspaceId, sourceDigest: receipt.sourceDigest, renderDigest: receipt.renderDigest };
    });
    const inventory = buildEffectiveSkillInventory({ adapterId, workspaceRoot: renderCommand.targetRoot, candidateIds: candidates.map((item: any) => item.skillId) });
    const classifications = candidates.map((candidate: any) => ({ candidate, ...classifySkillCandidate(candidate, inventory, destination) }));
    const blocking = classifications.filter((item: any) => item.blocking);
    if (blocking.length) {
      const report: any = { schemaVersion: 'buildr.skill-conflict-report/v1', destination, inventoryEvidence: inventory.evidence, conflicts: blocking.map((item: any) => ({
        skillId: item.candidate.skillId,
        assetIdentity: item.candidate.assetIdentity,
        sourceIdentity: item.candidate.sourceIdentity,
        sourceWorkspaceId: item.candidate.sourceWorkspaceId,
        sourceDigest: item.candidate.sourceDigest,
        renderDigest: item.candidate.renderDigest,
        reason: item.status,
        provenance: item.observed.map((entry: any) => ({ destination: entry.destination, sourceCategory: entry.sourceCategory, sourceWorkspaceId: entry.sourceWorkspaceId, path: entry.path, receiptPath: entry.receiptPath })),
        observed: item.observed,
        nextActions: ['Rename the candidate Skill.', 'Remove or disable the external Skill explicitly.', 'Skip this projection and keep the current state.'],
      })) };
      if (args.includes('--json')) {
        console.log(JSON.stringify(report, null, 2));
        process.exitCode = 1;
        return { targetRoot: runtimeTargetRoot, files: [], plan: [], warnings: [], jsonReported: true };
      }
      throw new Error(`Skill render preflight blocked with zero writes:\n${blocking.map((item: any) => `- ${item.candidate.skillId}: ${item.status}`).join('\n')}`);
    }
    const satisfiedIds: any = new Set(classifications.filter((item: any) => item.status === 'satisfied_by_user').map((item: any) => item.candidate.skillId));
    const satisfactionOwner = skillProjectionOwnerId(adapterId);
    const satisfactionFile = (skillId: any) => path.join(renderCommand.targetRoot, adapter.traits.skills.root, 'buildr', 'skill-satisfaction', satisfactionOwner, `${skillId}.json`);
    const satisfactionWrites = classifications.filter((item: any) => item.status === 'satisfied_by_user').map((item: any) => {
      const observed = item.observed[0];
      const evidence: any = { schemaVersion: 'buildr.skill-satisfaction/v1', agent: satisfactionOwner, adapterId: satisfactionOwner, destination: 'workspace', skillId: item.candidate.skillId, satisfiedBy: 'user', assetIdentity: item.candidate.assetIdentity, renderDigest: item.candidate.renderDigest, userReceiptPath: observed.receiptPath };
      return { targetFile: satisfactionFile(item.candidate.skillId), content: `${JSON.stringify(evidence, null, 2)}\n`, source: `user:${item.candidate.skillId}`, skillId: item.candidate.skillId, kind: 'skill-satisfaction-evidence', isManaged: (content: any) => { try { return JSON.parse(content).schemaVersion === 'buildr.skill-satisfaction/v1'; } catch { return false; } } };
    });
    const satisfactionRemovals = classifications.filter((item: any) => item.status !== 'satisfied_by_user' && fs.existsSync(satisfactionFile(item.candidate.skillId))).map((item: any) => ({ targetFile: satisfactionFile(item.candidate.skillId), expectedIntegrity: sha256Integrity(fs.readFileSync(satisfactionFile(item.candidate.skillId))), source: `workspace:${item.candidate.skillId}`, skillId: item.candidate.skillId, kind: 'skill-satisfaction-stale' }));
    plan = createRuntimePlan({
      ...plan,
      skillLinks: plan.skillLinks.filter((item: any) => !satisfiedIds.has(item.skillId)),
      writes: [...(satisfiedIds.size ? plan.writes.filter((item: any) => !satisfiedIds.has(item.skillId)) : plan.writes), ...satisfactionWrites],
      removals: [...(satisfiedIds.size ? plan.removals.filter((item: any) => !satisfiedIds.has(item.skillId)) : plan.removals), ...satisfactionRemovals],
    });
    reconcileRuntimePlan(plan);
    const files: any[] = [...plan.writes.map((item: any) => item.targetFile), ...plan.skillLinks.map((item: any) => item.targetFile), ...plan.removals.map((item: any) => item.targetFile)];
    const remaining = destination === 'workspace' ? buildRuntimeOrphanRemovalPlan(renderCommand.targetRoot, adapterId, '.', { runtimeId }) : [];
    if (remaining.length) throw new Error(`运行时同步未完成，请重新运行 buildr skills render${runtimeCommandSelector(selected)}。`);
    return { targetRoot: runtimeTargetRoot, files, plan: plan.writes, warnings: plan.warnings, classifications, skillInventoryEvidence: { evidence: inventory.evidence, opaqueSources: inventory.opaqueSources } };
  }

  function renderRulesRuntime(agent: any, args: any): any  {
    const parsed = consumeRuntimeAdapterOption(args);
    validateRuntimeOperationArgs(parsed.args, ['--target', '--scope']);
    const renderCommand = withResolvedTarget(parsed.args);
    const selected = selectWorkspaceRuntime(renderCommand.targetRoot, { runtimeId: agent ?? null, adapterId: parsed.adapterId });
    const { runtimeId, adapterId } = selected;
    assertRuntimeProjectionTarget(renderCommand.targetRoot);
    const scope = optionValue(renderCommand.args, '--scope', '.');
    const { plan } = assembleRuntimeProjection({ repoRoot: renderCommand.targetRoot, targetRoot: renderCommand.targetRoot, scope, runtimeId, adapterId, selection: { rules: true } });
    reconcileRuntimePlan(plan);
    return { targetRoot: renderCommand.targetRoot, files: plan.writes.map((item: any) => item.targetFile), actions: plan.ruleActions, warnings: plan.warnings };
  }

  function replacementRuntimePreflight(targetRoot: any, agent: any, findings: any): any  {
    const runtimeRoot = getRuntimeAdapter(agent).traits.skills.root;
    const conflicts: any[] = [];
    for (const finding of findings.filter((item: any) => item.replacementFrom && ['installed', 'uninstalled'].includes(item.status))) {
      try {
        buildRuntimeOrphanRemovalPlan(targetRoot, agent, '.', { runtimePath: finding.predecessorRuntimePath });
      } catch (error: any) {
        conflicts.push({
          type: 'runtime', id: finding.id, status: 'modified', path: finding.predecessorRuntimePath,
          replacementFrom: finding.replacementFrom, reason: error.message,
        });
      }
      const targetDir = path.join(targetRoot, runtimeRoot, 'skills', ...finding.replacementRuntimePath.split('/'));
      const targetReceipts: any[] = [
        skillProjectionOwnershipReceiptTarget(targetRoot, 'workspace', agent, finding.replacementRuntimePath),
        legacySkillProjectionOwnershipReceiptTarget(targetRoot, runtimeRoot, agent, finding.replacementRuntimePath),
      ];
      if (fs.existsSync(targetDir) || targetReceipts.some((file: any) => fs.existsSync(file))) {
        conflicts.push({
          type: 'runtime', id: finding.id, status: 'modified', path: finding.replacementRuntimePath,
          replacementFrom: finding.replacementFrom, reason: 'replacement runtime target already exists',
        });
      }
    }
    return conflicts;
  }

  function buildSyncSourcePlan(targetRoot: any, agent: any): any  {
    const workspace = workspaceMigrationPlan(targetRoot);
    const projects = projectMigrationPlan(targetRoot);
    const builtins = syncPackageBuiltins(targetRoot, { checkOnly: true });
    const components = syncPackageComponents(targetRoot, { checkOnly: true });
    const affectedPaths = assertSafeSyncMutationPaths(targetRoot, [...workspace.affectedPaths, ...projects.affectedPaths, ...builtins.affectedPaths, ...components.affectedPaths]);
    const needsDecision: any[] = [
      ...builtins.findings.filter((finding: any) => !finding.component && !finding.required && !finding.converge && ['modified', 'missing'].includes(finding.status)),
      ...replacementRuntimePreflight(targetRoot, agent, builtins.findings),
    ];
    return {
      builtins,
      components,
      workspace,
      projects,
      affectedPaths,
      needsDecision,
      signature: JSON.stringify({ workspace: workspace.signature, projects: projects.signature, builtins: builtins.signature, components: components.signature }),
    };
  }

  function assertSyncSourcePlanReady(plan: any): any  {
    const requiredErrors = blockingSyncSourceIssues(plan);
    if (requiredErrors.length) {
      throw new Error(`sync 暂停：required Component 源资产存在冲突。\n- ${requiredErrors.map((item: any) => item.error).join('\n- ')}`);
    }
  }

  function migrateWorkspaceStructuredStore(targetRoot: any): any  {
    const file = workspaceStructuredStorePath(targetRoot);
    if (!fs.existsSync(file)) return { status: 'uninitialized', file, migrations: [] };
    const opened = openWorkspaceStructuredStore(targetRoot, { writable: true });
    try {
      const applied = opened.database.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all().map((row: any) => ({ version: row.version, name: row.name }));
      return { status: 'current', file: opened.file, version: opened.version, migrations: applied };
    } finally {
      opened.database.close();
    }
  }

  function workspaceIdentity(rootPath: string) {
    let id: string | null = null;
    try { id = dependencies.readWorkspaceRecord(rootPath).workspace.id ?? null; }
    catch { /* A workspace identity conflicted in Git cannot authorize closeout. */ }
    return { id, rootPath };
  }

  function reviewRuntimeSync(args: string[]) {
    validateRuntimeOperationArgs(args, ['--target', '--input', '--json'], ['--json']);
    const target = fs.realpathSync(path.resolve(optionValue(args, '--target', process.cwd())));
    assertInitializedBuildrWorkspace(target);
    const input = optionValue(args, '--input', null);
    if (!input) throw new Error('请通过 --input 提供此前同一工作空间的同步 JSON 结果。');
    const review = reviewSyncGitHandoff(workspaceIdentity(target), readSyncGitHandoffFile(input), dependencies.mutationPathFingerprint);
    console.log(JSON.stringify(review));
    return review;
  }

  function syncRuntime(agent: any, args: any): any  {
    const parsed = consumeRuntimeAdapterOption(args);
    validateRuntimeOperationArgs(parsed.args, ['--target', '--scope', '--json', '--publish-resources', '--origin'], ['--json', '--publish-resources']);
    const publishResources = parsed.args.includes('--publish-resources');
    const origin = optionValue(parsed.args, '--origin', 'cli');
    if (origin !== 'cli' && origin !== 'workspace-preparation') throw new Error('Unknown workspace sync origin.');
    const syncArgs = parsed.args.filter((arg, index) => arg !== '--publish-resources' && arg !== '--origin' && parsed.args[index - 1] !== '--origin');
    if (!syncArgs.includes('--scope')) syncArgs.push('--scope', '.');
    const targetRoot = path.resolve(optionValue(syncArgs, '--target', process.cwd()));
    const selected = selectWorkspaceRuntime(targetRoot, { runtimeId: agent ?? null, adapterId: parsed.adapterId });
    const { runtimeId, adapterId } = selected;
    const authority = assertRuntimeSyncTarget(targetRoot, runtimeId, adapterId);
    if (publishResources && authority.source?.linkedWorktree) throw new Error('候选工作树不能发布共享资源；请使用隔离验证目录。');
    if (authority.disposition === 'projection-only') {
      const rendered = renderRuntime(runtimeId, syncArgs, { productSkill: true, runtimeSelection: selected });
      console.warn(authority.diagnostic);
      if (rendered.files.length > 0) {
        const ruleTargets: any = new Set(rendered.rulesActions.map((item: any) => item.targetFile));
        for (const item of rendered.rulesActions) console.log(`[${item.action}] ${toPosixRelative(targetRoot, item.targetFile)}`);
        for (const file of rendered.files) if (!ruleTargets.has(file)) console.log(toPosixRelative(targetRoot, file));
      }
      for (const warning of rendered.warnings) console.error(`Warning: ${warning}`);
      return;
    }
    assertInitializedBuildrWorkspace(targetRoot);
    if (publishResources) publishPackageResources();
    const git = createSyncGitState(dependencies.mutationPathFingerprint);
    const rootProbe = path.join(targetRoot, '.buildr', 'builtin-receipts.json');
    const primaryCheckout = git.owner(rootProbe);
    const rootAvailable = git.allows([rootProbe]);
    const resourceSet = rootAvailable ? ensurePackageResources().id : undefined;
    const preflight = rootAvailable ? buildSyncSourcePlan(targetRoot, adapterId) : null;
    let candidates: ReturnType<RuntimeProjectionDependencies['planProjectCapabilityCleanup']> = [];
    if (preflight) candidates = preflight.builtins.projectCapabilityCleanup;
    else {
      try { candidates = dependencies.planProjectCapabilityCleanup(targetRoot); }
      catch { /* A conflicted registration cannot prove any independent cleanup target. */ }
    }
    const cleanupPaths = candidates.map(item => path.join(targetRoot, item.path));
    const affectedPaths: string[] = preflight?.affectedPaths ?? cleanupPaths;
    git.observePaths(affectedPaths);
    const groups = new Map<string | null, string[]>();
    for (const file of affectedPaths) {
      const owner = git.owner(file);
      const group = groups.get(owner) || [];
      group.push(file);
      groups.set(owner, group);
    }
    const writable = new Map([...groups].map(([owner, files]) => [owner, git.allows(files)]));
    const sourceReady = !!preflight && writable.get(primaryCheckout) !== false
      && (preflight.affectedPaths as string[]).every(file => {
        const relative = path.relative(targetRoot, file);
        return relative.startsWith('projects' + path.sep) ||
          cleanupPaths.includes(file) || writable.get(git.owner(file)) !== false;
      });
    const canWrite = (file: string) => writable.get(git.owner(file)) !== false;
    const cleanup = candidates.filter((_item, index) => canWrite(cleanupPaths[index]) && (sourceReady || git.owner(cleanupPaths[index]) !== primaryCheckout));

    let structuredStoreMigration: { migrations: Array<{ version: number }> } = { migrations: [] };
    let updated: { changed: string[]; findings: any[] } = { changed: [], findings: [] };
    if (sourceReady) {
      assertSyncSourcePlanReady(preflight);
      structuredStoreMigration = migrateWorkspaceStructuredStore(targetRoot);
      let lockedPlan: any;
      const writablePaths = affectedPaths.filter(canWrite);
      updated = withWorkspaceMutation(targetRoot, `buildr.sync:${agent}`, writablePaths, () => {
        prepareWorkspaceResourceAdoption(targetRoot);
        const workspaceMigration = migrateWorkspaceMetadata(targetRoot);
        const projectMigration = migrateProjectRegistry(targetRoot);
        const sourceUpdate = syncPackageBuiltins(targetRoot, { projectCapabilityCleanup: cleanup, canWrite });
        const components = syncPackageComponents(targetRoot, { plans: lockedPlan.components.plans, preparedFindings: lockedPlan.components.findings, strictPreparedPlans: true });
        const requiredErrors = components.errors.filter((item: any) => item.required === true);
        if (requiredErrors.length) throw new Error(`sync 暂停：required Component 源资产存在冲突。\n- ${requiredErrors.map((item: any) => item.error).join('\n- ')}`);
        sourceUpdate.changed.push(...components.changed);
        sourceUpdate.findings.push(...components.findings.filter((item: any) => item.status === 'blocked').map((item: any) => ({ type: 'component', ...item, ownershipUnit: `component:${item.id}` })));
        sourceUpdate.changed.unshift(...workspaceMigration.changed, ...projectMigration.changed);
        git.noteWrites(sourceUpdate.changed.map((file: string) => path.resolve(targetRoot, file)));
        return sourceUpdate;
      }, {
        preSnapshot() {
          lockedPlan = buildSyncSourcePlan(targetRoot, adapterId);
          assertSyncSourcePlanReady(lockedPlan);
          if (lockedPlan.signature !== preflight.signature) throw new Error('sync source plan changed after preflight; rerun sync against the current workspace state.');
          git.verify(writablePaths);
        },
      });
    } else if (cleanup.length) {
      const files = cleanup.map(item => path.join(targetRoot, item.path));
      updated.changed = withWorkspaceMutation(targetRoot, `buildr.sync:${agent}`, files, () => {
        const changed = dependencies.cleanupProjectCapabilities(targetRoot, cleanup);
        git.noteWrites(changed.map(file => path.join(targetRoot, file)));
        return changed;
      }, { preSnapshot: () => git.verify(files) });
    }

    const rendered = sourceReady ? renderRuntime(runtimeId, syncArgs, {
      productSkill: true, runtimeSelection: selected,
      filterPlan: (plan: any) => {
        const allowed = ({ targetFile }: { targetFile: string }) => canWrite(targetFile) && git.allows([targetFile]);
        return createRuntimePlan({ ...plan, writes: plan.writes.filter(allowed), skillLinks: plan.skillLinks.filter(allowed), removals: plan.removals.filter(allowed),
          ruleActions: plan.ruleActions.filter(({ targetFile }: { targetFile: string }) => canWrite(targetFile)) });
      },
    }) : { files: [], rulesActions: [], warnings: [] };
    git.noteWrites(rendered.files);
    const repositories = git.finish();
    const skipped = !sourceReady || repositories.some(repo => repo.skipped.length);
    const gitPending = repositories.some(repo => repo.generated.length || repo.previous.length || repo.changed || repo.unclassified.length
      || !repo.after || repo.after.operations.length || repo.after.conflicts.length || (repo.after.ahead ?? 0) > 0 || (repo.after.behind ?? 0) > 0);
    const assetStatus = skipped ? (updated.changed.length ? 'partial' : 'skipped') : 'updated';
    const handoff = createSyncGitHandoff(workspaceIdentity(fs.realpathSync(targetRoot)),
      {entry:origin, productRoot:productRoot(), resourceSet:resourceSet ?? null}, repositories);
    const closeoutCandidates = handoff.workspace.id ? handoff.actions.filter(action => action.kind === 'closeout') : [];
    const nextActions = closeoutCandidates.length ? [
      'Agent 如已有当前仓库和目标的 Git 交付授权，立即按 task-finish 接续。回读工作树、分支、提交、上游和本次生成路径，只纳入已核实的本次资产，继续已授权的集成与回读。',
      '已有改动、归属待核对文件及跳过路径须保留。缺少对应 Git 写入授权或需要取舍时，报告具体仓库和待决定事项。',
    ] : [];
    const report = { schemaVersion: 'buildr.workspace-sync/v1', targetRoot, assets: assetStatus, changed: [...new Set(updated.changed)],
      git: gitPending ? 'pending' : 'current', repositories, handoff, closeoutCandidates, nextActions };
    const json = syncArgs.includes('--json');
    const log = json ? console.error : console.log;
    const reportResult = () => {
      if (json) console.log(JSON.stringify(report));
      else {
        log((assetStatus === 'updated' ? '资产已更新' : assetStatus === 'partial' ? '资产部分更新' : '资产更新已跳过') + (gitPending ? '，仓库待处理。' : '。'));
        for (const repository of repositories) log(syncGitSummary(repository));
        for (const action of nextActions) log(action);
      }
      return report;
    };
    if (skipped) return reportResult();
    const productInvocation = dependencies.currentProductInvocation();
    const finalDoctor = (runFinalDoctor as any)({
      invocation: productInvocation,
      runtimeId,
      adapterId,
      targetRoot,
      cwd: productRoot(),
    });
    log(`已同步 Buildr 到 ${runtimeId ?? adapterId}：${targetRoot}`);
    const latestMigration = structuredStoreMigration.migrations.at(-1);
    if (latestMigration) log(`Workspace structured store：已确认 migration 0000-${String(latestMigration.version).padStart(4, '0')}。`);
    if (updated.changed.length > 0) {
      log('产品能力变更：');
      for (const file of updated.changed) log(`  ${file}`);
    }
    for (const finding of updated.findings.filter((item: any) => item.required !== true && ['blocked', 'modified', 'missing'].includes(item.status))) {
      console.error(`Warning: optional ownership unit ${finding.ownershipUnit || `${finding.type}:${finding.id}`} 保持原样：${finding.error || finding.status}`);
    }
    if (rendered.files.length > 0) {
      log('runtime 渲染：');
      const ruleTargets: any = new Set(rendered.rulesActions.map((item: any) => item.targetFile));
      for (const item of rendered.rulesActions) log(`  [${item.action}] ${toPosixRelative(targetRoot, item.targetFile)}`);
      for (const file of rendered.files) {
        if (!ruleTargets.has(file)) log(`  ${toPosixRelative(targetRoot, file)}`);
      }
    }
    for (const warning of rendered.warnings) console.error(`Warning: ${warning}`);
    if (!['passed', 'skipped'].includes(finalDoctor.classification.status)) {
      const detail = finalDoctor.classification.diagnostic ? `\n${finalDoctor.classification.diagnostic}` : '';
      reportResult();
      throw new Error(`${runtimeId ?? adapterId} sync 未完成：${finalDoctor.classification.message}${detail}`);
    }
    const hasPending = updated.findings.some((item:any)=>['modified','missing','blocked'].includes(item.status)&&!item.converge);
    adoptPackageResources(targetRoot, !hasPending, resourceSet);
    log(finalDoctor.classification.status === 'skipped' ? 'doctor 由验证检查覆盖。' : 'doctor 通过。');
    return reportResult();
  }

  return Object.freeze({
    assertRuntimeProjectionTarget,
    assertRuntimeSyncTarget,
    renderRuntime,
    renderSkillsRuntime,
    renderRulesRuntime,
    syncRuntime,
    reviewRuntimeSync,
  });
}
