import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';

export type Shell = {
  pid: number;
  generation: string;
  buildId: string;
  executable: string;
  data: string;
  electron: string;
  ready: boolean;
  request?: string;
  deferred?: string;
};
export type Request = {generation: string; id: string; buildId: string; expires: number};

export function read<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}
export function write(file: string, value: unknown) {
  const temp = `${file}.${randomUUID()}`;
  fs.writeFileSync(temp, JSON.stringify(value), {mode: 0o600, flag: 'wx'});
  fs.renameSync(temp, file);
}

export function requestMatches(request: Request | undefined, shell: Shell, installed: string) {
  return (
    request &&
    request.generation === shell.generation &&
    request.buildId === installed &&
    request.expires > Date.now() &&
    /^[a-f0-9-]{36}$/.test(request.id)
  );
}

// Called only by the synchronous, detached bootstrap runner, never on Electron's event loop.
export function reconcile(
  root: string,
  target: string,
  data: string,
  node: string,
  processes = () => execFileSync('/bin/ps', ['-axo', 'pid=,comm='], {encoding: 'utf8'}),
  wait: () => void = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150),
) {
  const dir = path.join(root, '.dev');
  const executable = path.join(target, 'Contents/MacOS/Buildr Dev');
  const config = read<{root: string; node: string; electron: string; buildId: string}>(
    path.join(target, 'Contents/Resources/app/dev.json'),
  );
  const buildId = read<{buildId: string}>(path.join(dir, 'inputs.json'))?.buildId;
  const receipt = path.join(dir, 'running.json');
  const old = read<Shell>(receipt);
  const deferred = (reason: string) => ({status: 'deferred', reason});
  if (
    !config ||
    config.root !== root ||
    config.node !== node ||
    config.buildId !== buildId ||
    !buildId ||
    !/^[a-f0-9]{64}$/.test(buildId)
  )
    return deferred('binding');
  const pids = () =>
    processes()
      .split('\n')
      .flatMap((line) => {
        const row = /^\s*(\d+)\s+(.+)$/.exec(line);
        return row && row[2] === executable ? [Number(row[1])] : [];
      });
  const live = pids();
  if (!live.length) return {status: 'not-running'};
  if (
    live.length !== 1 ||
    !old ||
    old.pid !== live[0] ||
    old.executable !== executable ||
    old.data !== data ||
    !old.generation
  )
    return deferred('unconfirmed-owner-or-legacy');
  if (old.buildId === buildId && old.electron === config.electron)
    return old.ready ? {status: 'current'} : deferred('not-ready');
  const file = path.join(dir, 'restart.json');
  const prior = read<Request>(file);
  if (prior && prior.expires > Date.now()) return deferred('pending');
  const request: Request = {generation: old.generation, id: randomUUID(), buildId, expires: Date.now() + 12000};
  write(file, request);
  while (Date.now() < request.expires + 15000) {
    wait();
    const next = read<Shell>(receipt);
    if (!next || next.request !== request.id) continue;
    if (next.generation === old.generation && next.deferred) return deferred(next.deferred);
    if (!next.generation || next.generation === old.generation || !next.ready) continue;
    const current = pids();
    if (
      next.pid !== old.pid &&
      next.executable === executable &&
      next.data === data &&
      next.buildId === buildId &&
      next.electron === config.electron &&
      current.length === 1 &&
      current[0] === next.pid
    )
      return {status: 'restarted', pid: next.pid};
    return deferred('replacement-mismatch');
  }
  return deferred('unconfirmed');
}
