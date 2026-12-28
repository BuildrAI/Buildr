import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pendingCards,
  goalNeedsCheck,
  assistantRatioStorageKey,
  assistantViewStorageKey,
  defaultAssistantViewState,
  parseAssistantViewState,
  readAssistantViewState,
  reconcileRestoredTaskSelection,
  serializeAssistantViewState,
  writeAssistantViewState,
} from '../src/features/workbench/assistant/assistant-view-state.ts';

function memoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
  };
}

test('assistant view storage keys include profile for isolation', () => {
  assert.equal(assistantViewStorageKey('development'), 'buildr.assistant.view:development');
  assert.equal(assistantRatioStorageKey('development'), 'buildr.assistant.layout.ratio:development');
  assert.equal(assistantViewStorageKey(null), 'buildr.assistant.view:local');
});

test('parse and serialize preserve active surface, workbench tab, goal, task, archive, and thread', () => {
  const original = {
    active: true,
    panelOpen: true,
    tab: 'tasks',
    goalId: 'goal-1',
    taskId: 'job-1',
    archive: true,
    thread: { workspaceId: 'ws-1', conversationId: 'conv-1' },
  };
  const { state, persisted } = parseAssistantViewState(serializeAssistantViewState(original), false);
  assert.equal(persisted, true);
  assert.deepEqual(state, original);
});

test('parse drops orphaned thread without taskId and safely handles malformed storage', () => {
  const orphan = parseAssistantViewState(
    JSON.stringify({ active: true, panelOpen: false, tab: 'goals', thread: { workspaceId: 'ws-1', conversationId: 'conv-1' } }),
    true,
  );
  assert.equal(orphan.persisted, true);
  assert.deepEqual(orphan.state, { active: true, panelOpen: false, tab: 'goals' });

  const broken = parseAssistantViewState('{not-json', true);
  assert.equal(broken.persisted, false);
  assert.deepEqual(broken.state, defaultAssistantViewState(true));
});

test('read/write round-trips through storage and preserves ordinary conversation switch (active=false)', () => {
  const storage = memoryStorage();
  writeAssistantViewState(storage, 'dev', {
    active: false,
    panelOpen: true,
    tab: 'goals',
    goalId: 'goal-2',
  });
  const loaded = readAssistantViewState(storage, 'dev', true);
  assert.equal(loaded.persisted, true);
  assert.equal(loaded.state.active, false);
  assert.equal(loaded.state.tab, 'goals');
  assert.equal(loaded.state.goalId, 'goal-2');
});

test('reconcileRestoredTaskSelection falls back to assistant tasks list when task is gone', () => {
  const restored = {
    active: true,
    panelOpen: true,
    tab: 'tasks',
    taskId: 'missing-job',
    thread: { workspaceId: 'ws-1', conversationId: 'conv-1' },
  };
  // Before jobs have loaded, keep the restored selection untouched.
  const pending = reconcileRestoredTaskSelection(restored, [], false);
  assert.equal(pending.missingTask, false);
  assert.deepEqual(pending.next, restored);

  // After jobs have loaded and the task is missing, stay in assistant tasks list.
  const resolved = reconcileRestoredTaskSelection(restored, [{ id: 'other-job', scope: 'ws-2', conversation: 'conv-2' }], true);
  assert.equal(resolved.missingTask, true);
  assert.deepEqual(resolved.next, {
    active: true,
    panelOpen: true,
    tab: 'tasks',
  });
});

test('reconcileRestoredTaskSelection syncs thread with authoritative job conversation', () => {
  const restored = {
    active: true,
    panelOpen: true,
    tab: 'tasks',
    taskId: 'job-1',
    thread: { workspaceId: 'ws-old', conversationId: 'conv-old' },
  };
  const synced = reconcileRestoredTaskSelection(restored, [{ id: 'job-1', scope: 'ws-new', conversation: 'conv-new' }], true);
  assert.equal(synced.missingTask, false);
  assert.deepEqual(synced.next.thread, { workspaceId: 'ws-new', conversationId: 'conv-new' });

  const noConv = reconcileRestoredTaskSelection(restored, [{ id: 'job-1', scope: 'ws-new' }], true);
  assert.equal(noConv.missingTask, false);
  assert.equal(noConv.next.thread, undefined);
});

test('目标无在途分工时显示需核对，不混入已归档或仍运行的分工', () => {
  const blocked = { phase: 'blocked' };
  assert.equal(goalNeedsCheck([blocked, {phase:'delivered'}]), true);
  assert.equal(goalNeedsCheck([{...blocked, archived:true}]), false);
  for (const phase of ['running', 'queued', 'checking', 'waiting'])
    assert.equal(goalNeedsCheck([blocked, {phase}]), false);
});

test('阻塞目标仅展示同版本同任务的本轮复核答复', async () => {
  const { blockedReview } = await import('../src/features/workbench/assistant/assistant-view-state.ts');
  const goal = {id:'g',revision:2,attention:{kind:'decision'}};
  const job = {id:'j',goal:'g',goalRevision:2,phase:'blocked',summaryMessage:'m',executionCompleted:true};
  const message = {id:'m',goal:'g',task:'j',role:'assistant',text:'更新已成功，需确认型号'};
  assert.equal(blockedReview(goal,job,[message]),message.text);
  assert.equal(blockedReview({...goal,revision:3},job,[message]),undefined);
  assert.equal(blockedReview(goal,job,[{...message,task:'other'}]),undefined);
  assert.equal(blockedReview(goal,job,[]),undefined);
});

test('主聊原卡片只显示当前身份，重复轮询保留草稿，换题重置，答后撤下', () => {
  const request = {id:'q',kind:'question',runId:'r',generation:'g',participantId:'p',workspaceId:'w',conversationId:'c',title:'范围？'};
  const job = {id:'a',scope:'w',conversation:'c',requests:[request,request]};
  const other = {...job,id:'b',conversation:'d',requests:[{...request,conversationId:'d'}]};
  const cards = pendingCards([job,other,{...job,id:'x',archived:true},{...job,id:'y',cancelled:true},
    {...job,id:'z',scope:'elsewhere'},{...job,id:'old',replacedBy:'a'}]);
  assert.deepEqual(cards.map(c=>c.item.id),['a','b']);
  assert.notEqual(cards[0].key,cards[1].key);
  assert.equal(pendingCards([{...job,version:2}])[0].key,cards[0].key);
  assert.notEqual(pendingCards([{...job,requests:[{...request,options:[{id:'one',label:'本次'}]}]}])[0].key,cards[0].key);
  assert.deepEqual(pendingCards([{...job,requests:[]},other]),[cards[1]]);
});

import {assistantScope} from '../src/features/workbench/assistant/instance.ts';
test('原助手与同配置 V2 实例各自绑定请求、草稿与视图，未知标识不可落到原助手',()=>{
  const ids=['',crypto.randomUUID(),crypto.randomUUID()];
  const scopes=ids.map(id=>assistantScope('dev',id));
  assert.equal(scopes[0].endpoint,'/api/v1/development-workbench/');
  assert.equal(scopes[0].prefs,'buildr.assistant.choices:dev');
  for(const key of ['profile','endpoint','prefs','suffix'])assert.equal(new Set(scopes.map(scope=>scope[key])).size,3);
  assert.throws(()=>assistantScope('dev','../'));
  const store=memoryStorage();
  writeAssistantViewState(store,scopes[1].profile,{...defaultAssistantViewState(true),active:true});
  assert.equal(readAssistantViewState(store,scopes[1].profile,true).state.active,true);
  assert.equal(readAssistantViewState(store,scopes[2].profile,true).persisted,false);
});
