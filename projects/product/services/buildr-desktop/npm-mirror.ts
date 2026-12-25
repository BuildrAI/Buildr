import { spawnSync } from 'node:child_process';
import { readFileSync, writeSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

const official = 'https://registry.npmjs.org';
const mirror = 'https://registry.npmmirror.com';
const allowed = new Set([mirror, 'https://cdn.npmmirror.com']);
type Package = { resolved?: string; integrity?: string; os?: string[]; cpu?: string[]; optional?: boolean };
type Tarball = { url: string; integrity: string };
const emit = (value: object) => writeSync(3, JSON.stringify(value) + '\n');
export function eligible(
  p: Package,
  omitOptional = false,
): p is Package & { resolved: string; integrity: string } {
  const matches = (list: string[] | undefined, value: string) =>
    !list || (!list.includes('!' + value) && (list.includes(value) || list.every((v) => v.startsWith('!'))));
  return (
    !(omitOptional && p.optional) &&
    matches(p.os, process.platform) &&
    matches(p.cpu, process.arch) &&
    !!p.resolved &&
    /^https:\/\/registry\.npmjs\.org\/[a-zA-Z0-9@._%/-]+\/-\/[a-zA-Z0-9._-]+\.tgz$/.test(p.resolved) &&
    !!p.integrity &&
    /^sha512-[A-Za-z0-9+/]{86}==$/.test(p.integrity)
  );
}
export async function request(url: string, signal: AbortSignal, range = false, fetcher = fetch) {
  const origin = new URL(url).origin;
  for (let i = 0; i < 4; i++) {
    const u = new URL(url);
    if (u.username || u.password || !(origin === official ? u.origin === official : allowed.has(u.origin)))
      throw Error('source');
    const r = await fetcher(u, {
      signal,
      redirect: 'manual',
      headers: { 'Accept-Encoding': 'identity', ...(range ? { Range: 'bytes=0-65535' } : {}) },
    });
    if (r.status === (range ? 206 : 200) && r.body) return r;
    await r.body?.cancel();
    const next = r.headers.get('location');
    if (!next || ![301, 302, 303, 307, 308].includes(r.status)) throw Error('unavailable');
    url = new URL(next, u).href;
  }
  throw Error('redirect');
}
async function probe(url: string, signal: AbortSignal) {
  const response = await request(url, AbortSignal.any([signal, AbortSignal.timeout(4000)]), true);
  const total = Number(response.headers.get('content-range')?.match(/^bytes 0-\d+\/(\d+)$/)?.[1]);
  let bytes = 0;
  for await (const chunk of response.body!) {
    bytes += chunk.length;
    if (bytes >= 65536) break;
  }
  if (!total || bytes !== Math.min(total, 65536)) throw Error('sample');
  return { url, total };
}
export async function preferMirror(url: string, sample = probe) {
  const controller = new AbortController();
  try {
    const first = await Promise.any([
      sample(url, controller.signal),
      sample(url.replace(official, mirror), controller.signal),
    ]);
    return first.url.startsWith(mirror + '/') ? first.total : 0;
  } catch {
    return 0;
  } finally {
    controller.abort();
  }
}
export async function cachePackage(
  entry: Tarball,
  cache: string,
  cli: string,
  known: number,
  report = emit,
  fetcher = fetch,
) {
  const cacache = createRequire(cli)('cacache');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const url = entry.url.replace(official, mirror);
    const response = await request(url, controller.signal, false, fetcher);
    const total = Number(response.headers.get('content-length')) || known;
    const file = entry.url.split('/').at(-1)!;
    let received = 0,
      last = 0;
    const notify = () => report({ file, received, total, mirror: true });
    async function* chunks() {
      for await (const chunk of response.body!) {
        timeout.refresh();
        received += chunk.length;
        if (received > 1024 ** 3) throw Error('size');
        if (performance.now() - last > 750 || !last) {
          last = performance.now();
          notify();
        }
        yield chunk;
      }
    }
    await pipeline(
      chunks(),
      cacache.put.stream(path.join(cache, '_cacache'), 'desktop:' + entry.integrity, {
        integrity: entry.integrity,
      }),
    );
    notify();
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

// Resolve only against npm. npm ci reads verified content by digest, fetching misses from the original URL.
export async function install() {
  const [cli, mode, ...args] = process.argv.slice(2);
  const root = args[args.indexOf('--prefix') + 1];
  const run = (argv: string[]) => {
    const child = spawnSync(
      process.execPath,
      ['--require', path.join(path.dirname(process.argv[1]), 'npm-progress.cjs'), cli, ...argv],
      { cwd: root, stdio: ['ignore', 'inherit', 'inherit', 3] },
    );
    if (child.status !== 0) process.exit(child.status ?? 1);
  };
  if (mode === 'official') {
    run(args);
    return;
  }
  emit({ stage: 'resolve' });
  run([...args, '--package-lock-only', '--ignore-scripts']);
  const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const packages = new Map<string, Tarball>();
  for (const p of Object.values<Package>(lock.packages))
    if (eligible(p, args.includes('--omit=optional')))
      packages.set(p.integrity, { url: p.resolved, integrity: p.integrity });
  const entries = [...packages.values()].sort(
    (a, b) => Number(b.url.includes(process.arch)) - Number(a.url.includes(process.arch)),
  );
  if (entries.length) {
    emit({ stage: mode === 'auto' ? 'probe' : 'mirror' });
    const size = mode === 'auto' ? await preferMirror(entries[0].url) : 0;
    if (mode === 'mirror' || size) {
      for (const item of entries) {
        try {
          await cachePackage(item, process.env.npm_config_cache!, cli, item === entries[0] ? size : 0);
        } catch {
          emit({ stage: 'fallback' });
          break;
        }
      }
    } else emit({ stage: 'official' });
  }
  emit({ stage: 'verify' });
  run([
    'ci',
    '--prefix',
    root,
    '--prefer-offline',
    '--no-audit',
    '--no-fund',
    '--registry=' + official + '/',
    ...(args.includes('--omit=optional') ? ['--omit=optional'] : []),
  ]);
}
