import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from '../../../infrastructure/process.ts';
import type { DeliveryTask } from '../domain/goal-delivery.ts';

export const desktopPlatforms = ['darwin-arm64', 'darwin-x64', 'win32-x64'];
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const digest = /^[0-9a-f]{64}$/;
const oid = /^[0-9a-f]{40}$/;
export type Publication = {
  version: string;
  tag: string;
  commit: string;
  payload: string;
  publishedAt: string;
  assets: Record<string, string>;
  inputs: Record<string, string>;
  identity: string;
};

// Only consume the private post-readback journal, never a tracked project file,
// model-supplied artifact claims, local HEAD, or a tag by itself.
export function parsePublication(bytes: string, file: string): Publication | undefined {
  const r = JSON.parse(bytes);
  if (
    r?.schema !== 'buildr.desktop-readback/v1' ||
    r.repo !== 'BuildrAI/Buildr' ||
    !/^\d+\.\d+\.\d+$/.test(r.version) ||
    r.tag !== `desktop-v${r.version}` ||
    file !== r.tag + '.json' ||
    !oid.test(r.commit) ||
    !/^sha256-[0-9a-f]{64}$/.test(r.payload) ||
    !Number.isFinite(Date.parse(r.publishedAt)) ||
    r.prerelease !== true ||
    r.draft !== false ||
    r.verified !== true ||
    JSON.stringify(r.platforms) !== JSON.stringify(desktopPlatforms)
  )
    return;
  const prefix = `Buildr-${r.version}-`;
  const names = ['arm64.dmg', 'arm64.zip', 'x64.dmg', 'x64.zip', 'windows-x64-Setup.exe'].map((n) => prefix + n);
  for (const suffix of ['', '-x64', '-windows-x64']) names.push('SHA256SUMS' + suffix, `desktop-update${suffix}.json`);
  if (
    !r.assets ||
    Object.keys(r.assets).length !== names.length ||
    !names.every((n) => digest.test(r.assets[n])) ||
    !r.inputs ||
    !Object.keys(r.inputs).length ||
    Object.entries(r.inputs).some(
      ([key, value]) =>
        !key.startsWith('projects/product/services/') || typeof value !== 'string' || !digest.test(value),
    )
  )
    return;
  return { ...r, identity: sha(bytes) };
}

export function desktopRepository(root: string) {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const deadline = Date.now() + 5000;
  function git(args: string[], allowAbsent = false) {
    if (Date.now() >= deadline) throw Error('制包提交核查超时');
    const result = spawnSync(
      'git',
      ['--no-optional-locks', '--no-replace-objects', '--literal-pathspecs', '-C', root, ...args],
      {
        env: { ...environment, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
        timeout: Math.max(1, deadline - Date.now()),
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      },
    );
    if (!result.error && allowAbsent && result.status === 1) return null;
    if (result.error || result.status !== 0) throw Error('无法核对本地制包提交');
    return result.stdout;
  }
  const text = (...args: string[]) => git(args)!.toString().trimEnd();
  const [top, common] = text('rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir').split('\n');
  if (
    fs.realpathSync(top) !== fs.realpathSync(root) ||
    !/^(https:\/\/github\.com\/|git@github\.com:)BuildrAI\/Buildr(?:\.git)?$/.test(text('remote', 'get-url', 'origin'))
  )
    return;
  const admin = fs.realpathSync(common);
  const directory = path.join(admin, 'buildr', 'desktop-readbacks');
  const repositoryId = `sha256-${sha(admin)}`;
  function latest() {
    if (!fs.existsSync(directory) || fs.realpathSync(directory) !== directory) return;
    let found: Publication | undefined;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !/^desktop-v\d+\.\d+\.\d+\.json$/.test(entry.name)) continue;
      try {
        const file = path.join(directory, entry.name);
        if (fs.statSync(file).size > 16 * 1024 * 1024) continue;
        const record = parsePublication(fs.readFileSync(file, 'utf8'), entry.name);
        if (record && (!found || Date.parse(record.publishedAt) > Date.parse(found.publishedAt))) found = record;
      } catch {
        /* One incomplete journal entry cannot authorize a transition. */
      }
    }
    return found;
  }
  function gaps(record: Publication, tasks: DeliveryTask[]) {
    const missing: string[] = [];
    const tag = text('tag', '--list', record.tag);
    if (tag && text('rev-parse', `refs/tags/${record.tag}^{commit}`) !== record.commit)
      throw Error('本地标签与回读提交不符');
    if (text('rev-parse', '--verify', record.commit + '^{commit}') !== record.commit) throw Error('无法取得制包对象');
    const commits = new Set<string>();
    for (const task of tasks) {
      if (!task.complete || !task.commits.length) throw Error('任务提交范围待核对');
      for (const c of task.commits) {
        if (c.repositoryId !== repositoryId || !oid.test(c.hash)) throw Error('任务提交来源不匹配');
        if (!git(['merge-base', '--is-ancestor', c.hash, record.commit], true))
          missing.push(`未包含 ${task.taskId} ${c.hash.slice(0, 12)}`);
        else commits.add(c.hash);
      }
    }
    if (missing.length) return missing;
    // Walk task commits in ancestry order, not author dates. Compare the final
    // intended blob for EVERY product path, including files since removed.
    const files = new Map<string, string>();
    const order = text('rev-list', '--topo-order', '--reverse', record.commit).split('\n');
    for (const commit of order) {
      if (!commits.has(commit)) continue;
      const rows = text(
        'diff-tree',
        '--root',
        '--no-commit-id',
        '--no-renames',
        '--raw',
        '--no-abbrev',
        '-r',
        '-z',
        commit,
      ).split('\0');
      if (!rows[0]) throw Error('无法证明合并或空提交的内容');
      for (let i = 0; i + 1 < rows.length; i += 2) {
        const name = rows[i + 1]!;
        // Governance, verification and activation mirrors are not runtime files.
        if (
          /^(?:projects\/product\/(?:openspec|knowledge)\/|skills\/|\.github\/)/.test(name) ||
          /\/(?:test|tests)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/.test(name)
        )
          continue;
        const blob = rows[i]!.split(' ')[3];
        if (!blob || !oid.test(blob)) throw Error('无法核对变更内容');
        files.set(name, blob);
      }
    }
    if (!files.size) throw Error('没有可验证的制包输入');
    for (const [name, blob] of files) {
      const row = text('ls-tree', '-z', record.commit, '--', name);
      const deleted = /^0+$/.test(blob);
      if (deleted ? !!row : !row.startsWith('100') || !row.includes(` blob ${blob}\t`)) {
        missing.push(`已撤销或内容已变化：${name}`);
      } else if (
        deleted ? Object.hasOwn(record.inputs, name) : record.inputs[name] !== sha(git(['cat-file', 'blob', blob])!)
      ) {
        missing.push(`未核实入包：${name}`);
      }
    }
    return missing;
  }
  return { latest, gaps, repositoryId };
}
