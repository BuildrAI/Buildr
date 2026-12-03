import test from 'node:test';
import assert from 'node:assert/strict';
import { executionSessionKey, executionSessionLabel, executionSessionPullRequests, parseCindyTaskLink } from '../src/features/workbench/execution-session-pull-requests.ts';

const url = 'https://github.com/synthetic/example/pull/42';
const row = (deviceId, pullRequests, available = true) => ({ sessionId: 'same-id', deviceId, available, pullRequests });

test('projects linked PRs and observed follow-up states onto the original device and session', () => {
  const snapshot = executionSessionPullRequests({ sessions: [
    row(undefined, [{ url, followUpStatus: 'active' }, { url: url + '?tab=checks', followUpStatus: 'active' }]),
    row('desk', [
      { url, followUpStatus: 'paused' },
      { url: 'https://code.example/group/subgroup/repo/-/merge_requests/2', followUpStatus: 'stopped' },
      { url: 'https://github.com/synthetic/example/pull/44', followUpStatus: 'linked' },
    ]),
    row('offline', [{ url, followUpStatus: 'active' }], false),
  ] });
  assert.deepEqual(snapshot.get(executionSessionKey({ sessionId: 'same-id' })), [{
    url, label: 'synthetic/example #42', statusLabel: '跟进中',
  }]);
  assert.deepEqual(snapshot.get(executionSessionKey({ sessionId: 'same-id', deviceId: 'desk' })).map(pr => pr.statusLabel),
    ['跟进已暂停', '跟进已停止', '已关联 · 未启用跟进']);
  assert.equal(snapshot.has(executionSessionKey({ sessionId: 'same-id', deviceId: 'offline' })), false);
});

test('omits legacy or invalid links and gives missing or unrecognized observations no follow-up certainty', () => {
  assert.equal(executionSessionPullRequests({ sessions: [row(undefined, undefined)] }).size, 0);
  const snapshot = executionSessionPullRequests({ sessions: [row(undefined, [
    { url: 'javascript:alert(1)' },
    { url: 'https://user:pass@github.com/synthetic/example/pull/42' },
    { url: 'https://github.com/synthetic/example/issues/42' },
    { url: 'http://github.com/synthetic/example/pull/42' },
    { url: 'https://github.com.example/synthetic/example/pull/42' },
    { url: 'https://github.com:443/synthetic/example/pull/42' },
    { url: 'https://github.com/synthetic/wrong/../example/pull/42' },
    { url: 'https://code.example:8443/group/repo/-/merge_requests/2' },
    { url, followUpStatus: 'future-status' },
    { url: 'https://github.com/synthetic/example/pull/43' },
  ])] });
  assert.deepEqual(snapshot.get(executionSessionKey({ sessionId: 'same-id' })).map(pr => [pr.url, pr.statusLabel]), [
    [url, '跟进状态暂不可核实'],
    ['https://github.com/synthetic/example/pull/43', '跟进状态暂不可核实'],
  ]);
});


test('uses an exact legacy association title and preserves explicitly named or offline rows', () => {
  const session = { sessionId: 'same-id', deviceId: 'desk', label: '历史关联名' };
  const placement = { ...session, available: true, title: '远端 Cindy 任务', workspaceName: null };
  assert.equal(executionSessionLabel(session, placement), '远端 Cindy 任务');
  assert.equal(executionSessionLabel(session, { ...placement, deviceId: undefined }), '历史关联名');
  assert.equal(executionSessionLabel(session, { ...placement, available: false }), '历史关联名');
  assert.equal(executionSessionLabel({ ...session, customLabel: true }, placement), '历史关联名');
});

test('uses the task link identity without treating a malformed device as local', () => {
  assert.deepEqual(parseCindyTaskLink('cindy://session/same-id'), { sessionId: 'same-id' });
  assert.deepEqual(parseCindyTaskLink('xdt-maker://session/same-id?message=msg&device=desk'), {
    sessionId: 'same-id', deviceId: 'desk',
  });
  assert.equal(parseCindyTaskLink('cindy://session/same-id?device=%ZZ'), null);
  assert.equal(parseCindyTaskLink('cindy://session/same-id?device=desk&device=other'), null);
  assert.equal(parseCindyTaskLink('https://example.test/session/same-id'), null);
});
