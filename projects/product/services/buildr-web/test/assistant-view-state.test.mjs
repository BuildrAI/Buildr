import test from 'node:test';
import assert from 'node:assert/strict';
import {
  currentOrigin, leaveTask, taskNavigation, headingTone,
  byHandoff, visibleDiscussions, discussionOpening, discussionScope, discussionWorkspace, discussionActions, discussionHeaderState, taskWorkspaceNames,
  blankDiscussionWorkspace, discussionWorkspaceKey,
  pendingCards,
  assistantInitial, sidebarDisclosure, sidebarSelection,
  goalNeedsCheck,
  goalReviewNeedsUser,
  goalReviewStatus,
  blockedReview,
  reviewState,
  goalJobs,
  taskGroups,
  taskActions,
  taskNote, taskNotice,
  assistantRatioStorageKey,
  assistantViewStorageKey,
  defaultAssistantViewState,
  parseAssistantViewState,
  readAssistantViewState,
  reconcileRestoredTaskSelection,
  serializeAssistantViewState,
  writeAssistantViewState,
} from '../src/features/workbench/assistant/assistant-view-state.ts';

test('折叠助手快捷入口取前两个完整字素，不拆组合字符，保留单字名', () => {
  assert.equal(assistantInitial(' 工程助手 '), '工程');
  assert.equal(assistantInitial('云'), '云');
  assert.equal(assistantInitial('👩🏽‍💻开发'), '👩🏽‍💻开');
  assert.equal(assistantInitial('e\u0301书房'), 'e\u0301书');
  assert.equal(assistantInitial('  '), '助手');
});

test('空白讨论只沿用本助手可选的空间，清空或移除后回到助手默认', () => {
  const profile = 'development:v2:one';
  const workspaces = [{id: '@default'}, {id: 'first'}, {id: 'last'}];
  const store = memoryStorage();
  store.setItem('buildr.assistant.goal-workspace:development', 'first');
  store.setItem(discussionWorkspaceKey(profile), 'last');
  const open = key => blankDiscussionWorkspace(store.getItem(discussionWorkspaceKey(key)), workspaces);
  assert.equal(open(profile), 'last');
  assert.equal(open('development:v2:two'), undefined);
  assert.equal(open('release:v2:one'), undefined);
  for (const value of ['', 'removed', '@default']) {
    store.setItem(discussionWorkspaceKey(profile), value);
    assert.equal(discussionScope(open(profile), 'bot', workspaces), 'bot');
  }
  assert.equal(store.getItem('buildr.assistant.goal-workspace:development'), 'first');
});

test('气泡讨论仅按目标完整归属预选，空选用当前助手，旧选择不可用时不得静默换空间', () => {
  const workspaces = [{id: 'visible'}];
  for (const ids of [undefined, [], ['visible', 'offline']]) {
    const selection = discussionWorkspace(ids);
    assert.equal(selection, undefined);
    assert.equal(discussionScope(selection, 'bot', workspaces), 'bot');
  }
  assert.equal(discussionScope(undefined, 'other-bot', []), 'other-bot');
  assert.equal(discussionScope(discussionWorkspace(['visible']), 'bot', workspaces), 'visible');
  assert.equal(discussionScope(discussionWorkspace(['bot']), 'bot', workspaces), 'bot');
  assert.equal(discussionScope(discussionWorkspace(['offline']), 'bot', workspaces), undefined);
});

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

test('同级任务交替更新时保留建立顺序，最近进展独立取最新未归档任务', () => {
  const a = { id: 'a', goal: 'g', scope: 'w', updated: 2, phase: 'running' };
  const b = { ...a, id: 'b', updated: 1 };
  const old = { ...a, id: 'old', updated: 99, archived: true };
  const elsewhere = { ...a, id: 'c', goal: 'other', scope: 'other' };
  for (const [first, second, latest] of [
    [a, b, 'a'], [a, { ...b, updated: 3, detail: '进展' }, 'b'], [{ ...a, updated: 4, phase: 'waiting' }, b, 'a'],
  ]) {
    const jobs = [first, elsewhere, second, old];
    const group = taskGroups(jobs, 'w');
    assert.deepEqual(group, { active: [first, second], archived: [old] });
    assert.deepEqual(taskGroups(jobs).active, [first, elsewhere, second]);
    const peek = goalJobs(jobs, 'g');
    assert.deepEqual(peek.rows, [first, second, old]);
    assert.equal(peek.latest.id, latest);
  }
  assert.equal(goalJobs([old], 'g').latest, undefined);
  const discussion = {...old, archived:false, discussion:{handedOff:'receipt'}, updated:999};
  const members = goalJobs([old, discussion, {...discussion,goal:''}], 'g');
  assert.deepEqual(members.rows, [old, discussion]);
  assert.deepEqual(members.executions, [old]);
  assert.equal(members.latest, undefined);
  assert.deepEqual(taskGroups([{ ...a, archived: true }, b, old]).archived.map(j => j.id), ['a', 'old']);
});

test('目标无在途分工时显示需核对，不混入已归档或仍运行的分工', () => {
  const blocked = { phase: 'blocked' };
  assert.equal(goalNeedsCheck([blocked, {phase:'delivered'}]), true);
  assert.equal(goalNeedsCheck([{...blocked, archived:true}]), false);
  for (const phase of ['running', 'queued', 'checking', 'waiting'])
    assert.equal(goalNeedsCheck([blocked, {phase}]), false);
});

test('阻塞目标仅展示同版本同任务的本轮复核答复', async () => {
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
test('未选择时无请求地址，V2 实例各自绑定请求、草稿与视图',()=>{
  const ids=['',crypto.randomUUID(),crypto.randomUUID()];
  const scopes=ids.map(id=>assistantScope('dev',id));
  assert.equal(scopes[0].endpoint,null);
  assert.notEqual(scopes[0].prefs,'buildr.assistant.choices:dev');
  assert.equal(scopes[1].endpoint,`/api/v1/agent-bot-v2/instances/${ids[1]}/`);
  for(const key of ['profile','endpoint','prefs','suffix'])assert.equal(new Set(scopes.map(scope=>scope[key])).size,3);
  assert.throws(()=>assistantScope('dev','../'));
  const store=memoryStorage();
  writeAssistantViewState(store,scopes[1].profile,{...defaultAssistantViewState(true),active:true});
  assert.equal(readAssistantViewState(store,scopes[1].profile,true).state.active,true);
  assert.equal(readAssistantViewState(store,scopes[2].profile,true).persisted,false);
});

test('侧栏切换讨论与右栏的任务选择相互独立', () => {
  const old = {...defaultAssistantViewState(true), taskId:'old', thread:{workspaceId:'a',conversationId:'old'}};
  const next = sidebarSelection(old,'new');
  assert.equal(next.discussionId,'new');
  assert.equal(next.thread,old.thread);
  assert.equal(next.tab,old.tab);
  assert.ok(next.panelOpen && next.active);
  assert.equal(sidebarSelection(next).discussionId,undefined);
  assert.equal(sidebarSelection(next).taskId,'old');
});

test('助手组、各助手和普通对话折叠互不干扰，刷新按配置恢复，禁用存储仍可操作', t => {
  const saved = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  t.after(() => previous ? Object.defineProperty(globalThis,'localStorage',previous) : delete globalThis.localStorage);
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)}});
  let choices = new Map();
  const section = (id,profile='dev') => sidebarDisclosure(profile,id,choices,update => { choices=update(choices); });
  section('bot:a').toggle();
  assert.equal(section('assistants').expanded,true);
  section('assistants').toggle();
  assert.equal(section('history').expanded,true);
  section('history').toggle();
  choices = new Map();
  assert.equal(section('assistants').expanded,false);
  assert.equal(section('assistants','other').expanded,true);
  section('assistants').toggle();
  assert.equal(section('history').expanded,false);
  assert.equal(section('bot:a').expanded,false);
  assert.equal(section('bot:b').expanded,true);
  assert.equal(section('bot:a','other').expanded,true);
  section('history').toggle();
  assert.equal(section('bot:a').expanded,false);
  delete globalThis.localStorage;
  section('bot:b').toggle();
  assert.equal(section('bot:b').expanded,false);
});

test('任务说明不抄写会话回报，保留异常原因及未绑定会话的唯一说明', () => {
  const result = `**原始答复**\n${'已验证。'.repeat(400)}`;
  const job = { conversation: 'thread', phase: 'blocked', result, requests: [] };
  assert.equal(taskNote({ ...job, detail: result }), undefined);
  assert.equal(taskNote({ ...job, detail: result.slice(-1200) }), undefined);
  assert.equal(taskNote({ ...job, phase: 'delivered', detail: '交付进展摘要' }), undefined);
  assert.equal(taskNote({ ...job, detail: '复核中断' }), '复核中断');
  assert.equal(taskNote({ ...job, phase: 'unknown', detail: '送达未确认' }), '送达未确认');
  assert.equal(taskNote({ ...job, phase: 'waiting', detail: '等待补查' }), '等待补查');
  assert.equal(taskNote({ ...job, phase: 'waiting', requests: [{}], detail: '已显示在问题卡' }), undefined);
  assert.equal(taskNote({ ...job, conversation: undefined, phase: 'delivered', detail: '独有说明' }), '独有说明');
});

test('列表和异常提示按会话、复核资格和跟进状态区分控制，归档和停止中不提供写操作', () => {
  const job = { conversation: 'thread', phase: 'blocked', executionCompleted: true, requests: [] };
  const actions = patch => taskActions({ ...job, ...patch });
  assert.deepEqual(actions({}), {
    pause: false, resume: false, recheck: false, archive: true, cancel: false,
  });
  assert.equal(actions({ canRecheck: true }).recheck, true);
  const paused = actions({ paused: true });
  assert.ok(paused.resume && !paused.pause);
  for (const phase of ['delivered', 'restored', 'unknown', 'blocked']) assert.equal(actions({ phase }).pause, false);
  for (const phase of ['delivered', 'restored']) assert.equal(actions({ phase }).cancel, false);
  for (const phase of ['queued', 'running', 'checking', 'waiting']) {
    const active = actions({ phase, executionCompleted: false });
    assert.ok(active.pause && active.cancel && !active.archive);
  }
  assert.equal(actions({ executionCompleted: false }).cancel, true);
  assert.equal(actions({ requests: [{}] }).archive, false);
  for (const patch of [{ archived: true }, { stopping: 'pending' }, { discussion: {}, phase: 'running' }]) {
    assert.ok(Object.values(actions(patch)).every(value => !value));
  }
  for (const patch of [{ discussion: {}, phase: 'restored' }, { cancelled: true, phase: 'cancelled' }]) {
    assert.deepEqual(Object.entries(actions(patch)).filter(([, value]) => value).map(([key]) => key), ['archive']);
  }
  for (const phase of ['sending', 'unknown']) assert.equal(actions({ phase }).cancel, false);
  assert.equal(actions({ phase: 'sending' }).pause, false);
});

test('已完成且主聊有复核答复时不再展示内部清单，异常仍可见', () => {
  const job = { conversation:'c', phase:'blocked', executionCompleted:true, summaryMessage:'m', detail:'**内部复核**', requests:[] };
  assert.equal(taskNotice(job), undefined);
  assert.equal(taskNotice({...job,paused:true}).actions.resume,true);
  for (const change of [{reviewInterrupted:true},{executionCompleted:false},{summaryMessage:undefined},{phase:'unknown'}])
    assert.equal(taskNotice({...job,...change}).note,job.detail);
});

test('标题行可重新复核时不再单独提示，暂停和独立中断原因仍可见', () => {
  const job = { conversation:'c', phase:'blocked', executionCompleted:true, canRecheck:true, requests:[] };
  assert.equal(taskActions(job).recheck, true);
  assert.equal(taskNotice(job), undefined);
  assert.equal(taskNotice({...job, summaryMessage:'m', detail:'已在主聊反馈'}), undefined);
  for (const patch of [{reviewInterrupted:true}, {reviewIssue:{reason:'未派发'}}, {reviewBlockedRun:'r',run:'r'}]) {
    assert.equal(taskNotice({...job, ...patch, detail:'原执行已完成，后续需复核'}), undefined);
  }
  for (const patch of [{canRecheck:false,reviewInterrupted:true},{executionCompleted:false},{run:'new',reviewBlockedRun:'old'},
    {phase:'unknown'}, {reviewInterrupted:true,requests:[{}]}])
    assert.equal(taskNotice({...job, ...patch, detail:'独立异常'}).note, '独立异常');
  assert.equal(taskNotice({...job, paused:true}).actions.resume, true);
  for (const patch of [{paused:true}, {archived:true}, {stopping:true}, {replacedBy:'other'}, {cancelled:true}, {discussion:{}}])
    assert.equal(taskActions({...job,...patch}).recheck, false);
});

test('discussion opening keeps the entire question before the guidance', () => {
  const note = '【Buildr 深度讨论】讨论说明';
  const body = '第一行\n\n讨论问题：\n引用的问题';
  const marker = '\n\n讨论问题：\n';
  assert.deepEqual(discussionOpening(note + marker + body), { body, note });
  assert.deepEqual(discussionOpening(note + marker + body, true), { body, note: '' });
  for (const text of [body, note, note + marker, '普通消息' + marker + body]) {
    assert.equal(discussionOpening(text), undefined);
  }
});


test('讨论按真实交办分组，目录和当前助手同序，保留同组更新时间及原始操作对象', () => {
  const row = (id, updated, handedOff) => ({id, title:id, updated, discussion:{handedOff}});
  const jobs = [row('old', 1), row('done', 6, 'message'), row('new', 4), row('before', 3, 'other'),
    {...row('archived', 9, 'old'), archived:true}, {...row('gone', 7), cancelled:true}, {id:'task',updated:10}];
  const rows = visibleDiscussions(jobs);
  assert.deepEqual(rows.map(row => row.id), ['new','old','done','before']);
  assert.deepEqual(rows.map(row => row.handedOff), [false,false,true,true]);
  assert.equal(rows[2].job, jobs[1]);
  const directory = [{id:'done',handedOff:true}, {id:'new',handedOff:false}, {id:'before',handedOff:true}, {id:'old'}];
  assert.deepEqual(directory.sort(byHandoff).map(row=>row.id), rows.map(row=>row.id));
  assert.deepEqual(visibleDiscussions(jobs.slice(4)), []);
});

test('任务列表按可见状态稳定排序，目标浮窗、归档、原快照保持建立顺序', () => {
  const rows = ['delivered', 'blocked', 'running', 'paused', 'checking', 'queued', 'cancelled', 'waiting', 'restored']
    .map((id, i) => ({id, phase:id === 'paused' ? 'running' : id, paused:id === 'paused', scope:'w', goal:'g', updated:i, requests:[]}));
  const ask = {...rows[0], id:'question', requests:[{}]};
  const jobs = [...rows, ask, {...rows[0], id:'old', archived:true}, {...ask, id:'new', archived:true}];
  const before = structuredClone(jobs);
  const {active, archived} = taskGroups(jobs);
  assert.deepEqual(active.map(j=>j.id), ['waiting','question','running','checking','queued','blocked','paused','restored','delivered','cancelled']);
  assert.deepEqual(archived.map(j=>j.id), ['old','new']);
  assert.deepEqual(goalJobs(jobs,'g').rows, before);
  assert.deepEqual(jobs, before);
});

test('原讨论和交办后的执行任务按各自身份、空间和状态列出，不依据同目标或来源替代原会话', () => {
  const handed = {id:'d', goal:'g', scope:'a', phase:'restored', discussion:{handedOff:'handoff'}, conversation:'original'};
  const task = {id:'t', goal:'g', scope:'b', phase:'running', sources:['handoff'], conversation:'execution'};
  const active = {...handed, id:'new', goal:'', discussion:{}, conversation:'open'};
  const history = {...handed, id:'history', archived:true, conversation:'past'};
  const done = {...task, id:'done', phase:'delivered', conversation:'delivered'};
  const old = {...task, id:'old', archived:true, conversation:'archived'};
  const jobs = [done, handed, history, active, task, old];
  assert.deepEqual(taskGroups(jobs), {active:[task, active, handed, done], archived:[history, old]});
  assert.deepEqual(taskGroups(jobs,'a'), {active:[active, handed], archived:[history]});
  assert.deepEqual(taskGroups(jobs,'b'), {active:[task, done], archived:[old]});
});

test('助手自有空间按实例命名，普通空间与不可用空间不混淆', () => {
  const names = taskWorkspaceNames([{id:'w',name:'Buildr'},{id:'lost',name:'lost'}], 'bot');
  assert.deepEqual(names, {w:'Buildr', bot:'助手工作空间'});
  assert.equal(names.other, undefined);
});

test('讨论菜单只允许当前状态对应的提问、交办和归档操作', () => {
  const job = {id:'d', discussion:{}, conversation:'c', phase:'restored', requests:[]};
  const keys = patch => discussionActions({...job,...patch}).map(a=>a.key);
  assert.deepEqual(keys({}), ['ask','handoff','archive']);
  assert.deepEqual(keys({discussion:{handedOff:'m'}}), ['ask']);
  assert.deepEqual(keys({phase:'running'}), ['ask']);
  assert.deepEqual(keys({phase:'blocked'}), ['ask','archive']);
  assert.deepEqual(keys({requests:[{}]}), ['ask']);
  for (const patch of [{archived:true},{cancelled:true},{stopping:'s'},{discussion:undefined},{conversation:undefined}])
    assert.deepEqual(keys(patch), []);
});

test('讨论标题栏区分可交办、等待、已交办和只读历史，不把目标归属当成交办', () => {
  const hidden = { archive:'hidden', handoff:'hidden' };
  assert.deepEqual(discussionHeaderState(), {status:undefined, showGoal:false, ...hidden});
  const job = { discussion:{}, conversation:'c', phase:'restored', requests:[], goal:'g' };
  const state = patch => discussionHeaderState({...job, ...patch});
  assert.deepEqual(state({}), { status:undefined, showGoal:false, archive:'ready', handoff:'ready' });
  assert.deepEqual(state({phase:'running'}), { status:'讨论中', showGoal:false, archive:'disabled', handoff:'disabled' });
  assert.deepEqual(state({requests:[{}]}), { status:'待处理', showGoal:false, archive:'disabled', handoff:'disabled' });
  const discussion = { handedOff:'message' };
  assert.deepEqual(state({discussion}), { status:'已交办', showGoal:true, ...hidden });
  assert.equal(state({discussion, goal:''}).showGoal, false);
  assert.deepEqual(state({discussion, archived:true}), { status:'已归档', showGoal:true, ...hidden });
  assert.deepEqual(state({archived:true}), { status:'已归档', showGoal:false, ...hidden });
  for (const patch of [{cancelled:true},{stopping:'s'},{conversation:undefined}])
    assert.deepEqual(state(patch), {status:undefined, showGoal:false, ...hidden});
});

import { goalQuery, splitHits, taskExcerpt, taskTerms } from '../src/features/workbench/assistant/search-state.ts';

test('目标首次有效输入临时跨状态，改词沿用手选条件，清空或退出不再覆盖浏览条件', () => {
  const opened = goalQuery({ query: null }, '', 'a');
  assert.equal(goalQuery(opened, '   ', 'a').filters, undefined);
  const first = goalQuery(opened, '搜索', 'a');
  assert.deepEqual(first.filters, { status: 'all', workspace: 'a' });
  const selected = { status: 'closed', workspace: 'b' };
  const next = goalQuery({ ...first, filters: selected }, '检索', 'a');
  assert.deepEqual(next.filters, selected);
  for (const end of [null, '', '  ']) {
    const restored = goalQuery(next, end, 'a');
    assert.equal(restored.filters, undefined);
    assert.deepEqual(goalQuery(restored, '再次搜索', 'a').filters, first.filters);
  }
});

test('任务的全部空间和手选空间按相同条件分组，重置后恢复两个分组', () => {
  const jobs = [
    { id: 'a', scope: 'buildr' }, { id: 'b', scope: 'other' },
    { id: 'c', scope: 'other', archived: true }, { id: 'd', scope: 'buildr', archived: true },
  ];
  const all = taskGroups(jobs);
  assert.deepEqual(taskGroups(jobs, ''), all);
  assert.deepEqual(taskGroups(jobs, 'other'), { active: [jobs[1]], archived: [jobs[2]] });
  assert.deepEqual(taskGroups(jobs, ''), { active: jobs.slice(0, 2), archived: jobs.slice(2) });
});

test('任务只突出实际词项，保留原文，短标识始终包含匹配位置', () => {
  assert.deepEqual(taskTerms(' A  B\tC D E F G'), ['A','B','C','D','E','F']);
  assert.deepEqual(splitHits('a.+ [C] <b>', ['A.+', '[c]']), ['', 'a.+', ' ', '[C]', ' <b>']);
  const job = { id: '01234567-89ab-cdef-0123-456789abcdef', title: '标题', conversation: 'conversation-12345678' };
  assert.equal(taskExcerpt(job, { snippet: '标题再现' }, ['标题']), undefined);
  assert.deepEqual(taskExcerpt(job, { snippet: '一条消息' }, ['标题', '消息']), { label: '', text: '一条消息' });
  assert.deepEqual(taskExcerpt(job, { title: '别名' }, ['别名']), { label: '会话', text: '别名' });
  for (const id of ['01234567','cdef-01','89ABCDEF']) {
    const excerpt = taskExcerpt(job, {}, [id]);
    assert.equal(excerpt.label, 'ID');
    assert.ok(excerpt.text.length <= 14 && excerpt.text.includes(id.toLowerCase()));
  }
  assert.equal(taskExcerpt(job, {}, ['vers']).label, '会话 ID');
});

import {clearPreferences} from '../src/features/workbench/assistant/retirement.ts';
test('重连清除已删助手、独占讨论草稿及选择，不波及其他助手和普通会话',()=>{
  const id=crypto.randomUUID(), other=crypto.randomUUID(), chat=crypto.randomUUID();
  const selected='buildr.assistant.selected:dev', draft='buildr.assistant.draft.v1dev:v2:', files='buildr.agent-conversation.attachments:dev';
  const data=new Map([[selected,id],[draft+id,'删'],[draft+other,'留'],[files,JSON.stringify({[chat]:['image'],normal:['keep']})]]);
  const storage={get length(){return data.size;},key:i=>[...data.keys()][i],getItem:key=>data.get(key),removeItem:key=>data.delete(key),setItem:(key,value)=>data.set(key,value)};
  clearPreferences(storage,'dev',{id,state:'deleted',conversations:[chat]});
  assert.deepEqual([...data],[[draft+other,'留'],[files,JSON.stringify({normal:['keep']})]]);
});

test('reviewState 与 goalReviewStatus 区分等待核对、核对中断、已核对受阻及历史记录兼容', () => {
  assert.deepEqual(reviewState({ phase: 'checking' }), { kind: 'checking', label: '核对中' });
  assert.equal(reviewState({ phase: 'blocked', reviewInterrupted: true }).label, '核对中断');
  assert.equal(reviewState({ phase: 'blocked', reviewIssue: { reason: '冲突' } }).label, '等待核对');
  assert.equal(reviewState({ phase: 'blocked', reviewIssue: { reason: '冲突' } }).detail, '冲突');

  const verifyBlocked = {
    phase: 'blocked',
    executionCompleted: true,
    run: 'r1',
    reviewBlockedRun: 'r1',
    reviewBlocked: {
      kind: 'verification',
      run: 'r1',
      at: 1,
      summary: '缺验证',
      missingRequired: ['跨账号切换', '升级效果'],
      resumeCondition: { kind: 'new-evidence', summary: '补充真实环境验证报告' },
    },
  };
  assert.deepEqual(reviewState(verifyBlocked), {
    kind: 'blocked',
    label: '已核对 · 待补充验证',
    detail: '恢复条件：补充真实环境验证报告\n待补充：跨账号切换、升级效果',
  });
  assert.equal(reviewState({ phase: 'blocked', reviewBlocked: { kind: 'external', run: 'r1', at: 1, summary: '外部' } }).label, '已核对 · 待外部条件');
  assert.equal(reviewState({ phase: 'blocked', reviewBlocked: { kind: 'decision', run: 'r1', at: 1, summary: '决定' } }).label, '已核对 · 待决定');
  // Legacy record without reviewBlocked object
  assert.equal(reviewState({ phase: 'blocked', executionCompleted: true, run: 'r1', reviewBlockedRun: 'r1' }).label, '已核对受阻');
  // Unreviewed blocked
  assert.equal(reviewState({ phase: 'blocked', executionCompleted: false }).label, '等待核对');

  assert.equal(goalReviewStatus([verifyBlocked])?.label, '已核对 · 待补充验证');
  assert.equal(goalReviewStatus([verifyBlocked, { phase: 'blocked', reviewInterrupted: true }])?.label, '核对中断');
  assert.equal(goalReviewStatus([verifyBlocked, { phase: 'running' }]), undefined);
});

test('任务返回消费单次路径、区分原分类与最新分类且不跨身份持久化', () => {
  const origin = { kind: 'detail', goal: 'g', tab: 'history', inner: 100, top: 3 };
  const view = { active: true, tab: 'tasks', panelOpen: true, taskId: 'a',
    entry: { profile: 'p', task: 'a', scope: 's', origin }, thread: { workspaceId: 's', conversationId: 'c' } };
  const job = { id: 'a', scope: 's' };
  assert.equal(currentOrigin(view, 'p', job), origin);
  assert.equal(currentOrigin(view, 'other', job), undefined);
  assert.equal(currentOrigin(view, 'p', { ...job, scope: 'other' }), undefined);
  assert.equal(currentOrigin(view, 'p', { ...job, id: 'b' }), undefined);
  assert.doesNotMatch(serializeAssistantViewState(view), /entry|origin/);
  const back = leaveTask(view, false, origin);
  assert.equal(back.goalId, 'g');
  assert.equal(back.restore, origin);
  assert.equal(back.tab, 'goals');
  assert.equal(back.thread ?? back.taskId ?? back.entry, undefined);
  assert.equal(leaveTask(view, true, { kind: 'tasks', archive: false, top: 99 }).archive, false);
  assert.equal(leaveTask(view, true).archive, true);
  assert.equal(leaveTask(view, false, { kind: 'chat', message: 'm' }).panelOpen, false);
  for (const pinned of [true, false]) {
    const list = leaveTask(back, false, { kind: 'goals', anchor: 'g', pinned });
    assert.equal(list.goalId, undefined);
    assert.equal(list.restore.pinned, pinned);
  }
});

test('标题栏按来源提示并限制快捷入口，业务状态独立计算', () => {
  for (const [kind, label] of Object.entries({ goals: '返回目标列表', detail: '返回目标详情', chat: '返回主聊' })) {
    assert.deepEqual(taskNavigation({ kind }), { label, shortcut: true });
  }
  for (const origin of [undefined, { kind: 'tasks' }]) assert.deepEqual(taskNavigation(origin), { label: '返回任务列表', shortcut: false });
  for (const status of ['archived', 'delivered', 'running']) assert.equal(headingTone({ conversation: 'c' }, status), 'hidden');
  assert.equal(headingTone({}, 'running'), 'normal');
  assert.equal(headingTone({}, 'waiting'), 'attention');
  assert.equal(headingTone({}, 'checking'), 'quiet');
  assert.equal(headingTone({}, 'blocked', { kind: 'waiting' }), 'quiet');
  for (const kind of ['interrupted', 'blocked']) assert.equal(headingTone({}, 'blocked', { kind }), 'normal');
  for (const status of ['paused', 'unknown', 'failed']) assert.equal(headingTone({}, status), 'normal');
});

test('刷新保留讨论详情，不挂执行门户；快捷入口只移除同一详情', () => {
  const view = { active:true, panelOpen:true, tab:'tasks', taskId:'d', thread:{workspaceId:'w',conversationId:'c'} };
  const saved = parseAssistantViewState(serializeAssistantViewState(view)).state;
  const {next} = reconcileRestoredTaskSelection(saved,[{id:'d',scope:'w',conversation:'c',discussion:{}}],true);
  assert.equal(next.taskId,'d');
  assert.equal(next.tab,'tasks');
  assert.equal(next.discussionId,undefined);
  assert.equal(next.thread,undefined);
  assert.equal(sidebarSelection(next,'other').taskId,'d');
  assert.equal(sidebarSelection(next,'d').taskId,undefined);
  assert.equal(sidebarSelection(next,'d').discussionId,'d');
});

test('分项受阻仅在同一目标版本显示本轮缺口与桌面恢复条件', () => {
  const goal={id:'g',revision:5};
  const job={phase:'blocked',goal:'g',goalRevision:5,executionCompleted:true,run:'r',
    reviewBlocked:{run:'r',assignmentOnly:true,kind:'external',summary:'仍缺桌面实测',
      resumeCondition:{kind:'desktop-ready',summary:'新版启动后核查'}}};
  assert.equal(blockedReview(goal,job,[]),'仍缺桌面实测');
  assert.equal(blockedReview({...goal,revision:6},job,[]),undefined);
  assert.equal(blockedReview(goal,{...job,run:'another'},[]),undefined);
  assert.equal(reviewState(job).label,'等待新版桌面端');
  assert.match(reviewState(job).detail,/新版启动后核查/);
});

test('区分未完成复核、答复待整理、验证缺口与真正待用户决定', () => {
  const incomplete = { phase: 'blocked', executionCompleted: true, reviewInterrupted: true, reviewFailure: 'incomplete' };
  const replyPending = { phase: 'blocked', executionCompleted: true, replyIssue: 'transport' };
  const verification = { phase: 'blocked', executionCompleted: true, reviewBlocked: { kind: 'verification', run: 'r1', at: 1, summary: '缺验证' } };
  const external = { phase: 'blocked', executionCompleted: true, reviewBlocked: { kind: 'external', run: 'r1', at: 1, summary: '外部' } };
  const decision = { phase: 'blocked', executionCompleted: true, reviewBlocked: { kind: 'decision', run: 'r1', at: 1, summary: '待决定' } };

  assert.equal(reviewState(incomplete).kind, 'interrupted');
  assert.equal(reviewState(incomplete).label, '核对未完成');
  assert.match(reviewState(incomplete).detail, /原执行未受影响/);

  assert.equal(reviewState(replyPending).kind, 'waiting');
  assert.equal(reviewState(replyPending).label, '答复待整理');

  assert.equal(goalReviewNeedsUser([incomplete]), false);
  assert.equal(goalReviewNeedsUser([replyPending]), false);
  assert.equal(goalReviewNeedsUser([verification]), false);
  assert.equal(goalReviewNeedsUser([external]), false);
  assert.equal(goalReviewNeedsUser([decision]), true);
  assert.equal(goalReviewNeedsUser([incomplete, decision]), true);
  assert.equal(goalReviewStatus([incomplete, decision])?.label, '已核对 · 待决定');
});
