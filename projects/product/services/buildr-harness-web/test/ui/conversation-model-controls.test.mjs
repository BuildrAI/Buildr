import test from 'node:test';
import assert from 'node:assert/strict';
import {modelHarnesses,conversationReasoningSelection,nextServiceTier,officialConversationChoice,tierReasoningEffort} from '../../src/features/agent-conversations/conversation-options.ts';
const connection={models:[
  {id:'first',label:'First',isDefault:true,defaultReasoningEffort:'high',reasoningEfforts:[{id:'low',label:'Low'},{id:'high',label:'High'}]},
  {id:'second',label:'Second',defaultReasoningEffort:'medium',reasoningEfforts:[{id:'medium',label:'Medium'}]},
  {id:'plain',label:'Plain'}
]};
test('紧凑控件仅使用模型原生档位，区分默认继承和显式覆盖',()=>{
 const inherited=conversationReasoningSelection(connection,{connectionId:'qoder'});
 assert.deepEqual(inherited.options.map(option=>option.id),['low','high']);assert.equal(inherited.index,1);assert.equal(inherited.label,'高');assert.equal(inherited.inherited,true);
 const selected=conversationReasoningSelection(connection,{connectionId:'qoder',model:'first',reasoningEffort:'low'});
 assert.equal(selected.index,0);assert.equal(selected.label,'低');assert.equal(selected.inherited,false);
 const reset=conversationReasoningSelection(connection,{connectionId:'qoder',model:'first',reasoningEffort:undefined});assert.equal(reset.index,1);assert.equal(reset.inherited,true);
});
test('换模型、无强度与缺失默认信息时不虚构可用档位',()=>{
 const second=conversationReasoningSelection(connection,{connectionId:'qoder',model:'second'});assert.deepEqual(second.options.map(option=>option.id),['medium']);assert.equal(second.index,0);assert.equal(second.label,'中');
 const stale=conversationReasoningSelection(connection,{connectionId:'qoder',model:'second',reasoningEffort:'high'});assert.equal(stale.index,-1);assert.equal(stale.inherited,false);
 const plain=conversationReasoningSelection(connection,{connectionId:'qoder',model:'plain'});assert.deepEqual(plain.options,[]);assert.equal(plain.index,-1);
 const unknown=conversationReasoningSelection({models:[{...connection.models[0],isDefault:false}]},{connectionId:'qoder'});assert.deepEqual(unknown.options,[]);assert.equal(unknown.label,'默认');
 const noDefault=conversationReasoningSelection({models:[{...connection.models[0],defaultReasoningEffort:undefined}]},{connectionId:'qoder'});assert.equal(noDefault.index,-1);assert.equal(noDefault.label,'默认');
});

test('乱序档位按低到高展示，默认值和显式选择始终按标识匹配',()=>{
 const efforts=[{id:'high',label:'High'},{id:'medium',label:'Medium'},{id:'none',label:'None'},{id:'max',label:'Max'},{id:'low',label:'Low'}];
 const source={models:[{id:'ordered',label:'Ordered',isDefault:true,defaultReasoningEffort:'high',reasoningEfforts:efforts}]};
 const result=conversationReasoningSelection(source,{connectionId:'codex'});
 assert.deepEqual(result.options.map(item=>item.id),['none','low','medium','high','max']);
 assert.equal(result.index,3);assert.equal(result.label,'高');assert.equal(result.ordered,true);
 const selected=conversationReasoningSelection(source,{connectionId:'codex',reasoningEffort:'low'});
 assert.equal(selected.index,1);assert.equal(selected.label,'低');
 assert.deepEqual(efforts.map(item=>item.id),['high','medium','none','max','low']);
});
test('自动、未知或同义档位不强制放入有序滑杆，单档位保持原能力',()=>{
 for(const ids of [['high','auto','low'],['high','future-mode','low'],['none','off','high'],['medium']]){
  const result=conversationReasoningSelection({models:[{id:'m',isDefault:true,defaultReasoningEffort:ids[0],reasoningEfforts:ids.map(id=>({id,label:id}))}]},{connectionId:'qoder'});
  assert.equal(result.ordered,false);assert.equal(result.options[result.index].id,ids[0]);
 }
});

test('闪电只在模型实际提供的档位间循环，不编造缺失档位',()=>{
 const tiers=[{id:'standard:200'},{id:'fast:128'},{id:'lightning:200'}];
 assert.equal(nextServiceTier(tiers,undefined,'standard:200'),'fast:128');
 assert.equal(nextServiceTier(tiers,'fast:128','standard:200'),'lightning:200');
 assert.equal(nextServiceTier(tiers,'lightning:200','standard:200'),'standard:200');
 assert.equal(nextServiceTier(tiers,'missing','standard:200'),'standard:200');
 assert.equal(nextServiceTier(undefined,'fast','standard'),'fast');
 assert.equal(nextServiceTier([{id:'only'}],undefined,'only'),'only');
});
test('切换档位保留目标档位提供的已选强度，其余回落继承',()=>{
 const tier={reasoningEfforts:[{id:'low'},{id:'high'}]},fallback=[{id:'medium'},{id:'high'}];
 assert.equal(tierReasoningEffort(tier,fallback,'high'),'high');
 assert.equal(tierReasoningEffort(tier,fallback,'medium'),undefined,'目标档位没有的强度不落库');
 assert.equal(tierReasoningEffort({reasoningEfforts:[]},fallback,'high'),undefined);
 assert.equal(tierReasoningEffort(undefined,fallback,'medium'),'medium','档位未声明强度时用模型自身强度集');
 assert.equal(tierReasoningEffort(tier,fallback,undefined),undefined,'未显式选择仍继承目标默认');
});
test('切换智能体优先采用官方来源，不自动消费其他套餐',()=>{
 const own={accountId:'native-codex',modelId:'m',available:true,enabled:true,accountIdentity:'own',accountRevision:'r'};
 const other={...own,accountId:'devin',accountIdentity:'other'};
 assert.equal(officialConversationChoice({id:'codex',models:[]},[other,own]).modelAccountId,'native-codex');
 assert.deepEqual(officialConversationChoice({id:'codex',models:[]},[other]),{connectionId:'codex'});
 assert.deepEqual(officialConversationChoice({id:'codex',models:[]},[{...own,enabled:false},other]),{connectionId:'codex'});
});

test('GPT 持续档按原始标识排在极致之后，不把描述当档位名',()=>{
 const reasoningEfforts=['persistent','xhigh','low','ultra','high','medium','max'].map(id=>({id,label:id==='persistent'?'Keep working on long-running tasks':id}));
 const source={models:[{id:'gpt',isDefault:true,defaultReasoningEffort:'medium',reasoningEfforts}]};
 const result=conversationReasoningSelection(source,{connectionId:'codex',reasoningEffort:'persistent'});
 assert.equal(result.ordered,true);
 assert.deepEqual(result.options.map(item=>item.id),['low','medium','high','xhigh','max','ultra','persistent']);
 assert.equal(result.index,6);
 assert.equal(result.label,'持续');
 assert.equal(tierReasoningEffort({reasoningEfforts},[],'persistent'),'persistent');
 assert.equal(tierReasoningEffort({reasoningEfforts:reasoningEfforts.slice(1)},[],'persistent'),undefined);
});

test('模型决定兼容 Harness，排除暂停、未准备与不支持的执行组合',()=>{
 const ready={enabled:true,configPath:'fixture',capabilities:{text:true}};
 const connections=[{...ready,id:'first'},{...ready,id:'second'},{...ready,id:'paused',sendGate:{state:'paused'}},{...ready,id:'off',enabled:false},{...ready,id:'missing',configPath:''}];
 const ids=model=>modelHarnesses(connections,{available:true,...model}).map(c=>c.id);
 assert.deepEqual(ids({}),['first','second']);
 assert.deepEqual(ids({executorCompatibility:[{connectionId:'first',compatible:false}]}),['second']);
 assert.deepEqual(ids({sharing:{kind:'executor-exclusive',executors:['first']}}),['first']);
 assert.deepEqual(ids({enabled:false}),[]);
});

test('按目标模型排序，不补造兼容连接',()=>{
 const connections=['claude-code','dsh','codex','antigravity','qoder'].map(id=>({id,enabled:true,configPath:'fixture',capabilities:{text:true}}));
 const ids=(provider,modelId,allowed)=>modelHarnesses(connections,{available:true,provider,modelId,executorCompatibility:connections.map(({id})=>({connectionId:id,compatible:allowed.includes(id)}))}).map(c=>c.id);
 const gateway=['claude-code','dsh','codex'];
 assert.deepEqual(ids('openai','gpt-6',gateway),['codex','claude-code','dsh']);
 assert.deepEqual(ids('native-antigravity','gemini-helium',['codex','antigravity']),['antigravity']);
 assert.deepEqual(ids('custom','gemini-pro',gateway),['codex','claude-code','dsh']);
 assert.deepEqual(ids('native-qoder','main',['qoder']),['qoder']);
 assert.equal(ids('deepseek','chat',gateway)[0],'dsh');
 assert.deepEqual(ids('anthropic','claude',gateway),['claude-code','dsh','codex']);
 assert.equal(ids('custom','unknown',gateway)[0],'codex');
 assert.equal(ids('magpie','qoder-cn/kmodel',gateway)[0],'codex');
 assert.equal(ids('magpie','alibaba/Qwen4-Max',gateway)[0],'codex');
 assert.equal(ids('deepseek','chat',['claude-code','codex'])[0],'codex');
 assert.deepEqual(ids('custom','unknown',['claude-code','dsh']),['claude-code','dsh']);
 assert.deepEqual(ids('custom','gpt-6',['dsh']),['dsh']);
});

test('同族模型按标识选择已兼容的默认连接，独占策略优先于品牌',()=>{
 const connections=['claude-code','codex','dsh','qoder','qoder-cn','antigravity'].map(id=>({id,enabled:true,configPath:'fixture',capabilities:{text:true}}));
 const alias=(modelId,label)=>modelHarnesses(connections,{available:true,modelId,label,provider:'magpie'})[0]?.id;
 assert.equal(alias('qoder-cn/dfmodel','DeepSeek-Flash'),'dsh');
 assert.equal(alias('qoder-cn/qmodel_latest','Qwen4-Max'),'qoder');
 const first=(modelId,provider='magpie',sharing)=>modelHarnesses(connections,{available:true,modelId,provider,sharing})[0]?.id;
 assert.equal(first('openai/GPT-6.3'),'codex');
 assert.equal(first('deepseek/DeepSeek-V4','custom'),'dsh');
 assert.equal(first('alibaba/Qwen3.5-Plus'),'qoder');
 assert.equal(first('Qwen3','native-qoder-cn'),'qoder-cn');
 assert.equal(first('google/gemini-helium','custom',{kind:'executor-exclusive',executors:['codex']}),'codex');
 assert.equal(first('Qwen3','custom',{kind:'executor-exclusive',executors:['dsh']}),'dsh');
});
