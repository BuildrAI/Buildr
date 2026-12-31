import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { macArch, macFiles, verifyMacBundle } from '../macos.ts';
import { macOptions } from '../macos-runtime.ts';

test('制包明确选择目标，保留旧版名称，不允许同版本资产相互覆盖', () => {
  assert.deepEqual(macOptions(['--dmg', '--arch=x64']), { arch: 'x64', dmg: true });
  assert.deepEqual(macOptions(['--arch', 'arm64']), { arch: 'arm64', dmg: false });
  assert.throws(() => macOptions(['--arch=x64', '--arch=arm64']));
  assert.throws(() => macOptions(['--target=x64']));
  assert.throws(() => macArch('ia32'));
  const arm = macFiles('1.2.3', 'arm64');
  const intel = macFiles('1.2.3', 'x64');
  assert.equal(arm.app, 'Buildr.app');
  assert.equal(arm.directory, 'desktop-1.2.3');
  assert.equal(arm.dmg, 'Buildr-1.2.3-arm64.dmg');
  assert.equal(arm.manifest, 'desktop-update.json');
  assert.equal(arm.sums, 'SHA256SUMS');
  assert.equal(intel.dmg, 'Buildr-1.2.3-x64.dmg');
  for (const key of Object.keys(arm) as (keyof typeof arm)[]) assert.notEqual(arm[key], intel[key]);
});

test('检查包内主程序、框架、助手、Node 和更新程序的实际架构', (t) => {
  const bundle = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-arch-'));
  t.after(() => fs.rmSync(bundle, { recursive: true }));
  const x64 = Buffer.from('cffaedfe07000001', 'hex');
  const arm64 = Buffer.from('cffaedfe0c000001', 'hex');
  const programs = [
    'MacOS/Buildr',
    'Resources/node',
    'Frameworks/Electron Framework.framework/Electron Framework',
    'Frameworks/Electron Helper.app/Contents/MacOS/Electron Helper',
    'Frameworks/Libraries/libffmpeg.dylib',
    'Resources/install-update',
  ].map((name) => path.join(bundle, 'Contents', name));
  for (const file of programs) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, x64, { mode: 0o755 });
  }
  verifyMacBundle(bundle, 'x64', true);
  for (const file of programs) {
    fs.writeFileSync(file, arm64);
    assert.throws(() => verifyMacBundle(bundle, 'x64', true), /架构不匹配/);
    fs.writeFileSync(file, x64);
  }
  for (const file of programs) fs.writeFileSync(file, arm64);
  verifyMacBundle(bundle, 'arm64', true);
  fs.writeFileSync(programs[1], arm64.subarray(0, 4));
  assert.throws(() => verifyMacBundle(bundle, 'arm64', true), /架构不匹配/);
});
