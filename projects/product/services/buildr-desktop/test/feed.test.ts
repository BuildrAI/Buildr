import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { manifest, check, authenticate, download, newer, parseAtomReleases, parseExpandedAssets } from '../feed.ts';
const pair = generateKeyPairSync('ed25519');
const key = String(pair.publicKey.export({ format: 'pem', type: 'spki' }));
const item = manifest('0.1.10', createHash('sha256').update('data').digest('hex'), 4);
const signedItem = (value: typeof item) => ({
  ...value,
  signature: sign(null, Buffer.from(JSON.stringify(value)), pair.privateKey).toString('base64'),
});
const signed = signedItem(item);
const assets = (...names: string[]) => names.map((name) => ({ name }));
const atomXml = (items: Array<{ tag: string; html?: string }>) =>
  `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${items
    .map(
      ({ tag, html = '' }) =>
        `<entry><link type="text/html" rel="alternate" href="https://github.com/BuildrAI/Buildr/releases/tag/${tag}"/><content type="html">${html}</content></entry>`,
    )
    .join('')}</feed>`;
const expandedHtml = (tag: string, ...names: string[]) =>
  `<ul>${names
    .map((name) => `<li><a href="/BuildrAI/Buildr/releases/download/${tag}/${name}">${name}</a></li>`)
    .join('')}</ul>`;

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
    const target = String(url);
    if (target.endsWith('/releases.atom')) return new Response('', { status: 404 });
    if (target.startsWith('https://api.github.com/'))
      return Response.json([
        armOnly,
        {
          tag_name: 'desktop-x64-v0.1.10',
          assets: assets('desktop-update.json', item.asset, 'desktop-update-x64.json', file),
        },
      ]);
    urls.push(target);
    return target.endsWith('.json') ? Response.json(signedItem(intel)) : new Response('data');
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
      const target = String(url);
      if (target.endsWith('/releases.atom')) return new Response('', { status: 404 });
      if (target.startsWith('https://api.github.com/')) {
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

test('匿名 API 配额耗尽或冷却中仍可通过 releases.atom 与 expanded_assets 安全发现并验证更新', async (t) => {
  const { updatePolicy } = await import('../update-policy.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-atom-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const cacheFile = path.join(root, 'desktop-releases-arm64-v1.json');
  const futureReset = Date.now() + 3600000;
  fs.writeFileSync(cacheFile, JSON.stringify({ until: futureReset }));
  let apiCalls = 0,
    atomCalls = 0,
    assetCalls = 0,
    manifestCalls = 0;
  const seenSources: string[] = [];
  const policy = updatePolicy(cacheFile, async (url) => {
    const target = String(url);
    if (target.startsWith('https://api.github.com/')) {
      apiCalls++;
      return new Response('API rate limit exceeded', {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.ceil(futureReset / 1000)) },
      });
    }
    if (target === 'https://github.com/BuildrAI/Buildr/releases.atom') {
      atomCalls++;
      return new Response(
        atomXml([
          {
            tag: 'desktop-v0.1.10',
            html: '&lt;h2&gt;更新内容&lt;/h2&gt;&lt;ul&gt;&lt;li&gt;支持无 API 配额更新。&lt;/li&gt;&lt;/ul&gt;&lt;h2&gt;安装与校验&lt;/h2&gt;&lt;p&gt;下载 DMG&lt;/p&gt;',
          },
          { tag: 'v0.1.0-rc.99' },
        ]),
        { headers: { 'content-type': 'application/atom+xml', etag: 'W/"atom-1"' } },
      );
    }
    if (target === 'https://github.com/BuildrAI/Buildr/releases/expanded_assets/desktop-v0.1.10') {
      assetCalls++;
      return new Response(expandedHtml('desktop-v0.1.10', 'desktop-update.json', item.asset));
    }
    if (target === 'https://github.com/BuildrAI/Buildr/releases/download/desktop-v0.1.10/desktop-update.json') {
      manifestCalls++;
      return Response.json(signed);
    }
    throw Error('unexpected url: ' + target);
  });
  const result = await check('0.1.9', key, policy.request, 'arm64', policy, (source, candidate) => {
    seenSources.push(`${source}:${candidate}`);
  });
  assert.equal(result?.version, '0.1.10');
  assert.equal(result?.notes, '•  支持无 API 配额更新。');
  assert.deepEqual([apiCalls, atomCalls, assetCalls, manifestCalls], [0, 1, 1, 1]);
  assert.deepEqual(seenSources, ['atom:0.1.10']);
});

test('Atom 订阅严格校验标签与资产路径，不接受跨标签或目录穿越链接', () => {
  const parsed = parseAtomReleases(
    atomXml([
      { tag: 'desktop-v0.1.10', html: '&lt;ul&gt;&lt;li&gt;修复 &amp;amp; 优化&lt;/li&gt;&lt;/ul&gt;' },
      { tag: 'desktop-v0.1.10/../../evil' },
      { tag: 'v0.1.0-rc.99' },
    ]),
  );
  assert.equal(parsed.entryCount, 3);
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.entries[0].tag_name, 'desktop-v0.1.10');
  assert.equal(parsed.entries[0].body, '- 修复 & 优化');
  const assetsParsed = parseExpandedAssets(
    `<a href="/BuildrAI/Buildr/releases/download/desktop-v0.1.10/desktop-update.json">ok</a>
     <a href="/BuildrAI/Buildr/releases/download/desktop-v0.1.10/../escape.zip">bad</a>
     <a href="/Other/Repo/releases/download/desktop-v0.1.10/evil.zip">bad</a>
     <a href="https://github.com/BuildrAI/Buildr/releases/download/desktop-v0.1.10/Buildr-0.1.10-arm64.zip">ok2</a>`,
    'desktop-v0.1.10',
  );
  assert.deepEqual(assetsParsed, [{ name: 'desktop-update.json' }, { name: 'Buildr-0.1.10-arm64.zip' }]);
});

test('Atom 满 10 条且无桌面发行时回退 API；若 API 也限流则报错而不是误报最新', async (t) => {
  const { updatePolicy } = await import('../update-policy.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-fallback-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const tenNonDesktop = Array.from({ length: 10 }, (_, i) => ({ tag: `v0.1.0-rc.${90 + i}` }));
  const policy = updatePolicy(path.join(root, 'cache'), async (url) => {
    const target = String(url);
    if (target.endsWith('/releases.atom')) return new Response(atomXml(tenNonDesktop));
    return new Response(null, { status: 429, headers: { 'retry-after': '120' } });
  });
  await assert.rejects(check('0.1.9', key, policy.request, 'arm64', policy), /GitHub 更新服务器限流/);
});

test('Atom 发现的新版仅有一半资产时报不完整，不误报最新', async () => {
  const request: typeof fetch = async (url) => {
    const target = String(url);
    if (target.endsWith('/releases.atom')) return new Response(atomXml([{ tag: 'desktop-v0.1.10' }]));
    if (target.endsWith('/expanded_assets/desktop-v0.1.10'))
      return new Response(expandedHtml('desktop-v0.1.10', 'desktop-update.json'));
    throw Error('unexpected url: ' + target);
  };
  await assert.rejects(check('0.1.9', key, request, 'arm64'), /不完整/);
});

test('Atom 发现后签名篡改、架构不符或非 GitHub 重定向直接拒绝，不回退请求 API', async () => {
  const withUrl = (body: string, url: string) => {
    const res = new Response(body);
    Object.defineProperty(res, 'url', { value: url });
    return res;
  };
  for (const [label, pattern, respond] of [
    ['tampered', /签名/, (url: string) => withUrl(JSON.stringify({ ...signed, size: 999 }), url)],
    [
      'wrong-arch',
      /签名/,
      (url: string) => withUrl(JSON.stringify(signedItem(manifest(item.version, item.sha256, item.size, 'x64'))), url),
    ],
    ['bad-origin', /非 GitHub/, () => withUrl(JSON.stringify(signed), 'https://evil.example.com/desktop-update.json')],
  ] as const) {
    let apiCalls = 0;
    const request: typeof fetch = async (url) => {
      const target = String(url);
      if (target.startsWith('https://api.github.com/')) {
        apiCalls++;
        throw Error('should not fall back to API for ' + label);
      }
      if (target.endsWith('/releases.atom')) return withUrl(atomXml([{ tag: 'desktop-v0.1.10' }]), target);
      if (target.endsWith('/expanded_assets/desktop-v0.1.10'))
        return withUrl(expandedHtml('desktop-v0.1.10', 'desktop-update.json', item.asset), target);
      return respond(target);
    };
    await assert.rejects(check('0.1.9', key, request, 'arm64'), pattern);
    assert.equal(apiCalls, 0, label + ' must not hit API');
  }
  let redirectApiCalls = 0;
  const atomRedirect: typeof fetch = async (url) => {
    const target = String(url);
    if (target.startsWith('https://api.github.com/')) redirectApiCalls++;
    return withUrl(atomXml([{ tag: 'desktop-v0.1.10' }]), 'https://evil.example.com/releases.atom');
  };
  await assert.rejects(check('0.1.9', key, atomRedirect, 'arm64'), /非 GitHub/);
  assert.equal(redirectApiCalls, 0);
});
