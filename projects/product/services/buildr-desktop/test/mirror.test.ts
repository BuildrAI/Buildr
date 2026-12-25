import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { eligible, request, preferMirror, cachePackage } from '../npm-mirror.ts';
const url = 'https://registry.npmjs.org/@openai/codex/-/codex-1.0.0.tgz';
const integrity = 'sha512-' + createHash('sha512').update('official').digest('base64');
const cli = path.resolve(import.meta.dirname, '../node_modules/npm/bin/npm-cli.js');
test('only official pinned packages for this platform are mirrored', () => {
  const item = { resolved: url, integrity };
  assert(eligible(item));
  assert(!eligible({ ...item, integrity: 'sha1-other' }));
  assert(!eligible({ ...item, resolved: url.replace('npmjs', 'evil') }));
  assert(!eligible({ ...item, os: ['!' + process.platform] }));
  assert(!eligible({ ...item, optional: true }, true));
});
test('race selects first available sample and otherwise defaults to npm', async () => {
  const slow = () => new Promise<never>(() => {});
  assert.equal(
    await preferMirror(url, async (u) => (u.includes('npmmirror') ? { url: u, total: 42 } : slow())),
    42,
  );
  assert.equal(await preferMirror(url, async (u) => (u.includes('npmjs') ? { url: u, total: 42 } : slow())), 0);
  assert.equal(
    await preferMirror(url, async () => {
      throw Error();
    }),
    0,
  );
});
test('redirects cannot leave the mirror or downgrade to http', async () => {
  for (const target of ['http://cdn.npmmirror.com/pkg', 'https://cdn.npmmirror.com.evil.invalid/pkg']) {
    let count = 0;
    await assert.rejects(
      request('https://registry.npmmirror.com/pkg', new AbortController().signal, false, async () => {
        count++;
        return Response.redirect(target);
      }),
    );
    assert.equal(count, 1);
  }
});
test('incorrect mirror bytes cannot satisfy an official digest', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'buildr-cache-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cacache = createRequire(cli)('cacache');
  const read = () => cacache.get.byDigest(path.join(dir, '_cacache'), integrity);
  const save = (text: string) =>
    cachePackage(
      { url, integrity },
      dir,
      cli,
      0,
      () => 0,
      async () => new Response(text),
    );
  await assert.rejects(save('wrong'));
  await assert.rejects(read());
  await save('official');
  assert.equal((await read()).toString(), 'official');
});
