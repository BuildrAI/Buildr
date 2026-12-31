import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {assistantStore} from '../../src/modules/workbench/persistence/assistant-store.ts';

test('换代后只核对成功回执；在途、已成功及未知操作均不重复执行', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'buildr-operation-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const old = assistantStore(() => root), next = assistantStore(() => root);
  let executed = 0;
  const id = randomUUID(), unknown = randomUUID();
  const send = async () => ++executed;
  const pending = old.operation(id, 'control', send);
  assert.deepEqual(next.operationStatus(unknown), {confirmed:false, registered:false});
  assert.deepEqual(next.operationStatus(id), {confirmed:false, registered:true});
  assert.equal(next.operationReceipt(id), false);
  await assert.rejects(next.operation(id, 'control', send), /原回执/);
  await pending;
  assert.deepEqual(next.operationStatus(id), {confirmed:true});
  assert.equal(next.operationReceipt(id), true);
  await assert.rejects(next.operation(id, 'control', send), /原回执/);
  await assert.rejects(old.operation(unknown, 'restore', async () => {throw Error('lost');}));
  assert.equal(next.operationReceipt(unknown), false);
  await assert.rejects(next.operation(unknown, 'restore', send), /原回执/);
  assert.equal(executed, 1);
});

test('交办封存与原登记互斥，丢失封存响应后可跨实例核对', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'buildr-fence-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const old = assistantStore(() => root), next = assistantStore(() => root);
  const id = randomUUID(), sent = randomUUID();
  assert.throws(() => old.reconcileHandoff('invalid'));
  const fenced = {id, confirmed:false, registered:false, fenced:true};
  assert.deepEqual(next.reconcileHandoff(id), fenced);
  assert.deepEqual(old.reconcileHandoff(id), fenced);
  let count = 0;
  const execute = async () => ++count;
  await assert.rejects(old.operation(id, 'discussion', execute), /原回执/);
  const pending = old.operation(sent, 'discussion', execute);
  assert.deepEqual(next.reconcileHandoff(sent), {id:sent, confirmed:false, registered:true});
  await pending;
  assert.deepEqual(next.reconcileHandoff(sent), {id:sent, confirmed:true});
  assert.equal(count, 1);
});
