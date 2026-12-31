import { test } from 'node:test';
import assert from 'node:assert/strict';
import { realpath, mkdtemp, rm, mkdir, writeFile, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { serveBrowser } from '../browser-host.ts';
import { localPage, localResponse, pageRoot } from '../local-page.ts';

test('桌面只加载包内页面；浏览器按需启用、一次性进入、拒绝异源与未授权写入', async (t) => {
  const source = await mkdtemp(path.join(await realpath(os.tmpdir()), 'buildr-page-'));
  t.after(() => rm(source, { recursive: true }));
  await mkdir(source + '/web-dist');
  await writeFile(source + '/web-dist/index.html', '__BUILDR_WEB_PROFILE__ __BUILDR_SESSION_TOKEN__');
  await symlink(source + '/web-dist/index.html', source + '/web-dist/escape.js');
  const backend = { origin: 'http://127.0.0.1:1', token: 'a'.repeat(64) };
  const get = (url: string) => localResponse(source, backend, new Request(url));
  assert.equal(await (await get(pageRoot + '/')).text(), 'desktop ' + backend.token);
  assert.equal(localPage('buildr://user@desktop/'),false);
  for (const url of [
    'buildr://foreign/',
    pageRoot + '/escape.js',
    pageRoot + '/%2e%2e%2findex.html',
  ])
    assert.equal((await get(url)).status, 403);
  const host = await serveBrowser(source, () => backend);
  t.after(() => host.close());
  const link = host.invite(),
    root = new URL(link).origin;
  assert.equal((await fetch(root)).status, 403);
  const response = await fetch(link, { redirect: 'manual' });
  assert.equal(response.status, 303);
  assert.equal((await fetch(link, { redirect: 'manual' })).status, 403);
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await fetch(root, { headers: { cookie } })).status, 200);
  for (const origin of [root, 'https://example.org'])
    assert.equal((await fetch(root + '/api/test', { method: 'POST', headers: { origin, cookie } })).status, 403);
});
