import { updateNotes } from './release-notes.ts';
import { UpdateLimit, type DiscoveryEntry, type DiscoverySource, type updatePolicy } from './update-policy.ts';
import { createHash, createPublicKey, verify } from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { macArch } from './macos.ts';
import { distribution, type DesktopArch } from './distribution.ts';

const repo = 'BuildrAI/Buildr';
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const desktopTagPattern = /^desktop-(?:x64-)?v(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const atomUrl = `https://github.com/${repo}/releases.atom`;
const apiUrl = `https://api.github.com/repos/${repo}/releases?per_page=100`;
const assetsUrl = (tag: string) => `https://github.com/${repo}/releases/expanded_assets/${tag}`;
const maxAtomEntries = 10;
const maxHtmlBytes = 2 * 1024 ** 2;
const maxApiBytes = 8 * 1024 ** 2;
const maxManifestBytes = 8192;

export type DiscoveryTrace = (source: 'cache' | 'atom' | 'atom-304' | 'api' | 'api-304', candidate: string) => void;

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
class InvalidOriginError extends Error {}

function checkOrigin(url: string) {
  if (!url) return;
  const dest = new URL(url);
  if (
    dest.protocol !== 'https:' ||
    ![
      'api.github.com',
      'github.com',
      'release-assets.githubusercontent.com',
      'objects.githubusercontent.com',
    ].includes(dest.hostname)
  )
    throw new InvalidOriginError('非 GitHub 下载地址');
}
async function fetchResponse(
  url: string,
  ms: number,
  request: typeof fetch,
  extraHeaders?: Record<string, string>,
) {
  const response = await request(url, {
    signal: AbortSignal.timeout(ms),
    headers: { 'User-Agent': 'Buildr-Desktop', ...extraHeaders },
  });
  checkOrigin(response.url);
  return response;
}
async function readBody(response: Response, limit: number) {
  if (!response.ok || !response.body) throw Error(`GitHub 请求失败 (${response.status})`);
  const parts: Buffer[] = [];
  for await (const chunk of response.body) {
    limit -= chunk.length;
    if (limit < 0) throw Error('更新信息过大');
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts).toString('utf8');
}
async function get(url: string, ms: number, request: typeof fetch) {
  const response = await fetchResponse(url, ms, request);
  if (!response.ok || !response.body) throw Error(`GitHub 请求失败 (${response.status})`);
  return response.body;
}
async function text(url: string, limit: number, request: typeof fetch) {
  return readBody(await fetchResponse(url, 20000, request), limit);
}
const base = (version: string, arch: DesktopArch, joint = false) =>
  `https://github.com/${repo}/releases/download/${joint ? 'desktop-v' + version : distribution(version, arch).tag}/`;

function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|quot|apos|amp);/g, (match, code: string) => {
    switch (code) {
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      case 'amp':
        return '&';
      default: {
        const value = code.startsWith('#x') ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        if (!Number.isSafeInteger(value) || value < 0 || value > 0x10ffff) return match;
        return String.fromCodePoint(value);
      }
    }
  });
}

function atomNotesToMarkdown(raw: string): string {
  const html = decodeEntities(raw);
  const cutoff = html.search(/<h[1-6][^>]*>[^<]*安装与校验/i);
  const section = cutoff >= 0 ? html.slice(0, cutoff) : html;
  const bullets = [...section.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((match) =>
    '- ' + decodeEntities(match[1].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim(),
  );
  if (bullets.length) return bullets.join('\n').slice(0, 4096);
  return decodeEntities(section.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 4096);
}

export function parseAtomReleases(xml: string): { entryCount: number; entries: DiscoveryEntry[] } {
  if (!/<feed[\s>]/.test(xml) || !xml.includes('</feed>')) throw Error('无效更新订阅');
  const blocks = [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)];
  const entries: DiscoveryEntry[] = [];
  for (const [, block] of blocks) {
    const linkMatch = block.match(
      /<link\b[^>]*\bhref=["']https:\/\/github\.com\/BuildrAI\/Buildr\/releases\/tag\/([^"'<>]+)["']/i,
    );
    if (!linkMatch) continue;
    const tag = decodeEntities(linkMatch[1]);
    if (!desktopTagPattern.test(tag)) continue;
    const contentMatch = block.match(/<content\b([^>]*)>([\s\S]*?)<\/content>/i);
    const body = contentMatch ? atomNotesToMarkdown(contentMatch[2]) : '';
    entries.push({ tag_name: tag, body, assets: null });
  }
  return { entryCount: blocks.length, entries };
}

export function parseExpandedAssets(html: string, tag: string): Array<{ name: string }> {
  if (!desktopTagPattern.test(tag)) throw Error('无效更新标签');
  const escapedTag = tag.replace(/\./g, '\\.');
  const pattern = new RegExp(
    `href=["'](?:https://github\\.com)?/BuildrAI/Buildr/releases/download/${escapedTag}/([A-Za-z0-9._-]+)["']`,
    'g',
  );
  const names = new Set<string>();
  for (const match of html.matchAll(pattern)) {
    const name = match[1];
    if (name && name !== '.' && name !== '..' && !name.includes('..')) names.add(name);
  }
  return [...names].map((name) => ({ name }));
}

function tagVersion(tag: string, arch: DesktopArch): { version: string; joint: boolean } | null {
  const prefix = arch === 'x64' && tag.startsWith('desktop-x64-v') ? 'desktop-x64-v' : 'desktop-v';
  if (!tag.startsWith(prefix)) return null;
  const version = tag.slice(prefix.length);
  if (!versionPattern.test(version)) return null;
  return { version, joint: prefix === 'desktop-v' };
}

type SelectedUpdate = {
  version: string;
  notes: string;
  joint: boolean;
  complete: boolean;
};

class IncompleteUpdateError extends Error {}

function pickFromList(
  releases: DiscoveryEntry[],
  current: string,
  arch: DesktopArch,
  collect: boolean,
): { selected: SelectedUpdate | null; discovery: DiscoveryEntry[] } {
  const discovery: DiscoveryEntry[] = [];
  let joint = false;
  let version = current;
  let notes = '';
  let complete = false;
  for (const r of releases) {
    if ((r as { draft?: boolean }).draft || typeof r.tag_name !== 'string') continue;
    const parsed = tagVersion(r.tag_name, arch);
    if (!parsed) continue;
    if (collect) {
      discovery.push({
        tag_name: r.tag_name,
        body: String(r.body ?? '').slice(0, 4096),
        assets: Array.isArray(r.assets) ? r.assets.map(({ name }: { name: string }) => ({ name })) : null,
      });
    }
    if (!newer(parsed.version, version)) continue;
    const files = distribution(parsed.version, arch);
    if (!Array.isArray(r.assets)) throw Error('无法核对桌面更新文件');
    const names = new Set(r.assets.map((asset: { name: string }) => asset.name));
    if (!names.has(files.manifest) && !names.has(files.zip)) continue;
    complete = names.has(files.manifest) && names.has(files.zip);
    joint = parsed.joint;
    version = parsed.version;
    notes = updateNotes(String(r.body ?? ''));
  }
  return {
    selected: version === current ? null : { version, notes, joint, complete },
    discovery,
  };
}

async function resolveAtomList(
  entries: DiscoveryEntry[],
  current: string,
  arch: DesktopArch,
  request: typeof fetch,
  fetchMissingAssets: boolean,
): Promise<{ selected: SelectedUpdate | null; list: DiscoveryEntry[]; matchedAnyTag: boolean; assetsUnavailable: boolean }> {
  const updated = entries.map((entry) => ({ ...entry }));
  const matched = updated
    .map((entry, index) => ({ entry, index, parsed: tagVersion(entry.tag_name, arch) }))
    .filter((item): item is { entry: DiscoveryEntry; index: number; parsed: { version: string; joint: boolean } } =>
      Boolean(item.parsed),
    );
  const candidates = matched
    .filter((item) => newer(item.parsed.version, current))
    .sort((a, b) => (newer(a.parsed.version, b.parsed.version) ? -1 : newer(b.parsed.version, a.parsed.version) ? 1 : 0));

  for (const candidate of candidates) {
    let assets = candidate.entry.assets;
    if (!Array.isArray(assets)) {
      if (!fetchMissingAssets) {
        return { selected: null, list: updated, matchedAnyTag: matched.length > 0, assetsUnavailable: true };
      }
      const html = await text(assetsUrl(candidate.entry.tag_name), maxHtmlBytes, request);
      assets = parseExpandedAssets(html, candidate.entry.tag_name);
      if (!assets.length) {
        return { selected: null, list: updated, matchedAnyTag: matched.length > 0, assetsUnavailable: true };
      }
      updated[candidate.index] = { ...candidate.entry, assets };
    }
    const files = distribution(candidate.parsed.version, arch);
    const names = new Set(assets.map((asset) => asset.name));
    if (!names.has(files.manifest) && !names.has(files.zip)) continue;
    const complete = names.has(files.manifest) && names.has(files.zip);
    if (!complete) throw new IncompleteUpdateError('桌面更新文件不完整');
    return {
      selected: {
        version: candidate.parsed.version,
        notes: updateNotes(String(candidate.entry.body ?? '')),
        joint: candidate.parsed.joint,
        complete: true,
      },
      list: updated,
      matchedAnyTag: true,
      assetsUnavailable: false,
    };
  }
  return { selected: null, list: updated, matchedAnyTag: matched.length > 0, assetsUnavailable: false };
}

async function finishUpdate(
  selected: SelectedUpdate | null,
  key: string,
  request: typeof fetch,
  arch: DesktopArch,
  onPersist: () => void,
) {
  if (!selected) {
    onPersist();
    return null;
  }
  if (!selected.complete) throw new IncompleteUpdateError('桌面更新文件不完整');
  const url = base(selected.version, arch, selected.joint) + distribution(selected.version, arch).manifest;
  const item = authenticate(await text(url, maxManifestBytes, request), selected.version, key, arch);
  onPersist();
  return { ...item, notes: selected.notes, joint: selected.joint };
}

export async function check(
  current: string,
  key: string,
  request = fetch,
  arch: DesktopArch = macArch(),
  cache?: ReturnType<typeof updatePolicy>,
  trace?: DiscoveryTrace,
) {
  const cached = cache?.read();
  if (cached) {
    if (cached.source === 'atom') {
      const resolved = await resolveAtomList(cached.list, current, arch, request, false);
      if (!resolved.assetsUnavailable) {
        trace?.('cache', resolved.selected?.version ?? 'none');
        return finishUpdate(resolved.selected, key, request, arch, () => {});
      }
    } else {
      const { selected } = pickFromList(cached.list, current, arch, false);
      trace?.('cache', selected?.version ?? 'none');
      return finishUpdate(selected, key, request, arch, () => {});
    }
  }

  let atomOutcome:
    | { selected: SelectedUpdate | null; sourceLabel: 'atom' | 'atom-304'; persist: () => void }
    | undefined;
  let atomError: unknown;
  try {
    const staleAtom = cache?.stale('atom');
    const atomRes = await fetchResponse(
      atomUrl,
      20000,
      request,
      staleAtom?.etag ? { 'If-None-Match': staleAtom.etag } : undefined,
    );
    const used304 = atomRes.status === 304 && Boolean(staleAtom);
    const etag = atomRes.headers.get('etag') ?? (used304 ? staleAtom?.etag : undefined);
    let parsed: { entryCount: number; entries: DiscoveryEntry[] };
    if (used304 && staleAtom) {
      parsed = { entryCount: staleAtom.full === false ? 0 : maxAtomEntries, entries: staleAtom.list };
    } else {
      parsed = parseAtomReleases(await readBody(atomRes, maxHtmlBytes));
    }
    const atomFull = parsed.entryCount >= maxAtomEntries;
    const resolved = await resolveAtomList(parsed.entries, current, arch, request, true);
    const hasCurrentOrOlderMatch = parsed.entries.some((entry) => {
      const info = tagVersion(entry.tag_name, arch);
      return info && !newer(info.version, current);
    });
    const conclusive =
      !resolved.assetsUnavailable &&
      (Boolean(resolved.selected) ||
        !atomFull ||
        hasCurrentOrOlderMatch);
    if (conclusive) {
      atomOutcome = {
        selected: resolved.selected,
        sourceLabel: used304 ? 'atom-304' : 'atom',
        persist: () => {
          if (used304 && resolved.list.every((entry, idx) => entry === staleAtom?.list[idx])) {
            cache?.touch('atom', etag);
          } else {
            cache?.write(resolved.list, 'atom', etag, atomFull);
          }
        },
      };
    }
  } catch (error) {
    if (error instanceof IncompleteUpdateError || error instanceof UpdateLimit || error instanceof InvalidOriginError)
      throw error;
    atomError = error;
  }

  if (atomOutcome) {
    trace?.(atomOutcome.sourceLabel, atomOutcome.selected?.version ?? 'none');
    return await finishUpdate(atomOutcome.selected, key, request, arch, atomOutcome.persist);
  }

  try {
    const staleApi = cache?.stale('api');
    const apiRes = await fetchResponse(
      apiUrl,
      20000,
      request,
      staleApi?.etag ? { 'If-None-Match': staleApi.etag } : undefined,
    );
    const used304 = apiRes.status === 304 && Boolean(staleApi);
    const etag = apiRes.headers.get('etag') ?? (used304 ? staleApi?.etag : undefined);
    const releases = used304 && staleApi ? staleApi.list : JSON.parse(await readBody(apiRes, maxApiBytes));
    if (!Array.isArray(releases)) throw Error('无效更新列表');
    const { selected, discovery } = pickFromList(releases, current, arch, !used304);
    trace?.(used304 ? 'api-304' : 'api', selected?.version ?? 'none');
    return await finishUpdate(selected, key, request, arch, () => {
      if (used304) cache?.touch('api', etag);
      else cache?.write(discovery, 'api', etag);
    });
  } catch (apiError) {
    if (atomError instanceof UpdateLimit && !(apiError instanceof UpdateLimit)) throw atomError;
    throw apiError;
  }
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
