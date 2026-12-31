import fs from 'node:fs';
import { createTestStateWriteBoundary } from '../../../infrastructure/filesystem/test-state-boundary.ts';
import path from 'node:path';
import process from 'node:process';

import { withExclusiveFileLock } from '../../../infrastructure/filesystem/index.ts';
import { isConfirmedMissingPath } from '../../../infrastructure/filesystem/filesystem-path-identity.ts';

export const WORKSPACE_MANAGEMENT_SCHEMA = 'buildr.workspace-web-management/v1';
const OWNER_SCHEMA = 'buildr.workspace-web-management-owner/v1';
const PREVIEW_SCHEMA = 'buildr.local-app-preview/v1';

type WebProfile = {
  profile: 'released' | 'development' | 'desktop';
  channel: string;
  runtimeRole: string;
  identity: string;
  dataRoot: string;
};

export type WorkspaceManagementFenceRuntime = {
  readWorkspacePersistence(targetRoot: string): any;
  currentProductIdentity(): any;
  currentWebProfile(): WebProfile;
  readWorkspaceRegistryFile(file: string): any;
  workspaceRegistryPath(): string;
  atomicWriteJson(file: string, value: unknown, options?: { mode?: number }): void;
  removePath(file: string): void;
  readWorkspaceRegistryPersistence(): any;
};

export type WorkspaceManagementFenceOptions = {
  oppositeWebProfile?: (profile: WebProfile, identity: any, options?: any) => WebProfile;
  peerProfiles?: Partial<Record<'released' | 'development', WebProfile>>;
  webProfileOptions?: any;
};

function managementError(code: any, message: any, details: any = undefined) {
  const error: Error & Record<string, any> = new Error(message);
  error.code = code;
  error.status = 409;
  error.details = details;
  error.nextAction = '使用隔离副本，或先从错误channel的Workspace registry移除该Workspace；不要force、降级或直接修改SQLite。';
  return error;
}

function canonicalRoot(root: any) {
  const resolved = path.resolve(root);
  try { return fs.realpathSync.native(resolved); } catch { return fs.realpathSync(resolved); }
}

function previewOwnsWorkspace(targetRoot: any, env: any = process.env) {
  if (!env.BUILDR_LOCAL_APP_PREVIEW) return false;
  try {
    const owner = JSON.parse(env.BUILDR_LOCAL_APP_PREVIEW);
    if (owner?.schemaVersion !== PREVIEW_SCHEMA || typeof owner.instance !== 'string' || !owner.instance || typeof owner.worktree !== 'string') return false;
    const ownerRoot = owner.environmentRoot || owner.worktree;
    return typeof ownerRoot === 'string' && path.isAbsolute(ownerRoot) && canonicalRoot(ownerRoot) === canonicalRoot(targetRoot);
  } catch {
    return false;
  }
}

function ownerFor(profile: any) {
  return Object.freeze({
    schemaVersion: OWNER_SCHEMA,
    profile: profile.profile,
    channel: profile.channel,
    runtimeRole: profile.runtimeRole,
    profileIdentity: profile.identity,
  });
}

function validateOwner(value: any) {
  const fields = ['channel', 'profile', 'profileIdentity', 'runtimeRole', 'schemaVersion'];
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== fields.sort().join(',')) throw new Error('management owner fields are invalid');
  if (value.schemaVersion !== OWNER_SCHEMA) throw new Error('management owner schema is unsupported');
  if (!['released', 'development', 'desktop'].includes(value.profile)) throw new Error('management owner profile is unsupported');
  if ((value.profile === 'desktop') !== (value.channel === 'desktop' && value.runtimeRole === 'desktop')) throw new Error('management owner desktop identity is inconsistent');
  if ((value.profile === 'released') !== (value.channel === 'npm' && value.runtimeRole === 'host')) throw new Error('management owner released identity is inconsistent');
  if ((value.profile === 'development') !== (value.channel === 'development' && value.runtimeRole === 'development')) throw new Error('management owner development identity is inconsistent');
  if (typeof value.profileIdentity !== 'string' || !/^sha256-[a-f0-9]{64}$/.test(value.profileIdentity)) throw new Error('management owner profile identity is invalid');
  return Object.freeze({ ...value });
}

function validateManagementRecord(value: any) {
  const fields = ['canonicalRoot', 'claimedAt', 'owner', 'schemaVersion', 'workspaceId'];
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== fields.sort().join(',')) throw new Error('management record fields are invalid');
  if (value.schemaVersion !== WORKSPACE_MANAGEMENT_SCHEMA) throw new Error('management record schema is unsupported');
  if (typeof value.workspaceId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.workspaceId)) throw new Error('management record Workspace UUID is invalid');
  if (typeof value.canonicalRoot !== 'string' || !path.isAbsolute(value.canonicalRoot)) throw new Error('management record canonical root is invalid');
  if (typeof value.claimedAt !== 'string' || !Number.isFinite(Date.parse(value.claimedAt))) throw new Error('management record claimedAt is invalid');
  return Object.freeze({ ...value, canonicalRoot: path.resolve(value.canonicalRoot), owner: validateOwner(value.owner) });
}

function readManagementRecord(file: any) {
  try {
    return { status: 'ready', record: validateManagementRecord(JSON.parse(fs.readFileSync(file, 'utf8'))), reason: null };
  } catch (error: any) {
    if (error.code === 'ENOENT' && isConfirmedMissingPath(file)) return { status: 'absent', record: null, reason: null };
    return { status: 'invalid', record: null, reason: error.message };
  }
}

// The default CLI observes the same ownership contract before loading a product runtime.
export { readManagementRecord as readWorkspaceManagementRecord };

function sameOwner(left: any, right: any) {
  return left?.profileIdentity === right?.profileIdentity
    && left?.channel === right?.channel
    && left?.runtimeRole === right?.runtimeRole;
}

export function registerWorkspaceManagementFence(runtime: WorkspaceManagementFenceRuntime, options: WorkspaceManagementFenceOptions = {}) {
  const assertTestWrite = createTestStateWriteBoundary();
  const oppositeWebProfile = options.oppositeWebProfile;
  if (typeof oppositeWebProfile !== 'function') throw new Error('Workspace Management Fence requires the System Installation Web Profile contract.');
  const resolveOppositeWebProfile = oppositeWebProfile;
  function managementIdentity(targetRoot: any) {
    const root = canonicalRoot(targetRoot);
    const persistence = runtime.readWorkspacePersistence(root);
    const workspaceId = persistence.metadata.canonical ? persistence.metadata.workspace.id : null;
    if (!workspaceId) throw managementError('workspace_management_identity_missing', 'Workspace缺少canonical UUID，不能建立Web管理身份。', { root });
    return { canonicalRoot: root, workspaceId };
  }

  function managementPath(targetRoot: any) {
    return path.join(canonicalRoot(targetRoot), '.buildr', 'local', 'web-management.json');
  }

  function peerRegistry(profile: WebProfile, checkDevelopment = false) {
    const peerName = checkDevelopment || profile.profile === 'released' ? 'development' : 'released';
    const peer = options.peerProfiles?.[peerName]
      || resolveOppositeWebProfile(profile, runtime.currentProductIdentity(), checkDevelopment ? {...options.webProfileOptions, desktopPeer: peerName} : options.webProfileOptions);
    const file = path.join(peer.dataRoot, 'workspace-registry.json');
    return { profile: peer, observation: runtime.readWorkspaceRegistryFile(file) };
  }

  function peerWorkspaceIdentity(root: any) {
    try { return managementIdentity(root); } catch (error: any) {
      throw managementError('workspace_management_peer_identity_unknown', `对侧registry中的Workspace identity无法安全读取：${root}。`, { root, reason: error.message });
    }
  }

  function assertNoPeerRegistration(identity: any, profile: any, claimed = false) {
    if (profile.profile === 'desktop') checkPeer(identity, profile, claimed, peerRegistry(profile, true));
    return checkPeer(identity, profile, claimed, peerRegistry(profile));
  }

  function checkPeer(identity: any, profile: WebProfile, claimed: boolean, peer: ReturnType<typeof peerRegistry>) {
    if (peer.observation.status === 'invalid') {
      if (claimed) return peer;
      throw managementError('workspace_management_peer_registry_invalid', '对侧Workspace registry损坏，当前操作保持fail closed。', {
        registry: peer.observation.file,
        current: ownerFor(profile),
        conflicting: ownerFor(peer.profile),
        reason: peer.observation.reason,
      });
    }
    for (const registeredRoot of peer.observation.registry.roots) {
      let registered;
      try {
        const realRoot = canonicalRoot(registeredRoot);
        registered = realRoot === identity.canonicalRoot
          ? { canonicalRoot: realRoot, workspaceId: identity.workspaceId }
          : peerWorkspaceIdentity(registeredRoot);
      }
      catch (error: any) {
        if (isConfirmedMissingPath(registeredRoot)) continue;
        // A matching local claim proves this object's owner, not that the other registry is empty.
        // Continue checking readable entries so a later real conflict can never be hidden.
        if (claimed) continue;
        if (error.code === 'workspace_management_peer_identity_unknown') throw error;
        throw managementError('workspace_management_peer_identity_unknown', `对侧registry中的Workspace identity无法安全读取：${registeredRoot}。`, { root: registeredRoot, reason: error.message });
      }
      if (registered.canonicalRoot === identity.canonicalRoot || registered.workspaceId === identity.workspaceId) {
        throw managementError('workspace_management_channel_conflict', '同一Workspace已由另一Buildr Web channel登记。', {
          workspace: identity,
          current: ownerFor(profile),
          conflicting: ownerFor(peer.profile),
          conflictingRoot: registeredRoot,
          registry: peer.observation.file,
        });
      }
    }
    return peer;
  }

  function assertCurrentRegistryReadable() {
    const observation = runtime.readWorkspaceRegistryFile(runtime.workspaceRegistryPath());
    if (observation.status === 'invalid') {
      throw managementError('workspace_management_current_registry_invalid', '当前Workspace registry损坏，不能安全判断Web management身份。', {
        registry: observation.file,
        reason: observation.reason,
      });
    }
    return observation;
  }

  function assertRecord(identity: any, profile: any, observation: any) {
    if (observation.status === 'invalid') {
      throw managementError('workspace_management_record_invalid', 'Workspace-local Web management记录损坏，当前操作保持fail closed。', {
        workspace: identity,
        file: managementPath(identity.canonicalRoot),
        reason: observation.reason,
      });
    }
    if (!observation.record) return;
    const expected = ownerFor(profile);
    if (
      observation.record.workspaceId !== identity.workspaceId
      || observation.record.canonicalRoot !== identity.canonicalRoot
      || !sameOwner(observation.record.owner, expected)
    ) {
      throw managementError('workspace_management_channel_conflict', 'Workspace-local Web management身份属于另一channel或Data Root。', {
        workspace: identity,
        current: expected,
        conflicting: observation.record.owner,
        record: managementPath(identity.canonicalRoot),
      });
    }
  }

  function assertWorkspaceManagementAccess(targetRoot: any, options: any = {}) {
    if (previewOwnsWorkspace(targetRoot)) return { status: 'preview', claimed: false, identity: null, profile: null };
    const profile = options.profile || runtime.currentWebProfile();
    const identity = managementIdentity(targetRoot);
    assertCurrentRegistryReadable();
    const file = managementPath(identity.canonicalRoot);
    const observation = readManagementRecord(file);
    assertRecord(identity, profile, observation);
    assertNoPeerRegistration(identity, profile, observation.status === 'ready');
    return { status: 'ready', claimed: observation.status === 'ready', identity, profile, file, record: observation.record };
  }

  function withWorkspaceManagementClaim(targetRoot: any, operation: any, options: any = {}) {
    if (previewOwnsWorkspace(targetRoot)) return operation({ status: 'preview', created: false });
    const profile = options.profile || runtime.currentWebProfile();
    const identity = managementIdentity(targetRoot);
    const file = managementPath(identity.canonicalRoot);
    assertTestWrite(path.join(profile.dataRoot, 'workspace-registry.json'), file);
    const lock = `${file}.lock`;
    return withExclusiveFileLock(lock, identity.canonicalRoot, () => {
      assertTestWrite(path.join(profile.dataRoot, 'workspace-registry.json'), file);
      options.assertSafe?.();
      assertCurrentRegistryReadable();
      const observed = readManagementRecord(file);
      assertRecord(identity, profile, observed);
      assertNoPeerRegistration(identity, profile, observed.status === 'ready');
      let created = false;
      if (observed.status === 'absent') {
        assertTestWrite(path.join(profile.dataRoot, 'workspace-registry.json'), file);
        options.assertSafe?.();
        runtime.atomicWriteJson(file, {
          schemaVersion: WORKSPACE_MANAGEMENT_SCHEMA,
          workspaceId: identity.workspaceId,
          canonicalRoot: identity.canonicalRoot,
          owner: ownerFor(profile),
          claimedAt: new Date().toISOString(),
        }, { mode: 0o600 });
        created = true;
      }
      try {
        options.assertSafe?.();
        return operation({ status: 'ready', identity, profile, file, created });
      } catch (error: any) {
        if (created) {
          try {
            options.assertSafe?.();
            const current = readManagementRecord(file);
            if (current.record?.workspaceId === identity.workspaceId && sameOwner(current.record.owner, ownerFor(profile))) {
              assertTestWrite(path.join(profile.dataRoot, 'workspace-registry.json'), file);
              options.assertSafe?.();
              runtime.removePath(file);
            }
          } catch (cleanupError) {
            if (!options.assertSafe) throw cleanupError;
            if (error && typeof error === 'object') {
              try { Object.defineProperty(error, 'managementClaimCleanupError', { value: cleanupError, configurable: true }); } catch {}
            }
          }
        }
        throw error;
      }
    }, { assertSafe: options.assertSafe });
  }

  function ensureWorkspaceManagementClaim(targetRoot: any, options: any = {}) {
    return withWorkspaceManagementClaim(targetRoot, (claim: any) => claim, options);
  }

  function releaseWorkspaceManagementClaim(targetRoot: any, workspaceId: any, options: any = {}) {
    if (previewOwnsWorkspace(targetRoot)) return false;
    const profile = options.profile || runtime.currentWebProfile();
    const identity = managementIdentity(targetRoot);
    if (workspaceId && identity.workspaceId !== workspaceId) return false;
    const file = managementPath(identity.canonicalRoot);
    assertTestWrite(path.join(profile.dataRoot, 'workspace-registry.json'), file);
    const lock = `${file}.lock`;
    return withExclusiveFileLock(lock, identity.canonicalRoot, () => {
      assertTestWrite(path.join(profile.dataRoot, 'workspace-registry.json'), file);
      const observed = readManagementRecord(file);
      if (!observed.record || observed.record.workspaceId !== identity.workspaceId || !sameOwner(observed.record.owner, ownerFor(profile))) return false;
      const current = runtime.readWorkspaceRegistryPersistence().registry;
      const stillRegistered = current.roots.some((root: any) => {
        try {
          const registered = managementIdentity(root);
          return registered.canonicalRoot === identity.canonicalRoot || registered.workspaceId === identity.workspaceId;
        } catch { return true; }
      });
      if (stillRegistered) return false;
      assertTestWrite(path.join(profile.dataRoot, 'workspace-registry.json'), file);
      runtime.removePath(file);
      return true;
    });
  }

  Object.assign(runtime, {
    workspaceManagementPath: managementPath,
    canonicalWorkspaceManagementIdentity: managementIdentity,
    assertWorkspaceManagementAccess,
    withWorkspaceManagementClaim,
    ensureWorkspaceManagementClaim,
    releaseWorkspaceManagementClaim,
  });
  return runtime;
}
