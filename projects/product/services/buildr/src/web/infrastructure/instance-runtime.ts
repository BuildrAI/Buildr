import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { acquireExclusiveFileLock, releaseExclusiveFileLock } from '../../infrastructure/filesystem/index.ts';

import { readCurrentProductIdentity, validateNpmLauncherBinding } from '../../modules/installation/module.ts';
import { resolveWebProfile, sameWebProfile } from '../../modules/installation/contracts/web-profile.ts';

export const INSTANCE_SCHEMA = 'buildr.local-app-instance/v2';
const LEGACY_INSTANCE_SCHEMA = 'buildr.local-app-instance/v1';

export function buildrWebInstanceObservationDigest(instance: any): string {
  return `sha256-${crypto.createHash('sha256').update(JSON.stringify({
    pid: instance.pid, url: instance.url, secret: instance.secret,
    productIdentity: instance.productIdentity ?? null, launcherIdentity: instance.launcherIdentity ?? null, webProfile: instance.webProfile ?? null,
  })).digest('hex')}`;
}

export function sameNpmProductIdentity(left: any, right: any): boolean {
  return left?.channel === 'npm' && right?.channel === 'npm' && left?.runtime?.role === 'host' && right?.runtime?.role === 'host'
    && typeof left.installationIdentity === 'string'
    && ['package', 'version', 'protocolIdentity', 'applicationPayloadDigest', 'sourceCommit', 'installationIdentity'].every(field => left[field] === right[field])
    && left.runtime.identity === right.runtime.identity;
}

function isLocalInstanceAddress(address: URL, instance: any): boolean {
  return address.protocol === 'http:' && address.hostname === '127.0.0.1' && Boolean(address.port)
    && !address.username && !address.password && address.pathname === '/' && !address.search && !address.hash
    && Number.isInteger(instance.pid) && instance.pid > 0 && typeof instance.secret === 'string' && Boolean(instance.secret);
}

export function assertUpdateHandoffInstanceAddress(instance: any): URL {
  const address = URL.parse(instance?.url);
  if (!address) throw new Error('更新交接实例地址无法核实。');
  if (!isLocalInstanceAddress(address, instance)) throw new Error('更新交接只接受具有准确身份的本机回环实例。');
  return address;
}

function resolvedProfile(profile: any = null) {
  return profile || resolveWebProfile(readCurrentProductIdentity());
}

export function readLauncherIdentityFromEnvironment(env: any = process.env) {
  const file = env.BUILDR_LAUNCHER_IDENTITY;
  if (!file) return null;
  try {
    const value = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
    return value?.schemaVersion === 'buildr.launcher-identity/v1' && Number.isInteger(value.protocolVersion) ? value : null;
  } catch { return null; }
}

export function buildrWebInstancePath(profile: any = null) {
  return path.join(resolvedProfile(profile).dataRoot, 'instance.json');
}

export function buildrWebStartLockPath(profile: any = null) {
  return path.join(resolvedProfile(profile).dataRoot, 'instance-start.lock');
}

export function acquireBuildrWebStartLock(profile: any = null) {
  const current = resolvedProfile(profile);
  const file = buildrWebStartLockPath(current);
  try {
    return acquireExclusiveFileLock(file, current.dataRoot, { timeoutMs: 0, allowLegacyPid: true });
  } catch (error: any) {
    if (error.code === 'buildr_exclusive_file_lock_timeout') return { file, owner: false };
    throw error;
  }
}

export function releaseBuildrWebStartLock(lock: any) {
  return releaseExclusiveFileLock(lock);
}

export function readBuildrWebInstance(profile: any = null) {
  const file = buildrWebInstancePath(profile);
  if (!fs.existsSync(file)) return null;
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (![INSTANCE_SCHEMA, LEGACY_INSTANCE_SCHEMA].includes(value.schemaVersion) || typeof value.url !== 'string' || typeof value.secret !== 'string' || !Number.isInteger(value.pid)) return null;
    return {
      ...value,
      launcherIdentity: value.launcherIdentity ?? null,
      productIdentity: value.productIdentity ?? null,
      webProfile: value.webProfile ?? null,
      file,
    };
  } catch {
    return null;
  }
}

export function writeBuildrWebInstance(runtime: any, value: any) {
  const profile = value.webProfile || resolvedProfile();
  const file = buildrWebInstancePath(profile);
  runtime.atomicWriteJson(file, {
    schemaVersion: INSTANCE_SCHEMA,
    url: value.url,
    secret: value.secret,
    pid: value.pid,
    launcherIdentity: value.launcherIdentity ?? null,
    productIdentity: value.productIdentity ?? null,
    webProfile: profile,
  });
  return file;
}

export function clearBuildrWebInstance(expected: any = null, profile: any = expected?.webProfile || null) {
  const current = readBuildrWebInstance(profile);
  if (expected && current && (current.secret !== expected.secret || current.url !== expected.url)) return false;
  fs.rmSync(buildrWebInstancePath(profile), { force: true });
  return true;
}

export async function healthyBuildrWebInstance(instance: any = readBuildrWebInstance(), { strictIdentity = false }: { strictIdentity?: boolean } = {}) {
  if (!instance) return null;
  try {
    const response = await fetch(`${instance.url}/api/v1/health`, {
      headers: { 'x-buildr-instance': instance.secret },
      redirect: 'error',
      signal: AbortSignal.timeout(1000),
    });
    if (!response.ok) return null;
    const body = await response.json();
    if (strictIdentity && (!body.productIdentity || !body.webProfile || !Object.hasOwn(body, 'launcherIdentity'))) return null;
    return body.schemaVersion === 'buildr.local-app-health/v1' && body.status === 'ready' && body.pid === instance.pid
      ? {
          ...instance,
          launcherIdentity: strictIdentity ? body.launcherIdentity : body.launcherIdentity ?? instance.launcherIdentity ?? null,
          productIdentity: strictIdentity ? body.productIdentity : body.productIdentity ?? instance.productIdentity ?? null,
          webProfile: strictIdentity ? body.webProfile : body.webProfile ?? instance.webProfile ?? null,
          restartInProgress: body.restartInProgress === true,
        }
      : null;
  } catch {
    return null;
  }
}

export async function verifiedBuildrWebOrigin(profile: ReturnType<typeof resolveWebProfile>): Promise<string | null> {
  const instance = readBuildrWebInstance(profile);
  if (!instance || !sameWebProfile(profile, instance.webProfile) || instance.webProfile.dataRoot !== profile.dataRoot) return null;
  const address = URL.parse(instance.url);
  if (!address || !isLocalInstanceAddress(address, instance)) return null;

  const healthy = await healthyBuildrWebInstance({ ...instance, url: address.origin }, { strictIdentity: true });
  return healthy && sameWebProfile(profile, healthy.webProfile) && healthy.webProfile.dataRoot === profile.dataRoot
    ? address.origin : null;
}

function npmProductMatchesBinding(productIdentity: any, binding: any) {
  return productIdentity?.package === binding.package
    && productIdentity?.version === binding.version
    && productIdentity?.protocolIdentity === binding.protocolIdentity
    && productIdentity?.applicationPayloadDigest === binding.applicationPayloadDigest
    && productIdentity?.sourceCommit === binding.sourceCommit
    && productIdentity?.installationIdentity === binding.installationOwnershipIdentity
    && productIdentity?.channel === 'npm'
    && productIdentity?.runtime?.role === 'host';
}

export function npmLauncherInstanceDisposition(instance: any, currentBinding: any) {
  if (!instance || !currentBinding) return { disposition: 'conflict', code: 'launcher_handoff_identity_incomplete' };
  if (!instance.launcherIdentity) {
    return npmProductMatchesBinding(instance.productIdentity, currentBinding)
      ? { disposition: 'handoff-cli', code: null }
      : { disposition: 'conflict', code: 'launcher_handoff_cli_ownership_conflict' };
  }
  let observedBinding;
  try {
    observedBinding = validateNpmLauncherBinding(instance.launcherIdentity);
  } catch {
    return { disposition: 'conflict', code: 'launcher_handoff_binding_invalid' };
  }
  if (!npmProductMatchesBinding(instance.productIdentity, observedBinding)) {
    return { disposition: 'conflict', code: 'launcher_handoff_binding_product_conflict' };
  }
  if (observedBinding.bindingIdentity === currentBinding.bindingIdentity) {
    return { disposition: 'reuse', code: null };
  }
  if (observedBinding.installationSlotIdentity === currentBinding.installationSlotIdentity
    && observedBinding.launcherOwnershipIdentity === currentBinding.launcherOwnershipIdentity) {
    return { disposition: 'handoff-launcher', code: null };
  }
  return { disposition: 'conflict', code: 'launcher_handoff_binding_ownership_conflict' };
}

export function matchesNpmLauncherBinding(instance: any, binding: any) {
  return npmLauncherInstanceDisposition(instance, binding).disposition === 'reuse';
}

export async function requestBuildrWebInstanceShutdown(instance: any, { fetchImpl = fetch, timeoutMs = 3000, restartAttemptToken = null }: any = {}) {
  let response;
  try {
    response = await fetchImpl(new URL('/api/v1/app/quit-instance', instance.url), {
      method: 'POST',
      headers: { 'x-buildr-instance': instance.secret, ...(restartAttemptToken ? { 'x-buildr-restart-attempt': restartAttemptToken } : {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (cause: any) {
    const error: Error & Record<string, any> = new Error('Buildr Web 实例未接受 Launcher 的认证退出请求。', { cause });
    error.code = 'launcher_handoff_shutdown_request_failed';
    throw error;
  }
  if (response.status !== 202) {
    const error: Error & Record<string, any> = new Error(`Buildr Web 实例拒绝 Launcher 的认证退出请求（HTTP ${response.status}）。`);
    error.code = 'launcher_handoff_shutdown_rejected';
    throw error;
  }
  return { status: 'accepted', pid: instance.pid };
}

export async function waitForBuildrWebInstanceExit(instance: any, {
  attempts = 40,
  intervalMs = 50,
  profile = instance?.webProfile || null,
  readInstance = readBuildrWebInstance,
}: any = {}) {
  for (let index = 0; index < attempts; index += 1) {
    const current = readInstance(profile);
    if (!current) return { status: 'exited', pid: instance.pid };
    if (current.secret !== instance.secret || current.url !== instance.url) {
      return { status: 'replaced', pid: instance.pid, replacementPid: current.pid };
    }
    await new Promise((resolve: any) => setTimeout(resolve, intervalMs));
  }
  return { status: 'timeout', pid: instance.pid };
}

export async function waitForBuildrWebInstance({ attempts = 40, intervalMs = 50, profile = null, match = null }: any = {}) {
  for (let index = 0; index < attempts; index += 1) {
    const healthy = await healthyBuildrWebInstance(readBuildrWebInstance(profile));
    if (healthy && (!match || match(healthy))) return healthy;
    await new Promise((resolve: any) => setTimeout(resolve, intervalMs));
  }
  return null;
}

export function openDefaultBrowser(url: any, { platform = process.platform, spawnProcess = spawn }: any = {}) {
  let command;
  let args;
  if (platform === 'darwin') {
    command = 'open';
    args = [url];
  } else if (platform === 'win32') {
    command = 'cmd.exe';
    args = ['/d', '/s', '/c', 'start', '', url];
  } else {
    command = 'xdg-open';
    args = [url];
  }
  const child = spawnProcess(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref?.();
  return { command, args };
}
