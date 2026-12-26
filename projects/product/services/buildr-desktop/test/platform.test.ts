import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktopPaths, windowsEnvironment } from '../platform.ts';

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
