import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktopPaths, titleBarOptions, windowsEnvironment } from '../platform.ts';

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
