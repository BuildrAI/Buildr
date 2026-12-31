import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backendNetworkEnvironment, desktopPaths, titleBarOptions, windowsEnvironment } from '../platform.ts';

test('Windows paths retain spaces and Unicode and keep state outside the package', () => {
  const user = 'C:\\Users\\小 陈';
  const resources = 'D:\\应用 程序\\Buildr\\resources';
  const env = { LOCALAPPDATA: 'D:\\用户 数据' };
  const paths = desktopPaths(resources, user, env, 'win32');
  assert.equal(paths.node, resources + '\\node.exe');
  assert.equal(paths.home, 'D:\\用户 数据\\Buildr Desktop Candidate');
  assert.equal(paths.data, 'D:\\用户 数据\\Buildr Candidate');
  assert.equal(desktopPaths(resources, user, {}, 'win32').data, user + '\\AppData\\Local\\Buildr Candidate');
  assert.throws(() => desktopPaths(resources, user, { LOCALAPPDATA: 'relative' }, 'win32'));
});
test('pass system paths, not shell overrides or account secrets', () => {
  const env = windowsEnvironment({
    USERPROFILE: 'C:\\Users\\me',
    SystemRoot: 'C:\\Windows',
    Path: 'D:\\git',
    NODE_OPTIONS: '--inspect',
    GITHUB_TOKEN: 'test',
    BUILDR_INSTALLATION_IDENTITY: 'foreign',
  });
  assert.deepEqual(env, {
    HOME: 'C:\\Users\\me',
    USERPROFILE: 'C:\\Users\\me',
    SystemRoot: 'C:\\Windows',
    PATH: 'D:\\git',
  });
});
test('macOS preserves existing desktop profile', () => {
  assert.deepEqual(desktopPaths('/app/Contents/Resources', '/Users/me', {}, 'darwin'), {
    home: '/Users/me/Library/Application Support/Buildr Desktop Candidate',
    data: '/Users/me/Library/Application Support/Buildr Candidate',
    node: '/app/Contents/Resources/node',
  });
});

import { launchSetup, installedWindowsRoot } from '../windows-update.ts';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('Setup 交接前重新检查文件、安装目录和后台记录', async (t) => {
  const dir = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'Buildr setup '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'Setup.exe'),
    record = path.join(dir, 'instance.json');
  writeFileSync(file, 'candidate');
  const hash = createHash('sha256').update('candidate').digest('hex');
  assert.throws(() => installedWindowsRoot(dir, dir), /Setup/);
  writeFileSync(record, '{}');
  await assert.rejects(launchSetup(file, hash, record), /已变化/);
  rmSync(record);
  writeFileSync(file, 'changed');
  await assert.rejects(launchSetup(file, hash, record), /已变化/);
});

test('only macOS integrates native controls into the product bar', () => {
  assert.deepEqual(titleBarOptions('darwin'), {titleBarStyle: 'hidden', trafficLightPosition: {x:14,y:15}});
  assert.deepEqual(titleBarOptions('win32'), {});
  assert.deepEqual(titleBarOptions('linux'), {});
});

test('后台仅传递明确的代理和绝对证书路径，不向浏览器助手或 Node 注入其他选项', () => {
  const ca = path.resolve('test CA.pem');
  const source = {
    HTTPS_PROXY: 'http://upper.invalid:80', https_proxy: 'http://lower.invalid:3128',
    NO_PROXY: '.internal', ALL_PROXY: 'socks5://local.invalid:3000',
    NODE_EXTRA_CA_CERTS: ca, SSL_CERT_FILE: ca, SSL_CERT_DIR: path.dirname(ca),
    NODE_TLS_REJECT_UNAUTHORIZED: '0', NODE_OPTIONS: '--require=bad', OPENAI_API_KEY: 'private',
  };
  const env = backendNetworkEnvironment(source);
  assert.equal(env.HTTPS_PROXY, source.https_proxy);
  assert.equal(env.https_proxy, source.https_proxy);
  assert.equal(env.NODE_USE_ENV_PROXY, '1');
  assert.equal(env.ALL_PROXY, source.ALL_PROXY);
  assert.equal(env.HTTP_PROXY, undefined);
  assert.equal(env.NO_PROXY, '.internal,localhost,127.0.0.1,::1,[::1]');
  assert.equal(env.no_proxy, env.NO_PROXY);
  assert.equal(env.NODE_EXTRA_CA_CERTS, ca);
  assert.equal(env.SSL_CERT_FILE, ca);
  assert.equal(env.SSL_CERT_DIR, path.dirname(ca));
  for (const key of ['NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_OPTIONS', 'OPENAI_API_KEY']) assert.equal(env[key], undefined);
  assert.equal(windowsEnvironment(source).HTTPS_PROXY, undefined);
  assert.deepEqual(backendNetworkEnvironment({ NODE_EXTRA_CA_CERTS: 'relative.pem', HTTP_PROXY: 'bad', HTTPS_PROXY: 'http://bad%XX@host' }), {});
  assert.equal(backendNetworkEnvironment({ ...source, NODE_USE_ENV_PROXY: '0' }).NODE_USE_ENV_PROXY, undefined);
});

test('Node 后台通过代理访问外部 HTTPS，回环接口不出本机', async t => {
  const tunnels: string[] = [];
  const proxy = createServer();
  proxy.on('connect', (request, socket) => {
    tunnels.push(request.url!);
    socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n');
  });
  const local = createServer((_, response) => response.end('direct'));
  for (const server of [proxy, local]) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.close(); server.closeAllConnections(); });
  }
  const url = (server: typeof proxy) => `http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    await fetch('https://catalog.invalid', {signal:AbortSignal.timeout(3000)}).catch(()=>{});
    console.log(await (await fetch('${url(local)}')).text());
  `], { timeout: 10000, env: {
    ...(process.platform === 'win32' ? windowsEnvironment(process.env) : {}),
    ...backendNetworkEnvironment({ HTTP_PROXY: url(proxy), HTTPS_PROXY: url(proxy) }),
  }});
  assert.equal(stdout.trim(), 'direct');
  assert.deepEqual(tunnels, ['catalog.invalid:443']);
});
