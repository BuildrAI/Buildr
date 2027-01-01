import fs from 'node:fs';
import { atomicWriteJson } from '../../../infrastructure/filesystem/atomic-files.ts';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { assistantStore } from '../persistence/assistant-store.ts';
import { planStore } from '../persistence/plan-store.ts';
import { requireThat, type AssistantPort } from './assistant-contract.ts';
import { workTaskId } from './development-workbench.ts';
import { botAssets } from './bot-workspace.ts';

const stat = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false });
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const changed = '删除范围已变化，请重新预览。';
function inventory(root: string) {
  const entries: { file: string; identity: string; directory: boolean; extra: boolean }[] = [];
  const base = stat(root);
  requireThat(!base || base.isDirectory(), '助手目录无法核实。', 409);
  function walk(dir: string) {
    for (const name of fs.readdirSync(path.join(root, dir)).sort()) {
      const file = path.join(dir, name),
        absolute = path.join(root, file),
        info = fs.lstatSync(absolute);
      requireThat(
        info.dev === base!.dev && name !== '.git' && (info.isDirectory() || (info.isFile() && info.nlink === 1)),
        `请先移出代码库、链接或特殊文件：${file}`,
        409,
      );
      const identity = `${info.dev}:${info.ino}`;
      if (info.isDirectory()) {
        walk(file);
        entries.push({
          file,
          identity,
          directory: true,
          extra: !Array.from(botAssets.keys()).some((key) => key.startsWith(file + '/')),
        });
      } else {
        const asset = botAssets.get(file);
        const internal =
          /^(assistant|development-workbench)\.sqlite(?:-(?:wal|shm|journal))?$/.test(file) ||
          (asset !== undefined &&
            info.size === Buffer.byteLength(asset) &&
            fs.readFileSync(absolute, 'utf8') === asset);
        entries.push({
          file,
          identity: `${identity}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`,
          directory: false,
          extra: !internal,
        });
      }
    }
  }
  if (base) walk('');
  return { identity: base && `${base.dev}:${base.ino}`, entries };
}
function removeInstance(root: string, approved: ReturnType<typeof inventory>) {
  requireThat(digest(inventory(root)) === digest(approved), changed, 409);
  if (!approved.identity) return;
  for (const { file, identity, directory } of approved.entries) {
    const absolute = path.join(root, file);
    requireThat(
      fs.realpathSync.native(path.dirname(absolute)) === path.join(fs.realpathSync.native(root), path.dirname(file)),
      changed,
      409,
    );
    const info = fs.lstatSync(absolute),
      key = `${info.dev}:${info.ino}`;
    requireThat(
      directory
        ? info.isDirectory() && identity === key
        : info.isFile() && info.nlink === 1 && identity === `${key}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`,
      changed,
      409,
    );
    if (directory) fs.rmdirSync(absolute);
    else fs.unlinkSync(absolute);
  }
  fs.rmdirSync(root);
  requireThat(!stat(root), '私有目录尚未清除。', 409);
}
function goals(root: string) {
  const file = path.join(root, 'development-workbench.sqlite'),
    info = stat(file);
  if (!info) return [];
  requireThat(info.isFile() && info.nlink === 1, '目标库无法核实。', 409);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='workbench_tasks'").get()) return [];
    return db
      .prepare(`SELECT id,revision,json_extract(body,'$.executionSessions') sessions FROM workbench_tasks ORDER BY id`)
      .all();
  } finally {
    db.close();
  }
}

type Environment = {
  dataRoot(): string;
  directory(): string | undefined;
  registered(): string[];
  busy(id: string): number;
  detach(id: string): void;
  connect?: () => Promise<AssistantPort>;
};
export function botRetirement(env: Environment) {
  const previews = new Map<string, { name: string; version: string; ticket: string; expires: number }>();
  const executing = new Set<string>();
  const plans = planStore(env.dataRoot);
  function marker(id: string) {
    const base = env.directory();
    requireThat(base && workTaskId.test(id), '助手标识无效。', 404);
    return path.join(base, `.retired-${id}`);
  }
  function status(id: string) {
    const dir = marker(id),
      info = stat(dir);
    if (!info) {
      requireThat(stat(path.join(env.directory()!, id))?.isDirectory(), '助手不存在。', 404);
      return { id, state: 'present' as const };
    }
    requireThat(info.isDirectory(), '删除标记无法核实。', 409);
    const file = path.join(dir, 'done.json'),
      saved = stat(file);
    if (!saved) return { id, state: 'pending' as const };
    requireThat(saved.isFile() && saved.nlink === 1, '删除结果无法核实。', 409);
    const conversations: string[] = JSON.parse(fs.readFileSync(file, 'utf8'));
    requireThat(
      Array.isArray(conversations) && conversations.every((value) => workTaskId.test(value)),
      '删除结果无法核实。',
      409,
    );
    return { id, state: 'deleted' as const, conversations };
  }
  const frozen = (id: string) => !!env.directory() && !!stat(marker(id));
  function records() {
    const base = env.directory();
    return base
      ? fs
          .readdirSync(base)
          .filter((f) => f.startsWith('.retired-') && workTaskId.test(f.slice(9)))
          .map((f) => status(f.slice(9)))
      : [];
  }
  function snapshot(id: string) {
    const record = status(id);
    requireThat(record.state !== 'deleted', '助手已删除。', 410);
    const base = env.directory()!,
      root = path.join(base, id);
    requireThat(record.state === 'pending' || stat(root)?.isDirectory(), '助手不存在。', 404);
    const files = inventory(root);
    const roster = assistantStore(() => root).retirement();
    const owned = plans.retirement(id);
    const shared = new Set<string>();
    for (const other of [
      env.dataRoot(),
      ...env
        .registered()
        .filter((key) => key !== id)
        .map((key) => path.join(base, key)),
    ]) {
      for (const goal of goals(other))
        for (const ref of JSON.parse(String(goal.sessions ?? '[]'))) shared.add(ref.sessionId);
      for (const job of assistantStore(() => other).managedJobs()) {
        shared.add(job.id);
        if (job.conversation) shared.add(job.conversation);
      }
    }
    const jobs = roster.jobs.map(({ id, scope, conversation }) => ({ id, scope, conversation }));
    const busy =
      env.busy(id) +
      owned.runs.filter((run) => run.state === 'running').length +
      roster.jobs.filter(
        (job) =>
          job.stopping ||
          ['sending', 'unknown'].includes(job.phase) ||
          (!job.conversation && ['running', 'waiting'].includes(job.phase)),
      ).length;
    const goalRows = goals(root);
    return {
      root,
      files,
      busy,
      roster,
      goals: goalRows.length,
      plans: owned.plans.length,
      runs: owned.runs.length,
      input: { jobs, shared: [...shared].sort() },
      version: digest([files, goalRows, roster, owned, record.state]),
    };
  }
  async function deletion(
    id: string,
    body: { action: string; name: string; confirmation?: string; ticket?: string; extras?: string[]; native?: boolean },
  ) {
    requireThat(
      body &&
        ['preview', 'confirm'].includes(body.action) &&
        typeof body.name === 'string' &&
        body.name.trim() &&
        body.name.length <= 64,
      '请核对助手名称。',
    );
    const write = body.action === 'confirm';
    const preview = previews.get(id);
    requireThat(!executing.has(id), '删除仍在进行，请稍后核对。', 409);
    if (write) {
      requireThat(
        preview &&
          preview.expires > Date.now() &&
          preview.ticket === body.ticket &&
          preview.name === body.name &&
          body.confirmation === body.name,
        '请重新预览并准确输入助手名称。',
        409,
      );
      previews.delete(id);
      executing.add(id);
    }
    try {
      const port = await env.connect?.();
      requireThat(port?.conversations.retireAssistant, '执行服务不可用，无法核实删除范围。', 503);
      const local = snapshot(id);
      const remote = await port.conversations.retireAssistant(id, local.input);
      const current = snapshot(id);
      requireThat(local.version === current.version && digest(local.input) === digest(current.input), changed, 409);
      const { roster, files, root } = current;
      const extras = files.entries.filter((e) => e.extra).map((e) => e.file);
      const active = current.busy + remote.active;
      const version = digest([current.version, current.input, remote.revision, remote.native]);
      if (!write) {
        const ticket = randomUUID();
        if (!active) previews.set(id, { name: body.name, version, ticket, expires: Date.now() + 300000 });
        else previews.delete(id);
        const discussions = roster.jobs.filter((job) => job.discussion).length;
        return {
          id,
          state: 'preview',
          ticket,
          extras,
          active,
          native: remote.native?.length ?? 0,
          nativePending: remote.committed && !!remote.native?.length,
          goals: current.goals,
          plans: current.plans,
          runs: current.runs,
          discussions,
          tasks: roster.jobs.length - discussions,
          messages: roster.messages,
          receipts: roster.receipts,
          attachments: roster.uploads + remote.attachments,
          conversations: remote.ids.length,
          retained: remote.retained,
        };
      }
      requireThat(!active && !local.busy && preview!.version === version, changed, 409);
      requireThat(digest(body.extras ?? []) === digest(extras), '请单独确认全部额外文件。', 409);
      // No async gap from the last local check to closing intake and scheduling.
      const dir = marker(id);
      if (!frozen(id)) fs.mkdirSync(dir, { mode: 0o700 });
      env.detach(id);
      const result = await port.conversations.retireAssistant(id, {
        ...current.input,
        expected: remote.revision,
        ...(body.native === true && { native: remote.native }),
      });
      requireThat(result.committed && result.revision === remote.revision, '执行服务尚未确认清理。', 409);
      plans.retirement(id, true);
      removeInstance(root, files);
      atomicWriteJson(path.join(dir, 'done.json'), result.ids, { mode: 0o600 });
      return status(id);
    } finally {
      if (write) executing.delete(id);
    }
  }
  return { deletion, frozen, records, status };
}
