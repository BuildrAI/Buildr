import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from '../../../infrastructure/process.ts';
import type { DeliveryTask } from '../domain/goal-delivery.ts';

const sha = (data: string) => createHash('sha256').update(data).digest('hex');
const oid = /^[0-9a-f]{40}$/;
export type Publication = {
  version: string;
  method: string;
  tag: string;
  commit: string;
  publishedAt: string;
  platforms: string[];
  evidence: string;
  identity: string;
};

// Providers verify the deployment in their own environment. Consume only
// repository-local receipts, never a tracked file or a path supplied in chat.
export function parsePublication(bytes: string, file: string, repositoryId: string): Publication | undefined {
  const r = JSON.parse(bytes);
  const valid = (s: unknown, max = 256) => typeof s === 'string' && s.trim() && s.length <= max;
  if (r?.schema !== 'buildr.delivery-event/v1' || r.repositoryId !== repositoryId || r.verified !== true ||
      !valid(r.method) || !valid(r.version) || !valid(r.tag) || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(r.tag) || file !== r.tag + '.json' ||
      !oid.test(r.commit) || !valid(r.publishedAt) || !Number.isFinite(Date.parse(r.publishedAt)) ||
      !valid(r.evidence, 4000) || !Array.isArray(r.platforms) || r.platforms.length > 24 ||
      !r.platforms.every((name: unknown) => valid(name))) return;
  const { version, method, tag, commit, publishedAt, platforms, evidence } = r;
  return { version, method, tag, commit, publishedAt, platforms, evidence, identity: sha(bytes) };
}

export function deliveryRepository(root: string) {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const deadline = Date.now() + 5000;
  function git(args: string[], allowAbsent = false) {
    if (Date.now() >= deadline) throw Error('交付提交核查超时');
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
    if (result.error || result.status !== 0) throw Error('无法核对本地交付提交');
    return result.stdout;
  }
  const text = (...args: string[]) => git(args)!.toString().trimEnd();
  const [top, common] = text('rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir').split('\n');
  if (fs.realpathSync(top) !== fs.realpathSync(root)) return;
  const admin = fs.realpathSync(common);
  const directory = path.join(admin, 'buildr', 'delivery-events');
  const repositoryId = `sha256-${sha(admin)}`;
  function latest() {
    if (!fs.existsSync(directory) || fs.realpathSync(directory) !== directory) return;
    let found: Publication | undefined;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      try {
        const file = path.join(directory, entry.name);
        if (fs.statSync(file).size > 64 * 1024) continue;
        const record = parsePublication(fs.readFileSync(file, 'utf8'), entry.name, repositoryId);
        if (record && (!found || Date.parse(record.publishedAt) > Date.parse(found.publishedAt))) found = record;
      } catch {
        /* One incomplete journal entry cannot authorize a transition. */
      }
    }
    return found;
  }
  function classifyInclusion(record: Pick<Publication, 'tag' | 'commit'>, tasks: DeliveryTask[]): 'included' | 'partial' | 'excluded' | 'unknown' {
    try {
      const tag = text('tag', '--list', '--', record.tag);
      if (tag && text('rev-parse', `refs/tags/${record.tag}^{commit}`) !== record.commit) return 'unknown';
      if (text('rev-parse', '--verify', record.commit + '^{commit}') !== record.commit) return 'unknown';
      let includedCount = 0;
      let missingCount = 0;
      for (const task of tasks) {
        if (!task.complete || !task.commits.length) return 'unknown';
        for (const c of task.commits) {
          if (c.repositoryId !== repositoryId || !oid.test(c.hash)) return 'unknown';
          if (git(['merge-base', '--is-ancestor', c.hash, record.commit], true)) includedCount++;
          else missingCount++;
        }
      }
      if (!includedCount && !missingCount) return 'unknown';
      if (!missingCount) return 'included';
      return includedCount > 0 ? 'partial' : 'excluded';
    } catch {
      return 'unknown';
    }
  }
  function history(record: Pick<Publication, 'tag' | 'commit'>, tasks: DeliveryTask[]) {
    const missing: string[] = [];
    const tag = text('tag', '--list', '--', record.tag);
    if (tag && text('rev-parse', `refs/tags/${record.tag}^{commit}`) !== record.commit)
      throw Error('本地标签与回读提交不符');
    if (text('rev-parse', '--verify', record.commit + '^{commit}') !== record.commit) throw Error('无法取得交付对象');
    const commits = new Set<string>();
    for (const task of tasks) {
      if (!task.complete) throw Error(`关联任务「${task.taskId}」提交范围尚不完整`);
      if (!task.commits.length) throw Error(`关联任务「${task.taskId}」缺少提交记录（未找到 Buildr-Task 尾注或唯一关联 OpenSpec 变更提交）`);
      for (const c of task.commits) {
        if (c.repositoryId !== repositoryId || !oid.test(c.hash)) throw Error(`关联任务「${task.taskId}」提交来源不匹配`);
        if (!git(['merge-base', '--is-ancestor', c.hash, record.commit], true))
          missing.push(`未包含 ${task.taskId} ${c.hash.slice(0, 12)}`);
        else commits.add(c.hash);
      }
    }
    if (missing.length) return { missing, includedCount: commits.size };
    // Walk only the frozen publication. Later changes (including reverts) are
    // evidence for the agent, not a verdict about the task's functionality.
    const pending = new Set(commits);
    const entries: { hash: string; subject: string; task: boolean; references?: string[] }[] = [];
    let omitted = 0;
    // Preserve explicit references to task commits even outside the recent
    // summary window (e.g. git revert). Never send arbitrary commit bodies.
    const rows = text('log', '--no-show-signature', '--topo-order', '-z', '--format=%H%x00%s%x00%b', record.commit).split('\0');
    for (let i = 0; i + 2 < rows.length && pending.size; i += 3) {
      const hash = rows[i]!;
      const task = pending.delete(hash);
      const subject = rows[i + 1]!;
      const references = [...commits].filter(id => subject.includes(id) || rows[i + 2]!.includes(id));
      if (task || references.length || entries.length < 80)
        entries.push({ hash, subject: subject.slice(0, 240), task, references: references.length ? references : undefined });
      else omitted++;
    }
    if (pending.size) throw Error('任务提交历史不完整');
    return { missing, includedCount: commits.size, entries, omitted };
  }
  return { latest, history, classifyInclusion, repositoryId };
}
