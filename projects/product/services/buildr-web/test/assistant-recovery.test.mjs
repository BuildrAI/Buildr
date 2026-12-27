import test from 'node:test';
import assert from 'node:assert/strict';
import { recover } from '../src/features/workbench/assistant/recovery.ts';
import { readDraft, saveDraft } from '../src/features/workbench/assistant/draft.ts';
const immediate = async () => {};
const offline = () => {
  throw new TypeError('Failed to fetch');
};

test('送达后丢回执不再提交，确认未送达才重试', async () => {
  for (const accepted of [true, false]) {
    let sent = 0;
    await recover(
      async () => {
        if (++sent === 1) offline();
      },
      async () => accepted,
      immediate,
    );
    assert.equal(sent, accepted ? 1 : 2);
  }
});
test('持续失联只核对，不重放；明确拒绝直接报告', async () => {
  for (const error of [new TypeError('Failed to fetch'), Object.assign(Error('版本冲突'), { status: 409 })]) {
    let sent = 0,
      checks = 0;
    await assert.rejects(
      recover(
        async () => {
          sent++;
          throw error;
        },
        async () => {
          checks++;
          offline();
        },
        immediate,
      ),
    );
    assert.equal(sent, 1);
    assert.equal(checks, error.status ? 0 : 8);
  }
});
test('刷新保留发送身份和附件引用，按配置隔离，清空不复活', (t) => {
  const store = new Map();
  globalThis.sessionStorage = {
    getItem: (k) => store.get(k),
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };
  t.after(() => delete globalThis.sessionStorage);
  const value = {
    text: '未发送',
    review: false,
    files: [{ id: 'a', name: 'a.txt', size: 1, mimeType: 'text/plain' }],
    attempt: { id: 'i', key: 'k', snapshot: 's' },
  };
  assert.ok(saveDraft('dev', value));
  assert.deepEqual(readDraft('dev'), value);
  assert.equal(readDraft('local').text, '');
  assert.ok(saveDraft('dev', { text: '', files: [], review: false }));
  assert.equal(store.size, 0);
});

import { outage, trace, interrupted } from '../src/features/workbench/assistant/recovery.ts';
test('切换期间按来源静默 30 秒，恢复单独清除，明确业务拒绝立即显示', (t) => {
  let now = 0,
    state = '',
    model = '';
  t.mock.method(performance, 'now', () => now);
  const poll = outage('state', (v) => (state = v), '正在重连');
  const choices = outage('choices', (v) => (model = v), '模型断连');
  poll(new TypeError('Failed to fetch'));
  choices(Object.assign(Error('模型禁用'), { status: 403 }));
  now = 29999;
  poll(new TypeError());
  assert.equal(state, '');
  assert.equal(model, '模型禁用');
  now++;
  poll(new TypeError());
  assert.equal(state, '正在重连');
  poll();
  assert.equal(state, '');
  assert.equal(model, '模型禁用');
  choices();
  assert.equal(model, '');
  assert.ok(interrupted(Object.assign(Error(), { code: 'session_forbidden' })));
  assert.ok(!interrupted(Object.assign(Error(), { code: 'origin_forbidden' })));
});
test('诊断仅保留最近四十条无请求内容的事件', (t) => {
  let raw;
  globalThis.sessionStorage = { getItem: () => raw, setItem: (_, v) => (raw = v) };
  t.after(() => delete globalThis.sessionStorage);
  for (let i = 0; i < 60; i++) trace('choices', new TypeError('sensitive-name?token=secret'));
  trace('choices');
  const events = JSON.parse(raw);
  assert.equal(events.length, 40);
  assert.equal(events.at(-1).kind, 'restored');
  assert.doesNotMatch(raw, /secret|sensitive/);
});
