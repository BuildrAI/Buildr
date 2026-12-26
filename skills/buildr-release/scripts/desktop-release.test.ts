import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { release } from './desktop-release.ts';

const version = '1.2.3';
const commit = 'a'.repeat(40);
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const apple = 'desktop-v1.2.3';
const intel = 'desktop-x64-v1.2.3';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buildr-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version }));
  const notes = path.join(root, 'notes.md');
  fs.writeFileSync(notes, '共同更新说明');
  const pair = generateKeyPairSync('ed25519');
  const files = new Map<string, { dir: string; assets: string[] }>();
  function prepare(arch: 'arm64' | 'x64', overrides = {}, key = pair) {
    const suffix = arch === 'arm64' ? '' : '-x64';
    const dir = path.join(root, `.dev/desktop-1.2.3${suffix}`);
    const assets = [
      `Buildr-1.2.3-${arch}.dmg`,
      `SHA256SUMS${suffix}`,
      `Buildr-1.2.3-${arch}.zip`,
      `desktop-update${suffix}.json`,
    ];
    files.set(arch === 'arm64' ? apple : intel, { dir, assets });
    fs.mkdirSync(dir, { recursive: true });
    const payload = `zip-${arch}`;
    const sha256 = hash(arch);
    const item = {
      repo: 'BuildrAI/Buildr',
      platform: `darwin-${arch}`,
      version,
      asset: assets[2],
      sha256: hash(payload),
      size: payload.length,
    };
    const signature = sign(null, Buffer.from(JSON.stringify(item)), key.privateKey).toString('base64');
    const contents = [arch, `${sha256}  ${assets[0]}\n`, payload, JSON.stringify({ ...item, signature })];
    assets.forEach((file, i) => fs.writeFileSync(path.join(dir, file), contents[i]));
    fs.writeFileSync(
      path.join(dir, 'source.json'),
      JSON.stringify({
        platform: item.platform,
        version,
        sha256,
        commit,
        zipSha256: item.sha256,
        publicKey: key.publicKey.export({ format: 'pem', type: 'spki' }),
        applicationPayloadDigest: `sha256-${hash('product')}`,
        ...overrides,
      }),
    );
  }
  prepare('arm64');
  prepare('x64');
  const tags = new Set<string>();
  const writes: string[] = [];
  const downloads: string[] = [];
  const state = { draft: '', timeout: '', corrupt: '', extra: '', dirty: false };
  function run(command: string, args: string[]) {
    if (command === 'git') {
      if (args[0] === 'remote') return 'https://github.com/BuildrAI/Buildr.git';
      if (args[0] === 'rev-parse') return commit;
      if (args[0] === 'status') return state.dirty ? 'M file' : '';
      const ref = args[3];
      assert.deepEqual(args, ['ls-remote', '--tags', 'origin', ref]);
      return tags.has(ref.replace(/^refs\/tags\//, '')) ? `${commit}\t${ref}` : '';
    }
    assert.equal(command, 'gh');
    if (args[0] === 'api') {
      assert.ok(args.includes('--paginate') && args.includes('repos/BuildrAI/Buildr/releases?per_page=100'));
      return state.draft;
    }
    assert.equal(args[0], 'release');
    assert.equal(args.at(-1), 'github.com/BuildrAI/Buildr');
    const tag = args[2];
    const { dir, assets } = files.get(tag)!;
    if (args[1] === 'create') {
      writes.push(tag);
      assert.deepEqual(
        args.slice(3, args.indexOf('--target')),
        assets.map((name) => path.join(dir, name)),
      );
      assert.equal(args[args.indexOf('--target') + 1], commit);
      assert.ok(args.includes('--prerelease') && args.includes('--latest=false'));
      assert.match(args[args.indexOf('--notes') + 1], /^共同更新说明/);
      assert.ok(!tags.has(tag));
      tags.add(tag);
      if (state.timeout === tag) throw Error('timeout');
    } else if (args[1] === 'view') {
      const names = tag === state.extra ? [...assets, 'source.json'] : assets;
      return JSON.stringify({
        tagName: tag,
        isDraft: false,
        isPrerelease: true,
        assets: names.map((name) => ({ name })),
      });
    } else {
      assert.equal(args[1], 'download');
      downloads.push(tag);
      const temp = args[args.indexOf('--dir') + 1];
      for (const file of assets) {
        assert.ok(args.includes(file));
        fs.copyFileSync(path.join(dir, file), path.join(temp, file));
      }
      if (state.corrupt === tag) fs.writeFileSync(path.join(temp, assets[0]), 'bad');
    }
    return '';
  }
  const both = ['--arch=both', 'publish', commit, hash('arm64'), hash('x64'), notes];
  const publish = () => release(both, root, run);
  const readback = () => release(['--arch=both', 'readback', commit, hash('arm64'), hash('x64')], root, run);
  return { root, prepare, notes, files, run, tags, state, writes, downloads, both, publish, readback };
}

test('旧 Apple 芯片调用不扩大范围；显式 Intel 单发仍校验平台、授权和标签', (t) => {
  const f = fixture(t);
  f.prepare('arm64', { platform: undefined, applicationPayloadDigest: undefined });
  assert.partialDeepStrictEqual(
    release([], f.root, () => assert.fail()),
    { tag: apple, sha: hash('arm64') },
  );
  assert.throws(() => release(['publish', commit, 'wrong', f.notes], f.root, f.run), /授权/);
  release(['publish', commit, hash('arm64'), f.notes], f.root, f.run);
  const publish = () => release(['--arch=x64', 'publish', commit, hash('x64'), f.notes], f.root, f.run);
  f.prepare('x64', { platform: 'darwin-arm64' });
  assert.throws(publish, /架构/);
  f.prepare('x64');
  publish();
  assert.throws(publish, /冲突/);
  f.state.corrupt = apple;
  assert.throws(() => release(['readback', commit, hash('arm64')], f.root, f.run), /摘要/);
  release(['--arch=x64', 'readback', commit, hash('x64')], f.root, f.run);
  assert.deepEqual(f.writes, [apple, intel]);
});

test('双版检查仅用本地文件；独立标签各四项，重读不重发', (t) => {
  const f = fixture(t);
  assert.partialDeepStrictEqual(
    release(['--arch=both', 'check'], f.root, () => assert.fail()),
    {
      arm64: { tag: apple, sha: hash('arm64'), commit },
      x64: { tag: intel, sha: hash('x64'), commit },
    },
  );
  f.publish();
  assert.deepEqual(f.downloads, [apple, intel]);
  f.readback();
  assert.deepEqual(f.writes, [apple, intel]);
  assert.deepEqual(f.downloads, [apple, intel, apple, intel]);
});

test('混用提交、载荷、公钥、平台、损坏 ZIP、演练包或错序授权均不上传', (t) => {
  const f = fixture(t);
  for (const overrides of [
    { commit: 'b'.repeat(40) },
    { applicationPayloadDigest: undefined },
    { applicationPayloadDigest: `sha256-${hash('other')}` },
  ]) {
    f.prepare('x64', overrides);
    assert.throws(f.publish, /双架构/);
  }
  f.prepare('x64', {}, generateKeyPairSync('ed25519'));
  assert.throws(f.publish, /公钥/);
  f.prepare('arm64', { platform: undefined });
  assert.throws(f.publish, /架构/);
  f.prepare('arm64');
  f.prepare('x64');
  assert.throws(
    () => release(['--arch=both', 'publish', commit, hash('x64'), hash('arm64'), f.notes], f.root, f.run),
    /授权/,
  );
  assert.throws(
    () => release(['--arch=both', 'publish', commit, hash('arm64'), f.notes], f.root, f.run),
    /sha256/,
  );
  const { dir, assets } = f.files.get(intel)!;
  fs.appendFileSync(path.join(dir, assets[2]), 'bad');
  assert.throws(f.publish, /摘要/);
  f.prepare('arm64', { commit: null });
  f.prepare('x64', { commit: null });
  assert.throws(f.publish, /演练包/);
  assert.deepEqual(f.writes, []);
});

test('第二版标签、草稿或工作目录冲突时，第一版也不会写入', (t) => {
  const f = fixture(t);
  f.tags.add(intel);
  assert.throws(f.publish, /冲突/);
  f.tags.clear();
  f.state.draft = `other\n${intel}`;
  assert.throws(f.publish, /冲突/);
  f.state.draft = '';
  f.state.dirty = true;
  assert.throws(f.publish, /冲突/);
  assert.deepEqual(f.writes, []);
});

test('首版创建结果未知即停止；只回读已存在版，单独补发未发起版', (t) => {
  const f = fixture(t);
  f.state.timeout = apple;
  assert.throws(f.publish, /创建结果未知.*未发起/);
  assert.deepEqual(f.writes, [apple]);
  release(['--arch=arm64', 'readback', commit, hash('arm64')], f.root, f.run);
  release(['--arch=x64', 'publish', commit, hash('x64'), f.notes], f.root, f.run);
  assert.deepEqual(f.writes, [apple, intel]);
});

test('第二版创建超时时仍回读首版，确认远端后仅回读', (t) => {
  const f = fixture(t);
  f.state.timeout = intel;
  assert.throws(f.publish, /回读通过.*创建结果未知/);
  assert.deepEqual(f.downloads, [apple]);
  f.readback();
  assert.deepEqual(f.writes, [apple, intel]);
});

test('已创建但一版下载损坏不掩盖另一版结果，远端多出私有记录亦拒绝', (t) => {
  const f = fixture(t);
  f.state.corrupt = apple;
  assert.throws(f.publish, /已创建，回读失败.*摘要.*回读通过/);
  f.state.corrupt = '';
  f.state.extra = intel;
  assert.throws(f.readback, /回读通过.*资产清单/);
  assert.deepEqual(f.writes, [apple, intel]);
});
