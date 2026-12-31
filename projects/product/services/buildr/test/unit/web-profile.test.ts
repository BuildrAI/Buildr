import { createAgentServiceModule } from '../../src/modules/agent-service/module.ts';
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { productDataRoot } from '../../src/infrastructure/filesystem/product-data-root.ts';
import {
  assertLauncherWebProfile,
  defaultWebDataRoot,
  oppositeWebProfile,
  resolveWebProfile,
  webProfileName,
} from '../../src/modules/installation/contracts/web-profile.ts';

const npmIdentity: any = { channel: 'npm', runtime: { role: 'host' } };
const developmentIdentity: any = { channel: 'development', runtime: { role: 'development' } };

test('Web profile只接受closed product channel与runtime role组合', () => {
  assert.equal(webProfileName(npmIdentity), 'released');
  assert.equal(webProfileName(developmentIdentity), 'development');
  for (const identity of [
    { channel: 'npm', runtime: { role: 'development' } },
    { channel: 'development', runtime: { role: 'host' } },
    { channel: 'unknown', runtime: { role: 'unknown' } },
  ]) assert.throws(() => webProfileName(identity), (error: any) => error.code === 'web_profile_identity_invalid');
});

test('macOS、Windows和Linux为released/development解析不同默认Web Root', () => {
  assert.equal(defaultWebDataRoot('released', { platform: 'darwin', home: '/example/demo', env: {} }), '/example/demo/Library/Application Support/Buildr');
  assert.equal(defaultWebDataRoot('development', { platform: 'darwin', home: '/example/demo', env: {} }), '/example/demo/Library/Application Support/Buildr Dev');
  assert.equal(defaultWebDataRoot('released', { platform: 'win32', home: 'C:\\Users\\demo', env: { LOCALAPPDATA: 'D:\\State' } }), 'D:\\State\\Buildr');
  assert.equal(defaultWebDataRoot('development', { platform: 'win32', home: 'C:\\Users\\demo', env: { LOCALAPPDATA: 'D:\\State' } }), 'D:\\State\\Buildr Dev');
  assert.equal(defaultWebDataRoot('released', { platform: 'linux', home: '/home/demo', env: {} }), '/home/demo/.local/state/buildr');
  assert.equal(defaultWebDataRoot('development', { platform: 'linux', home: '/home/demo', env: { XDG_STATE_HOME: '/state' } }), '/state/buildr-dev');
});

test('BUILDR_APP_DATA_DIR只覆盖Web Root且不改变profile或共享Product Root', () => {
  const env: any = { BUILDR_APP_DATA_DIR: '/tmp/buildr-web', BUILDR_PRODUCT_DATA_DIR: '/tmp/buildr-product' };
  const profile: any = resolveWebProfile(developmentIdentity, { platform: 'linux', home: '/home/demo', env });
  assert.equal(profile.profile, 'development');
  assert.equal(profile.channel, 'development');
  assert.equal(profile.runtimeRole, 'development');
  assert.equal(profile.dataRoot, path.resolve('/tmp/buildr-web'));
  assert.equal(profile.overridden, true);
  assert.equal(productDataRoot({ platform: 'linux', home: '/home/demo', env }), path.resolve('/tmp/buildr-product'));
});

test('显式Web Root把对侧Profile限制在同一隔离命名空间', () => {
  const current: any = resolveWebProfile(developmentIdentity, { env: { BUILDR_APP_DATA_DIR: '/tmp/buildr-web' } });
  const peer: any = oppositeWebProfile(current, developmentIdentity, { env: { BUILDR_APP_DATA_DIR: '/tmp/buildr-web' } });
  assert.equal(peer.profile, 'released');
  assert.equal(peer.dataRoot, path.join('/tmp/buildr-web', '.peer', 'released'));
});

test('Launcher identity必须与Web profile的channel和runtime role一致', () => {
  const development: any = resolveWebProfile(developmentIdentity, { env: { BUILDR_APP_DATA_DIR: '/tmp/dev' } });
  assert.equal(assertLauncherWebProfile({ channel: 'development', developmentRuntime: {} }, development).channel, 'development');
  assert.throws(
    () => assertLauncherWebProfile({ channel: 'npm', runtimeRole: 'host' }, development),
    (error: any) => error.code === 'web_launcher_profile_mismatch',
  );
});

test('Development Launcher必须绑定当前protocol、checkout与Host Node', () => {
  const sourceRoot: any = path.resolve('/tmp/buildr-development');
  const productIdentity: any = {
    ...developmentIdentity,
    protocolIdentity: 'buildr.web-protocol/v1',
    runtime: { role: 'development', executable: process.execPath, version: process.versions.node },
  };
  const profile: any = resolveWebProfile(productIdentity, { env: { BUILDR_APP_DATA_DIR: '/tmp/dev' } });
  const launcher: any = {
    channel: 'development', runtimeRole: 'development', protocolIdentity: 'buildr.web-protocol/v1',
    sourceRoot,
    developmentRuntime: { executable: process.execPath, version: process.versions.node },
  };
  assert.equal(assertLauncherWebProfile(launcher, profile, { productIdentity, productRoot: sourceRoot }), launcher);
  assert.throws(
    () => assertLauncherWebProfile({ ...launcher, protocolIdentity: 'buildr.web-protocol/v2' }, profile, { productIdentity, productRoot: sourceRoot }),
    (error: any) => error.code === 'web_launcher_profile_mismatch',
  );
  assert.throws(
    () => assertLauncherWebProfile({ ...launcher, sourceRoot: path.resolve('/tmp/other') }, profile, { productIdentity, productRoot: sourceRoot }),
    (error: any) => error.code === 'web_launcher_profile_mismatch',
  );
  assert.throws(
    () => assertLauncherWebProfile({ ...launcher, developmentRuntime: { ...launcher.developmentRuntime, version: '0.0.0' } }, profile, { productIdentity, productRoot: sourceRoot }),
    (error: any) => error.code === 'web_launcher_profile_mismatch',
  );
});


test('默认工作目录和连接复用同一运行配置绑定，读取不重复观察产品 Git 身份',async()=>{
  let observations=0;
  const module=createAgentServiceModule({readProductIdentity:()=>{observations++;return {id:'development'};},resolveWebProfile:()=>({dataRoot:'/isolated/profile',overridden:true})});
  const instance=module.create({});
  const contribution=instance.contributions.http[0];
  const context={request:{method:'GET'},pathname:'/api/v1/app/agent-service/default-workspace',searchParams:new URLSearchParams(),authorizeRead:()=>{}};
  const first=await contribution.handleTopLevel(context),second=await contribution.handleTopLevel(context);
  assert.equal(observations,1);assert.deepEqual(first,second);assert.equal(first.body.rootPath,path.resolve('/isolated/profile','default-workspace'));
});

test('Windows 独立桌面使用 LocalAppData，不接受其他配置目录', () => {
  const identity = { channel: 'desktop', runtime: { role: 'desktop' } };
  const options = { platform: 'win32', env: { LOCALAPPDATA: 'D:\\本地 数据' } };
  const root = 'D:\\本地 数据\\Buildr Candidate';
  assert.equal(resolveWebProfile(identity, { ...options, dataRoot: root }).dataRoot, root);
  assert.throws(() => resolveWebProfile(identity, { ...options, dataRoot: 'D:\\Buildr Dev' }));
});
