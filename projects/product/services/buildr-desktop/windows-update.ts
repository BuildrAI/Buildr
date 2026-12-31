import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { windowsEnvironment } from './platform.ts';

export function installedWindowsRoot(resources: string, local = process.env.LOCALAPPDATA) {
  if (!local || !path.isAbsolute(local)) throw Error('缺少 Windows 用户目录');
  const root = path.join(local, 'Programs', 'Buildr');
  if (
    path.join(root, 'resources') !== resources ||
    fs.realpathSync(root) !== root ||
    fs.realpathSync(resources) !== resources ||
    process.execPath !== path.join(root, 'Buildr.exe')
  )
    throw Error('请先使用官方 Setup 安装 Buildr');
  return root;
}

// The installer runs outside the application and stages the replacement on the same volume.
export async function launchSetup(file: string, expected: string, record: string) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== expected || fs.realpathSync(file) !== file || fs.existsSync(record))
    throw Error('安装文件或后台状态已变化');
  const child = spawn(file, ['/UPDATE'], {
    cwd: path.dirname(file),
    env: windowsEnvironment(process.env),
    detached: true,
    stdio: 'ignore',
  });
  await once(child, 'spawn');
  child.unref();
}
