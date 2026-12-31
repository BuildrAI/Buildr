import test from 'node:test';
import assert from 'node:assert/strict';
import { goalEntries } from '../src/features/workbench/assistant/goal-history.ts';

test('正序合并同目标历史、实时原话与版本变化，排除内部消息与其他目标', () => {
  const goal = {id:'g', goalChanges:[{revision:2,at:new Date(20).toISOString(),description:{before:'a',after:'b'}}]};
  const jobs = [{id:'j',goal:'g',sources:['a']}];
  const history = [{id:'b',goal:'g',role:'assistant',seq:2,at:30},{id:'a',goal:'g',role:'user',seq:1,at:10}];
  const live = [{...history[0],goal:undefined,task:'j'}, {...history[1],text:'原话'},
    {...history[0],id:'x',task:'j',goal:'other'}, {...history[0],id:'n',role:'notice'}, {...history[0],id:'h',visible:false}];
  const all = goalEntries(goal,jobs,history,live,false,false);
  assert.deepEqual(all.map(e=>e.key), ['a','revision:2','b']);
  assert.equal(all[0].message.text,'原话');
  assert.equal(all[0].related[0],jobs[0]);
  assert.deepEqual(goalEntries(goal,jobs,history,live,true,false).map(e=>e.key),['a']);
  assert.deepEqual(goalEntries(goal,jobs,[history[0]],[],false,true).map(e=>e.key),['b']);
});

test('旧结论只在仍处于终态时补显一次，计划不是交付', () => {
  const goal = {id:'g', revision:4, status:'completed', updatedAt:new Date(30).toISOString(), result:{summary:'验收通过'}};
  const entries = g => goalEntries(g,[],[],[],false,false);
  assert.equal(entries(goal)[0].change.outcome,'验收通过');
  assert.equal(entries({...goal,status:'active'}).length,0);
  assert.equal(entries({...goal,goalChanges:[entries(goal)[0].change]}).length,1);
  assert.equal(goalEntries(goal,[],[],[],true,false).length,0);
});

test('交付消息已包含验收说明时仅隐藏重复事件，不丢同版本变更或其他轮次', () => {
  const attention = {kind:'acceptance', reason:'已完成双标签'};
  const event = {revision:2, at:new Date(1000).toISOString(), attention};
  const reply = {id:'a', at:990, seq:1, role:'assistant', text:'已完成双标签，请查看', goal:'g'};
  const entries = (change, message) => goalEntries({id:'g', goalChanges:[change]},[],[message],[],false,false);
  assert.deepEqual(entries(event, reply).map(row => row.key), ['a']);
  const description = {before:'旧',after:'新'};
  const update = entries({...event, description},reply)[1].change;
  assert.equal(update.attention, undefined);
  assert.deepEqual(update.description, description);
  for (const extra of [{goal:'other'}, {role:'user'}, {visible:false}, {text:'另一项交付'}, {at:90000}]) {
    assert.equal(entries(event,{...reply,...extra}).find(row => row.change).change.attention, attention);
  }
});
