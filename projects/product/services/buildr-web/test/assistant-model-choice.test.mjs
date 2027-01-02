import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseOptions, mainChoice, availableEfforts, chooseAssistantModel, assistantModelIssue,
  initialOptions, withAssistant, withExecutor, discussionChoice,
  resolveTaskModelPreference, pickNewerModelPreference, selectionToConversationChoice, conversationChoiceToSelection,
} from '../src/features/workbench/assistant/model-choice.ts';
import {modelRoutes} from '../../buildr-harness-web/src/lib/model-routes.ts';
import {effortSettingOptions} from '../src/lib/model-picker.ts';
import {modelPickerReasoning} from '../../buildr-harness-web/src/lib/model-picker.ts';

const codex = {id:'codex'}, google = {id:'antigravity'};
const gemini = {id:'g::gemini',modelId:'gemini',identity:'g',provider:'native-antigravity',chat:true};
const prior = {model:'o::gpt',identity:'o',connection:'codex',effort:'max',serviceTier:'priority'};

test('助手设置与输入框共用七档名称和顺序，跟随项置顶、不改变选值或原目录', () => {
  const ids = ['persistent', 'xhigh', 'low', 'ultra', 'high', 'medium', 'max'];
  const efforts = ids.map(id => ({id, label: id === 'persistent' ? 'Keep working on long-running tasks' : id}));
  const expected = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
  const labels = ['低', '中', '高', '极高', '最高', '极致', '持续'];
  for (const follow of ['跟随答复', '跟随任务']) {
    const options = effortSettingOptions(efforts, follow);
    assert.deepEqual(options.map(o => o.value), ['', ...expected]);
    assert.deepEqual(options.map(o => o.label), [follow, ...labels]);
    for (const {value, label} of options.slice(1)) {
      const picker = modelPickerReasoning(efforts, value, 'medium');
      assert.equal(picker.options[picker.index].id, value);
      assert.equal(picker.label, label);
    }
  }
  assert.deepEqual(efforts.map(e => e.id), ids);
});

test('跟随项之外只呈现可用档位，保留未识别的供应商选项', () => {
  const options = effortSettingOptions([
    {id:'vendor', label:'厂商平衡档'}, {id:'xhigh', label:'Extra'}, {id:'low', label:'Low'},
  ], '跟随任务');
  assert.deepEqual(options, [
    {value:'', label:'跟随任务'}, {value:'low', label:'低'}, {value:'xhigh', label:'极高'},
    {value:'vendor', label:'厂商平衡档'},
  ]);
});

test('switching from Codex uses only Gemini routes, not old options or an incompatible request', () => {
  const row = {...gemini, executors:modelRoutes(gemini,[codex,google])};
  const choice = chooseAssistantModel(row,prior);
  assert.deepEqual(choice,{model:row.id,identity:'g',connection:'antigravity',serviceTier:undefined});
  assert.equal(chooseAssistantModel(row,prior,'codex'),undefined);
  assert.equal(chooseAssistantModel({id:prior.model,identity:'o',executors:[codex]},choice).connection,'codex');
});

test('Claude API prefers claude-code executor, non-exclusive Gemini keeps compatible executors, and preferredExecutor overrides auto order', () => {
  const claude = {id:'claude-code'}, dsh = {id:'dsh'};
  assert.equal(modelRoutes({provider:'anthropic',modelId:'claude-sonnet-4'},[codex,claude,dsh])[0].id,'claude-code');
  const magpieGemini = {provider:'magpie',modelId:'gemini-2.5-pro',sharing:{kind:'gateway'}};
  const routes = modelRoutes(magpieGemini,[codex,dsh,claude]);
  assert.equal(routes.length,3);
  assert.equal(modelRoutes(magpieGemini,[codex,dsh,claude],'dsh')[0].id,'dsh');
});

test('a missing route does not prevent model selection or retain Codex; direct chat still works', () => {
  const row = {...gemini,executors:[],chat:false,issue:'不可发送',routeIssue:'此模型需要 Antigravity，请检查连接后刷新模型。'};
  const choice = chooseAssistantModel(row,prior);
  assert.equal(choice.model,row.id);
  assert.equal(choice.connection,undefined);
  for(const execution of [true,false]) assert.match(assistantModelIssue(row,execution),/Antigravity/);
  assert.equal(assistantModelIssue({provider:'openai',chat:true,executors:[]},false),undefined);
  assert.equal(chooseAssistantModel({...gemini,executors:[google]},choice).connection,'antigravity');
});

test('V2 initial, restored, follow and tier-specific decision effort', () => {
  const efforts = ['low','medium'].map(id => ({id,label:id}));
  const model = {...gemini,efforts,executors:[],serviceTiers:[{id:'fast',reasoningEfforts:[]}]};
  const legacy = chooseAssistantModel(model);
  assert.equal(mainChoice(model,legacy,false),legacy);
  assert.deepEqual(parseOptions(JSON.stringify({assistant:legacy})).assistant, {model:legacy.model, identity:legacy.identity});
  const restored = parseOptions(JSON.stringify({assistant:mainChoice(model,legacy,true),executor:prior}));
  assert.deepEqual(restored.executor,prior);
  const saved = restored.assistant;
  assert.equal(saved.effort,'low');
  assert.equal(saved.decisionEffort,'medium');
  assert.deepEqual(mainChoice(model,chooseAssistantModel(model,saved),false,saved).decisionEffort,'medium');
  const follow = JSON.parse(JSON.stringify({...saved,decisionEffort:undefined}));
  assert.equal(mainChoice(model,follow,false,follow).decisionEffort,undefined);
  assert.equal(mainChoice(model,{...saved,serviceTier:'fast'},false,saved).decisionEffort,undefined);
  assert.deepEqual(availableEfforts(model,{serviceTier:'fast'}),[]);
  assert.equal(mainChoice({...model,efforts:[]},legacy,true).decisionEffort,undefined);
});

const shared = {
  id: 'a::m', modelId: 'm', accountId: 'a', identity: 'one', chat: true, executors: [codex],
  defaultServiceTier: 'default',
  efforts: ['low', 'medium', 'high', 'xhigh'].map(id => ({id, label: id})),
  serviceTiers: [{id: 'default'}, {id: 'fast', reasoningEfforts: [{id: 'low', label: 'Low'}]}],
};
const recent = {connectionId: 'codex', modelAccountId: 'a', modelAccountIdentity: 'one', model: 'm'};
const base = chooseAssistantModel(shared);
const restore = options => initialOptions(parseOptions(JSON.stringify(options)), [shared], true, recent);

test('首次手选、自动匹配和先选任务均使用同一执行组合，讨论高、任务极高', () => {
  const chat = mainChoice(shared, base, true);
  const taskFirst = withExecutor({}, shared, base);
  for (const options of [withAssistant({}, shared, chat), restore({}), withAssistant(taskFirst, shared, chat)]) {
    assert.equal(options.assistant.effort, 'low');
    assert.equal(options.assistant.decisionEffort, 'medium');
    assert.deepEqual(options.executor, {...base, effort: 'xhigh'});
    assert.deepEqual(discussionChoice(restore(options)), {...base, effort: 'high'});
  }
  assert.equal(initialOptions({}, [{...shared, identity:'other'}], true, recent).executor, undefined);
});

test('旧偏好保留原任务组合，未指定任务时也不继承主聊强度或自动升档', () => {
  const assistant = {...base, effort:'low', decisionEffort:'medium'};
  for (const executor of [undefined, {...base, effort:'medium'}]) {
    const saved = restore({assistant, executor});
    assert.deepEqual(saved.executor, executor ?? base);
    assert.equal(saved.discussionEffort, undefined);
    assert.deepEqual(discussionChoice(saved), saved.executor);
    const next = withExecutor(saved, shared, {...base, effort:'low'});
    assert.equal(discussionChoice(restore(next)).effort, 'low');
  }
});

test('旧主聊模型已失效时，重新选择主聊或任务都不套用新助手的推荐强度', () => {
  const saved = restore({assistant:{...base, identity:'retired'}});
  assert.equal(saved.executor, undefined);
  for (const next of [withAssistant(saved, shared, base), withExecutor(saved, shared, base)]) {
    assert.deepEqual(next.executor, base);
    assert.equal(next.discussionEffort, undefined);
    assert.deepEqual(discussionChoice(next), base);
  }
});

test('独立讨论值跨刷新和主聊修改保留；临时选择不影响任务，跟随时不冻结原强度', () => {
  const selected = restore({...restore({}), discussionEffort:'medium'});
  const changed = withAssistant(selected, shared, {...selected.assistant, decisionEffort:'high'});
  const next = withExecutor(changed, shared, {...base, effort:'low'});
  const temporary = {...base, serviceTier:'fast', effort:'low'};
  assert.deepEqual(discussionChoice(selected, temporary), temporary);
  assert.deepEqual(selected.executor, {...base, effort:'xhigh'});
  assert.deepEqual(discussionChoice(restore(next)), {...base, effort:'medium'});
  const follow = restore({...next, discussionEffort:undefined});
  assert.equal(discussionChoice(follow).effort, 'low');
  const after = withExecutor(follow, shared, {...base, effort:'high'});
  assert.equal(discussionChoice(restore(after)).effort, 'high');
});

test('首配尊重服务档位，不支持的讨论强度在主动切换时恢复跟随', () => {
  const fast = {...base, serviceTier:'fast'};
  const limited = withExecutor({}, shared, fast);
  assert.deepEqual(discussionChoice(limited), fast);
  const switched = withExecutor(restore({}), shared, {...fast, effort:'low'});
  assert.equal(switched.discussionEffort, undefined);
  assert.equal(discussionChoice(switched).effort, 'low');
  for (const ids of [[], ['high'], ['xhigh']]) {
    const model = {...shared, efforts: ids.map(id => ({id, label:id}))};
    const next = withExecutor({}, model, base);
    assert.equal(next.executor.effort, ids.includes('xhigh') ? 'xhigh' : undefined);
    assert.equal(discussionChoice(next).effort, ids.includes('high') ? 'high' : next.executor.effort);
  }
});

test('历史任务续办选模按更晚的一次生效，并支持与 ConversationChoice 双向无损转换', () => {
  const catalog = ['a', 'b', 'c', 'd'].map(id => ({
    id: `acc::${id}`,
    modelId: id,
    accountId: 'acc',
    identity: 'id-1',
    name: id,
    chat: true,
    executors: [{ id: 'codex', label: 'Codex' }],
    efforts: [{ id: 'high', label: '高' }],
  }));
  const pick = id => ({ model: `acc::${id}`, identity: 'id-1', connection: 'codex', effort: 'high' });

  assert.equal(resolveTaskModelPreference(undefined, undefined), undefined);
  const cfgB1 = { selection: pick('b'), updatedAt: 100, seq: 1 };
  assert.deepEqual(resolveTaskModelPreference(cfgB1, undefined)?.preference.selection, pick('b'));
  const manualC = { selection: pick('c'), updatedAt: 100, seq: 2 };
  assert.deepEqual(resolveTaskModelPreference(cfgB1, manualC)?.preference.selection, pick('c'));
  const cfgB2 = { selection: pick('b'), updatedAt: 100, seq: 3 };
  assert.deepEqual(resolveTaskModelPreference(cfgB2, manualC)?.preference.selection, pick('b'));
  const manualD = { selection: pick('d'), updatedAt: 100, seq: 4 };
  assert.deepEqual(resolveTaskModelPreference(cfgB2, manualD)?.preference.selection, pick('d'));

  assert.equal(pickNewerModelPreference(cfgB1, cfgB2)?.seq, 3);
  assert.equal(pickNewerModelPreference(cfgB2, cfgB1)?.seq, 3);

  const convChoice = selectionToConversationChoice(pick('d'), catalog);
  assert.deepEqual(convChoice, {
    connectionId: 'codex',
    model: 'd',
    modelAccountId: 'acc',
    modelAccountIdentity: 'id-1',
    reasoningEffort: 'high',
  });
  assert.deepEqual(conversationChoiceToSelection(convChoice, catalog), pick('d'));
  assert.deepEqual(selectionToConversationChoice(pick('d'), []), convChoice);
});


test('共享默认组件同时用于主聊与执行，失效时不切换，既有配置优先',()=>{
  const routes=[{...shared,executors:[google,codex]}];
  const result=initialOptions({},routes,true,recent,true);
  assert.equal(result.assistant.connection,'codex');
  assert.equal(result.executor.connection,'codex');
  assert.deepEqual(initialOptions({},[{...shared,executors:[google]}],true,recent,true),{});
  assert.deepEqual(initialOptions({executor:prior},routes,true,recent,true).executor,prior);
});
