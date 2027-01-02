import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { releaseBody, updateNotes, updateDetail } from '../release-notes.ts';
import { updatePolicy, retryTime } from '../update-policy.ts';
import { check } from '../feed.ts';

const atomEmpty = '<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>';

test('原生弹窗只排版变化列表，兼容旧发布正文', () => {
  const notes = '- 草稿自动保存。\n- 侧栏显示主题。';
  const legacy =
    '### 0.1.3 更新内容\n\n- **草稿**自动保存。\n- [侧栏](https://example.org)显示`主题`。\n\n三端来自同一提交。\n\nmacOS：下载 DMG';
  const expected = '•  草稿自动保存。\n\n•  侧栏显示主题。';
  assert.equal(updateNotes(legacy), expected);
  assert.equal(updateNotes(releaseBody(notes) + '\n\n- 下载 DMG'), expected);
  assert.match(updateDetail(expected, 191 * 1024 ** 2), /主题。\n\n下载大小：191 MB\n请先保存/);
  assert.equal(updateNotes('macOS：下载 DMG'), '');
  for (const bad of ['', '## 标题', '- 下载 arm64.dmg', '- 重复\n- 重复', '- ' + '长'.repeat(73)])
    assert.throws(() => releaseBody(bad), /版本说明/);
});
test('限流区分权限错误、相对秒数、绝对时间及未知重置时间', () => {
  const now = 1800000000000;
  const retry = (status: number, headers: Record<string, string>) =>
    retryTime(new Response(null, { status, headers }), now);
  assert.equal(retry(403, { 'x-ratelimit-reset': '1800000300' }), undefined);
  assert.equal(retry(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000300' }), now + 300000);
  assert.equal(retry(429, { 'retry-after': new Date(now + 15000).toUTCString() }), now + 15000);
  assert.equal(retry(429, {}), now + 60000);
});
test('自动及手动跨重启复用列表，冷却不发请求，到期重查并支持 ETag 304', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-policy-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  let calls = 0,
    time = Date.now();
  const seenHeaders: Array<string | null> = [];
  const run = () => {
    const policy = updatePolicy(
      path.join(root, 'list'),
      async (_url, init) => {
        seenHeaders.push(new Headers(init?.headers).get('if-none-match'));
        calls++;
        if (calls === 2) return new Response(null, { status: 429, headers: { 'retry-after': '75' } });
        if (calls === 3) return new Response(null, { status: 304, headers: { etag: 'W/"atom-v1"' } });
        return new Response(atomEmpty, { headers: { etag: 'W/"atom-v1"' } });
      },
      () => time,
    );
    return check('0.1.3', '', policy.request, 'arm64', policy);
  };
  await run();
  time += 599999;
  await run();
  assert.equal(calls, 1);
  time++;
  await assert.rejects(run(), /GitHub 更新服务器限流.*2 分钟/);
  time += 60000;
  await assert.rejects(run(), /15 秒/);
  assert.equal(calls, 2);
  time += 15000;
  assert.equal(await run(), null);
  assert.equal(calls, 3);
  assert.deepEqual(seenHeaders, [null, 'W/"atom-v1"', 'W/"atom-v1"']);
});

test('主机隔离冷却期：api.github.com 限流不阻塞 github.com 且不清空缓存列表', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-host-limit-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const cacheFile = path.join(root, 'cache');
  const time = Date.now();
  const policy = updatePolicy(
    cacheFile,
    async (url) => {
      if (String(url).startsWith('https://api.github.com/')) {
        return new Response(null, {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.ceil((time + 300000) / 1000)) },
        });
      }
      return new Response('ok');
    },
    () => time,
  );
  policy.write([{ tag_name: 'desktop-v0.1.4', body: '', assets: [] }], 'atom', 'W/"saved"');
  await assert.rejects(policy.request('https://api.github.com/repos/BuildrAI/Buildr/releases'), /限流/);
  assert.equal((await policy.request('https://github.com/BuildrAI/Buildr/releases.atom')).status, 200);
  const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  assert.equal(saved.list[0].tag_name, 'desktop-v0.1.4');
  assert.equal(saved.etags.atom, 'W/"saved"');
  assert.ok(saved.limits['api.github.com'] > time);
  assert.equal(saved.limits['github.com'], undefined);
});

test('次级限流无时间头时建议等一分钟，不把普通 403 解释为限流', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-limit-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const policy = updatePolicy(path.join(root, 'list'), async (url) =>
    Response.json({ message: String(url) }, { status: 403 }),
  );
  assert.equal((await policy.request('forbidden')).status, 403);
  await assert.rejects(policy.request('You have exceeded a secondary rate limit.'), /约 1 分钟/);
});
