import { authenticate, zipName } from '../../../projects/product/services/buildr-desktop/feed.ts';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const repo = 'BuildrAI/Buildr';
const root = path.resolve(import.meta.dirname, '../../..');
const desktop = path.join(root, 'projects/product/services/buildr-desktop');
const run = (command: string, args: string[]) =>
  execFileSync(command, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const json = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
export function release(args: string[], base = desktop, invoke = run) {
  const [action = 'check', commit, expected, notes] = args;
  if (
    !['check', 'publish', 'readback'].includes(action) ||
    (args.length !== ({ check: 1, publish: 4, readback: 3 }[action] ?? 0) && args.length !== 0)
  )
    throw Error('check | publish <commit> <sha256> <notes> | readback <commit> <sha256>');
  const { version } = json(path.join(base, 'package.json'));
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('桌面版本无效');
  const dir = path.join(base, '.dev', `desktop-${version}`),
    tag = `desktop-v${version}`,
    name = `Buildr-${version}-arm64.dmg`;
  const receipt = json(path.join(dir, 'source.json'));
  const gh = (...parameters: string[]) =>
    invoke('gh', ['release', ...parameters, '--repo', `github.com/${repo}`]);
  function digestOf(file: string) {
    const digest = createHash('sha256');
    const chunk = Buffer.alloc(1024 * 1024);
    const fd = fs.openSync(file, 'r');
    try {
      let n;
      while ((n = fs.readSync(fd, chunk))) digest.update(chunk.subarray(0, n));
    } finally {
      fs.closeSync(fd);
    }
    return digest.digest('hex');
  }
  const archive = zipName(version),
    update = 'desktop-update.json';
  function verify(directory: string) {
    const sha = digestOf(path.join(directory, name));
    const text = fs.readFileSync(path.join(directory, update), 'utf8');
    const item = authenticate(text, version, receipt.publicKey);
    const zip = path.join(directory, archive);
    if (
      text !== fs.readFileSync(path.join(dir, update), 'utf8') ||
      item.sha256 !== receipt.zipSha256 ||
      item.size !== fs.statSync(zip).size ||
      digestOf(zip) !== item.sha256
    )
      throw Error('更新包摘要不匹配');
    if (
      receipt.version !== version ||
      receipt.sha256 !== sha ||
      fs.readFileSync(path.join(directory, 'SHA256SUMS'), 'utf8') !== `${sha}  ${name}\n`
    )
      throw Error('发行包摘要不匹配');
    return sha;
  }
  const sha = verify(dir);
  const result = { repo, tag, sha, commit: receipt.commit, action };
  if (action === 'check') return result;
  if (!/^[0-9a-f]{40}$/.test(commit) || receipt.commit !== commit || expected !== sha)
    throw Error('未提交的演练包或授权对象不匹配');
  const ref = `refs/tags/${tag}`;
  const remote = () => invoke('git', ['ls-remote', '--tags', 'origin', ref]);
  if (
    !/^(https:\/\/github\.com\/|git@github\.com:)BuildrAI\/Buildr(?:\.git)?$/.test(
      invoke('git', ['remote', 'get-url', 'origin']),
    )
  )
    throw Error('发行仓库不匹配');
  if (action === 'publish') {
    if (
      invoke('git', ['rev-parse', 'HEAD']) !== commit ||
      invoke('git', ['status', '--porcelain']) ||
      remote()
    )
      throw Error('提交、工作目录或标签冲突');
    const changes = fs.readFileSync(notes, 'utf8').trim();
    if (!changes) throw Error('请提供版本说明');
    gh(
      'create',
      tag,
      path.join(dir, name),
      path.join(dir, 'SHA256SUMS'),
      path.join(dir, archive),
      path.join(dir, update),
      '--target',
      commit,
      '--prerelease',
      '--latest=false',
      '--title',
      `Buildr ${version} · macOS arm64`,
      '--notes',
      `${changes}\n\nApple Silicon：下载 DMG，核对 SHA256SUMS，将 Buildr 拖入应用程序。首次安装用 DMG，ZIP 仅供更新器使用。支持一键更新的版本请选「检查更新」。临时签名，未经 Apple 公证；仅在信任来源时按 https://support.apple.com/zh-cn/102445 单独允许打开。`,
    );
  }
  const info = JSON.parse(gh('view', tag, '--json', 'tagName,isDraft,isPrerelease'));
  if (
    info.tagName !== tag ||
    info.isDraft !== false ||
    info.isPrerelease !== true ||
    remote() !== `${commit}\t${ref}`
  )
    throw Error('远端标签或发布状态不符');
  const temp = fs.mkdtempSync(path.join(dir, 'readback-'));
  try {
    gh(
      'download',
      tag,
      '--pattern',
      name,
      '--pattern',
      'SHA256SUMS',
      '--pattern',
      archive,
      '--pattern',
      update,
      '--dir',
      temp,
    );
    verify(temp);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  return result;
}
if (import.meta.main) console.log(release(process.argv.slice(2)));
