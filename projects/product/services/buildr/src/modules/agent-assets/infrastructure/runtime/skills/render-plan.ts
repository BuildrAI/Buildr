import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  REQUIRED_RENDER_CAPABILITIES,
  createRuntimePlan,
  getRuntimeAdapterFor,
  runtimeSkillPath,
} from '../adapter-contract.ts';
import { assertRuntimeTargetPath, reconcileRuntimePlan } from '../runtime-reconciler.ts';
import { FRONTMATTER_BOUNDARY, MANAGED_PREFIX, SKILL_CONTRIBUTION_MARKER, resolveSkillScope } from './primitives.ts';
import { capabilityBindingsForSkill, resolveSkillCapabilityGraph } from '../../../persistence/capability-graph-repository.ts';
import { resolvePackageAgentSkill, resolveSkills } from './sources.ts';
import {
  assertSkillProjectionReceiptFiles,
  buildCompanionWrite,
  buildSkillProjectionReceipt,
  enumerateSkillSourceFiles,
  listSkillProjectionOwnershipReceipts,
  skillProjectionOwnerId,
  observeSkillProjectionOwnershipReceipt,
  parseSkillProjectionReceipt,
  renderSkillProjectionReceipt,
  runtimeWriteBuffer,
  sha256Integrity,
} from './projection-files.ts';

export function hasManagedSkillMarker(content: any): any  {
  const lines = content.split(/\r?\n/);
  if (lines[0]?.startsWith(MANAGED_PREFIX)) {
    return true;
  }
  if (lines[0] !== FRONTMATTER_BOUNDARY) {
    return false;
  }

  const endIndex = lines.findIndex((line: any, index: any) => index > 0 && line === FRONTMATTER_BOUNDARY);
  return endIndex !== -1 && lines[endIndex + 1]?.startsWith(MANAGED_PREFIX);
}

function addManagedMarker(source: any, marker: any): any  {
  const lines = source.split(/\r?\n/);
  if (lines[0] !== FRONTMATTER_BOUNDARY) {
    return `${marker}\n${source}`;
  }

  const endIndex = lines.findIndex((line: any, index: any) => index > 0 && line === FRONTMATTER_BOUNDARY);
  if (endIndex === -1) {
    return `${marker}\n${source}`;
  }

  lines.splice(endIndex + 1, 0, marker);
  return lines.join('\n');
}

function contributionBlock(contribution: any): any  {
  const identity = contribution.placement === 'slot' ? contribution.slot : contribution.placement;
  return [
    `<!-- buildr:contribution ${contribution.componentId}#${identity} -->`,
    contribution.content,
    '<!-- /buildr:contribution -->',
  ].join('\n');
}

function prependAfterFrontmatter(source: any, block: any): any  {
  const lines = source.split(/\r?\n/);
  if (lines[0] !== FRONTMATTER_BOUNDARY) return `${block}\n\n${source}`;
  const endIndex = lines.findIndex((line: any, index: any) => index > 0 && line === FRONTMATTER_BOUNDARY);
  if (endIndex === -1) throw new Error('Boundary Skill contribution requires valid closed frontmatter.');
  lines.splice(endIndex + 1, 0, '', block);
  return lines.join('\n');
}

function capabilityBindingBlock(skill: any): any  {
  const consumer = skill.capabilityBindings;
  if (!consumer) return '';
  const lines: any[] = ['<!-- buildr:capability-bindings begin -->', '## Buildr Capability Bindings', ''];
  lines.push(`Consumer readiness: \`${consumer.readiness}\`${consumer.reason ? ` (reason: \`${consumer.reason}\`)` : ''}. \`ready\` 只表示结构可路由。`, '');
  for (const dependency of consumer.dependencies) {
    const selected = dependency.selectedProvider;
    const claude = skill.adapterId === 'claude-code';
    const root = claude ? '.agents' : getRuntimeAdapterFor(skill.runtime, skill.adapterId).traits.skills.root;
    const providerPath = selected ? `${root}/skills/${claude ? selected.id : selected.runtimePath}/SKILL.md` : 'unresolved';
    lines.push(`- \`${dependency.capability}@${dependency.version}\` — mode \`${dependency.mode}\`, readiness \`${dependency.readiness}\`, reason \`${dependency.reason || 'none'}\``);
    lines.push(`  - contract: \`${dependency.contract?.contractPath || 'unresolved'}\``);
    lines.push(`  - provider: \`${selected?.id || 'none'}\` → \`${providerPath}\` (scope \`${selected?.scope || 'unresolved'}\`)`);
  }
  lines.push('');
  if (consumer.readiness === 'blocked') {
    lines.push('**Safety stop:** required capability 尚未 ready。不得执行 provider-dependent action；只能解释阻塞并通过当前 workspace Doctor 获取修复动作。', '');
  } else {
    lines.push('执行 provider-dependent action 前，读取上面已解析的 contract 与 provider；成功仍由 contract 要求的授权和 result evidence 判断。', '');
  }
  lines.push('<!-- buildr:capability-bindings end -->');
  return lines.join('\n');
}

function capabilityBindingReceipt(consumer: any, claudeLinks = false): any  {
  if (!consumer) return null;
  return {
    consumer: consumer.consumer,
    scope: consumer.scope,
    readiness: consumer.readiness,
    reason: consumer.reason,
    dependencies: consumer.dependencies.map((dependency: any) => ({
      capability: dependency.capability,
      version: dependency.version,
      mode: dependency.mode,
      readiness: dependency.readiness,
      reason: dependency.reason,
      contract: dependency.contract ? {
        id: dependency.contract.id,
        version: dependency.contract.version,
        path: dependency.contract.contractPath,
        digest: dependency.contract.digest,
      } : null,
      selectedProvider: dependency.selectedProvider ? {
        id: dependency.selectedProvider.id,
        scope: dependency.selectedProvider.scope,
        runtimePath: claudeLinks ? dependency.selectedProvider.id : dependency.selectedProvider.runtimePath,
      } : null,
      provenance: dependency.provenance,
    })),
  };
}

export function buildSkillTarget(targetRoot: any, skill: any, runtime: any = 'claude-code'): any  {
  return buildRuntimeSkillTarget(targetRoot, skill, runtime);
}

export function buildRuntimeSkillTarget(targetRoot: any, skill: any, runtime: any): any  {
  return path.join(buildRuntimeSkillDirectory(targetRoot, skill, runtime), 'SKILL.md');
}

export function buildRuntimeSkillDirectory(targetRoot: any, skill: any, runtime: any, root: any = null): any  {
  const skillRoot = root || getRuntimeAdapterFor(runtime, skill.adapterId).traits.skills.root;
  const runtimePath = runtimeSkillPath(skill, runtime, skill.adapterId);
  return path.join(targetRoot, skillRoot, 'skills', ...runtimePath.split('/'));
}

function sourceHash(content: any): any  {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function buildSkillContent(repoRoot: any, skill: any): any  {
  const rawSource = skill.sourceContent ?? fs.readFileSync(skill.sourceFile, 'utf8');
  const contributionsBySlot: any = new Map();
  const prepended: any[] = [];
  const appended: any[] = [];
  for (const contribution of skill.skillContributions || []) {
    if (contribution.placement === 'prepend') {
      prepended.push(contribution);
      continue;
    }
    if (contribution.placement === 'append') {
      appended.push(contribution);
      continue;
    }
    if (!contributionsBySlot.has(contribution.slot)) contributionsBySlot.set(contribution.slot, []);
    contributionsBySlot.get(contribution.slot).push(contribution);
  }
  let source = rawSource.replace(SKILL_CONTRIBUTION_MARKER, (_marker: any, slot: any) => {
    const contributions = contributionsBySlot.get(slot) || [];
    return contributions.map(contributionBlock).join('\n\n');
  });
  if (prepended.length) source = prependAfterFrontmatter(source, prepended.map(contributionBlock).join('\n\n'));
  if (appended.length) source = `${source.trimEnd()}\n\n${appended.map(contributionBlock).join('\n\n')}\n`;
  const bindingBlock = capabilityBindingBlock(skill);
  if (bindingBlock) source = prependAfterFrontmatter(source, bindingBlock);
  const marker = `<!-- Generated by Buildr. Hash: ${sourceHash(source)}. Do not edit. -->`;
  return addManagedMarker(source, marker);
}

export function buildAgentInstallPlanTarget(targetRoot: any, skill: any, runtime: any = 'claude-code', root: any = null): any  {
  const skillRoot = root || getRuntimeAdapterFor(runtime, skill.adapterId).traits.skills.root;
  return path.join(targetRoot, skillRoot, 'buildr', 'skill-install-plans', `${skill.id}.md`);
}

function formatSkillSourceDetails(skill: any): any  {
  const lines: any[] = [];
  if (skill.source) {
    lines.push('- source:');
    lines.push(`  - kind: ${skill.source.kind}`);
    lines.push(`  - url: ${skill.source.url}`);
  }
  if (skill.resolved) {
    lines.push('- resolved:');
    lines.push(`  - kind: ${skill.resolved.kind}`);
    lines.push(`  - url: ${skill.resolved.url}`);
    if (skill.resolved.version) lines.push(`  - version: ${skill.resolved.version}`);
    if (skill.resolved.integrity) lines.push(`  - integrity: ${skill.resolved.integrity}`);
  }
  return lines.length > 0 ? lines.join('\n') : '- no source or resolved information recorded';
}

export function buildAgentInstallPlanContent(skill: any): any  {
  return [
    `# Buildr Skill Install Plan: ${skill.id}`,
    '',
    '<!-- Generated by Buildr. Agent action required. Do not treat this file as an installed Skill. -->',
    '',
    'This Skill is declared in Buildr but requires Agent installation or resolution.',
    '',
    '## Manifest Information',
    '',
    formatSkillSourceDetails(skill),
    '',
    '## Required Agent Action',
    '',
    '1. Read the source/resolved information above.',
    '2. Resolve a precise install source when possible.',
    '3. Update Buildr manifest with `buildr skills add <id> --resolved-source <url> --replace` when a precise source is found.',
    '4. Install the Skill into the current Agent runtime only after the source is understood.',
    '',
  ].join('\n');
}

export function resolveRenderSkills(repoRoot: any, scope: any, runtime: any, options: any = {}): any  {
  const { organizationRoot, projectRoot } = resolveSkillScope(repoRoot, scope);
  if (projectRoot) {
    const error: Error & Record<string, any> = new Error(`Legacy Project Skill render scope is no longer supported: ${scope}. Use --destination workspace or --destination user from the workspace source authority.`);
    error.code = 'skills.project_scope_unsupported';
    error.reason = 'project_scope_removed';
    error.nextActions = ['Review the legacy Project Skill source without modifying it; this Buildr version does not migrate it.', `buildr skills render ${runtime} --destination workspace --target ${organizationRoot}`];
    throw error;
  }
  const adapter = getRuntimeAdapterFor(runtime, options.adapterId);
  const workspaceGraph = resolveSkillCapabilityGraph(organizationRoot, { runtime, adapterId: adapter.id });
  return resolveSkills(organizationRoot, null, { runtime, adapterId: adapter.id, resolveRemote: options.resolveRemote }).map((skill: any) => ({ ...skill, runtime, adapterId: adapter.id, declaredScope: '.', capabilityBindings: capabilityBindingsForSkill(workspaceGraph, skill.id) }));
}

function skillWriteIdentity(item: any): any  {
  return JSON.stringify([item.skillRelativePath, item.contentEncoding || 'utf8', item.content, item.mode ?? null]);
}

function projectionSource(skill: any): any  {
  return `${skill.declaredScope || skill.origin}:${skill.id}`;
}

function digestInventory(writes: any, source: any = false): any  {
  const inventory = writes.map((item: any) => ({
    path: item.skillRelativePath,
    integrity: sha256Integrity(runtimeWriteBuffer(item, source) || runtimeWriteBuffer(item)),
    executable: item.mode === 0o100,
  })).sort((left: any, right: any) => left.path.localeCompare(right.path));
  return sha256Integrity(Buffer.from(JSON.stringify(inventory), 'utf8'));
}

function buildSkillFileWrites(repoRoot: any, targetRoot: any, skill: any, runtime: any, storageAdapterId = skill.adapterId): any  {
  const runtimeSkill = { ...skill, runtime };
  const runtimePath = runtimeSkillPath(skill, runtime, storageAdapterId);
  const source = projectionSource(skill);
  const targetDir = buildRuntimeSkillDirectory(targetRoot, { ...skill, adapterId: storageAdapterId }, runtime);
  const sourceFiles = skill.sourceDir ? enumerateSkillSourceFiles(skill.sourceDir) : [];
  const sourceEntry = sourceFiles.find((file: any) => file.relativePath === 'SKILL.md');
  const rawSource = skill.sourceContent ?? fs.readFileSync(skill.sourceFile, 'utf8');
  const writes: any[] = [{
    targetFile: path.join(targetDir, 'SKILL.md'),
    content: buildSkillContent(repoRoot, runtimeSkill),
    contentEncoding: 'utf8',
    sourceContent: rawSource,
    sourceContentEncoding: 'utf8',
    mode: sourceEntry?.executable ? 0o100 : 0,
    sourceFile: skill.sourceFile,
    source,
    skillId: skill.id,
    runtimePath,
    skillRelativePath: 'SKILL.md',
    kind: 'skill-entry',
    isManaged: hasManagedSkillMarker,
  }];
  for (const file of sourceFiles.filter((entry: any) => entry.relativePath !== 'SKILL.md')) {
    writes.push(buildCompanionWrite(
      path.join(targetDir, ...file.relativePath.split('/')),
      file.sourceFile,
      file.relativePath,
      file.content,
      file.executable,
      { source, skillId: skill.id, runtimePath, kind: 'skill-companion', isManaged: () => false },
    ));
  }
  return { runtimePath, targetDir, source, writes };
}

function observeWriteTarget(targetRoot: any, targetFile: any): any {
  assertRuntimeTargetPath(targetRoot, targetFile, 'Runtime Skill observation');
  const stat = fs.lstatSync(targetFile, { throwIfNoEntry: false });
  if (!stat) return { exists: false };
  if (!stat.isFile()) throw new Error(`Runtime Skill target must be a regular file: ${targetFile}`);
  return { exists: true, integrity: sha256Integrity(fs.readFileSync(targetFile)), executable: (stat.mode & 0o100) === 0o100 };
}

function addWrite(byTarget: any, item: any, conflicts: any): any  {
  const existing = byTarget.get(item.targetFile);
  if (existing && skillWriteIdentity(existing) !== skillWriteIdentity(item)) {
    conflicts.push(`${item.targetFile}: ${existing.source} 与 ${item.source} 内容不同`);
  } else if (!existing) {
    byTarget.set(item.targetFile, item);
  }
}

function receiptManaged(content: any): any  {
  try {
    parseSkillProjectionReceipt(Buffer.isBuffer(content) ? content.toString('utf8') : content);
    return true;
  } catch {
    return false;
  }
}

function claudeLinkReceiptRoot(root: string, destination: string): string {
  return path.join(root, '.buildr', 'agent-runtime', destination, 'claude-code', 'skill-links');
}

function claudeLinkReceipt(root: string, destination: string, skillId: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(skillId)) throw new Error(`Invalid Claude Skill link id: ${skillId}`);
  return path.join(claudeLinkReceiptRoot(root, destination), `${skillId}.json`);
}

function claudeLinkReceiptContent(skillId: string): string {
  return JSON.stringify({ schemaVersion: 'buildr.claude-skill-link/v1', skillId }) + '\n';
}

export function buildSkillRenderPlan(repoRoot: any, targetRoot: any, skills: any, runtime: any, options: any = {}): any  {
  const adapter = getRuntimeAdapterFor(runtime, options.adapterId);
  const byTarget: any = new Map();
  const byRuntimePath: any = new Map();
  const removals: any[] = [];
  const conflicts: any[] = [];
  const destination = options.destination || 'workspace';
  const claudeLinks = adapter.id === 'claude-code';
  const links: any[] = [];
  const primaryRoot = claudeLinks ? '.agents' : adapter.traits.skills.root;
  const roots = claudeLinks ? [primaryRoot] : destination === 'workspace'
    ? (adapter.traits.skills.destinations?.workspace?.roots || [primaryRoot])
    : [adapter.traits.skills.destinations?.user?.root || primaryRoot];
  const receiptsByRoot = new Map(roots.map((root: any) => [root, listSkillProjectionOwnershipReceipts({ targetRoot, runtimeRoot: root, destination, adapterId: adapter.id })]));
  const claudeReceipts = claudeLinks && skills.length
    ? listSkillProjectionOwnershipReceipts({ targetRoot, runtimeRoot: '.claude', destination, adapterId: adapter.id })
    : [];
  for (const sourceSkill of skills) {
    const skill = { ...sourceSkill, runtime, adapterId: adapter.id };
    const runtimeSkill = skill;
    if (skill.installMode === 'agent') {
      for (const root of roots) {
        addWrite(byTarget, {
          targetFile: buildAgentInstallPlanTarget(targetRoot, skill, runtime, root),
          content: buildAgentInstallPlanContent(runtimeSkill),
          source: projectionSource(skill),
          skillId: skill.id,
          runtimePath: skill.runtimePath ?? skill.id,
          kind: 'skill-install-plan',
          isManaged: (content: any) => content.includes('<!-- Generated by Buildr. Agent action required.'),
        }, conflicts);
      }
      continue;
    }
    const projection = buildSkillFileWrites(repoRoot, targetRoot, skill, runtime, claudeLinks ? 'agents-standard' : adapter.id);
    const existing = byRuntimePath.get(projection.runtimePath);
    if (!existing) {
      byRuntimePath.set(projection.runtimePath, { ...projection, skill, sources: [projection.source] });
      continue;
    }
    const existingByRelative: any = new Map(existing.writes.map((item: any) => [item.skillRelativePath, item]));
    const incomingByRelative: any = new Map(projection.writes.map((item: any) => [item.skillRelativePath, item]));
    const relatives = [...new Set([...existingByRelative.keys(), ...incomingByRelative.keys()])].sort();
    const different = relatives.some((relative: any) => {
      const left = existingByRelative.get(relative);
      const right = incomingByRelative.get(relative);
      return !left || !right || skillWriteIdentity(left) !== skillWriteIdentity(right);
    });
    if (different) {
      conflicts.push(`${projection.targetDir}: ${existing.sources.join(', ')} 与 ${projection.source} 的完整 Skill 内容不同`);
    } else {
      existing.sources.push(projection.source);
    }
  }

  for (const projection of byRuntimePath.values()) {
    if (claudeLinks) {
      const targetFile = path.join(targetRoot, '.claude', 'skills', projection.runtimePath);
      const legacyByDirectory = new Map<string, any>();
      const legacyEntries = claudeReceipts.filter((entry) => entry.receipt.skillId === projection.skill.id);
      for (const entry of legacyEntries) {
        const receipt = entry.receipt;
        if (receipt.assetIdentity !== (projection.skill.assetIdentity || `product:${projection.skill.id}`)
          || receipt.sourceIdentity !== (projection.skill.sourceIdentity || `product:${projection.skill.displaySource || projection.skill.id}`)
          || (destination === 'user' && receipt.sourceWorkspaceId !== projection.skill.workspaceId)) {
          throw new Error(`Claude Skill projection ownership identity conflict: ${entry.file}`);
        }
        assertSkillProjectionReceiptFiles({ targetRoot, ...entry, receiptFile: entry.file });
        legacyByDirectory.set(entry.targetDir, entry);
        removals.push({
          targetFile: entry.file,
          expectedIntegrity: sha256Integrity(fs.readFileSync(entry.file)),
          kind: 'legacy-skill-projection-ownership-receipt',
          skillId: projection.skill.id,
          removeLast: true,
        });
      }
      for (const entry of legacyByDirectory.values()) {
        if (entry.targetDir === targetFile) continue;
        for (const file of entry.receipt.files) removals.push({
          targetFile: path.join(entry.targetDir, ...file.path.split('/')),
          expectedIntegrity: file.integrity,
          expectedExecutable: file.executable,
          pruneEmptyRoot: entry.targetDir,
          kind: 'legacy-skill-projection-file',
          skillId: projection.skill.id,
          removeLast: true,
        });
      }
      const receiptFile = claudeLinkReceipt(targetRoot, destination, projection.skill.id);
      const observedState = observeWriteTarget(targetRoot, receiptFile);
      const receiptContent = claudeLinkReceiptContent(projection.skill.id);
      const receiptIntegrity = sha256Integrity(Buffer.from(receiptContent));
      addWrite(byTarget, {
        targetFile: receiptFile, content: receiptContent, skillId: projection.skill.id,
        source: projection.source, kind: 'claude-skill-link-receipt', commitLast: true,
        strictOwnership: true, observedState, previousIntegrity: receiptIntegrity,
      }, conflicts);
      const previous = legacyByDirectory.get(targetFile);
      links.push({
        targetFile,
        sourceDir: projection.targetDir,
        skillId: projection.skill.id,
        previousReceipt: previous?.receipt ?? null,
        previousReceiptFile: previous?.file ?? null,
      });
    }
    for (const root of roots) {
      const rootTargetDir = path.join(targetRoot, root, 'skills', ...projection.runtimePath.split('/'));
      const scope = root === primaryRoot ? projection : {
        ...projection,
        targetDir: rootTargetDir,
        writes: projection.writes.map((item: any) => ({ ...item, targetFile: path.join(rootTargetDir, ...item.skillRelativePath.split('/')) })),
      };
      const receiptObservation = observeSkillProjectionOwnershipReceipt({
        targetRoot,
        runtimeRoot: root,
        destination,
        adapterId: adapter.id,
        runtimePath: projection.runtimePath,
        runtimeSkillDir: scope.targetDir,
        legacyRuntimePaths: [...(projection.skill.legacyRuntimePaths || []), ...(projection.skill.runtimePath ? [projection.skill.runtimePath] : [])],
        skillId: projection.skill.id,
        assetIdentity: projection.skill.assetIdentity || `product:${projection.skill.id}`,
        sourceIdentity: projection.skill.sourceIdentity || `product:${projection.skill.displaySource || projection.skill.id}`,
        previousSourceIdentity: projection.skill.previousSourceIdentity,
        sourceWorkspaceId: projection.skill.workspaceId || options.sourceWorkspaceId || sha256Integrity(Buffer.from(path.resolve(repoRoot), 'utf8')),
        receiptEntries: receiptsByRoot.get(root),
      });
      const receiptFile = receiptObservation.canonicalFile;
      const previousReceipt = receiptObservation.targetReceipt;
      const previousByPath: any = new Map((previousReceipt?.files || []).map((file: any) => [file.path, file]));
      const currentPaths: any = new Set();
      for (const item of scope.writes) {
        item.strictOwnership = true;
        item.observedState = observeWriteTarget(targetRoot, item.targetFile);
        currentPaths.add(item.skillRelativePath);
        const previous = previousByPath.get(item.skillRelativePath);
        if (previous) {
          item.previousIntegrity = previous.integrity;
          item.previousExecutable = previous.executable;
        }
        addWrite(byTarget, item, conflicts);
      }
      for (const previous of previousByPath.values()) {
        if (currentPaths.has(previous.path)) continue;
        removals.push({
          targetFile: path.join(scope.targetDir, ...previous.path.split('/')),
          expectedIntegrity: previous.integrity,
          expectedExecutable: previous.executable,
          pruneEmptyRoot: scope.targetDir,
          source: projection.sources.join(', '),
          skillId: scope.writes[0].skillId,
          runtimePath: projection.runtimePath,
          skillRelativePath: previous.path,
          kind: 'skill-stale-file',
        });
      }
      const inventory = scope.writes.map((item: any) => ({
        path: item.skillRelativePath,
        integrity: sha256Integrity(runtimeWriteBuffer(item)),
        executable: item.mode === 0o100,
      }));
      const receipt = buildSkillProjectionReceipt({
        adapterId: skillProjectionOwnerId(adapter.id, root),
        destination,
        skillId: projection.skill.id,
        runtimePath: projection.runtimePath,
        assetIdentity: projection.skill.assetIdentity || `product:${projection.skill.id}`,
        sourceIdentity: projection.skill.sourceIdentity || `product:${projection.skill.displaySource || projection.skill.id}`,
        sourceWorkspaceId: projection.skill.workspaceId || options.sourceWorkspaceId || sha256Integrity(Buffer.from(path.resolve(repoRoot), 'utf8')),
        sourceDigest: digestInventory(scope.writes, true),
        renderDigest: digestInventory(scope.writes),
        capabilityBindings: capabilityBindingReceipt(projection.skill.capabilityBindings, claudeLinks),
        sources: projection.sources,
        files: inventory,
      });
      const previousReceiptContent = fs.existsSync(receiptFile) ? fs.readFileSync(receiptFile, 'utf8') : undefined;
      addWrite(byTarget, {
        targetFile: receiptFile,
        content: renderSkillProjectionReceipt(receipt),
        contentEncoding: 'utf8',
        sourceContent: previousReceiptContent,
        sourceContentEncoding: 'utf8',
        previousIntegrity: previousReceiptContent ? sha256Integrity(Buffer.from(previousReceiptContent, 'utf8')) : undefined,
        source: projection.sources.join(', '),
        skillId: scope.writes[0].skillId,
        runtimePath: projection.runtimePath,
        kind: 'skill-projection-receipt',
        isManaged: receiptManaged,
        strictOwnership: true,
        observedState: observeWriteTarget(targetRoot, receiptFile),
        commitLast: true,
        diagnostic: {
          label: `Skill projection ownership receipt ${projection.runtimePath}`,
          codes: {
            ok: 'runtime.skill_projection_ownership_receipt_current',
            missing: 'runtime.skill_projection_ownership_receipt_missing',
            stale: 'runtime.skill_projection_ownership_receipt_stale',
            conflict: 'runtime.skill_projection_ownership_receipt_conflict',
          },
          repair: 'skills-render',
        },
      }, conflicts);
      for (const relocation of receiptObservation.relocations) {
        for (const file of relocation.receipt.files) {
          removals.push({
            targetFile: path.join(relocation.targetDir, ...file.path.split('/')),
            expectedIntegrity: file.integrity,
            expectedExecutable: file.executable,
            pruneEmptyRoot: relocation.targetDir,
            kind: 'legacy-skill-projection-file',
            source: projection.sources.join(', '),
            skillId: projection.skill.id,
            runtimePath: relocation.runtimePath,
            removeLast: true,
          });
        }
      }
      for (const legacy of receiptObservation.migrations) {
        removals.push({
          targetFile: legacy.file,
          expectedIntegrity: sha256Integrity(fs.readFileSync(legacy.file)),
          pruneEmptyRoot: legacy.directory,
          source: projection.sources.join(', '),
          skillId: scope.writes[0].skillId,
          runtimePath: projection.runtimePath,
          kind: 'legacy-skill-projection-ownership-receipt',
          removeLast: true,
          diagnostic: {
            label: `legacy Skill projection ownership receipt ${projection.runtimePath}`,
            codes: { orphan: 'runtime.skill_projection_ownership_receipt_legacy' },
            repair: 'skills-render',
          },
        });
      }
    }
  }

  if (claudeLinks && options.pruneClaudeLinks) {
    const receiptRoot = claudeLinkReceiptRoot(targetRoot, destination);
    assertRuntimeTargetPath(targetRoot, receiptRoot, 'Claude Skill link receipt directory');
    if (fs.existsSync(receiptRoot)) for (const name of fs.readdirSync(receiptRoot)) {
      if (!name.endsWith('.json')) continue;
      const skillId = name.slice(0, -5);
      if (skillId === 'buildr' || byRuntimePath.has(skillId)
        || (typeof options.pruneClaudeLinks === 'string' && options.pruneClaudeLinks !== skillId)) continue;
      const receiptFile = claudeLinkReceipt(targetRoot, destination, skillId);
      const current = observeWriteTarget(targetRoot, receiptFile);
      const expectedIntegrity = sha256Integrity(Buffer.from(claudeLinkReceiptContent(skillId)));
      if (!current.exists) continue;
      if (current.integrity !== expectedIntegrity) throw new Error(`Claude Skill link receipt changed: ${receiptFile}`);
      links.push({
        targetFile: path.join(targetRoot, '.claude', 'skills', skillId),
        sourceDir: path.join(targetRoot, '.agents', 'skills', skillId),
        skillId, remove: true,
      });
      removals.push({
        targetFile: receiptFile, expectedIntegrity, kind: 'claude-skill-link-receipt', skillId, removeLast: true,
      });
    }
  }

  if (Array.isArray(options.conflicts)) options.conflicts.push(...conflicts);
  if (conflicts.length && options.deferConflicts !== true) throw new Error(`运行时写入冲突：\n- ${conflicts.sort().join('\n- ')}`);
  return {
    runtime,
    adapterId: adapter.id,
    links,
    writes: [...byTarget.values()].sort((left: any, right: any) => left.targetFile.localeCompare(right.targetFile)),
    removals: removals.sort((left: any, right: any) => left.targetFile.localeCompare(right.targetFile)),
  };
}

export function applySkillRenderPlan(plan: any, targetRoot: any): any  {
  for (const item of [...plan.writes, ...plan.removals]) assertRuntimeTargetPath(targetRoot, item.targetFile, 'Runtime Skill target');
  const runtimePlan = createRuntimePlan({
    adapterId: plan.adapterId || getRuntimeAdapterFor(plan.runtime).id,
    runtimeId: plan.runtime,
    targetRoot,
    scope: '.',
    writes: plan.writes,
    skillLinks: plan.links,
    removals: plan.removals,
    capabilityEvidence: REQUIRED_RENDER_CAPABILITIES.map((capability: any) => ({ capability, supported: true, adapterId: plan.adapterId || getRuntimeAdapterFor(plan.runtime).id })),
  });
  reconcileRuntimePlan(runtimePlan);
  return [...plan.writes.map((item: any) => item.targetFile), ...plan.links.map((item: any) => item.targetFile), ...plan.removals.map((item: any) => item.targetFile)];
}

function renderSkill(repoRoot: any, targetRoot: any, skill: any, runtime: any = 'claude-code'): any  {
  const target = skill.installMode === 'agent'
    ? buildAgentInstallPlanTarget(targetRoot, skill, runtime)
    : buildRuntimeSkillTarget(targetRoot, skill, runtime);
  applySkillRenderPlan(buildSkillRenderPlan(repoRoot, targetRoot, [skill], runtime), targetRoot);
  return target;
}
