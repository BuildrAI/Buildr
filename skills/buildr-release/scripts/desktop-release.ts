import { admissionBody, requireAdoption, key } from './desktop-admission.ts';
import { releaseBody } from '../../../projects/product/services/buildr-desktop/release-notes.ts';
import { authenticate } from '../../../projects/product/services/buildr-desktop/feed.ts';
import {
  distribution,
  type DesktopArch,
} from '../../../projects/product/services/buildr-desktop/distribution.ts';
import { macArch } from '../../../projects/product/services/buildr-desktop/macos.ts';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';

const repo = 'BuildrAI/Buildr';
const root = path.resolve(import.meta.dirname, '../../..');
const desktop = path.join(root, 'projects/product/services/buildr-desktop');
const run = (command: string, args: string[]) =>
  execFileSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
const json = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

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

function candidate(base: string, version: string, arch: DesktopArch, paired: boolean) {
  const files = distribution(version, arch);
  const dir = path.join(base, '.dev', files.directory);
  const { tag, dmg: name, sums, zip: archive, manifest: update } = files;
  const receipt = json(path.join(dir, 'source.json'));
  if (receipt.platform !== files.platform && !(!paired && arch === 'arm64' && receipt.platform === undefined))
    throw Error('制包记录与目标架构不一致');
  const signedManifest = fs.readFileSync(path.join(dir, update), 'utf8');
  const assets = [...new Set([name, sums, archive, update])];
  function verify(directory: string) {
    const sha = digestOf(path.join(directory, name));
    const text = fs.readFileSync(path.join(directory, update), 'utf8');
    const item = authenticate(text, version, receipt.publicKey, arch);
    const zip = path.join(directory, archive);
    if (
      text !== signedManifest ||
      item.sha256 !== receipt.zipSha256 ||
      item.size !== fs.statSync(zip).size ||
      digestOf(zip) !== item.sha256
    )
      throw Error('更新包摘要不匹配');
    if (
      receipt.version !== version ||
      receipt.sha256 !== sha ||
      fs.readFileSync(path.join(directory, sums), 'utf8') !== `${sha}  ${name}\n`
    )
      throw Error('发行包摘要不匹配');
    return sha;
  }
  const sha = verify(dir);
  return { arch, dir, tag, sums, receipt, assets, verify, sha };
}

// A frozen checkout can be removed after publication. Only the shared Git
// administrative directory survives. Never call into a workbench from here.
export function deliveryEvent(record: DesktopReadback, admin: string) {
  const { version, tag, commit, publishedAt, platforms, assets, inputs, payload } = record;
  const names = ['arm64.dmg','arm64.zip','x64.dmg','x64.zip','windows-x64-Setup.exe'].map(s => `Buildr-${version}-${s}`);
  for (const suffix of ['', '-x64', '-windows-x64']) names.push('SHA256SUMS'+suffix,`desktop-update${suffix}.json`);
  const digest = /^[0-9a-f]{64}$/;
  if (record.schema !== 'buildr.desktop-readback/v1' || record.repo !== repo ||
      !/^\d+\.\d+\.\d+$/.test(version) || tag !== 'desktop-v'+version || !/^[0-9a-f]{40}$/.test(commit) ||
      !Number.isFinite(Date.parse(publishedAt)) || record.prerelease !== true || record.draft !== false || record.verified !== true ||
      JSON.stringify(platforms)!==JSON.stringify(['darwin-arm64','darwin-x64','win32-x64']) ||
      !/^sha256-[0-9a-f]{64}$/.test(payload) || !assets || Object.keys(assets).length !== names.length ||
      !names.every(name=>digest.test(assets[name]!)) || !inputs || !Object.keys(inputs).length ||
      Object.entries(inputs).some(([key,value])=>!key.startsWith('projects/product/services/') || !digest.test(value)))
    throw Error('三端发布凭据不完整，未登记交付。');
  return {schema:'buildr.delivery-event/v1', repositoryId:'sha256-'+createHash('sha256').update(admin).digest('hex'),
    method:'GitHub Pre-release', tag, version, commit, publishedAt, platforms, verified:true,
    evidence:`Buildr 桌面三端预发布已公开，11 个资产全部回读并校验，载荷 ${payload}。实际升级验收须另行证明。`};
}

function preserveReadback(record: DesktopReadback) {
  if (!/^(https:\/\/github\.com\/|git@github\.com:)BuildrAI\/Buildr(?:\.git)?$/.test(run('git',['remote','get-url','origin'])))
    throw Error('发布仓库身份不匹配。');
  const admin = fs.realpathSync(run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  const event = deliveryEvent(record, admin);
  // Preserve the complete private receipt before making its summary discoverable.
  for (const [key, data] of [['desktop-readbacks',record],['delivery-events',event]] as const)
    persist(path.join(admin,'buildr',key),record.tag,JSON.stringify(data));
}

function persist(dir: string, tag: string, bytes: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(dir)!==dir) throw Error('交付记录目录身份不匹配。');
  const file = path.join(dir, tag + '.json');
  const temp = path.join(dir, randomUUID());
  fs.writeFileSync(temp, bytes, { mode: 0o600, flag: 'wx', flush: true });
  try {
    try { fs.linkSync(temp, file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || fs.readFileSync(file, 'utf8') !== bytes) throw error;
    }
  } finally { fs.unlinkSync(temp); }
}

type DesktopReadback = {
  schema: 'buildr.desktop-readback/v1'; repo: string; tag: string; commit: string; publishedAt: string;
  version: string; payload: string; assets: Record<string,string>; platforms: string[];
  inputs: Record<string,string>; prerelease: true; draft: false; verified: true;
};
export function release(args: string[], base = desktop, invoke = run, trustedKey = key,
  preserve: ((record: DesktopReadback) => void) | undefined = invoke === run ? preserveReadback : undefined) {
  // The skill opts into both explicitly. Never reinterpret a legacy single-package approval.
  const explicit = args[0]?.startsWith('--arch=');
  const selected = explicit ? args[0].slice(7) : 'arm64';
  if (explicit) args = args.slice(1);
  const all = selected === 'all';
  const paired = all || selected === 'both';
  const arches: DesktopArch[] = all
    ? ['arm64', 'x64', 'windows-x64']
    : paired
      ? ['arm64', 'x64']
      : [macArch(selected)];
  const [action = 'check', commit, ...rest] = args;
  if (!(
    (action === 'check' && args.length <= 1) ||
    (all && action === 'attest' && rest.length === 4) ||
    (action === 'publish' && rest.length === arches.length + (all ? 2 : 1)) ||
    (action === 'readback' && rest.length === arches.length)
  ))
    throw Error(
      '[--arch=arm64|x64|both|all] check | publish <commit> <sha256> [<x64-sha256> [<windows-sha256>]] <notes> [<merged-pr-number for all>] | --arch=all attest <commit> <arm64> <x64> <windows> <main> | readback <commit> <sha256> [<x64-sha256> [<windows-sha256>]]',
    );
  const { version } = json(path.join(base, 'package.json'));
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('桌面版本无效');
  const packages = arches.map((arch) => candidate(base, version, arch, paired));
  if (paired) {
    const [a, ...others] = packages.map((entry) => entry.receipt);
    if (
      (a.commit !== null && !/^[0-9a-f]{40}$/.test(a.commit)) ||
      !/^sha256-[0-9a-f]{64}$/.test(a.applicationPayloadDigest) ||
      others.some(
        (b) =>
          a.commit !== b.commit ||
          a.applicationPayloadDigest !== b.applicationPayloadDigest ||
          a.publicKey !== b.publicKey,
      )
    )
      throw Error((all ? '三端' : '双架构') + '提交、应用载荷或更新公钥不一致');
  }
  const results = packages.map(({ tag, sha, receipt }) => ({
    repo,
    tag: all ? packages[0].tag : tag,
    sha,
    commit: receipt.commit,
    action,
  }));
  const result = all
    ? { arm64: results[0], x64: results[1], windows: results[2] }
    : paired
      ? { arm64: results[0], x64: results[1] }
      : results[0];
  if (action === 'check') return result;
  if (!/^[0-9a-f]{40}$/.test(commit) || results.some((r, i) => r.commit !== commit || r.sha !== rest[i]))
    throw Error('未提交的演练包或授权对象不匹配');
  const gh = (...parameters: string[]) =>
    invoke('gh', ['release', ...parameters, '--repo', `github.com/${repo}`]);
  const remote = (tag: string) => invoke('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`]);
  if (
    !/^(https:\/\/github\.com\/|git@github\.com:)BuildrAI\/Buildr(?:\.git)?$/.test(
      invoke('git', ['remote', 'get-url', 'origin']),
    )
  )
    throw Error('发行仓库不匹配');

  type Package = (typeof packages)[number];
  function preflight(targets: Package[]) {
    if (invoke('git', ['rev-parse', 'HEAD']) !== commit || invoke('git', ['status', '--porcelain']))
      throw Error('提交或工作目录冲突');
    // A draft need not have a tag yet. Fail closed if the authenticated list cannot be read.
    const published = invoke('gh', [
      'api',
      '--hostname',
      'github.com',
      `repos/${repo}/releases?per_page=100`,
      '--paginate',
      '--jq',
      '.[].tag_name',
    ]).split('\n');
    for (const { tag } of targets) {
      if (published.includes(tag) || remote(tag)) throw Error(`远端标签、发布或草稿冲突：${tag}`);
    }
  }
  function create({ arch, tag, sums, assets, dir }: Package, changes: string) {
    const label = arch === 'x64' ? 'Intel (x64)' : 'arm64';
    gh(
      'create',
      tag,
      ...assets.map((file) => path.join(dir, file)),
      '--target',
      commit,
      '--prerelease',
      '--latest=false',
      '--title',
      `Buildr ${version} · macOS ${label}`,
      '--notes',
      `${changes}\n\n${arch === 'x64' ? 'Intel Mac' : 'Apple Silicon'}：下载 DMG，核对 ${sums}，将 Buildr 拖入应用程序。首次安装用 DMG，ZIP 仅供更新器使用。支持一键更新的版本请选「检查更新」。临时签名，未经 Apple 公证；仅在信任来源时按 https://support.apple.com/zh-cn/102445 单独允许打开。`,
    );
  }
  function readback({ tag, dir, assets, verify }: Package) {
    const info = JSON.parse(gh('view', tag, '--json', 'tagName,isDraft,isPrerelease,assets,publishedAt'));
    if (
      info.tagName !== tag ||
      info.isDraft !== false ||
      info.isPrerelease !== true ||
      remote(tag) !== `${commit}\trefs/tags/${tag}` ||
      !Array.isArray(info.assets) ||
      info.assets.length !== assets.length ||
      !assets.every((file) => info.assets.some((asset: { name: string }) => asset.name === file))
    )
      throw Error('远端标签、发布状态或资产清单不符');
    const temp = fs.mkdtempSync(path.join(dir, 'readback-'));
    try {
      gh('download', tag, ...assets.flatMap((file) => ['--pattern', file]), '--dir', temp);
      verify(temp);
      if (all) return { publishedAt: info.publishedAt as string,
        assets: Object.fromEntries(assets.map(name => [name, digestOf(path.join(temp, name))])) };
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  if (all) {
    const first = packages[0];
    const evidence = {
      version,
      commit,
      hashes: results.map((r) => r.sha),
      payload: first.receipt.applicationPayloadDigest,
    };
    if (action !== 'readback' && first.receipt.publicKey.trim() !== trustedKey.trim())
      throw Error('更新公钥与主线准入公钥不符');
    if (action === 'attest') {
      preflight(packages.slice(0, 2));
      if (invoke('git', ['ls-remote', 'origin', 'refs/heads/main']) !== `${rest[3]}\trefs/heads/main`)
        throw Error('main 基点已变化');
      invoke('git', ['merge-base', '--is-ancestor', commit, 'refs/remotes/origin/dev']);
      return admissionBody(evidence, rest[3], fs.readFileSync(0), trustedKey);
    }
    const assets = packages.flatMap((p) => p.assets);
    if (new Set(assets).size !== assets.length) throw Error('安装包名称冲突');
    if (action === 'publish') {
      const changes = releaseBody(fs.readFileSync(rest[3], 'utf8'));
      preflight(packages.slice(0, 2));
      for (const p of packages) p.verify(p.dir);
      requireAdoption(invoke, evidence, rest[4], trustedKey);
      try {
        gh(
          'create',
          first.tag,
          ...packages.flatMap((p) => p.assets.map((file) => path.join(p.dir, file))),
          '--target',
          commit,
          '--prerelease',
          '--latest=false',
          '--title',
          `Buildr ${version} · macOS & Windows`,
          '--notes',
          changes +
            '\n\nmacOS：Apple 芯片下载 arm64.dmg，Intel 下载 x64.dmg，拖入应用程序。临时签名，未经 Apple 公证。Windows x64：下载 windows-x64-Setup.exe，按用户安装，未签署 Windows 发布者证书。请先核对对应 SHA256SUMS。ZIP 和签名清单仅供应用内更新。',
        );
      } catch (error) {
        throw Error('创建结果未知，请核对远端，勿重发：' + error);
      }
    }
    let verified;
    try {
      verified = readback({
        ...first,
        assets,
        verify(directory: string) {
          for (const p of packages) p.verify(directory);
          return first.sha;
        },
      });
    } catch (error) {
      throw Error((action === 'publish' ? '已创建，' : '') + '三端回读失败：' + error);
    }
    if (preserve) {
      const inputs = first.receipt.inputs;
      if (!verified || !Number.isFinite(Date.parse(verified.publishedAt)) ||
          first.receipt.publicKey.trim() !== trustedKey.trim() || !inputs ||
          packages.some(p => JSON.stringify(p.receipt.inputs) !== JSON.stringify(inputs))) {
        console.warn('已回读；缺少一致的受信制包输入或公开时间，不触发目标完成。');
      } else {
        try {
          preserve({schema: 'buildr.desktop-readback/v1', repo, version, tag:first.tag, commit, ...verified,
            payload:evidence.payload, platforms:packages.map(p=>p.receipt.platform), inputs,
            prerelease:true, draft:false, verified:true});
        } catch (error) {
          throw Error('已公开并回读；本地证据未确认，仅可补查 readback，勿重发：' + error);
        }
      }
    }
    return result;
  }

  // GitHub cannot commit two releases atomically. Check both before creating either,
  // and still verify every confirmed creation if a later request fails.
  const status = packages.map(() => '未发起');
  let count = packages.length;
  if (action === 'publish') {
    const changes = releaseBody(fs.readFileSync(rest[arches.length], 'utf8'));
    preflight(packages);
    count = 0;
    for (const pkg of packages) {
      try {
        if (count > 0) {
          pkg.verify(pkg.dir);
          preflight([pkg]);
        }
        status[count] = '创建结果未知，请核对远端，勿重发';
        create(pkg, changes);
        status[count++] = '已创建';
      } catch (error) {
        status[count] += `：${error}`;
        break;
      }
    }
  }
  let failed = count !== packages.length;
  for (let i = 0; i < count; i++) {
    try {
      readback(packages[i]);
      status[i] = '回读通过';
    } catch (error) {
      failed = true;
      status[i] = `${action === 'publish' ? '已创建，' : ''}回读失败：${error}`;
    }
  }
  if (failed) throw Error(packages.map(({ tag }, i) => `${tag}：${status[i]}`).join('；'));
  return result;
}
if (import.meta.main) console.log(release(process.argv.slice(2)));
