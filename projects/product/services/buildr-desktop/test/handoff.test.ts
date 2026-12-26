import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {read, write, reconcile, requestMatches, type Request, type Shell} from '../handoff.ts';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-shell-'));
  t.after(() => fs.rmSync(root, {recursive: true}));
  const dir = path.join(root, '.dev');
  const target = path.join(root, 'Buildr Dev.app');
  const app = path.join(target, 'Contents/Resources/app');
  const executable = path.join(target, 'Contents/MacOS/Buildr Dev');
  const buildId = 'b'.repeat(64);
  fs.mkdirSync(app, {recursive: true});
  fs.mkdirSync(dir);
  write(path.join(app, 'dev.json'), {root, node: 'node', electron: '42', buildId});
  write(path.join(dir, 'inputs.json'), {buildId});
  const receipt = path.join(dir, 'running.json');
  const request = path.join(dir, 'restart.json');
  const old: Shell = {
    pid: 123,
    generation: 'original',
    executable,
    buildId: 'a'.repeat(64),
    data: 'data',
    electron: '42',
    ready: true,
  };
  const run = (next?: (request: Request) => Shell, initial = 123) => {
    let pid = initial;
    return reconcile(
      root,
      target,
      'data',
      'node',
      () => (pid ? `  ${pid} ${executable}\n` : ''),
      () => {
        assert.ok(next);
        const req = read<Request>(request)!;
        assert.ok(requestMatches(req, old, buildId));
        const current = next(req);
        write(receipt, current);
        pid = current.pid;
      },
    );
  };
  return {old, run, receipt, request, buildId};
}

test('未运行、旧版、异源和已加载版本均不发请求', (t) => {
  const {old, run, receipt, request, buildId} = fixture(t);
  assert.equal(run(undefined, 0).status, 'not-running');
  assert.equal(run().status, 'deferred');
  write(receipt, {...old, data: 'another'});
  assert.equal(run().status, 'deferred');
  write(receipt, {...old, buildId});
  assert.equal(run().status, 'current');
  assert.ok(!fs.existsSync(request));
});

test('只有对应新进程连接成功才确认加载，不接受旧代和过期请求', (t) => {
  const {old, run, receipt, buildId} = fixture(t);
  write(receipt, old);
  let step = 0;
  const result = run((req) => {
    assert.ok(!requestMatches({...req, expires: 0}, old, buildId));
    assert.ok(!requestMatches(req, {...old, generation: 'other'}, buildId));
    assert.ok(!requestMatches(req, old, 'other'));
    assert.ok(++step <= 3);
    if (step === 1) return {...old, request: req.id};
    return {...old, request: req.id, generation: 'new', buildId, pid: 124, ready: step === 3};
  });
  assert.equal(step, 3);
  assert.equal(result.status, 'restarted');
});

test('未保存输入或版本不符，不重复启动', (t) => {
  const {old, run, receipt} = fixture(t);
  write(receipt, old);
  assert.equal(run((req) => ({...old, request: req.id, deferred: 'busy-or-unsaved'})).status, 'deferred');
  assert.equal(run().status, 'deferred');
  const other = fixture(t);
  write(other.receipt, other.old);
  assert.equal(
    other.run((req) => ({...other.old, request: req.id, generation: 'other', pid: 124})).status,
    'deferred',
  );
});

test('安装后被其他构建覆盖则拒绝重启', (t) => {
  const {old, run, receipt, request} = fixture(t);
  write(receipt, old);
  write(path.join(path.dirname(request), 'inputs.json'), {buildId: 'c'.repeat(64)});
  assert.deepEqual(run(), {status: 'deferred', reason: 'binding'});
  assert.ok(!fs.existsSync(request));
});
