import test from 'node:test';
import assert from 'node:assert/strict';
import { progress, report, taskRow } from '../src/features/workbench/assistant/job-reading.ts';

const job = {scope:'a', conversation:'b', run:'c', phase:'running', title:'检索任务', requests:[], links:[]};
test('进展只引用本空间、本对话及同轮的公开执行消息', () => {
  const entry = {kind:'message', role:'assistant', runId:'c', text:'已核对三项'};
  const chat = {workspaceId:'a', id:'b', entries:[entry, ...[{parentToolId:'other'}, {thinking:true},
    {role:'user'}, {runId:'old'}, {status:'failed'}].map(fields => ({...entry,...fields,text:'不应显示'}))]};
  assert.equal(progress(job,chat),entry.text);
  for (const fields of [{scope:'other'}, {conversation:'other'}, {run:undefined}, {archived:true}, {phase:'delivered'}])
    assert.equal(progress({...job,...fields},chat), undefined);
});
test('归档检索覆盖长回报末尾，不重复归档状态或显示旧待办', () => {
  const record = {...job, archived:true, requests:[{title:'旧问题'}], detail:'已收尾归档', result:'内容'.repeat(300)+'\n**结论：可交付**\n附录：落日计划'};
  assert.equal(report(record,'已归档'),'');
  const lookup = (query, filter='all') => taskRow(record,'空间','已归档',query,filter);
  assert.equal(lookup(''),'结论：可交付');
  assert.match(lookup('落日计划'),/落日计划/);
  assert.equal(lookup('','pending'),undefined);
  assert.equal(lookup('旧问题'),undefined);
});
test('待处理以实际问题为准，执行结束不等于有回报', () => {
  const lookup = fields => taskRow({...job,...fields},'空间','等待处理','','pending');
  assert.equal(lookup({phase:'waiting'}),undefined);
  assert.equal(lookup({requests:[{title:'选择项目'}]}),'选择项目');
  assert.equal(taskRow({...job,executionCompleted:true},'空间','核对中','','result'),undefined);
});
