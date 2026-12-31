import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync as run, spawnSync } from 'node:child_process';

const digest = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function archive(cache: string, name: string, url: string, expected: string, headers: string[] = []) {
  const file = path.join(cache, name);
  if (!fs.existsSync(file)) {
    run(
      '/usr/bin/curl',
      [
        '-q',
        ...headers,
        '--proto',
        '=https',
        '--proto-redir',
        '=https',
        '--max-time',
        '300',
        '-fsSL',
        url,
        '-o',
        file,
      ],
      { stdio: 'inherit' },
    );
  }
  if (!expected || digest(file) !== expected) throw Error(`运行时校验失败，请移除后重试：${file}`);
  return file;
}
export function prepareWindows(stage: string, bundle: string, electron: string) {
  const filename = `electron-v${electron}-win32-x64.zip`;
  const sums = JSON.parse(
    fs.readFileSync(path.join(import.meta.dirname, 'node_modules/electron/checksums.json'), 'utf8'),
  );
  const cache = path.dirname(stage);
  const runtime = archive(
    cache,
    filename,
    `https://github.com/electron/electron/releases/download/v${electron}/${filename}`,
    sums[filename],
  );
  const node = archive(
    cache,
    'node-v24.21.0-win-x64.zip',
    'https://nodejs.org/dist/v24.21.0/node-v24.21.0-win-x64.zip',
    '158f7685b44de51f6c0df1d153526cbcd3e1bc739a8dfc607721cef75de9e541',
  );
  run('/usr/bin/unzip', ['-q', runtime, '-d', bundle]);
  fs.renameSync(path.join(bundle, 'electron.exe'), path.join(bundle, 'Buildr.exe'));
  run('/usr/bin/unzip', [
    '-qj',
    node,
    'node-v24.21.0-win-x64/node.exe',
    'node-v24.21.0-win-x64/LICENSE',
    '-d',
    stage,
  ]);
  fs.renameSync(path.join(stage, 'node.exe'), path.join(bundle, 'resources/node.exe'));
}
function compiler(stage: string) {
  const configured = process.env.MAKENSIS || 'makensis';
  if (process.env.MAKENSIS || spawnSync(configured, ['-VERSION'], { timeout: 5000 }).status === 0)
    return { command: configured, env: process.env };
  if (process.arch !== 'arm64') throw Error('请先安装 makensis 或设置 MAKENSIS');
  // Pinned Homebrew Apple Silicon bottle. The temporary tool is never part of the app.
  const sha = 'e7c507dc02c50a630db44948fc68ff4dea7c2bae64592d96d134952c2624ddc1';
  const token = JSON.parse(
    run(
      '/usr/bin/curl',
      [
        '-q',
        '-fsS',
        '--max-time',
        '20',
        'https://ghcr.io/token?service=ghcr.io&scope=repository:homebrew/core/makensis:pull',
      ],
      { encoding: 'utf8' },
    ),
  ).token;
  const bottle = archive(
    stage,
    'nsis.tar.gz',
    'https://ghcr.io/v2/homebrew/core/makensis/blobs/sha256:' + sha,
    sha,
    ['-H', 'Authorization: Bearer ' + token],
  );
  run('/usr/bin/tar', ['-xzf', bottle, '-C', stage]);
  const root = path.join(stage, 'makensis/3.13');
  return {
    command: path.join(root, 'bin/makensis'),
    env: { ...process.env, NSISDIR: path.join(root, 'share/nsis') },
  };
}
export function setupWindows(bundle: string, dest: string, version: string) {
  for (const item of [
    'Buildr.exe',
    'resources/node.exe',
    'resources/product/resources/installation/launcher/Buildr.ico',
    'resources/product/node_modules/@buildr-ai/buildr-harness/build/harness-web-dist/index.html',
  ])
    fs.accessSync(path.join(bundle, item));
  const files = fs.readdirSync(bundle, { recursive: true, encoding: 'utf8' });
  const seen = new Set<string>();
  for (const item of files) {
    const lower = item.toLowerCase();
    if (
      seen.has(lower) ||
      /[<>:"\\|?*]|[. ]$|\.(node|dylib)$/i.test(item) ||
      fs.lstatSync(path.join(bundle, item)).isSymbolicLink()
    )
      throw Error('Windows 不兼容文件：' + item);
    seen.add(lower);
  }
  const stage = path.dirname(bundle);
  const { command: nsis, env } = compiler(stage);
  run(
    nsis,
    [
      '-V2',
      '-INPUTCHARSET',
      'UTF8',
      '-DVERSION=' + version,
      '-DBUNDLE=' + bundle,
      '-DOUTPUT=' + dest,
      path.join(import.meta.dirname, 'setup.nsi'),
    ],
    { stdio: 'inherit', cwd: stage, env },
  );
  if (fs.readFileSync(dest).toString('ascii', 0, 2) !== 'MZ') throw Error('缺少 Windows 安装器');
  return digest(dest);
}
