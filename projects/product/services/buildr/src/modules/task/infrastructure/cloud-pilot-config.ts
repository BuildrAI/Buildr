import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import type { TeamRunScope } from '../persistence/team-run-store.ts';

export type CloudPilotConfig = TeamRunScope & {
  root: string;
  repositoryId: string;
  baseCommit: string;
  accountsFile: string;
  runsFile: string;
};

export function readCloudPilotConfig(filename: string): CloudPilotConfig {
  if (!isAbsolute(filename)) throw new Error('团队执行验证配置需要绝对路径。');
  const directory = dirname(filename);
  const info = lstatSync(directory);
  if (!info.isDirectory() || (process.platform !== 'win32' && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))) {
    throw new Error('团队执行验证状态目录需要由当前用户独占。');
  }
  const value = JSON.parse(readFileSync(filename, 'utf8'));
  const { workspaceId, projectId, taskId, root, repositoryId, baseCommit } = value;
  if (![workspaceId, projectId, taskId, repositoryId].every(id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/.test(id))
      || typeof root !== 'string' || !isAbsolute(root)
      || typeof baseCommit !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(baseCommit)) {
    throw new Error('团队执行验证配置中的任务、仓库或提交无效。');
  }
  return { workspaceId, projectId, taskId, root: realpathSync(root), repositoryId, baseCommit,
    accountsFile: join(directory, 'accounts.sqlite'), runsFile: join(directory, 'runs.sqlite') };
}
