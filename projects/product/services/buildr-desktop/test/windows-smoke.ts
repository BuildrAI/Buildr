// Run only against a freshly unpacked candidate on a disposable Windows x64 runner.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { desktopPaths } from '../platform.ts';
import { verify } from '../runtime.ts';
import { prepareUpdate } from '../update.ts';

if (process.platform !== 'win32' || process.arch !== 'x64' || !process.argv[2])
  throw Error('Windows x64: node test/windows-smoke.ts <Buildr.exe>');
const { chromium } = createRequire(path.resolve(import.meta.dirname, '../../buildr/package.json'))(
  'playwright-core',
);
const executablePath = fs.realpathSync(process.argv[2]);
const resources = path.join(path.dirname(executablePath), 'resources');
const source = path.join(resources, 'product');
const desktopId = JSON.parse(
  fs.readFileSync(path.join(source, 'installation-origin.json'), 'utf8'),
).ownershipIdentity;
assert.ok(desktopId);
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'Buildr 测试 '));
const env = {
  ...process.env,
  LOCALAPPDATA: root,
  APPDATA: root,
  USERPROFILE: root,
  HOME: root,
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
}, 130000);
deadline.unref();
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
fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
console.log('Windows desktop smoke passed');
