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
