import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { threadId } from 'node:worker_threads';
import type { AgentProcessIdentity, AgentRuntimeUnit } from '../execution-contracts.ts';
import type { BackendRuntimeChange } from '../contracts.ts';
import { AgentServiceError } from '../domain/agent-state.ts';

export interface ProcessRecord { loadedDigest?: string; identity: AgentProcessIdentity; origin: string; token: string; retiring?: boolean; stopped?: boolean; confirmed?: boolean; backendChange?: BackendRuntimeChange }
export interface ProcessBootstrap { dataRoot: string; profileId: string; runtime: AgentRuntimeUnit; token: string; legacySourceId?: string; autoContinueInterrupted?: boolean }
export const controlRoot = (dataRoot: string) => path.join(path.resolve(dataRoot), 'agent-service', 'process');
export function privateDirectory(directory: string): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new AgentServiceError('agent_process_storage_unsafe', '执行后台目录来源不安全。', 409);
  fs.chmodSync(directory, 0o700);
}
export function readPrivate<T>(filename: string): T | undefined {
  let info: fs.Stats;
  try { info = fs.lstatSync(filename); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 1024 * 1024) throw new AgentServiceError('agent_process_storage_unsafe', `执行后台记录来源不安全：${path.basename(filename)}。`, 409);
  try { return JSON.parse(fs.readFileSync(filename, 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw new AgentServiceError('agent_process_record_invalid', `执行后台记录损坏：${path.basename(filename)}。`, 409); }
}
/** Package inputs are covered by the runtime digest, so a shared hard link is not a reason to
 * refuse them. Exclusive ownership stays a requirement of private control records only. */
export function readPackageRecord<T>(filename: string): T | undefined {
  let info: fs.Stats;
  try { info = fs.lstatSync(filename); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024) throw new AgentServiceError('agent_process_storage_unsafe', `执行运行单元记录来源不安全：${path.basename(filename)}。`, 409);
  try { return JSON.parse(fs.readFileSync(filename, 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw new AgentServiceError('agent_process_record_invalid', `执行运行单元记录损坏：${path.basename(filename)}。`, 409); }
}
export function writePrivate(filename: string, value: unknown): void {
  privateDirectory(path.dirname(filename));
  if (fs.existsSync(filename)) readPrivate(filename);
  const temporary = filename + '.' + randomUUID() + '.tmp';
  try { fs.writeFileSync(temporary, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' }); fs.renameSync(temporary, filename); }
  finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}
export function live(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

/** Only preparation waits for another process's short storage mutation; never wait on ourselves. */
export function claimStorage(dataRoot: string): { release(): void } {
  const deadline = Date.now() + 5000, sleeper = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try { return claim(dataRoot, 'storage'); }
    catch (error) {
      if (!(error instanceof AgentServiceError) || error.code !== 'agent_process_owned' || readLock(dataRoot, 'storage')?.pid === process.pid || Date.now() >= deadline) throw error;
      Atomics.wait(sleeper, 0, 0, 10);
    }
  }
}
interface LockIdentity { pid: number; nonce: string; threadId?: number }
export function readLock(dataRoot: string, name: 'owner' | 'startup' | 'storage'): LockIdentity | undefined {
  const filename = path.join(controlRoot(dataRoot), name + '.lock');
  const info = fs.lstatSync(filename, {throwIfNoEntry:false});
  if (!info) return;
  if (!info.isDirectory() || info.isSymbolicLink()) throw new AgentServiceError('agent_process_storage_unsafe', '执行持有记录来源不安全。', 409);
  const identity = readPrivate<LockIdentity>(path.join(filename, 'identity.json'));
  if (!identity && !fs.existsSync(filename)) return;
  if (!identity || !Number.isSafeInteger(identity.pid) || identity.pid < 1 || typeof identity.nonce !== 'string') throw new AgentServiceError('agent_process_record_invalid', '执行持有记录不完整，原内容已保留。', 409);
  return identity;
}
export function claim(dataRoot: string, name: 'owner' | 'startup' | 'storage'): { release(): void } {
  const directory = controlRoot(dataRoot); privateDirectory(directory);
  const filename = path.join(directory, name + '.lock');
  const value = { pid: process.pid, nonce: randomUUID(), threadId };
  const stage = path.join(directory, '.' + name + '-' + value.nonce);
  privateDirectory(stage);
  writePrivate(path.join(stage, 'identity.json'), value);
  const publish = () => fs.renameSync(stage, filename);
  try {
    for (;;) {
      const previous = process.platform === 'win32' ? fs.lstatSync(filename, { throwIfNoEntry: false }) : undefined;
      try { publish(); break; }
      catch (error) {
        if (!fs.lstatSync(filename, { throwIfNoEntry: false })) {
          const code = (error as NodeJS.ErrnoException).code;
          // Windows may report directory contention as EPERM. Require evidence
          // that a lock directory was present and disappeared during publication.
          const releasedWindowsLock = code === 'EPERM' && previous?.isDirectory() && !previous.isSymbolicLink();
          if (code !== 'ENOTEMPTY' && code !== 'EEXIST' && !releasedWindowsLock) throw error;
          continue;
        }
        const prior = readLock(dataRoot, name);
        if (!prior || live(prior.pid)) {
          throw Object.assign(new AgentServiceError('agent_process_owned', '执行后台正在启动或仍被准确实例持有。', 409), { lockHolderPid: prior?.pid, lockHolderThreadId: prior?.threadId });
        }
        const reclaim = filename + '.reclaim';
        try { fs.mkdirSync(reclaim, { mode: 0o700 }); }
        catch { throw new AgentServiceError('agent_process_owned', '持有记录正在核对，未接管已有实例。', 409); }
        try {
          const current = readLock(dataRoot, name);
          if (!current || current.nonce !== prior.nonce || live(current.pid)) {
            throw Object.assign(new AgentServiceError('agent_process_owned', '执行后台持有记录已变化。', 409), { lockHolderPid: current?.pid, lockHolderThreadId: current?.threadId });
          }
          const retired = stage + '-retired';
          fs.renameSync(filename, retired);
          fs.rmSync(retired, {recursive:true});
          try { publish(); } catch { throw new AgentServiceError('agent_process_owned', '执行后台已被其他入口持有。', 409); }
        } finally { fs.rmdirSync(reclaim); }
        break;
      }
    }
  } finally { if (fs.existsSync(stage)) fs.rmSync(stage, {recursive:true}); }
  return { release() {
    if (readLock(dataRoot, name)?.nonce !== value.nonce) return;
    const retired = filename + '-released-' + value.nonce;
    fs.renameSync(filename, retired); fs.rmSync(retired, {recursive:true});
  } };
}
export function readProcessRecord(dataRoot: string): ProcessRecord | undefined {
  return readPrivate<ProcessRecord>(path.join(controlRoot(dataRoot), 'instance.json'));
}
const instanceFile = (dataRoot: string, generation: string) => {
  if (!/^[a-f0-9-]{36}$/.test(generation)) throw new AgentServiceError('agent_process_identity_mismatch', '后台代次无效。', 409);
  return path.join(controlRoot(dataRoot), 'instances', generation + '.json');
};
export function writeProcessInstance(dataRoot: string, record: ProcessRecord): void {
  if (record.identity.dataRoot !== path.resolve(dataRoot)) throw new AgentServiceError('agent_process_identity_mismatch', '后台数据范围不匹配。', 409);
  writePrivate(instanceFile(dataRoot, record.identity.generation), record);
}
export function readProcessInstances(dataRoot: string): ProcessRecord[] {
  const directory = path.join(controlRoot(dataRoot), 'instances');
  const records = new Map<string, ProcessRecord>();
  if (fs.existsSync(directory)) {
    if (fs.lstatSync(directory).isSymbolicLink()) throw new AgentServiceError('agent_process_storage_unsafe', '后台实例目录来源不安全。', 409);
    for (const name of fs.readdirSync(directory)) {
      if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
      const record = readPrivate<ProcessRecord>(path.join(directory, name));
      if (!record || record.identity.dataRoot !== path.resolve(dataRoot) || name !== record.identity.generation + '.json') throw new AgentServiceError('agent_process_identity_mismatch', '后台实例登记不匹配。', 409);
      records.set(record.identity.generation, record);
    }
  }
  const current = readProcessRecord(dataRoot);
  if (current) records.set(current.identity.generation, current);
  return [...records.values()];
}
export function generationAlive(dataRoot: string, generation: string): boolean {
  return readProcessInstances(dataRoot).some(record => record.identity.generation === generation && !record.stopped && live(record.identity.pid));
}
export function removeProcessInstance(dataRoot: string, record: ProcessRecord): void {
  const filename = instanceFile(dataRoot, record.identity.generation);
  const current = readPrivate<ProcessRecord>(filename);
  if (current?.identity.instanceId === record.identity.instanceId) fs.unlinkSync(filename);
}
export function clearProcessRecord(dataRoot: string, instanceId: string): void {
  const filename = path.join(controlRoot(dataRoot), 'instance.json');
  if (readPrivate<ProcessRecord>(filename)?.identity.instanceId === instanceId) fs.unlinkSync(filename);
}
