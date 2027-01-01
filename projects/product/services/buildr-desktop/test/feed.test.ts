import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { manifest, check, authenticate, download, newer } from '../feed.ts';
const pair = generateKeyPairSync('ed25519');
const key = String(pair.publicKey.export({ format: 'pem', type: 'spki' }));
const item = manifest('0.1.10', createHash('sha256').update('data').digest('hex'), 4);
const signedItem = (value: typeof item) => ({
  ...value,
  signature: sign(null, Buffer.from(JSON.stringify(value)), pair.privateKey).toString('base64'),
});
const signed = signedItem(item);
const assets = (...names: string[]) => names.map((name) => ({ name }));
test('预发布按数字排序，只取桌面新版，不降级', async () => {
  const request: typeof fetch = async (url) =>
    String(url).endsWith('desktop-update.json')
      ? Response.json(signed)
      : Response.json([
          { tag_name: 'v9.0.0' },
          { tag_name: 'desktop-x64-v9.0.0', assets: assets('desktop-update.json', item.asset) },
          { tag_name: 'desktop-v0.2.0', draft: true },
          {
            tag_name: 'desktop-v0.1.10',
            prerelease: true,
            assets: assets('desktop-update.json', 'Buildr-0.1.10-arm64.zip'),
          },
          { tag_name: 'desktop-v0.1.9' },
        ]);
  assert.equal((await check('0.1.9', key, request, 'arm64'))?.version, item.version);
  assert.equal(await check('0.1.10', key, request, 'arm64'), null);
  assert.equal(await check('1.0.0', key, request, 'arm64'), null);
  assert.throws(() => newer('0.1.09', '0.1.8'));
});
test('Intel 跳过仅 arm64 的新版，同一发布只取已签名的 x64 清单与 ZIP', async (t) => {
  const intel = manifest(item.version, item.sha256, item.size, 'x64');
  const file = 'Buildr-0.1.10-x64.zip';
  assert.equal(intel.platform, 'darwin-x64');
  assert.equal(intel.asset, file);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'update-x64-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const base = 'https://github.com/BuildrAI/Buildr/releases/download/desktop-x64-v0.1.10/';
  const urls: string[] = [];
  const armOnly = {
    tag_name: 'desktop-v1.0.0',
    assets: assets('desktop-update.json', 'Buildr-1.0.0-arm64.zip'),
  };
  const request: typeof fetch = async (url) => {
    if (String(url).startsWith('https://api.github.com/'))
      return Response.json([
        armOnly,
        {
          tag_name: 'desktop-x64-v0.1.10',
          assets: assets('desktop-update.json', item.asset, 'desktop-update-x64.json', file),
        },
      ]);
    urls.push(String(url));
    return String(url).endsWith('.json') ? Response.json(signedItem(intel)) : new Response('data');
  };
  assert.equal(await check('0.1.10', key, request, 'x64'), null);
  const update = await check('0.1.9', key, request, 'x64');
  assert.ok(update);
  await download(update, path.join(root, file), () => {}, request, 'x64');
  assert.equal(fs.readFileSync(path.join(root, file), 'utf8'), 'data');
  await assert.rejects(
    download(item, path.join(root, 'wrong'), () => {}, request, 'x64'),
    /架构/,
  );
  assert.deepEqual(urls, [base + 'desktop-update-x64.json', base + file]);
  assert.throws(() => authenticate(JSON.stringify(signedItem(intel)), item.version, key, 'arm64'));
  assert.throws(() => authenticate(JSON.stringify(signed), item.version, key, 'x64'));
});
test('Intel 更新不完整时不回退到其他架构或误报最新', async () => {
  const request = async () =>
    Response.json([{ tag_name: 'desktop-x64-v1.0.0', assets: assets('desktop-update-x64.json') }]);
  await assert.rejects(check('0.1.9', key, request, 'x64'), /不完整/);
});
test('拒绝错误版本、密钥、签名、平台和清单篡改', () => {
  const text = JSON.stringify(signed);
  assert.throws(() => authenticate(text, '0.1.11', key));
  assert.throws(() =>
    authenticate(
      text,
      item.version,
      String(generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' })),
    ),
  );
  for (const patch of [
    { repo: 'fake' },
    { platform: 'win32' },
    { asset: 'other.zip' },
    { signature: 'wrong' },
    { size: 8 },
    { size: 2 ** 31 },
    { sha256: '0'.repeat(64) },
  ])
    assert.throws(() => authenticate(JSON.stringify({ ...signed, ...patch }), item.version, key));
});
test('流式下载核对长度及摘要', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'update-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  for (const value of ['data', 'dat', 'DATA', 'extra']) {
    const action = download(
      item,
      path.join(root, value),
      () => {},
      async () => new Response(value),
      'arm64',
    );
    if (value === 'data') await action;
    else await assert.rejects(action);
  }
});

test('联合标签分别验证 Windows Setup 和 Intel ZIP，拒绝其他架构', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'joint-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const arch of ['windows-x64', 'x64'] as const) {
    const pkg = manifest(item.version, item.sha256, 4, arch);
    const name = arch === 'x64' ? 'desktop-update-x64.json' : 'desktop-update-windows-x64.json';
    const request: typeof fetch = async (url) => {
      if (String(url).startsWith('https://api.github.com/'))
        return Response.json([{ tag_name: 'desktop-v0.1.10', assets: assets(name, pkg.asset) }]);
      assert.ok(String(url).includes('/desktop-v0.1.10/'));
      return String(url).endsWith(name) ? Response.json(signedItem(pkg)) : new Response('data');
    };
    const result = await check('0.1.9', key, request, arch);
    assert.ok(result);
    await download(result, path.join(dir, pkg.asset), () => {}, request, arch);
    assert.throws(() => authenticate(JSON.stringify(signedItem(pkg)), item.version, key, 'arm64'));
    assert.equal(await check(item.version, key, request, arch), null);
  }
});

test('缓存只复用发布列表，命中后仍拒绝篡改的签名清单', async (t) => {
  const { updatePolicy } = await import('../update-policy.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-cache-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  let lists = 0,
    manifests = 0;
  const run = () => {
    const policy = updatePolicy(path.join(root, 'cache'), async (url) => {
      if (String(url).startsWith('https://api.github.com/')) {
        lists++;
        return Response.json([
          {
            tag_name: 'desktop-v0.1.10',
            body: '- 恢复草稿',
            assets: assets('desktop-update.json', item.asset),
          },
        ]);
      }
      return Response.json(++manifests === 1 ? signed : { ...signed, size: 10 });
    });
    return check('0.1.9', key, policy.request, 'arm64', policy);
  };
  assert.equal((await run())?.notes, '•  恢复草稿');
  await assert.rejects(run(), /签名/);
  assert.deepEqual([lists, manifests], [1, 2]);
});
