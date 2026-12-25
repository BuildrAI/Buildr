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
