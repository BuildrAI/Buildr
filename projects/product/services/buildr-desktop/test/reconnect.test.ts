import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import type {WebContents} from 'electron';
import {loadPage, retryDelay} from '../reconnect.ts';

const url = 'http://127.0.0.1:4458/explorer';
const aborted = Error(`(-3) loading '${url}'`);
function mockPage(replacement?: string) {
  let finished = false;
  const page = Object.assign(new EventEmitter(), {
    getURL: () => replacement ?? url,
    isLoadingMainFrame: () => Boolean(replacement) && !finished,
    async loadURL() {
      if (replacement) setImmediate(() => { finished = true; page.emit('did-finish-load'); });
      throw aborted;
    },
  });
  return page as unknown as WebContents;
}

test('同源页面接替取消的导航后不再重载', async () => {
  const page = mockPage(url + '/next');
  await loadPage(page, url, () => false);
  assert.equal(page.listenerCount('did-finish-load'), 0);
});

test('单独取消不算成功，退出时不等待接替导航', async () => {
  await assert.rejects(loadPage(mockPage(), url, () => false), aborted);
  await assert.rejects(loadPage(mockPage(url), url, () => true), aborted);
});

test('只重试导航中断和暂时性连接错误', () => {
  const deadline = Date.now() + 90000;
  assert.equal(retryDelay(aborted, 0, deadline), 300);
  assert.equal(retryDelay(Object.assign(Error(), {errno: -102}), 1, deadline), 600);
  const reset = Error('fetch failed', {cause: Object.assign(Error(), {code: 'ECONNRESET'})});
  assert.equal(retryDelay(reset, 2, deadline), 900);
  assert.throws(() => retryDelay(Error('服务身份或状态不匹配'), 0, deadline));
});

test('持续失败最多重试四次且不跨过截止时间', () => {
  assert.equal(retryDelay(aborted, 3, Infinity), 1200);
  assert.throws(() => retryDelay(aborted, 4, Infinity), aborted);
  assert.throws(() => retryDelay(aborted, 0, Date.now()), aborted);
});

test('异源页面不能接替开发页', async () => {
  await assert.rejects(loadPage(mockPage('http://localhost:4459/'), url, () => false), aborted);
});
