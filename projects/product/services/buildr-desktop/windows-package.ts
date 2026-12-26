import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync as run } from 'node:child_process';

const digest = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function archive(cache: string, name: string, url: string, expected: string) {
  const file = path.join(cache, name);
  if (!fs.existsSync(file)) {
    run(
      '/usr/bin/curl',
      ['--proto', '=https', '--proto-redir', '=https', '--max-time', '300', '-fsSL', url, '-o', file],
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
export function zipWindows(bundle: string, dest: string) {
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
  const file = path.join(stage, 'portable.zip');
  run('/usr/bin/zip', ['-q', '-X', '-r', file, 'Buildr'], { cwd: stage });
  run('/usr/bin/unzip', ['-tq', file]);
  fs.linkSync(file, dest);
  console.log('SHA256', digest(dest));
}
