// Run only against a freshly unpacked candidate on a disposable Windows x64 runner.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { desktopPaths } from '../platform.ts';
import { verify } from '../runtime.ts';
import { prepareUpdate } from '../update.ts';

if (process.platform !== 'win32' || process.arch !== 'x64' || !process.argv[2])
  throw Error('Windows x64: node test/windows-smoke.ts <Buildr.exe>');
const { _electron } = createRequire(path.resolve(import.meta.dirname, '../../buildr/package.json'))(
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
let original: number | undefined;
for (const restart of [false, true]) {
  console.log(restart ? "Reopen" : "First launch");
  const desktop = await _electron.launch({ executablePath, env, timeout: 30000 });
  try {
    const page = await desktop.firstWindow({ timeout: 30000 });
    await page.waitForURL('buildr://desktop/**', { timeout: 75000 });
    await page
      .locator('body')
      .filter({ hasText: /工作空间|对话|Workspace|Conversation/i })
      .waitFor({ timeout: 20000 });
    const state = await verify(target);
    console.log("Workbench and backend verified", {idle:state.idle});
    assert.ok(state.backend);
    if (!restart) {
      original = state.pid;
      execFileSync(executablePath, [], { env, timeout: 15000 });
      assert.equal(desktop.windows().length, 1);
    } else {
      assert.equal(state.pid, original);
      await prepareUpdate(target, state.backend);
    }
  } finally {
    await desktop.evaluate(({ app }: any) => app.exit(0)).catch(() => {});
    await desktop.close().catch(() => {});
  }
}
fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
console.log('Windows desktop smoke passed');
