import { updateNotes } from './release-notes.ts';
import type { updatePolicy } from './update-policy.ts';
import { createHash, createPublicKey, verify } from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { macArch } from './macos.ts';
import { distribution, type DesktopArch } from './distribution.ts';

const repo = 'BuildrAI/Buildr';
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
export function newer(a: string, b: string) {
  if (!versionPattern.test(a) || !versionPattern.test(b)) throw Error('无效桌面版本');
  const right = b.split('.').map(Number);
  return (
    (a
      .split('.')
      .map((x, i) => Number(x) - right[i])
      .find((n) => n !== 0) ?? 0) > 0
  );
}
// The existing release checker calls these helpers without an architecture.
export const zipName = (version: string, arch: DesktopArch = 'arm64') => distribution(version, arch).zip;
export function manifest(version: string, sha256: string, size: number, arch: DesktopArch = 'arm64') {
  if (
    !versionPattern.test(version) ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 1024 ** 3
  )
    throw Error('更新信息不合法');
  const { platform, zip } = distribution(version, arch);
  return { repo, platform, version, asset: zip, sha256, size };
}
export function authenticate(text: string, version: string, key: string, arch: DesktopArch = 'arm64') {
  const pub = createPublicKey(key);
  const { sha256, size, signature, ...rest } = JSON.parse(text);
  const expected = manifest(version, sha256, size, arch);
  if (
    pub.asymmetricKeyType !== 'ed25519' ||
    typeof signature !== 'string' ||
    Object.keys(rest).length !== 4 ||
    !Object.entries(rest).every(
      ([k, v]) => Object.hasOwn(expected, k) && expected[k as keyof typeof expected] === v,
    ) ||
    !verify(null, Buffer.from(JSON.stringify(expected)), pub, Buffer.from(signature, 'base64'))
  )
    throw Error('更新签名或来源无效');
  return expected;
}
async function get(url: string, ms: number, request: typeof fetch) {
  const response = await request(url, {
    signal: AbortSignal.timeout(ms),
    headers: { 'User-Agent': 'Buildr-Desktop' },
  });
  if (!response.ok || !response.body) throw Error(`GitHub 请求失败 (${response.status})`);
  if (response.url) {
    const dest = new URL(response.url);
    if (
      dest.protocol !== 'https:' ||
      ![
        'api.github.com',
        'github.com',
        'release-assets.githubusercontent.com',
        'objects.githubusercontent.com',
      ].includes(dest.hostname)
    )
      throw Error('非 GitHub 下载地址');
  }
  return response.body;
}
async function text(url: string, limit: number, request: typeof fetch) {
  const parts: Buffer[] = [];
  for await (const chunk of await get(url, 20000, request)) {
    limit -= chunk.length;
    if (limit < 0) throw Error('更新信息过大');
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts).toString('utf8');
}
const base = (version: string, arch: DesktopArch, joint = false) =>
  `https://github.com/${repo}/releases/download/${joint ? 'desktop-v' + version : distribution(version, arch).tag}/`;
export async function check(
  current: string,
  key: string,
  request = fetch,
  arch: DesktopArch = macArch(),
  cache?: ReturnType<typeof updatePolicy>,
) {
  const cached = cache?.read();
  const releases =
    cached ??
    JSON.parse(
      await text(`https://api.github.com/repos/${repo}/releases?per_page=100`, 8 * 1024 ** 2, request),
    );
  if (!Array.isArray(releases)) throw Error('无效更新列表');
  const discovery = [];
  let joint = false;
  let version = current,
    notes = '',
    complete = false;
  for (const r of releases) {
    const prefix = arch === 'x64' && r.tag_name?.startsWith('desktop-x64-v') ? 'desktop-x64-v' : 'desktop-v';
    if (r.draft || !r.tag_name?.startsWith(prefix)) continue;
    const v = r.tag_name.slice(prefix.length);
    if (!versionPattern.test(v)) continue;
    if (!cached)
      discovery.push({
        tag_name: r.tag_name,
        body: String(r.body ?? '').slice(0, 4096),
        assets: Array.isArray(r.assets) ? r.assets.map(({ name }: { name: string }) => ({ name })) : null,
      });
    if (!newer(v, version)) continue;
    const files = distribution(v, arch);
    if (!Array.isArray(r.assets)) throw Error('无法核对桌面更新文件');
    const names = new Set(r.assets.map((asset: { name: string }) => asset.name));
    if (!names.has(files.manifest) && !names.has(files.zip)) continue;
    complete = names.has(files.manifest) && names.has(files.zip);
    joint = prefix === 'desktop-v';
    version = v;
    notes = updateNotes(String(r.body ?? ''));
  }
  if (version === current) {
    if (!cached) cache?.write(discovery);
    return null;
  }
  if (!complete) throw Error('桌面更新文件不完整');
  const url = base(version, arch, joint) + distribution(version, arch).manifest;
  const item = authenticate(await text(url, 8192, request), version, key, arch);
  if (!cached) cache?.write(discovery);
  return { ...item, notes, joint };
}
export async function download(
  item: ReturnType<typeof manifest> & { joint?: boolean },
  file: string,
  progress: (fraction: number) => void,
  request = fetch,
  arch: DesktopArch = macArch(),
) {
  const expected = manifest(item.version, item.sha256, item.size, arch);
  if (item.platform !== expected.platform || item.asset !== expected.asset) throw Error('更新包架构不匹配');
  const body = await get(base(item.version, arch, item.joint) + expected.asset, 900000, request);
  const hash = createHash('sha256');
  let total = 0;
  await pipeline(
    Readable.from(
      (async function* () {
        for await (const chunk of body) {
          total += chunk.length;
          if (total > item.size) throw Error('更新包超过声明大小');
          hash.update(chunk);
          progress(total / item.size);
          yield chunk;
        }
      })(),
    ),
    fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }),
  );
  if (total !== item.size || hash.digest('hex') !== item.sha256) throw Error('更新包不完整或已损坏');
}
