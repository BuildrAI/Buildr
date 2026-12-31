import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getRuntimeAdapterFor } from '../adapter-contract.ts';
import { enumerateSkillSourceFiles, listSkillProjectionOwnershipReceipts, observeSkillProjectionOwnershipReceipt, runtimeFileMatches, sha256Integrity } from './projection-files.ts';
import { parseSkillFrontmatterName } from './primitives.ts';

function inventoryDigest(files: any): any  {
  const inventory = files.map((file: any) => ({
    path: file.relativePath,
    integrity: sha256Integrity(file.content),
    executable: file.executable,
  }));
  return sha256Integrity(Buffer.from(JSON.stringify(inventory), 'utf8'));
}

function walkSkillDirectories(root: any, output: any = []): any  {
  if (!fs.existsSync(root)) return output;
  for (const name of fs.readdirSync(root).sort()) {
    const directory = path.join(root, name);
    const stat = fs.lstatSync(directory);
    if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
    if (fs.existsSync(path.join(directory, 'SKILL.md'))) output.push(directory);
    else walkSkillDirectories(directory, output);
  }
  return output;
}

function receiptForRuntimePath({ targetRoot, destination, adapter, runtimePath, runtimeSkillDir, root, receiptEntries }: any): any  {
  const observation = observeSkillProjectionOwnershipReceipt({
    targetRoot,
    runtimeRoot: root,
    destination,
    adapterId: adapter.id,
    runtimePath,
    runtimeSkillDir,
    receiptEntries,
  });
  return { file: observation.receiptFile, receipt: observation.receipt, migration: observation.migration };
}

function destinationRelativeRoots(adapter: any, destination: any): any  {
  if (adapter.id === 'claude-code') return ['.agents'];
  const descriptor = adapter.traits.skills.destinations[destination];
  if (destination !== 'workspace') return [descriptor.root];
  return descriptor.roots || [descriptor.root];
}

export function buildEffectiveSkillInventory({ adapterId, runtimeId, workspaceRoot, userHome, candidateIds = null }: any): any  {
  const adapter = getRuntimeAdapterFor(runtimeId === undefined ? adapterId : runtimeId, runtimeId === undefined ? undefined : adapterId);
  const resolvedUserHome = userHome || os.homedir();
  const wanted = candidateIds ? new Set(candidateIds) : null;
  const entries: any[] = [];
  for (const destination of ['workspace', 'user']) {
    const targetRoot = destination === 'workspace' ? workspaceRoot : resolvedUserHome;
    for (const relativeRoot of destinationRelativeRoots(adapter, destination)) {
      const skillsRoot = path.join(targetRoot, relativeRoot, 'skills');
      const receiptEntries = listSkillProjectionOwnershipReceipts({ targetRoot, runtimeRoot: relativeRoot, destination, adapterId: adapter.id });
      for (const directory of walkSkillDirectories(skillsRoot)) {
        if (adapter.id === 'claude-code' && destination === 'user') {
          const link = path.join(targetRoot, '.claude', 'skills', path.basename(directory));
          if (!fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()
            || path.resolve(path.dirname(link), fs.readlinkSync(link)) !== directory) continue;
        }
        const skillFile = path.join(directory, 'SKILL.md');
        let skillId;
        try { skillId = parseSkillFrontmatterName(skillFile); } catch { continue; }
        if (wanted && !wanted.has(skillId)) continue;
        const runtimePath = path.relative(skillsRoot, directory).split(path.sep).join('/');
        const files = enumerateSkillSourceFiles(directory);
        const { file: receiptFile, receipt, migration } = receiptForRuntimePath({ targetRoot, destination, adapter, runtimePath, runtimeSkillDir: directory, root: relativeRoot, receiptEntries });
        entries.push({
          skillId,
          runtimePath,
          destination,
          root: relativeRoot,
          path: directory,
          sourceCategory: receipt ? 'buildr-managed' : 'external-filesystem',
          receiptPath: receipt ? receiptFile : null,
          receipt,
          receiptMigration: migration,
          modified: receipt ? receipt.files.some((file: any) => !runtimeFileMatches(path.join(directory, ...file.path.split('/')), file.integrity, file.executable)) : false,
          assetIdentity: receipt?.assetIdentity || null,
          sourceIdentity: receipt?.sourceIdentity || null,
          sourceWorkspaceId: receipt?.sourceWorkspaceId || null,
          sourceDigest: receipt?.sourceDigest || inventoryDigest(files),
          renderDigest: receipt?.renderDigest || inventoryDigest(files),
          files: files.map((file: any) => ({ path: file.relativePath, integrity: sha256Integrity(file.content), executable: file.executable })),
        });
      }
    }
  }
  return {
    schemaVersion: 'buildr.effective-skill-inventory/v1',
    adapterId,
    evidence: adapter.traits.skills.destinations.discovery.evidence,
    opaqueSources: adapter.traits.skills.destinations.discovery.opaqueSources || [],
    entries,
  };
}

export function classifySkillCandidate(candidate: any, inventory: any, destination: any): any  {
  const sameName = inventory.entries.filter((entry: any) => entry.skillId === candidate.skillId);
  const targets = sameName.filter((entry: any) => entry.destination === destination);
  const target = targets.find((entry: any) => entry.runtimePath === (candidate.runtimePath || candidate.skillId)) || targets[0];
  const user = sameName.find((entry: any) => entry.destination === 'user');
  const partial = inventory.evidence === 'partial';
  if (sameName.some((entry: any) => entry.modified)) return { status: 'modified', blocking: true, observed: sameName, evidence: inventory.evidence };
  if (targets.length > 1 && targets.some((entry: any) => !entry.receipt || entry.assetIdentity !== candidate.assetIdentity)) return { status: 'name_conflict', blocking: true, observed: targets, evidence: inventory.evidence };
  if (!target && destination === 'workspace' && user?.assetIdentity === candidate.assetIdentity && user.renderDigest === candidate.renderDigest) return { status: 'satisfied_by_user', blocking: false, observed: [user], evidence: inventory.evidence };
  if (!target && sameName.length) {
    const observed = sameName[0];
    if (!observed.receipt) return { status: observed.renderDigest === candidate.renderDigest ? 'equivalent_external' : 'name_conflict', blocking: true, observed: sameName, evidence: inventory.evidence };
    return { status: 'foreign_owner', blocking: true, observed: sameName, evidence: inventory.evidence };
  }
  if (!target) return { status: partial ? 'visibility_partial' : 'absent', blocking: false, observed: sameName, evidence: inventory.evidence };
  if (target.assetIdentity === candidate.assetIdentity) {
    if (target.renderDigest === candidate.renderDigest) return { status: 'already_projected', blocking: false, observed: [target], evidence: inventory.evidence };
    if (destination === 'user' && target.sourceWorkspaceId && target.sourceWorkspaceId !== candidate.sourceWorkspaceId) {
      return { status: 'foreign_owner', blocking: true, observed: [target], evidence: inventory.evidence };
    }
    return { status: 'update', blocking: false, observed: [target], evidence: inventory.evidence };
  }
  if (target.receipt?.schemaVersion === 'buildr.runtime-skill-projection/v1') return { status: 'update', blocking: false, observed: [target], evidence: inventory.evidence, migration: 'legacy_receipt_v1' };
  if (!target.receipt) return { status: target.renderDigest === candidate.renderDigest ? 'equivalent_external' : 'name_conflict', blocking: true, observed: [target], evidence: inventory.evidence };
  return { status: 'foreign_owner', blocking: true, observed: [target], evidence: inventory.evidence };
}
