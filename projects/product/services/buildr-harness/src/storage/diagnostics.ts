import path from 'node:path';
import type { AgentExecutor } from '../contracts.ts';
import { live } from '../process/ownership.ts';
import { diagnosticStorageVersion, diagnosticVersionByteLimit, safeStorageResource, storageInUse, storageVersion, type StorageCandidate, type StorageUse } from './files.ts';

export interface StorageDependencies { complete: boolean; contexts: readonly string[] }
export const diagnosticStabilityMs = 15 * 60_000;
const validProducer = (pid?: number): pid is number => typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0;

export function diagnosticUnreferenced(item: StorageCandidate, dependencies: StorageDependencies): boolean {
  const proof = item.diagnostic;
  if(proof?.config&&proof.database)return dependencies.complete&&dependencies.contexts.length===0;
  return validProducer(proof?.producerPid) && !live(proof.producerPid) && (!proof.contextId ||
    dependencies.complete && !dependencies.contexts.includes(`${proof.provider}:${proof.contextId}`));
}

/** Adapter declarations select resources; common policy cannot accept an arbitrary path from a plan. */
export function diagnosticCandidates(root: string, executor: AgentExecutor, config: string, use: StorageUse, dependencies: StorageDependencies, now: number, idleDependencies=dependencies,
  versionBudget = { remainingBytes: diagnosticVersionByteLimit }): StorageCandidate[] {
  const items: StorageCandidate[] = [];
  const families = new Map<string, Array<{ item: StorageCandidate; logicalBytes: number }>>();
  for (const resource of executor.storage?.diagnostics?.(config) ?? []) {
    const target = path.resolve(config, resource.relativePath), relative = path.relative(config, target);
    const database=resource.quiescentDatabase&&path.resolve(config,resource.quiescentDatabase);
    const item: StorageCandidate = { kind: 'diagnostic', path: target, ownerRoot: database?config:target, sizeBytes: 0, eligible: false, reason: 'storage_path_unsafe',
      diagnostic: { provider: executor.descriptor.id, producerPid: resource.producerPid, contextId: resource.contextId, ...(database?{config,database}:{}) } };
    items.push(item);
    const key = database || target;
    const family = families.get(key) ?? [];
    const entry = { item, logicalBytes: 0 };
    family.push(entry);
    families.set(key, family);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !safeStorageResource(root, target)) continue;
    if(database&&(!['','-wal','-shm'].some(suffix=>target===database+suffix)||path.relative(config,database).startsWith('..')))continue;
    try {
      const refs=database?idleDependencies:dependencies;
      const version = storageVersion(target);
      item.sizeBytes = version.sizeBytes;
      entry.logicalBytes = version.logicalBytes;
      item.reason = resource.reason ?? (!database&&!validProducer(resource.producerPid) ? 'diagnostic_identity_unknown' : validProducer(resource.producerPid)&&live(resource.producerPid) ? 'diagnostic_producer_alive' :
        !use.complete ? 'storage_usage_unknown' : storageInUse(item.ownerRoot, use) ? 'storage_in_use' :
          version.modified > now - diagnosticStabilityMs ? 'storage_recent' :
            resource.contextId && !dependencies.complete ? 'diagnostic_dependencies_unknown' :
              !diagnosticUnreferenced(item, refs) ? 'diagnostic_recovery_evidence' : 'unused_diagnostic');
    } catch { item.reason = 'storage_observation_failed'; }
  }

  for (const family of families.values()) {
    const candidates = family.filter(({ item }) => item.reason === 'unused_diagnostic');
    const database = family[0]?.item.diagnostic?.database;
    // Preflight the entire family so a too-large group never spends the budget
    // on its first member and prevents unrelated small files from progressing.
    if (candidates.length !== family.length || database && !family.some(({ item }) => item.path === database)) {
      for (const { item } of candidates) item.reason = 'diagnostic_family_retained';
      continue;
    }
    if (family.reduce((sum, entry) => sum + entry.logicalBytes, 0) > versionBudget.remainingBytes) {
      for (const { item } of family) item.reason = 'diagnostic_version_budget_exceeded';
      continue;
    }
    for (const { item } of family) {
      try {
        const verified = diagnosticStorageVersion(item.path, undefined, versionBudget);
        if (verified.modified > now - diagnosticStabilityMs) { item.reason = 'storage_recent'; continue; }
        Object.assign(item, { identity: verified.identity, sizeBytes: verified.sizeBytes, rootChanged: verified.rootChanged, eligible: true });
      } catch (error) {
        item.reason = error instanceof Error && error.message === 'diagnostic_version_budget_exceeded'
          ? error.message : 'storage_observation_failed';
      }
    }
    if (database && family.some(({ item }) => !item.eligible)) {
      for (const { item } of family) {
        if (item.eligible) Object.assign(item, { eligible: false, reason: 'diagnostic_family_retained' });
      }
    }
  }
  return items;
}
