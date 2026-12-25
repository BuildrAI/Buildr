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
const signed = {
  ...item,
  signature: sign(null, Buffer.from(JSON.stringify(item)), pair.privateKey).toString('base64'),
};
test('预发布按数字排序，只取桌面新版，不降级', async () => {
  const request: typeof fetch = async (url) =>
    String(url).endsWith('desktop-update.json')
      ? Response.json(signed)
      : Response.json([
          { tag_name: 'v9.0.0' },
          { tag_name: 'desktop-v0.2.0', draft: true },
          { tag_name: 'desktop-v0.1.10', prerelease: true },
          { tag_name: 'desktop-v0.1.9' },
        ]);
  assert.equal((await check('0.1.9', key, request))?.version, item.version);
  assert.equal(await check('0.1.10', key, request), null);
  assert.equal(await check('1.0.0', key, request), null);
  assert.throws(() => newer('0.1.09', '0.1.8'));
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
    );
    if (value === 'data') await action;
    else await assert.rejects(action);
  }
});
