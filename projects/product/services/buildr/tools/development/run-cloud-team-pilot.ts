import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { readCloudPilotConfig } from '../../src/modules/task/infrastructure/cloud-pilot-config.ts';
import { openPilotAccounts } from '../../src/modules/task/persistence/pilot-accounts.ts';
import { openTeamRunStore } from '../../src/modules/task/persistence/team-run-store.ts';
import { executeNextTeamRun } from '../../src/modules/task/application/team-run-worker.ts';

const exec = promisify(execFile);
const [, , command, filename] = process.argv;
if (!filename || !['provision', 'worker'].includes(command ?? '')) {
  throw new Error('Usage: node tools/development/run-cloud-team-pilot.ts provision|worker <config>');
}

const config = readCloudPilotConfig(filename);
if (command === 'provision') {
  const { username, password, role } = JSON.parse(readFileSync(0, 'utf8'));
  if (typeof username !== 'string' || typeof password !== 'string' || (role !== 'owner' && role !== 'member')) {
    throw new Error('Provisioning input requires username, password and owner or member role.');
  }
  const accounts = openPilotAccounts(config.accountsFile);
  try {
    const account = await accounts.provision(username, password);
    if (!account) throw new Error('此试点用户名已存在。');
    accounts.grantProjectMembership(config, account.id);
    if (role === 'owner') accounts.assignTaskOwner(config, account.id);
    console.log(`试点账号已创建（${role}）。`);
  } finally {
    accounts.close();
  }
} else {
  const stop = new AbortController();
  process.once('SIGTERM', () => stop.abort());
  process.once('SIGINT', () => stop.abort());
  const store = openTeamRunStore(config.runsFile);
  try {
    console.log('云验证执行器已就绪。');
    while (!stop.signal.aborted) {
      try {
        await executeNextTeamRun(store, config, async (run, signal) => {
          if (run.taskId !== config.taskId || run.repositoryId !== config.repositoryId || run.baseCommit !== config.baseCommit) {
            return { status: 'failed', summary: '执行请求与云验证配置不匹配。' };
          }
          const options = { cwd: config.root, signal: AbortSignal.any([signal, stop.signal]), timeout: 15_000, maxBuffer: 128 * 1024 };
          try {
            const top = await exec('git', ['rev-parse', '--show-toplevel'], options);
            if (top.stdout.trim() !== config.root) return { status: 'failed', summary: '云验证仓库根目录与配置不匹配。' };
            const { stdout } = await exec('git', ['show', `${run.baseCommit}:projects/product/.node-version`], options);
            const version = stdout.trim();
            if (!/^\d+\.\d+\.\d+$/.test(version)) return { status: 'failed', summary: '固定提交的 Node.js 版本声明无效。' };
            await exec('git', ['show', '--no-ext-diff', '--no-textconv', '--no-notes', '--check', '--format=', run.baseCommit], options);
            return { status: 'completed', candidateCommit: run.baseCommit,
              summary: `云验证通过。固定提交的 Node.js 声明为 ${version}，git show --check 检查通过。` };
          } catch (error) {
            if (options.signal.aborted) throw error;
            return { status: 'failed', summary: '固定提交无法读取，或 git show --check 检查失败。' };
          }
        });
      } catch {
        if (!stop.signal.aborted) console.error('执行结果暂不可确认，请检查运行状态。');
      }
      if (!stop.signal.aborted) await delay(750, undefined, { signal: stop.signal }).catch(() => {});
    }
  } finally {
    store.close();
  }
}
