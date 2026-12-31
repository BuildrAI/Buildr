import assert from 'node:assert/strict';
import { test } from 'node:test';
import { executionTitle } from '../../src/modules/workbench/domain/assistant.ts';
import { displayTitles, searchTasks } from '../../src/modules/workbench/application/assistant-task-search.ts';
import type { AssistantPort } from '../../src/modules/workbench/application/assistant-contract.ts';

test('任务搜索只提交当前助手已绑定的执行与讨论会话，按空间和未满足词项分组', async () => {
  const requests: unknown[] = [];
  const connect = async () => ({ conversations: {
    async searchWithin(scope: string, input: { ids: string[]; query: string }) {
      requests.push({ scope, ...input });
      return [...input.ids, 'another-bot', 'ordinary'].map(id => ({ id, snippet: '消息命中' }));
    },
  } } as unknown as AssistantPort);
  const task = { id: 'job', title: '文档检查', scope: 'w', conversation: 'bound' };
  const jobs = [task, { ...task, id: 'discussion', discussion: { handedOff: 'm' }, conversation: 'd' },
    { ...task, id: 'different', scope: 'other', conversation: 'o' },
    { ...task, id: 'lost', scope: 'missing', conversation: 'unavailable' },
    { ...task, id: 'queued', conversation: undefined }];
  assert.deepEqual(await searchTasks(jobs, ['w', 'other'], connect, '  文档  消息  ', 'w'), [
    { id: 'job', snippet: '消息命中' }, { id: 'discussion', snippet: '消息命中' },
  ]);
  assert.deepEqual(requests, [{ scope: 'w', ids: ['bound', 'd'], query: '消息' }]);
  const offline = async () => assert.fail('title and task id need no history');
  assert.deepEqual(await searchTasks(jobs, [], offline, 'QUEU 文档'), [{ id: 'queued' }]);
  assert.deepEqual(await searchTasks(jobs, [], offline, '  '), []);
});

test('按任务集合分批检索，不因普通对话分页遗漏归档任务', async () => {
  const jobs = Array.from({ length: 205 }, (_, i) => ({ id: `task-${i}`, scope: 'w', conversation: `c-${i}`, title: '记录', archived: true }));
  const sizes: number[] = [];
  const connect = async () => ({ conversations: {
    async searchWithin(_: string, { ids }: { ids: string[] }) {
      sizes.push(ids.length);
      return ids.filter(id => id === 'c-204').map(id => ({ id, snippet: '命中' }));
    },
  } } as unknown as AssistantPort);
  assert.deepEqual(await searchTasks(jobs, ['w'], connect, '命中'), [{ id: 'task-204', snippet: '命中' }]);
  assert.deepEqual(sizes, [200, 5]);
});

test('派发和补办缺少简题时不用长分工，保留短分工与有效简题', () => {
  const brief = '说明'.repeat(60) + '\n- 后续工作';
  for (const title of [undefined, '  ', brief, null]) assert.equal(executionTitle(title, brief, '目标状态调整'), '说明'.repeat(15) + '说…');
  assert.equal(executionTitle('  独立检查 ', brief, '目标'), '独立检查');
  assert.equal(executionTitle(undefined, '检查权限', '目标'), '检查权限');
  assert.equal(executionTitle(undefined, '🔍'.repeat(40), '目标'), '🔍'.repeat(31) + '…');
});

test('只投射当前空间的有效对话标题，失败和无权限沿用短标题', async () => {
  const jobs = ['generated', 'manual', 'failed', 'pending', 'missing', 'other'].map(id => ({
    id, scope: id === 'other' ? 'other' : 'w', conversation: 'c-' + id, title: '分'.repeat(120), goalTitle: '目标简题',
  }));
  const port = { conversations: { titlesWithin: async (_: string, ids: string[]) => ids.slice(0, 4).map(id => ({
    id, status: id.slice(2), title: '名称' + id,
  })) } } as unknown as AssistantPort;
  await displayTitles(jobs, ['w'], async () => port);
  assert.deepEqual(jobs.map(j => j.title), ['名称c-generated', '名称c-manual', ...Array(4).fill('分'.repeat(31) + '…')]);
});

test('目标名不能替代执行简题；失败与不可用使用同空间首项，不用后续补办', async () => {
  const links = ['其他空间', '原实施', '补办'].map((taskId, i) => ({workspaceId: i ? 'w' : 'x', taskId}));
  const jobs = ['failed', 'unavailable', 'generated'].map(id => ({id, scope:'w', conversation:id, links,
    title:'修复跨任务误拦截\n' + '说明'.repeat(60), goalTitle:'核查状态区别'}));
  const reads: string[] = [];
  const port = { conversations: { titlesWithin: async () => jobs.map(({id}) => ({id,status:id,title:'智能标题'})) } } as unknown as AssistantPort;
  await displayTitles(jobs, ['w'], async () => port, key => { reads.push(key.taskId); return '修复跨任务误拦截与历史复核阻塞'; });
  assert.deepEqual(reads, ['原实施', '原实施']);
  assert.deepEqual(jobs.map(j => j.title), ['修复跨任务误拦截与历史复核阻塞', '修复跨任务误拦截与历史复核阻塞', '智能标题']);
});
