import { execFileSync as run } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { macArch, type MacArch } from './macos.ts';

// https://nodejs.org/dist/v24.21.0/SHASUMS256.txt (darwin tar.gz)
export const nodeVersion = '24.21.0';
const nodeHashes = {
  arm64: 'bed7eea5325e1108f32ce5228ddd6a5f0f08a499ee42aa7442aea583702f6057',
  x64: '1462cb3b3046b815cf8ea436d3da450ec1a9f11dac7e5a46b0ada5305d7e8097',
};

export function macOptions(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { arch: { type: 'string', multiple: true }, dmg: { type: 'boolean' } },
  });
  if (values.arch && values.arch.length !== 1) throw Error('只能指定一个架构');
  return { arch: macArch(values.arch?.[0]), dmg: Boolean(values.dmg) };
}

async function fetchArchive(stage: string, url: string, sha256: string) {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw Error('缺少运行时校验信息');
  const file = path.join(stage, path.basename(url));
  console.log(`下载并校验 ${path.basename(file)}`);
  run('/usr/bin/curl', [
    '-q',
    '-fsSL',
    '--proto',
    '=https',
    '--connect-timeout',
    '20',
    '--max-time',
    '900',
    '--retry',
    '2',
    '-o',
    file,
    url,
  ]);
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== sha256) throw Error(`运行时摘要不匹配：${path.basename(file)}`);
  return file;
}

export async function macRuntime(stage: string, arch: MacArch) {
  const require = createRequire(import.meta.url);
  const electron = require('./package.json').devDependencies.electron;
  if (require('electron/package.json').version !== electron) throw Error('请先按锁文件安装 Electron');
  let dist = path.join(import.meta.dirname, 'node_modules/electron/dist');
  let node = process.execPath;
  if (arch !== process.arch) {
    // Never replace the native Electron used by the development shell.
    const name = `electron-v${electron}-darwin-${arch}.zip`;
    const zip = await fetchArchive(
      stage,
      `https://github.com/electron/electron/releases/download/v${electron}/${name}`,
      require('electron/checksums.json')[name],
    );
    dist = path.join(stage, 'electron');
    run('/usr/bin/ditto', ['-x', '-k', zip, dist]);
    const dir = `node-v${nodeVersion}-darwin-${arch}`;
    const tar = await fetchArchive(
      stage,
      `https://nodejs.org/dist/v${nodeVersion}/${dir}.tar.gz`,
      nodeHashes[arch],
    );
    run('/usr/bin/tar', ['-xf', tar, '-C', stage, `${dir}/bin/node`, `${dir}/LICENSE`]);
    node = path.join(stage, dir, 'bin/node');
  }
  if (fs.readFileSync(path.join(dist, 'version'), 'utf8').trim() !== electron)
    throw Error('Electron 运行时版本不匹配');
  return { dist, node };
}
