// Run only against a fresh installer pair on a disposable Windows x64 runner.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { desktopPaths } from '../platform.ts';
import { verify } from '../runtime.ts';
import { check, download } from '../feed.ts';
import { launchSetup } from '../windows-update.ts';
import { prepareUpdate } from '../update.ts';

if (
  process.platform !== 'win32' ||
  process.arch !== 'x64' ||
  !process.argv[2] ||
  process.argv[3] !== '--disposable-vm'
)
  throw Error('Windows x64: node test/windows-smoke.ts <installers> --disposable-vm');
const { chromium } = createRequire(path.resolve(import.meta.dirname, '../../buildr/package.json'))(
  'playwright-core',
);
const installers = fs.realpathSync(process.argv[2]);
const folder = path.join(process.env.LOCALAPPDATA!, 'Programs', 'Buildr');
assert.ok(!fs.existsSync(folder));
for (const dir of ['Buildr Candidate', 'Buildr Desktop Candidate'])
  assert.ok(!fs.existsSync(path.join(process.env.LOCALAPPDATA!, dir)));
execFileSync(path.join(installers, 'Buildr-0.0.1-windows-x64-Setup.exe'), ['/S'], { timeout: 120000 });
const executablePath = fs.realpathSync(path.join(folder, 'Buildr.exe'));
const version = () =>
  JSON.parse(fs.readFileSync(path.join(folder, 'resources/app/package.json'), 'utf8')).version;
assert.equal(version(), '0.0.1');
console.log('Setup installed');
const resources = path.join(path.dirname(executablePath), 'resources');
const source = path.join(resources, 'product');
const desktopId = JSON.parse(
  fs.readFileSync(path.join(source, 'installation-origin.json'), 'utf8'),
).ownershipIdentity;
assert.ok(desktopId);
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'Buildr 测试 '));
const env = {
  ...process.env,
  PATH: path.join(process.env.SystemRoot!, 'System32'),
};
const { home, data, node } = desktopPaths(resources, root, env);
const target = { source, data, desktopId };
fs.mkdirSync(home, { recursive: true });
fs.writeFileSync(path.join(home, 'introduced'), '1');
assert.equal(
  execFileSync(node, [path.join(resources, 'node_modules/npm/bin/npm-cli.js'), '--version'], {
    env,
    encoding: 'utf8',
    timeout: 20000,
  }).trim(),
  '11.19.0',
);
function diagnose() {
  const log = path.join(home, 'desktop.log');
  const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  const errors = text.match(/ERR_[A-Z_]+|EACCES|EPERM|ENOENT|EADDRINUSE|Error: [^\n]{1,160}/g) || [];
  console.error('Probe status', {
    instance: fs.existsSync(path.join(data, 'instance.json')),
    logBytes: text.length,
    errors: errors.slice(-4).map((m) => m.replace(/[a-z0-9_-]{25,}/gi, '...')),
  });
}
const deadline = setTimeout(() => {
  diagnose();
  process.exit(1);
}, 250000);
deadline.unref();
const key = fs.readFileSync(path.join(resources, 'update-public.pem'), 'utf8');
const manifest = 'desktop-update-windows-x64.json';
const asset = 'Buildr-0.0.2-windows-x64-Setup.exe';
const request: typeof fetch = async (url) => {
  const target = String(url);
  if (target.endsWith('/releases.atom'))
    return new Response(
      `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><link rel="alternate" href="https://github.com/BuildrAI/Buildr/releases/tag/desktop-v0.0.2"/></entry></feed>`,
    );
  if (target.endsWith('/expanded_assets/desktop-v0.0.2'))
    return new Response(
      `<a href="/BuildrAI/Buildr/releases/download/desktop-v0.0.2/${manifest}">m</a><a href="/BuildrAI/Buildr/releases/download/desktop-v0.0.2/${asset}">a</a>`,
    );
  if (target.startsWith('https://api.github.com/'))
    return Response.json([{ tag_name: 'desktop-v0.0.2', assets: [{ name: manifest }, { name: asset }] }]);
  const name = target.split('/').pop()!;
  assert.ok([manifest, asset].includes(name));
  return new Response(await fs.openAsBlob(path.join(installers, name)));
};
const update = await check(version(), key, request, 'windows-x64');
assert.ok(update);
const setup = path.join(root, 'Setup.exe');
await download(update, setup, () => {}, request, 'windows-x64');
let original: number | undefined;
for (const restart of [false, true]) {
  console.log(restart ? 'Reopen' : 'First launch');
  const logFile = path.join(root, `electron-${restart}.log`);
  const log = fs.openSync(logFile, 'w');
  const child = spawn(executablePath, ['--remote-debugging-port=0'], { env, stdio: ['ignore', log, log] });
  fs.closeSync(log);
  assert.ok(child.pid);
  const end = Date.now() + 30000;
  let endpoint: string | undefined;
  while (!endpoint && Date.now() < end) {
    await delay(250);
    endpoint = fs
      .readFileSync(logFile, 'utf8')
      .match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[a-f0-9-]+)/)?.[1];
  }
  assert.ok(endpoint, 'No local DevTools endpoint');
  const desktop = await chromium.connectOverCDP(endpoint, { timeout: 15000 });
  const context = desktop.contexts()[0];
  try {
    console.log('Electron launched');
    const page = context.pages()[0] || (await context.waitForEvent('page', { timeout: 30000 }));
    console.log('Window created');
    await page.waitForURL('buildr://desktop/**', { timeout: 75000 });
    console.log('Local URL loaded');
    await page
      .locator('body')
      .filter({ hasText: /工作空间|对话|Workspace|Conversation/i })
      .waitFor({ timeout: 20000 });
    const state = await verify(target);
    console.log('Workbench and backend verified', { idle: state.idle });
    assert.ok(state.backend);
    if (!restart) {
      original = state.pid;
      assert.throws(() => execFileSync(setup, ['/S'], { timeout: 60000 }));
      assert.equal(version(), '0.0.1');
      fs.writeFileSync(path.join(data, 'test-data'), 'keep');
      execFileSync(executablePath, [], { env, timeout: 15000, stdio: 'ignore' });
      console.log('Second instance returned');
      assert.equal(context.pages().length, 1);
    } else {
      assert.equal(state.pid, original);
      await prepareUpdate(target, state.backend);
      console.log('Idle shutdown verified');
    }
  } catch (error) {
    diagnose();
    console.error(String(error).slice(0, 250));
    throw error;
  } finally {
    console.log('Closing test window');
    await desktop.close();
    execFileSync(
      'pwsh',
      ['-NoProfile', '-File', path.join(import.meta.dirname, 'windows-close.ps1'), String(child.pid)],
      { stdio: 'inherit', timeout: 30000 },
    );
    console.log('Window closed');
  }
}
await launchSetup(setup, update.sha256, path.join(data, 'instance.json'));
const until = Date.now() + 95000;
let next;
while (Date.now() < until) {
  await delay(1000);
  try {
    if (version() !== '0.0.2') continue;
    next = await verify({
      ...target,
      desktopId: JSON.parse(fs.readFileSync(path.join(source, 'installation-origin.json'), 'utf8'))
        .ownershipIdentity,
    });
    if (next.idle) break;
  } catch {}
}
assert.ok(next?.idle && next.backend, 'No healthy restart');
assert.notEqual(next.pid, original);
assert.equal(checkData(), 'keep');
console.log('Signed update restarted with data');
const pid = execFileSync(
  'pwsh',
  ['-NoProfile', '-Command', `(Get-Process Buildr | Where-Object {$_.MainWindowHandle -ne 0}).Id`],
  { encoding: 'utf8' },
).trim();
assert.match(pid, /^\d+$/);
execFileSync('pwsh', ['-NoProfile', '-File', path.join(import.meta.dirname, 'windows-close.ps1'), pid], {
  stdio: 'inherit',
  timeout: 30000,
});
await prepareUpdate(
  {
    ...target,
    desktopId: JSON.parse(fs.readFileSync(path.join(source, 'installation-origin.json'), 'utf8'))
      .ownershipIdentity,
  },
  next.backend,
);
execFileSync(path.join(folder, 'Uninstall.exe'), ['/S'], { timeout: 60000 });
for (let i = 0; i < 60 && fs.existsSync(folder); i++) await delay(500);
function checkData() {
  return fs.readFileSync(path.join(data, 'test-data'), 'utf8');
}
assert.ok(!fs.existsSync(folder));
assert.equal(checkData(), 'keep');
console.log('Uninstalled and preserved data');
fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
console.log('Windows desktop smoke passed');
