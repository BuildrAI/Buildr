import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { release } from './desktop-release.ts';
test('默认本地检查；仅指定原包可预发布，冲突不写、回读不重传', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buildr-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, '.dev/desktop-1.2.3'),
    name = 'Buildr-1.2.3-arm64.dmg',
    commit = 'a'.repeat(40),
    sha = createHash('sha256').update('test').digest('hex');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '1.2.3' }));
  fs.writeFileSync(path.join(dir, name), 'test');
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${sha}  ${name}\n`);
  const pair = generateKeyPairSync('ed25519'),
    publicKey = pair.publicKey.export({ format: 'pem', type: 'spki' });
  const item = {
    repo: 'BuildrAI/Buildr',
    platform: 'darwin-arm64',
    version: '1.2.3',
    asset: 'Buildr-1.2.3-arm64.zip',
    sha256: sha,
    size: 4,
  };
  const signature = sign(null, Buffer.from(JSON.stringify(item)), pair.privateKey).toString('base64');
  fs.writeFileSync(path.join(dir, item.asset), 'test');
  fs.writeFileSync(path.join(dir, 'desktop-update.json'), JSON.stringify({ ...item, signature }));
  fs.writeFileSync(
    path.join(dir, 'source.json'),
    JSON.stringify({ commit, publicKey, zipSha256: sha, version: '1.2.3', sha256: sha }),
  );
  let writes = 0,
    corrupt = false;
  const run = (cmd: string, a: string[]) => {
    if (cmd === 'git')
      return {
        remote: 'https://github.com/BuildrAI/Buildr.git',
        'rev-parse': commit,
        status: '',
        'ls-remote': writes ? `${commit}\trefs/tags/desktop-v1.2.3` : '',
      }[a[0]]!;
    assert.equal(cmd, 'gh');
    assert.equal(a.at(-1), 'github.com/BuildrAI/Buildr');
    assert.equal(a[2], 'desktop-v1.2.3');
    if (a[1] === 'create') {
      assert.ok(a.includes('--prerelease') && a.includes('--latest=false'));
      for (const file of [name, 'SHA256SUMS', item.asset, 'desktop-update.json'])
        assert.ok(a.includes(path.join(dir, file)));
      writes++;
    } else if (a[1] === 'view') return JSON.stringify({ tagName: a[2], isDraft: false, isPrerelease: true });
    else {
      assert.equal(a[1], 'download');
      const temp = a[a.indexOf('--dir') + 1];
      for (const file of [name, 'SHA256SUMS', item.asset, 'desktop-update.json'])
        fs.copyFileSync(path.join(dir, file), path.join(temp, file));
      if (corrupt) fs.writeFileSync(path.join(temp, name), 'bad');
    }
    return '';
  };
  assert.equal(release([], root, () => assert.fail()).sha, sha);
  const publish = () => release(['publish', commit, sha, path.join(root, 'package.json')], root, run);
  assert.throws(() => release(['publish', commit, 'wrong', ''], root, run), /授权/);
  publish();
  assert.throws(publish, /冲突/);
  corrupt = true;
  assert.throws(() => release(['readback', commit, sha], root, run), /摘要/);
  assert.equal(writes, 1);
});

test('Intel 独立标签仅发布四份 x64 资产，回读不重发，不接受其他架构来源', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buildr-release-intel-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, '.dev/desktop-1.2.3-x64');
  const tag = 'desktop-x64-v1.2.3';
  const commit = 'b'.repeat(40);
  const sha = createHash('sha256').update('test').digest('hex');
  const files = ['Buildr-1.2.3-x64.dmg', 'SHA256SUMS-x64', 'Buildr-1.2.3-x64.zip', 'desktop-update-x64.json'];
  const pair = generateKeyPairSync('ed25519');
  const item = {
    repo: 'BuildrAI/Buildr',
    platform: 'darwin-x64',
    version: '1.2.3',
    asset: files[2],
    sha256: sha,
    size: 4,
  };
  fs.mkdirSync(dir, { recursive: true });
  const metadata = path.join(root, 'package.json');
  fs.writeFileSync(metadata, JSON.stringify({ version: item.version }));
  for (const name of [files[0], files[2]]) fs.writeFileSync(path.join(dir, name), 'test');
  fs.writeFileSync(path.join(dir, files[1]), `${sha}  ${files[0]}\n`);
  const signature = sign(null, Buffer.from(JSON.stringify(item)), pair.privateKey).toString('base64');
  fs.writeFileSync(path.join(dir, files[3]), JSON.stringify({ ...item, signature }));
  const publicKey = pair.publicKey.export({ format: 'pem', type: 'spki' });
  const saveReceipt = (platform: string) =>
    fs.writeFileSync(
      path.join(dir, 'source.json'),
      JSON.stringify({ platform, commit, publicKey, zipSha256: sha, version: item.version, sha256: sha }),
    );
  let writes = 0;
  const run = (cmd: string, a: string[]) => {
    if (cmd === 'git') {
      if (a[0] === 'remote') return 'https://github.com/BuildrAI/Buildr.git';
      if (a[0] === 'rev-parse') return commit;
      if (a[0] === 'status') return '';
      assert.deepEqual(a, ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`]);
      return writes ? `${commit}\trefs/tags/${tag}` : '';
    }
    assert.equal(cmd, 'gh');
    assert.equal(a[2], tag);
    if (a[1] === 'create') {
      assert.deepEqual(
        a.slice(3, a.indexOf('--target')),
        files.map((name) => path.join(dir, name)),
      );
      assert.ok(a.includes('--prerelease') && a.includes('--latest=false'));
      writes++;
    } else if (a[1] === 'view') return JSON.stringify({ tagName: tag, isDraft: false, isPrerelease: true });
    else {
      assert.equal(a[1], 'download');
      for (const file of files) {
        assert.ok(a.includes(file));
        fs.copyFileSync(path.join(dir, file), path.join(a[a.indexOf('--dir') + 1], file));
      }
    }
    return '';
  };
  const publish = () => release(['--arch=x64', 'publish', commit, sha, metadata], root, run);
  saveReceipt('darwin-arm64');
  assert.throws(publish, /架构/);
  assert.equal(writes, 0);
  saveReceipt(item.platform);
  assert.equal(release(['--arch=x64', 'check'], root, run).tag, tag);
  publish();
  assert.throws(publish, /冲突/);
  release(['--arch=x64', 'readback', commit, sha], root, run);
  assert.equal(writes, 1);
});
