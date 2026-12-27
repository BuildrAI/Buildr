import {createConversationInputAttempts} from '../../src/features/agent-conversations/conversation-actions.ts';
import {finalReplyIds,forkableReplyIds} from '../../src/features/agent-conversations/conversation-fork.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {needsConversationObservation,conversationObservationKey,conversationTurnTiming,conversationStreamTurns,historicalStopSettled} from '../../src/features/agent-conversations/conversation-state.ts';
import {conversationActionKey,createConversationActions} from '../../src/features/agent-conversations/conversation-actions.ts';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createApiClient } from '../../src/api/client.ts';
import { conversationRecoveryAction, conversationContinuationText, appendDraftAttachment, canGenerateConversationTitle, canStopConversationTool, conversationConflictNeedsRefresh, conversationTurnBinding, createdConversationVisibility, executionLocked, participantAgentIds, shouldSendOnKey, draftKey, readDraft, removeSubmittedAttachments, transferDraftText, writeDraft, applyConversationEvent, isCurrentConversationEvent, mergeConversationView, prependConversationEntries, parseEventFrame, sameConversationSelection, latestConversationParticipant,groupConversationStream } from '../../src/features/agent-conversations/conversation-state.ts';
import {conversationPermissionKey,conversationPermissionStorageKey,conversationReasoningOptions,conversationRunIdentity,readConversationPermission,reasoningEffortLabel,selectedConversationModel,selectedConversationPermission,supportsConversationPermission,writeConversationPermission} from '../../src/features/agent-conversations/conversation-options.ts';
import {conversationImageSource,conversationImageLinkSource} from '../../src/features/agent-conversations/conversation-markdown-images.ts';
registerHooks({resolve(specifier,context,next){
    const sourceSpecifier=specifier.replace(/\.(?:tsx?|jsx?)$/,'').replace(/\/index$/,'');
  if(sourceSpecifier === '../../../api'&&context.parentURL?.endsWith('/agent-conversations-api.ts'))return next(new URL('../../src/api/index.ts',import.meta.url).href,context);
  try{return next(specifier,context);}catch(cause){if(!specifier.startsWith('.')||!context.parentURL?.includes('/src/'))throw cause;for(const suffix of ['.ts','/index.ts']){const url=new URL(specifier+suffix,context.parentURL);if(existsSync(fileURLToPath(url)))return next(url.href,context);}throw cause;}
}});
const {createAgentConversationsClient}=await import('../../src/features/agent-conversations/api/agent-conversations-api.ts');
const session={writeHeaders:()=>({'x-buildr-session':'native-test-session','content-type':'application/json'})};
const conversation={id:'chat/id',workspaceId:'saved/ws',revision:'r1',cwd:'/saved/root',title:'Work',hidden:false,updatedAt:'2026-10-23',participants:[],entries:[],requests:[{id:'approval/id',runId:'run/1',participantId:'original-codex',generation:'generation-1',kind:'approval',title:'Allow?'}],run:{id:'run/1',participantId:'original-codex',generation:'generation-1',provider:'codex',status:'running'}};

test('账号列表合并并发读取，取消一个观察者不影响另一个', async()=>{
  let count=0;
  const started=Promise.withResolvers(),response=Promise.withResolvers();
  const api=createAgentConversationsClient(async()=>{count++;started.resolve();return response.promise;},session);
  const controller=new AbortController();
  const first=api.modelAccounts(controller.signal,true);
  const second=api.modelAccounts(undefined,true);
  await started.promise;
  controller.abort();
  await assert.rejects(first,{name:'AbortError'});
  response.resolve({accounts:[],providers:[]});
  assert.deepEqual(await second,{accounts:[],providers:[]});
  assert.equal(count,1);
});

test('对话读取遇到 503 会恢复，取消后不再重试', async()=>{
  const attempts=[];
  const api=createAgentConversationsClient(async(path,options)=>{
    attempts.push(options?.method ?? 'GET');
    if(attempts.length===1)throw Object.assign(new Error('后台暂不可用'),{status:503});
    return conversation;
  },session);
  assert.equal(await api.read(conversation.workspaceId,conversation.id),conversation);
  assert.deepEqual(attempts,['GET','GET']);

  const controller=new AbortController(),first=Promise.withResolvers();
  let count=0;
  const cancelled=createAgentConversationsClient(async()=>{
    count++;first.resolve();
    throw Object.assign(new Error('后台暂不可用'),{status:503});
  },session);
  const pending=cancelled.read(conversation.workspaceId,conversation.id,controller.signal);
  await first.promise;
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(count,1);
});

test('整轮时间覆盖最后答复与未知过程，不截成首次说明的8秒',()=>{
  const startedAt='2026-11-02T05:11:24.000Z',first='2026-11-02T05:11:32.000Z',finishedAt='2026-11-02T05:17:21.000Z';
  const entries=[
    {id:'input',runId:'run',kind:'message',role:'user',createdAt:startedAt,text:'排查'},
    {id:'narration',runId:'run',kind:'message',role:'assistant',createdAt:first,text:'开始排查'},
    {id:'tool',runId:'run',kind:'tool',role:'system',createdAt:'2026-11-02T05:16:56.000Z',text:'完成',status:'completed'},
    {id:'answer',runId:'run',kind:'message',role:'assistant',createdAt:'2026-11-02T05:17:14.000Z',text:'结论',status:'completed'},
  ];
  for(const status of ['completed','unknown']){
    const run={id:'run',status,executionState:status==='completed'?'ended':'unknown',tools:[],startedAt,updatedAt:finishedAt};
    const [turn]=conversationStreamTurns(groupConversationStream(entries,run));
    assert.deepEqual(conversationTurnTiming(turn,[run]),{startedAt,finishedAt});
  }
  const [historical]=conversationStreamTurns(groupConversationStream(entries));
  assert.deepEqual(conversationTurnTiming(historical),{startedAt,finishedAt:entries.at(-1).createdAt},'无保留RunView的历史从原输入起计时，包含最终答复');
});

test('分段历史采用准确保留轮的时间，不借用其他轮或记录顺序',()=>{
  const early='2026-11-02T05:00:00.000Z',end='2026-11-02T05:06:00.000Z';
  const turn={key:'partial',items:[{type:'process-block',entries:[{id:'tool',runId:'old',kind:'tool',createdAt:'2026-11-02T05:05:00.000Z'},{id:'other',runId:'other',createdAt:'2026-11-02T06:00:00.000Z'}]}]};
  assert.deepEqual(conversationTurnTiming(turn,[{id:'old',startedAt:early,updatedAt:end},{id:'other',startedAt:end,updatedAt:'2026-11-02T07:00:00.000Z'}]),{startedAt:early,finishedAt:end});
});

test('准确可接续的命令不锁输入，仍持续观察；缺少证明时保持保护',()=>{
  const view={...conversation,requests:[],run:{...conversation.run,status:'tools-active',canContinue:true,tools:[{id:'old',label:'browser',status:'running',canStop:true}]}};
  assert.equal(executionLocked(view.run),false);
  assert.equal(conversationRecoveryAction(view),null);
  assert.equal(needsConversationObservation(view),true);
  assert.equal(executionLocked({...view.run,canContinue:false}),true);
  assert.equal(executionLocked({...view.run,canContinue:undefined}),true);
  assert.equal(executionLocked({...view.run,status:'unknown'}),true);
});

test('思考内容留在处理过程，不成为最终答复或分叉边界',()=>{
  const entry=fields=>({kind:'message',role:'assistant',status:'completed',createdAt:'2026-10-23',runId:'run/1',...fields});
  const entries=[{id:'user',sequence:1,kind:'message',role:'user',text:'要求',createdAt:'2026-10-23',runId:'run/1'},entry({id:'think',sequence:2,text:'内部推理',thinking:true}),entry({id:'final',sequence:3,text:'答复'})];
  const settled={...conversation,requests:[],run:{...conversation.run,status:'completed',tools:[]},entries};
  assert.deepEqual([...finalReplyIds(settled)],['final']);
  assert.deepEqual([...forkableReplyIds(settled)],['final']);
  const stream=groupConversationStream(entries,settled.run);
  assert.deepEqual(stream.find(item=>item.type==='process-block').entries.map(item=>item.id),['think']);
  assert.equal(stream.filter(item=>item.type==='entry').at(-1).entry.id,'final');
  // A turn that only reasoned has no answer, so the user can still continue it.
  assert.deepEqual(conversationRecoveryAction({...settled,entries:entries.slice(0,2)}),{kind:'recover',label:'重试'});
  assert.equal(conversationRecoveryAction(settled),null);
});

test('读取/历史/登录状态以本机令牌访问，执行始终使用对话保存身份而非当前浏览空间',async t=>{
  const requests=[];t.mock.method(globalThis,'fetch',async(url,init)=>{requests.push({url,init});return new Response(JSON.stringify({connections:[],conversations:[]}));});
  const api=createAgentConversationsClient(createApiClient({getWorkspaceId:()=> 'browsing-other-ws',sessionAdapter:session}),session);
  await api.connections();await api.read(conversation.workspaceId,conversation.id);await api.list(conversation.workspaceId,{taskId:'task/id',hidden:true});await api.connect('qoder','connection-r1');
  assert.equal(requests[0].url,'/api/v1/app/agent-service/connections');assert.equal(requests[1].url,'/api/v1/workspaces/saved%2Fws/agent-conversations/chat%2Fid');
  assert.ok(requests.every(item=>item.init.headers.get('x-buildr-session')==='native-test-session'));
  const query=new URL(requests[2].url,'http://local').searchParams;assert.equal(query.get('taskId'),'task/id');assert.equal(query.get('hidden'),'true');
  assert.equal(requests[3].url,'/api/v1/app/agent-service/connections/qoder/connect');assert.deepEqual(JSON.parse(requests[3].init.body),{expectedRevision:'connection-r1'});
});

test('发送未结束仍能独立停止和回复，控制请求绑定原参与者与代次',async()=>{
  const calls=[];let release;
  const client=async(url,init)=>{calls.push({url,body:init?.body&&JSON.parse(init.body)});if(url.endsWith('/send'))return new Promise(resolve=>{release=resolve;});return conversation;};
  const api=createAgentConversationsClient(client,session);
  const send=api.send(conversation,{expectedRevision:'r1',connectionId:'selected-dsh',text:'Continue',previewToken:'preview-1',clientRequestId:'retry-stable'});
  await api.stop(conversation,'tool-1');await api.reply(conversation,'approval/id',{answer:'deny'});
  assert.equal(calls.length,3);assert.equal(calls[1].body.participantId,'original-codex');assert.equal(calls[1].body.generation,'generation-1');assert.equal(calls[1].body.toolId,'tool-1');
  assert.equal(calls[2].body.participantId,'original-codex');assert.equal(calls[2].body.answer,'deny');assert.equal(calls[2].body.runId,'run/1');assert.equal(calls[0].body.clientRequestId,'retry-stable');
  release({conversation});await send;
});

test('认证轮换后以新令牌重试同一发送编号，不产生另一条指令',async()=>{
  let token='old',calls=[];const refreshing={writeHeaders:()=>({'x-buildr-session':token}),refreshSession:async()=>{token='new';return true;}};
  const api=createAgentConversationsClient(async(url,init)=>{calls.push({url,headers:init.headers,body:JSON.parse(init.body)});if(calls.length===1)throw Object.assign(new Error('expired'),{code:'session_forbidden'});return{conversation};},refreshing);
  await api.send(conversation,{expectedRevision:'r1',connectionId:'codex',text:'one',previewToken:'p',clientRequestId:'only-once'});
  assert.equal(calls[0].headers['x-buildr-session'],'old');assert.equal(calls[1].headers['x-buildr-session'],'new');assert.deepEqual(calls[0].body,calls[1].body);
});

test('服务端事件流携带header游标，正确解析跨块中文/CRLF，不在URL泄露令牌',async()=>{
  const event={cursor:19,generation:'g1',type:'snapshot',conversationId:conversation.id,workspaceId:conversation.workspaceId,revision:'r2',payload:{conversation:{...conversation,title:'中文'}}};
  const text=`: heartbeat\r\n\r\nid: 19\r\ndata: ${JSON.stringify(event)}\r\n\r\n`;const bytes=new TextEncoder().encode(text);let request;
  const response=new Response(new ReadableStream({start(controller){for(let index=0;index<bytes.length;index+=3)controller.enqueue(bytes.slice(index,index+3));controller.close();}}),{headers:{'content-type':'text/event-stream'}});
  const api=createAgentConversationsClient(async()=>({}),session,async(url,init)=>{request={url,init};return response;});const events=[];
  await assert.rejects(api.subscribe(conversation.workspaceId,conversation.id,new AbortController().signal,event=>events.push(event),18),/连接已中断/);
  assert.deepEqual(events,[event]);assert.equal(request.init.headers['last-event-id'],'18');assert.equal(request.init.headers['x-buildr-session'],'native-test-session');assert.ok(!request.url.includes('native-test-session'));assert.ok(!request.url.includes('?'));
  assert.equal(parseEventFrame('data: first\ndata: second').data,'first\nsecond');
});

test('参与过此对话按智能体去重，同一执行者的多个参与者只展示一次',()=>{
  assert.deepEqual(participantAgentIds([{id:'p1',provider:'codex'},{id:'p2',provider:'dsh'},{id:'p3',provider:'dsh'}]),['codex','dsh']);
  assert.deepEqual(participantAgentIds([]),[]);
});

test('首条用户输入按准确执行绑定身份，历史和冲突身份不借用当前执行',()=>{
  const prior={id:'old-participant',connectionId:'dsh',provider:'dsh',model:'old-model'};
  const current={id:'original-codex',connectionId:'codex',provider:'codex',model:'older-model'};
  const run={...conversation.run,model:'current-model'};
  const chat={...conversation,participants:[prior,current],run};
  const prompt={id:'prompt',role:'user',runId:run.id};
  assert.deepEqual(conversationTurnBinding(prompt,chat),{participant:current,run});
  assert.deepEqual(conversationTurnBinding({...prompt,participantId:current.id},chat),{participant:current,run});
  assert.deepEqual(conversationTurnBinding({...prompt,participantId:prior.id},chat),{participant:prior,run:undefined});
  assert.deepEqual(conversationTurnBinding({...prompt,runId:'old-run'},chat),{participant:undefined,run:undefined});
  assert.deepEqual(conversationTurnBinding({...prompt,runId:undefined},chat),{participant:undefined,run:undefined});
  assert.deepEqual(conversationTurnBinding(prompt,{...chat,participants:[]}),{participant:undefined,run});
  assert.deepEqual(conversationTurnBinding(undefined,chat),{participant:undefined,run:undefined});
});

test('执行状态行只表达智能体与模型，不把模型来源账号标签当作状态',()=>{
  const catalog=[{accountId:'account-devin',accountIdentity:'identity-devin',modelId:'grok-4.7',accountLabel:'someone@example.com · Pro',accountRevision:'account-r1',provider:'devin',label:'Grok 4.7',available:true,enabled:true}];
  const shared={...conversation.run,provider:'dsh',modelAccountId:'account-devin',modelAccountIdentity:'identity-devin',model:'grok-4.7',modelSourceLabel:'someone@example.com · Pro'};
  assert.equal(conversationRunIdentity(shared,undefined,catalog),'DSH · Devin / Grok 4.7');
  assert.ok(!conversationRunIdentity(shared,undefined,catalog).includes('@'));
  const native={id:'codex',provider:'codex',models:[{id:'gpt-5-codex',label:'GPT-5 Codex'}]};
  assert.equal(conversationRunIdentity({...conversation.run,provider:'codex',model:'gpt-5-codex'},native,[]),'Codex · GPT-5 Codex');
  assert.equal(conversationRunIdentity({...conversation.run,provider:'codex',model:'custom-model'},undefined,[]),'Codex · custom-model');
  const subscription=[{accountId:'native-codex',accountIdentity:'subscription',modelId:'gpt-6.1-sol',accountLabel:'订阅账号',accountRevision:'r1',provider:'native-codex',label:'GPT-6.1-Sol',available:true,enabled:true}];
  const api=[{...subscription[0],accountId:'api',accountIdentity:'api',accountLabel:'ChatGPT API',provider:'openai'}];
  assert.equal(conversationRunIdentity({...conversation.run,provider:'codex',modelAccountId:'native-codex',model:'gpt-6.1-sol'},native,subscription),'Codex · ChatGPT / GPT-6.1-Sol');
  assert.equal(conversationRunIdentity({...conversation.run,provider:'codex',modelAccountId:'api',model:'gpt-6.1-sol'},native,api),'Codex · ChatGPT API / GPT-6.1-Sol');
  const deepseek=[{accountId:'native-dsh',accountIdentity:'deepseek',modelId:'deepseek-v4',accountLabel:'DeepSeek',accountRevision:'r2',provider:'native-dsh',label:'DeepSeek-V4',available:true,enabled:true}];
  assert.equal(conversationRunIdentity({...conversation.run,provider:'dsh',modelAccountId:'native-dsh',model:'deepseek-v4'},undefined,deepseek),'DSH · DeepSeek / DeepSeek-V4');
});

test('输入法组合和Shift+Enter不发送，执行与未知状态保留新内容为草稿',()=>{
  assert.equal(shouldSendOnKey({key:'Enter',shiftKey:false,isComposing:true}),false);assert.equal(shouldSendOnKey({key:'Enter',shiftKey:false,keyCode:229}),false);assert.equal(shouldSendOnKey({key:'Enter',shiftKey:true}),false);assert.equal(shouldSendOnKey({key:'Enter',shiftKey:false}),true);
  for(const status of ['starting','running','waiting-approval','waiting-question','stopping','tools-active','unknown'])assert.equal(executionLocked({...conversation.run,status}),true,status);
  for(const status of ['completed','stopped','failed'])assert.equal(executionLocked({...conversation.run,status}),false,status);
});

test('草稿按配置域/工作空间/对话隔离，存储拒绝不会假称保存或自动发送',()=>{
  const rows=new Map(),storage={getItem:key=>rows.get(key)||null,setItem:(key,value)=>rows.set(key,value),removeItem:key=>rows.delete(key)};
  const first=draftKey('dev','ws','first'),second=draftKey('dev','ws','second');assert.equal(writeDraft(first,'unsent',storage),true);assert.deepEqual(readDraft(first,storage),{text:'unsent',taskId:undefined,available:true});assert.equal(readDraft(second,storage).text,'');assert.notEqual(first,draftKey('released','ws','first'));
  assert.equal(writeDraft(first,'same input',{setItem(){throw Error('denied');}}),false);assert.deepEqual(readDraft(first,{getItem(){throw Error('denied');}}),{text:'',taskId:undefined,available:false});assert.equal(writeDraft(first,'',storage),true);assert.equal(readDraft(first,storage).text,'');
});

test('草稿任务绑定跟随唯一新草稿记录，纯文本旧草稿不破坏兼容，清空文本不留绑定',()=>{
  const rows=new Map(),storage={getItem:key=>rows.get(key)||null,setItem:(key,value)=>rows.set(key,value),removeItem:key=>rows.delete(key)};
  const key=draftKey('dev','ws-a','new');
  assert.equal(writeDraft(key,'从任务进入的草稿',storage,'task-one'),true);
  assert.deepEqual(readDraft(key,storage),{text:'从任务进入的草稿',taskId:'task-one',available:true},'有绑定随文本一同持久化');
  assert.equal(writeDraft(key,'改写的草稿',storage),true);
  assert.deepEqual(readDraft(key,storage),{text:'改写的草稿',taskId:undefined,available:true},'解除绑定后只保留文本');
  assert.equal(writeDraft(key,'',storage,'task-one'),true);
  assert.deepEqual(readDraft(key,storage),{text:'',taskId:undefined,available:true},'空草稿不留绑定痕迹');
  const transferred=transferDraftText(key,draftKey('dev','ws-a','created'),k=>readDraft(k,storage),(k,text,taskId)=>writeDraft(k,text,storage,taskId));
  assert.equal(transferred.taskId,undefined);
  assert.equal(writeDraft(key,'绑定草稿',storage,'task-two'),true);
  const moved=transferDraftText(key,draftKey('dev','ws-a','created'),k=>readDraft(k,storage),(k,text,taskId)=>writeDraft(k,text,storage,taskId));
  assert.deepEqual(moved,{text:'绑定草稿',taskId:'task-two',available:true},'真实会话建立后草稿连同绑定一起迁移');
});

test('迟到、重复及其他对话事件不能覆盖当前对话，重启快照可恢复新代次',()=>{
  const scope={workspaceId:conversation.workspaceId,conversationId:conversation.id};const next={...conversation,title:'latest'};const event={cursor:12,generation:'new-generation',type:'conversation',workspaceId:conversation.workspaceId,conversationId:conversation.id,revision:'r2',payload:{conversation:next}};
  assert.equal(applyConversationEvent(conversation,event,scope,'old-generation',11),conversation);assert.equal(applyConversationEvent(conversation,{...event,generation:'old-generation',cursor:10},scope,'old-generation',11),conversation);assert.equal(applyConversationEvent(conversation,{...event,conversationId:'other'},scope),conversation);
  assert.equal(applyConversationEvent(conversation,{...event,type:'snapshot'},scope,'old-generation',20),next);
});


test('历史分页遇到流式更新保留较新的执行事实，更新当前页时保留已载入的早期记录',()=>{
  const earlier={id:'early',sequence:1,text:'old history'},latest={id:'latest',sequence:100,text:'streamed text'};
  const current={...conversation,revision:'new-revision',entries:[latest],run:{...conversation.run,status:'running'}};
  const page={...conversation,revision:'older-revision',entries:[earlier,{...latest,text:'stale streamed text'}],run:{...conversation.run,status:'stopped'},nextEntryCursor:1};
  const paged=prependConversationEntries(current,page);assert.equal(paged.revision,'new-revision');assert.equal(paged.run.status,'running');assert.equal(paged.entries.at(-1).text,'streamed text');
  const updated=mergeConversationView(paged,{...current,entries:[{...latest,text:'new chunk'}],nextEntryCursor:100});assert.deepEqual(updated.entries.map(item=>item.text),['old history','new chunk']);assert.equal(updated.nextEntryCursor,1);
});

test('稀疏首条输入不会让流式快照丢弃已载入的中间历史',()=>{
  const prompt={id:'prompt',sequence:1,kind:'message',role:'user',runId:'run',text:'本轮输入'};
  const middle={id:'middle',sequence:60,kind:'tool',role:'system',runId:'run',text:'已载入的中间过程'};
  const tail={id:'tail',sequence:125,kind:'tool',role:'system',runId:'run',text:'旧尾段'};
  const current={...conversation,revision:'loaded-page',entries:[prompt,middle,tail],nextEntryCursor:undefined};
  const streamed={...conversation,revision:'streamed-page',entries:[prompt,{...tail,text:'新尾段'}],nextEntryCursor:125};
  const merged=mergeConversationView(current,streamed);
  assert.deepEqual(merged.entries.map(entry=>entry.id),['prompt','middle','tail']);
  assert.equal(merged.entries.at(-1).text,'新尾段');
  assert.equal(merged.nextEntryCursor,undefined,'已加载全部更早记录时不能重新出现旧游标');
});


test('二进制图片上传携带会话认证和准确修订，不编码为JSON或在URL传秘密',async()=>{
  let request;const bytes=new Uint8Array([137,80,78,71,13,10,26,10]);
  const api=createAgentConversationsClient(async()=>({}),session,async(url,init)=>{request={url,init};return new Response(JSON.stringify({id:'attachment-1',mimeType:'image/png',size:bytes.length,revision:'r2'}));});
  const result=await api.upload(conversation,new File([bytes],'image.png',{type:'image/png'}));assert.equal(result.revision,'r2');assert.equal(request.init.headers['content-type'],'image/png');assert.equal(request.init.headers['x-buildr-session'],'native-test-session');assert.equal(request.init.headers['x-buildr-conversation-revision'],'r1');assert.deepEqual(new Uint8Array(request.init.body),bytes);assert.ok(request.url.endsWith('/attachments'));
});

test('较早HTTP回应不能覆盖期间已收到的较新服务端执行事实',()=>{
  const current={...conversation,revision:'event-new',run:{...conversation.run,status:'completed'}};
  const late={...conversation,revision:'response-old',run:{...conversation.run,status:'running'}};
  assert.equal(mergeConversationView(current,late,'r1'),current);
  assert.equal(mergeConversationView({...conversation,revision:'r1'},late,'r1').revision,'response-old');
});


test('异步发送预览绑定工作空间、对话和新草稿代次，切离再返回也不能复用旧结果',()=>{
  const original={generation:10,scope:{workspaceId:'first-workspace',conversationId:'same-id'}};
  assert.equal(sameConversationSelection({...original},original),true);
  assert.equal(sameConversationSelection({generation:10,scope:{workspaceId:'other-workspace',conversationId:'same-id'}},original),false);
  assert.equal(sameConversationSelection({generation:10,scope:{workspaceId:'first-workspace',conversationId:'other-id'}},original),false);
  assert.equal(sameConversationSelection({generation:12,scope:original.scope},original),false);
  assert.equal(sameConversationSelection({generation:12,scope:null},{generation:11,scope:null}),false);
});


test('四段接续换回Codex后以最近执行方作为默认，参与者首次加入顺序不改变结论',()=>{
  const participants=[{id:'p-codex',connectionId:'codex'},{id:'p-dsh',connectionId:'dsh'},{id:'p-qoder',connectionId:'qoder'}];
  const returned={...conversation,participants,run:{...conversation.run,participantId:'p-codex'}};
  assert.equal(latestConversationParticipant(returned).connectionId,'codex');
  assert.equal(latestConversationParticipant({...returned,run:undefined}).connectionId,'qoder');
});


test('A控制等待不阻断B，同编号执行仍按准确工作空间/对话隔离，旧回执只释放自身',()=>{
  const actions=createConversationActions();const first=conversationActionKey({workspaceId:'ws',conversationId:'a'},'stop','same-run'),second=conversationActionKey({workspaceId:'ws',conversationId:'b'},'stop','same-run');
  assert.equal(actions.begin(first),true);assert.equal(actions.begin(first),false);assert.equal(actions.begin(second),true);actions.finish(first);assert.equal(actions.has(first),false);assert.equal(actions.has(second),true);
  assert.notEqual(second,conversationActionKey({workspaceId:'other',conversationId:'b'},'stop','same-run'));actions.finish(second);assert.equal(actions.has(second),false);
});

test('思考深度来自确切模型能力，默认模型、换模型与未知模型不借用其他模型的档位',()=>{
  const efforts=[{id:'medium',label:'标准'},{id:'high',label:'深入'}];
  const connection={provider:'codex',models:[{id:'reasoning',label:'Reasoning',isDefault:true,reasoningEfforts:efforts,defaultReasoningEffort:'medium'},{id:'plain',label:'Plain'}]};
  assert.equal(selectedConversationModel(connection).id,'reasoning');
  assert.deepEqual(conversationReasoningOptions(connection),efforts);
  assert.deepEqual(conversationReasoningOptions(connection,'plain'),[]);
  assert.deepEqual(conversationReasoningOptions(connection,'removed-model'),[]);
  assert.deepEqual(conversationReasoningOptions({...connection,models:connection.models.map(({isDefault,...model})=>model)}),[]);
});

test('没有模型能力广告时不按厂商名称猜测思考深度',()=>{
  for(const provider of ['codex','dsh','qoder','future-provider'])assert.deepEqual(conversationReasoningOptions({provider,models:[{id:'native-default',label:'原生默认',isDefault:true}]}),[]);
  assert.deepEqual(conversationReasoningOptions(undefined),[]);
});

test('深度胶囊使用短中文标签，未知档位保留原生描述，不改发送标识',()=>{
  const effort={id:'high',label:'Long native explanation of this reasoning budget'};
  assert.equal(reasoningEffortLabel(effort),'高');assert.equal(effort.id,'high');
  assert.equal(reasoningEffortLabel({id:'vendor-balanced',label:'厂商平衡档'}),'厂商平衡档');
});

test('真实目录中的极高、最高、极致与关闭档位保持可区分名称和原始标识',()=>{
  const efforts=['high','xhigh','max','ultra','off'].map(id=>({id,label:'Native description '+id}));
  assert.deepEqual(efforts.map(reasoningEffortLabel),['高','极高','最高','极致','关闭']);
  assert.deepEqual(efforts.map(effort=>effort.id),['high','xhigh','max','ultra','off']);
});

test('生成短标题仅允许已结束且有真实问答的对话，工具或接续记录不能冒充问答',()=>{
  const complete={...conversation,run:{...conversation.run,status:'completed'},entries:[{kind:'message',role:'user',text:'Explain this system',status:'accepted'},{kind:'message',role:'assistant',text:'This system has three parts.',status:'completed'}]};
  assert.equal(canGenerateConversationTitle(complete),true);
  assert.equal(canGenerateConversationTitle({...complete,run:{...complete.run,status:'running'}}),false);
  assert.equal(canGenerateConversationTitle({...complete,entries:complete.entries.map(entry=>({...entry,kind:'tool'}))}),false);
  assert.equal(canGenerateConversationTitle({...complete,entries:complete.entries.map(entry=>entry.role==='user'?{...entry,status:'unknown'}:entry)}),false);
  assert.equal(canGenerateConversationTitle({...complete,entries:[]}),false);assert.equal(canGenerateConversationTitle(null),false);
});

test('主动生成短标题绑定已选对话身份和观察版本，不从当前浏览空间取目标',async()=>{
  let request;const api=createAgentConversationsClient(async(url,init)=>{request={url,body:JSON.parse(init.body)};return {...conversation,title:'系统组成'};},session);
  const result=await api.generateTitle(conversation);
  assert.equal(request.url,'/api/v1/workspaces/saved%2Fws/agent-conversations/chat%2Fid/generate-title');
  assert.deepEqual(request.body,{expectedRevision:'r1'});assert.equal(result.title,'系统组成');
});

test('模型连接事件必须通过当前会话、代次和新游标检查，不能用连接快照改写对话',()=>{
  const scope={workspaceId:conversation.workspaceId,conversationId:conversation.id};
  const event={type:'connection',...scope,cursor:12,generation:'current-generation',revision:'opaque-connection-revision',payload:{connection:{id:'dsh',models:[{id:'new-default',isDefault:true}]}}};
  assert.equal(isCurrentConversationEvent(event,scope,'current-generation',11),true);
  assert.equal(isCurrentConversationEvent({...event,cursor:11},scope,'current-generation',11),false);
  assert.equal(isCurrentConversationEvent({...event,generation:'old-generation'},scope,'current-generation',11),false);
  assert.equal(isCurrentConversationEvent({...event,workspaceId:'other-workspace'},scope,'current-generation',11),false);
  assert.equal(isCurrentConversationEvent({...event,conversationId:'other-conversation'},scope,'current-generation',11),false);
  assert.equal(applyConversationEvent(conversation,event,scope,'current-generation',11),conversation);
});

test('创建回执区分任务入口与悬停面板，期间的显隐新意图优先',()=>{
  const hidden={open:false,version:1},shown={open:true,version:1};
  assert.equal(createdConversationVisibility(hidden,hidden,true),true,'任务入口初次创建应打开');
  assert.equal(createdConversationVisibility(hidden,hidden,false),false,'悬停面板创建不应自动固定');
  assert.equal(createdConversationVisibility(shown,shown,false),true,'已展开面板创建仍保持展开');
  assert.equal(createdConversationVisibility(shown,{open:false,version:2},true),false,'等待期间收起后不能被任务创建回执覆盖');
  assert.equal(createdConversationVisibility(hidden,{open:true,version:2},false),true,'悬停期间明确固定应保留');
  assert.equal(createdConversationVisibility(hidden,{open:false,version:3},true),false,'再次收起仍以最后意图为准');
});

test('首次创建等待期间继续输入，迁移读取最新草稿，保留最初已发快照',()=>{
  const rows=new Map([['new','first instruction']]);const submitted=rows.get('new');
  const read=key=>({text:rows.get(key)||''}),save=(key,text)=>{rows.set(key,text);return true;};
  rows.set('new','next draft written while creating');
  const transferred=transferDraftText('new','created',read,save);
  assert.equal(submitted,'first instruction');assert.equal(transferred.text,'next draft written while creating');assert.equal(rows.get('created'),transferred.text);assert.equal(rows.get('new'),'');
});

test('第二图上传返回时只追加新图，不复活用户已移除的第一图',()=>{
  let rows=appendDraftAttachment([],{id:'first',name:'first.png'});
  rows=rows.filter(item=>item.id!=='first');
  rows=appendDraftAttachment(rows,{id:'second',name:'second.png'});
  assert.deepEqual(rows.map(item=>item.id),['second']);
  assert.equal(appendDraftAttachment(rows,{id:'second',name:'duplicate.png'}),rows);
});

test('切离再返回后的旧发送回执仅移除已提交图片，后来新增图片仍是草稿',()=>{
  const submitted=['already-sent'];
  const latest=[{id:'already-sent',name:'first.png'},{id:'added-after-return',name:'next.png'}];
  assert.deepEqual(removeSubmittedAttachments(latest,submitted),[{id:'added-after-return',name:'next.png'}]);
  assert.deepEqual(removeSubmittedAttachments(latest,[]),latest);
});

test('运行和等待授权时，本轮权限取自执行记录，预选只影响下轮',()=>{
  for(const status of ['running','waiting-approval','waiting-question','stopping']){
    const run={...conversation.run,status,permissionMode:'default'};
    assert.ok(executionLocked(run));
    const stopped={...run,status:'stopped'};
    assert.equal(executionLocked(stopped),false);
    assert.equal(selectedConversationPermission('full-access',stopped),'full-access');
  }
});

test('权限模式按准确对话隔离，新草稿权限按工作空间共享，旧轮次缺失模式仍按原生默认解释',()=>{
  const first=conversationPermissionKey(null,'ws-a'),next=conversationPermissionKey(null,'ws-b');assert.notEqual(first,next);
  assert.equal(conversationPermissionKey(null,'ws-a'),conversationPermissionKey(null,'ws-a'),'同一工作空间的新对话共享一份权限选择');
  assert.notEqual(conversationPermissionKey({workspaceId:'a',conversationId:'same'},'x'),conversationPermissionKey({workspaceId:'b',conversationId:'same'},'x'));
  assert.equal(selectedConversationPermission(undefined,undefined),'full-access');
  assert.equal(selectedConversationPermission(undefined,undefined,{capabilities:{}}),'default');
  assert.equal(selectedConversationPermission(undefined,undefined,{capabilities:{permissionModes:['default','full-access']}}),'full-access');
  assert.equal(selectedConversationPermission(undefined,conversation.run),'default');
  assert.equal(selectedConversationPermission(undefined,{...conversation.run,permissionMode:'full-access'}),'full-access');
  assert.equal(selectedConversationPermission('default',{...conversation.run,permissionMode:'full-access'}),'default');
});

test('未声明权限能力只支持默认，换不支持的执行者不会静默降级已选完全访问',()=>{
  const selected=selectedConversationPermission('full-access',undefined);
  assert.equal(supportsConversationPermission({capabilities:{}},selected),false);
  assert.equal(supportsConversationPermission({capabilities:{}},'default'),true);
  assert.equal(supportsConversationPermission({capabilities:{permissionModes:['default','full-access']}},selected),true);
  assert.equal(selected,'full-access');
});

test('同标签页显式切回默认后刷新优先保留默认，不从旧完全访问执行扩大授权',()=>{
  const scope={workspaceId:'a/b',conversationId:'same/id'},rows=new Map();
  const storage={getItem:key=>rows.get(key)||null,setItem:(key,value)=>rows.set(key,value)};
  const key=conversationPermissionStorageKey('development',scope);
  assert.equal(writeConversationPermission(key,'full-access',storage),true);
  assert.equal(writeConversationPermission(key,'default',storage),true);
  assert.equal(selectedConversationPermission(readConversationPermission(key,storage),{...conversation.run,permissionMode:'full-access'}),'default');
  assert.notEqual(key,conversationPermissionStorageKey('released',scope));
  assert.notEqual(key,conversationPermissionStorageKey('development',{...scope,workspaceId:'b'}));
  assert.equal(conversationPermissionStorageKey('development',null),null,'未创建草稿不保存完全访问选择，刷新从默认开始');
  assert.equal(writeConversationPermission(null,'full-access',storage),false);
  rows.set(key,'unknown-mode');assert.equal(readConversationPermission(key,storage),undefined);
  const denied={getItem(){throw Error('denied');},setItem(){throw Error('denied');}};
  assert.equal(readConversationPermission(key,denied),undefined);assert.equal(writeConversationPermission(key,'default',denied),false);
  assert.equal(selectedConversationPermission('default',{...conversation.run,permissionMode:'full-access'}),'default','存储失败仍保留内存明确选择');
});

test('完全访问与切回默认都显式带入预览和发送，不以缺省保留前轮权限',async()=>{
  const modes=[];const api=createAgentConversationsClient(async(_url,init)=>{modes.push(JSON.parse(init.body).permissionMode);return conversation;},session);
  for(const permissionMode of ['full-access','default']){const input={expectedRevision:'r1',connectionId:'codex',text:'continue',permissionMode};await api.prepare(conversation,input);await api.send(conversation,{...input,previewToken:'prepared',clientRequestId:permissionMode});}
  assert.deepEqual(modes,['full-access','full-access','default','default']);
});

test('工具只在明确声明可单独停止且未结束时提供单项停止，旧记录不伪造能力',()=>{
  const tool={id:'exact-command',label:'command',status:'running'};
  assert.equal(canStopConversationTool({...tool,canStop:true}),true);
  assert.equal(canStopConversationTool({...tool,canStop:false}),false);
  assert.equal(canStopConversationTool(tool),false);
  assert.equal(canStopConversationTool({...tool,status:'completed',canStop:true}),false);
});

test('409只刷新真实过期观察，忙碌与权限问题保留准确原因',()=>{
  for(const code of ['agent_revision_conflict','agent_preview_stale','agent_model_source_changed','agent_model_source_unavailable','agent_model_unavailable','agent_model_disabled'])assert.equal(conversationConflictNeedsRefresh({status:409,code}),true,code);
  for(const code of ['agent_conversation_busy','agent_permission_unavailable','agent_model_incompatible','qoder_platform_login_required'])assert.equal(conversationConflictNeedsRefresh({status:409,code}),false,code);
  assert.equal(conversationConflictNeedsRefresh({status:400,code:'agent_revision_conflict'}),false);
  assert.equal(conversationConflictNeedsRefresh({status:409}),false);
  assert.equal(conversationConflictNeedsRefresh(undefined),false);
});

test('历史图片按原对话身份携带认证头读取，认证轮换重试不暴露令牌且保留取消信号',async()=>{
  let token='old';const calls=[];const bytes=new Uint8Array([137,80,78,71]);const signal=new AbortController().signal;
  const api=createAgentConversationsClient(async()=>({}),{writeHeaders:()=>({'x-buildr-session':token}),refreshSession:async()=>{token='new';return true;}},async(url,init)=>{calls.push({url,init});return calls.length===1?new Response(JSON.stringify({error:{code:'session_forbidden'}}),{status:403,headers:{'content-type':'application/json'}}):new Response(bytes,{headers:{'content-type':'image/png'}});});
  const blob=await api.readImage(conversation,'image/id',signal);
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()),bytes);assert.equal(blob.type,'image/png');
  assert.equal(calls.length,2);assert.equal(calls[0].url,'/api/v1/workspaces/saved%2Fws/agent-conversations/chat%2Fid/attachments/image%2Fid');
  assert.equal(calls[0].init.headers['x-buildr-session'],'old');assert.equal(calls[1].init.headers['x-buildr-session'],'new');assert.equal(calls[1].init.signal,signal);assert.equal(calls[1].init.cache,'no-store');
  assert.ok(calls.every(call=>!call.url.includes('old')&&!call.url.includes('new')));
});

test('模型套餐客户端携带观察版本且发送来源固定，不把凭据放入网址',async()=>{
  const calls=[];const api=createAgentConversationsClient(async(url,init)=>{calls.push({url,init});return {};},session);
  await api.modelAccounts();await api.modelCatalog();await api.addModelAccount('devin');
  const account={id:'account-id',revision:'account-r1',loginAttempt:{id:'attempt-id'}};
  await api.modelAccountAction(account,'login-attempts');await api.cancelModelLogin(account);
  await api.prepare(conversation,{expectedRevision:'r1',connectionId:'dsh',modelAccountId:'account-id',modelAccountRevision:'account-r1',model:'same-name',text:'work'});
  assert.equal(calls[0].url,'/api/v1/app/agent-service/model-accounts');assert.equal(calls[1].url,'/api/v1/app/agent-service/model-catalog');
  assert.deepEqual(JSON.parse(calls[3].init.body),{expectedRevision:'account-r1'});assert.equal(JSON.parse(calls[5].init.body).modelAccountId,'account-id');assert.equal(JSON.parse(calls[5].init.body).connectionId,'dsh');
  assert.ok(calls.every(call=>!call.url.includes('native-test-session')));
});

test('default conversations use application routes independently from the browsing workspace', async()=>{
 const calls=[];
 const client=async(url,options)=>{calls.push({url,options});return {id:'default-chat',workspaceId:'@default'};};
 const api=createAgentConversationsClient(client,session);
 await api.create({workspaceId:'@default'});
 await api.list('@default');
 await api.read('@default','default-chat');
 assert.deepEqual(calls.map(call=>call.url),[
  '/api/v1/app/agent-service/conversations',
  '/api/v1/app/agent-service/conversations',
  '/api/v1/app/agent-service/conversations/default-chat',
 ]);
 assert.deepEqual(JSON.parse(calls[0].options.body),{});
 await api.create({workspaceId:'chosen-workspace',cwd:'/chosen'});
 assert.equal(calls.at(-1).url,'/api/v1/workspaces/chosen-workspace/agent-conversations');
 assert.equal(JSON.parse(calls.at(-1).options.body).cwd,'/chosen');
});


test('default workspace directory is read from the host without creating a conversation',async()=>{
 const calls=[];
 const api=createAgentConversationsClient(async(url,options)=>{calls.push({url,options});return {rootPath:'/app/default'};},session);
 assert.deepEqual(await api.defaultWorkspace(),{rootPath:'/app/default'});
 assert.equal(calls.length,1);
 assert.equal(calls[0].url,'/api/v1/app/agent-service/default-workspace');
 assert.equal(calls[0].options.method,undefined);
});

test('活动主状态只显示一个静态结果，完成未查看仍属于活动',async()=>{
  const {activityState,isActiveConversation}=await import('../../src/features/agent-conversations/conversation-activity.ts');
  const row={...conversation,requests:[],activity:{version:3,seenThrough:1,active:true,updatedAt:'2026-10-27'}};
  assert.equal(activityState(row),'running');
  assert.equal(activityState({...row,requests:conversation.requests}),'waiting','valid approvals require a decision even while execution continues');
  assert.equal(activityState({...row,run:{...row.run,status:'waiting-question'}}),'waiting');
  assert.equal(activityState({...row,run:{...row.run,status:'unknown'}}),'unknown');
  const settled={...row,run:{...row.run,status:'unknown',accepted:false,stopRequested:true,executionState:'unknown',resourcesReleased:false,tools:[]},activity:{...row.activity,active:false,seenThrough:3}};
  assert.equal(activityState(settled),null,'未受理停止且没有在途工作时不再显示状态待确认');
  assert.equal(isActiveConversation(settled),false);
  assert.equal(activityState({...settled,activity:{...settled.activity,active:true,seenThrough:2}}),'unknown','后端仍报告活跃或未读时保留活动身份');
  assert.equal(isActiveConversation({...settled,activity:{...settled.activity,active:true,seenThrough:2}}),true);
  assert.equal(activityState({...row,run:{...row.run,status:'completed'}}),'unseen');
  assert.equal(isActiveConversation({...row,run:{...row.run,status:'completed'}}),true);
  const seen={...row,run:{...row.run,status:'completed'},activity:{...row.activity,active:false,seenThrough:3}};
  assert.equal(activityState(seen),null);assert.equal(isActiveConversation(seen),false);
});
test('全空间查询不继承浏览空间，查看确认携带准确身份与已呈现位置',async t=>{
  const requests=[];t.mock.method(globalThis,'fetch',async(url,init)=>{requests.push({url,init});return new Response(JSON.stringify({conversations:[],activity:{version:4,seenThrough:3}}));});
  const api=createAgentConversationsClient(createApiClient({getWorkspaceId:()=> 'browsing-ws',sessionAdapter:session}),session);
  await api.listAll({activeOnly:true,workspaceId:'saved/ws',agent:'codex',limit:10,draftConversationIds:['draft/id']});await api.seen(conversation,3);
  const url=new URL(requests[0].url,'http://local');assert.equal(url.pathname,'/api/v1/app/agent-service/conversations');assert.equal(url.searchParams.get('workspaceId'),'saved/ws');assert.equal(url.searchParams.get('activeOnly'),'true');assert.deepEqual(JSON.parse(url.searchParams.get('draftConversationIds')),['draft/id']);
  assert.equal(requests[1].url,'/api/v1/workspaces/saved%2Fws/agent-conversations/chat%2Fid/seen');assert.deepEqual(JSON.parse(requests[1].init.body),{through:3});
});

test('双入口按自己的视图打开、切换或收起，不把历史当作当前对话',async()=>{
  const {nextConversationPanel}=await import('../../src/features/agent-conversations/conversation-state.ts');
  for(const view of ['conversation','history'])for(const target of ['conversation','history']){
    assert.deepEqual(nextConversationPanel(false,view,target),{open:true,view:target});
    assert.deepEqual(nextConversationPanel(true,view,target),{open:view!==target,view:target});
  }
});


test('新草稿只有一份，归属可切换或清除，已创建对话与配置域仍隔离',()=>{
  const rows=new Map(),storage={getItem:key=>rows.get(key)||null,setItem:(key,value)=>rows.set(key,value),removeItem:key=>rows.delete(key)};
  const key=draftKey('dev','ws-a',null);
  assert.equal(key,draftKey('dev','ws-b',null));assert.equal(key,draftKey('dev',null,'new'));
  assert.notEqual(key,draftKey('release','ws-a',null));assert.notEqual(key,draftKey('dev','ws-a','existing'));
  writeDraft(key,'未发送输入',storage,'task-a','ws-a');
  assert.equal(readDraft(draftKey('dev','ws-b',null),storage).text,'未发送输入');
  writeDraft(key,readDraft(key,storage).text,storage,undefined,'ws-b');
  assert.deepEqual(readDraft(key,storage),{text:'未发送输入',taskId:undefined,workspaceId:'ws-b',available:true});
  writeDraft(key,readDraft(key,storage).text,storage,undefined,'@default');
  assert.equal(readDraft(key,storage).workspaceId,'@default');assert.equal(readDraft(key,storage).text,'未发送输入');
  writeDraft(key,'',storage,undefined,'@default');assert.equal(readDraft(key,storage).workspaceId,'@default','空文本也保留明确清除后的选择');
});

test('并发模型目录请求合并，完成或失败后允许重新读取，取消保持独立',async()=>{
  let resolve,reject,calls=0;
  const api=createAgentConversationsClient(()=>{calls++;return new Promise((yes,no)=>{resolve=yes;reject=no;});},session);
  const first=api.modelCatalog(),second=api.modelCatalog();assert.equal(calls,1);
  resolve({models:[]});assert.deepEqual(await Promise.all([first,second]),[{models:[]},{models:[]}]);
  const failing=api.modelCatalog();assert.equal(calls,2);reject(new Error('offline'));await assert.rejects(failing,/offline/);
  const fresh=api.modelCatalog();assert.equal(calls,3);const finishShared=resolve;
  const cancelled=api.modelCatalog(new AbortController().signal);assert.equal(calls,4);resolve({models:[]});finishShared({models:[]});await Promise.all([fresh,cancelled]);
});


test('模型写入使旧目录读取失效，旧完成不能解除新读取的合并',async()=>{
  const reads=[];let posts=0;
  const api=createAgentConversationsClient((url,init)=>init?.method==='POST'?(posts++,Promise.resolve({id:'account'})):new Promise(resolve=>reads.push(resolve)),session);
  const old=api.modelCatalog();await api.addModelAccount('devin');assert.equal(posts,1);
  const fresh=api.modelCatalog();assert.equal(reads.length,2);
  reads[0]({models:[{id:'old'}]});await old;
  const shared=api.modelCatalog();assert.equal(reads.length,2,'旧读取完成不清除新的合并槽位');
  reads[1]({models:[{id:'fresh'}]});assert.equal((await fresh).models[0].id,'fresh');assert.equal((await shared).models[0].id,'fresh');
});

test('modelCatalog 携带已知 revision 并在未变化时复用本地快照，变更后自动失效重拉',async()=>{
  const requests=[];
  const rev1='a'.repeat(64),rev2='b'.repeat(64);
  let phase=0;
  const api=createAgentConversationsClient(async(url,init)=>{
    requests.push({url,method:init?.method??'GET'});
    if(init?.method==='POST'){phase=2;return {id:'account'};}
    if(phase===0){phase=1;return {revision:rev1,models:[{id:'m1'}],hasSnapshot:true};}
    if(phase===1)return {revision:rev1,unchanged:true};
    return {revision:rev2,models:[{id:'m2'}],hasSnapshot:true};
  },session);

  const first=await api.modelCatalog();
  assert.equal(requests[0].url,'/api/v1/app/agent-service/model-catalog');
  assert.equal(first.models[0].id,'m1');

  const second=await api.modelCatalog();
  assert.equal(requests[1].url,`/api/v1/app/agent-service/model-catalog?revision=${rev1}`);
  assert.equal(second.models[0].id,'m1');

  await api.addModelAccount('devin');
  const third=await api.modelCatalog();
  assert.equal(requests[3].url,'/api/v1/app/agent-service/model-catalog');
  assert.equal(third.models[0].id,'m2');
});

test('补充发送绑定原执行且与停止和授权回复独立，认证重试保留同一编号',async()=>{
 let release,first=true,token='old';const calls=[];
 const api=createAgentConversationsClient(async(url,init)=>{
  const body=JSON.parse(init.body);calls.push({url,body,token:init.headers['x-buildr-session']});
  if(url.endsWith('/supplement')){if(first){first=false;throw Object.assign(Error('expired'),{code:'session_forbidden'});}return new Promise(resolve=>{release=resolve;});}return conversation;
 },{writeHeaders:()=>({'x-buildr-session':token}),refreshSession:async()=>{token='new';return true;}});
 const pending=api.supplement(conversation,{text:'',attachmentIds:['image-only'],clientRequestId:'same-input'});
 await new Promise(resolve=>setImmediate(resolve));await api.stop(conversation);await api.reply(conversation,'approval/id',{answer:'deny'});
 assert.equal(calls.length,4);assert.deepEqual(calls[0].body,calls[1].body);
 assert.deepEqual(calls[1].body,{text:'',attachmentIds:['image-only'],clientRequestId:'same-input',runId:'run/1',participantId:'original-codex',generation:'generation-1'});
 assert.equal(calls[1].token,'new');release({conversation,delivery:'accepted'});assert.equal((await pending).delivery,'accepted');
});
test('图片上传优先使用附件集合版本，保留旧版本协议兼容',async()=>{
 const calls=[];const api=createAgentConversationsClient(async()=>({}),session,async(url,init)=>{calls.push({url,init});return Response.json({id:'image',revision:'next',attachmentRevision:'materials-next'});});
 const file=new File([new Uint8Array([1,2])],'image.png',{type:'image/png'});
 await api.upload({...conversation,attachmentRevision:'materials-observed'},file);await api.upload(conversation,file);
 assert.equal(calls[0].init.headers['x-buildr-attachment-revision'],'materials-observed');assert.equal(calls[0].init.headers['x-buildr-conversation-revision'],undefined);
 assert.equal(calls[1].init.headers['x-buildr-conversation-revision'],conversation.revision);
});

test('补充请求身份按对话保存，丢失回执刷新后复用，确认拒绝后新尝试可重试',()=>{
 const rows=new Map(),storage={getItem:key=>rows.get(key)||null,setItem:(key,value)=>rows.set(key,value),removeItem:key=>rows.delete(key)};
 const images=[{id:'image',name:'a.png',mimeType:'image/png',size:8,revision:'r1'}];
 const first=createConversationInputAttempts(storage),one=first.begin(conversation,'text',images);
 const other={...conversation,id:'other'};first.begin(other,'other text',[]);
 assert.equal(first.begin(conversation,'text',images).clientRequestId,one.clientRequestId);
 const reloaded=createConversationInputAttempts(storage);assert.deepEqual(reloaded.read(conversation).images,images);assert.equal(reloaded.begin(conversation,'text',images).clientRequestId,one.clientRequestId);
 reloaded.finish(conversation,one.clientRequestId);assert.notEqual(reloaded.begin(conversation,'text',images).clientRequestId,one.clientRequestId);
});

test('核对旧追加请求使用已保存的原轮身份，不替换成当前新轮参数',async()=>{
 const calls=[];const api=createAgentConversationsClient(async(_url,init)=>{calls.push(JSON.parse(init.body));return {conversation,delivery:'rejected'};},session);
 const latest={...conversation,run:{...conversation.run,id:'new-round',participantId:'new-participant',generation:'new-generation'}};
 const owner={runId:'old-round',participantId:'old-participant',generation:'old-generation'};
 await api.supplement(latest,{text:'draft',attachmentIds:['image'],clientRequestId:'original-request',sameRunOnly:true},owner);
 assert.deepEqual(calls[0],{text:'draft',attachmentIds:['image'],clientRequestId:'original-request',sameRunOnly:true,...owner});
 await api.supplement(latest,{text:'new draft',clientRequestId:'new-request',sameRunOnly:true});
 assert.equal(calls[1].runId,'new-round');assert.equal(calls[1].generation,'new-generation');
});


test('空草稿只在有用户历史且明确切换执行组合后生成继续要求',()=>{
  const history={...conversation,entries:[{kind:'message',role:'user',text:'尚未完成的目标',status:'failed'}]};
  assert.match(conversationContinuationText(history,true,'',0),/继续当前工作/);
  assert.match(conversationContinuationText(history,true,'',0),/尚未交付的用户要求/);
  assert.equal(conversationContinuationText(history,true,'新的要求',0),'新的要求');
  assert.equal(conversationContinuationText(history,false,'',0),'');
  assert.equal(conversationContinuationText(conversation,true,'',0),'');
  assert.equal(conversationContinuationText(null,true,'',0),'');
  assert.equal(conversationContinuationText(history,true,'',1),'');
});


test('异常恢复入口只取决于原执行状态，与选择模型或智能体无关',()=>{
  const base={...conversation,requests:[],run:{...conversation.run,tools:[],startedAt:'2026-10-28T00:00:00Z'}};
  const view=(status,accepted=true,entries=[])=>({...base,entries,run:{...base.run,status,accepted}});
  assert.deepEqual(conversationRecoveryAction(view('failed',false)),{kind:'recover',label:'重试'});
  assert.deepEqual(conversationRecoveryAction(view('failed')),{kind:'recover',label:'继续'});
  assert.deepEqual(conversationRecoveryAction(view('stopped')),{kind:'recover',label:'继续'});
  assert.deepEqual(conversationRecoveryAction(view('completed')),{kind:'recover',label:'继续'});
  const reply={id:'final-reply',kind:'message',role:'assistant',runId:base.run.id,text:'已完成并答复',createdAt:'2026-10-28T00:00:01Z'};
  assert.equal(conversationRecoveryAction(view('completed',true,[reply])),null);
  assert.equal(conversationRecoveryAction(view('stopped',true,[reply])),null,'stopped output with a visible final reply is not a missing answer');
  assert.equal(conversationRecoveryAction(view('failed',true,[reply])),null,'a failed process after a visible final reply does not claim the answer is missing');
  assert.deepEqual(conversationRecoveryAction(view('completed',true,[{...reply,parentToolId:'agent-tool'}])),{kind:'recover',label:'继续'},'子报告不代替缺失的主答复');
  assert.deepEqual(conversationRecoveryAction(view('unknown')),{kind:'observe',label:'核对状态'});
  for(const status of ['starting','running','stopping','waiting-approval','waiting-question']) assert.equal(conversationRecoveryAction(view(status)),null);
  assert.equal(conversationRecoveryAction({...view('failed'),requests:[{id:'pending',runId:base.run.id,participantId:base.run.participantId,generation:base.run.generation}]}),null);
  assert.deepEqual(conversationRecoveryAction({...view('failed'),run:{...view('failed').run,tools:[{status:'unknown'}]}}),{kind:'observe',label:'核对状态'});
  assert.deepEqual(conversationRecoveryAction({...view('failed'),requests:[{id:'old-question',runId:'retained'}]}),{kind:'recover',label:'继续'});
  assert.equal(conversationRecoveryAction(null),null);
});

test('已释放的未知对话允许继续和关闭，关闭不放过其他在途轮次或明确活动工具',async()=>{
 const {canCloseUncertainConversation,canContinueReleasedConversation}=await import('../../src/features/agent-conversations/conversation-state.ts');
 const view={...conversation,requests:[],retainedRuns:[],run:{...conversation.run,accepted:true,status:'unknown',executionState:'unknown',resourcesReleased:true,tools:[{id:'missing-result',status:'unknown'}]}};
 assert.equal(canCloseUncertainConversation(view),true);assert.equal(canContinueReleasedConversation(view),true);
 assert.equal(needsConversationObservation({...view,hidden:true}),false,'closing attention also stops background observation of the released doubt');
 const finishedWithHistory={...view,run:{...view.run,status:'completed',tools:[]},retainedRuns:[{...view.run,id:'earlier'}]};
 assert.equal(canCloseUncertainConversation(finishedWithHistory),true);assert.equal(canContinueReleasedConversation(finishedWithHistory),false);assert.equal(needsConversationObservation({...finishedWithHistory,hidden:true}),false);
 assert.deepEqual(conversationRecoveryAction(view),{kind:'recover',label:'继续原任务'});
 const snapshot=structuredClone(view);canCloseUncertainConversation(view);assert.deepEqual(view,snapshot,'availability does not alter execution facts');
 for(const retained of [{...view.run,resourcesReleased:false},{...view.run,executionState:'active'},
  {...view.run,tools:[{id:'live-tool',status:'running'}]},{...view.run,status:'running'}]){
  const protectedView={...view,retainedRuns:[{...retained,id:'other'}]};
  assert.equal(canCloseUncertainConversation(protectedView),false);assert.equal(canContinueReleasedConversation(protectedView),false);
  assert.equal(needsConversationObservation({...protectedView,hidden:true}),true,'hidden retained work remains observed');
 }
 assert.equal(canCloseUncertainConversation({...view,run:{...view.run,resourcesReleased:false}}),false);
 assert.equal(canCloseUncertainConversation({...view,pendingSend:{id:'submitted-next'}}),false);
 assert.equal(canContinueReleasedConversation({...view,run:{...view.run,accepted:false}}),false);
 const pending={...view,retainedRuns:[{...view.run,id:'pending',status:'waiting-question',resourcesReleased:false}],requests:[{id:'question',kind:'question',runId:'pending',participantId:view.run.participantId,generation:view.run.generation}]};
 assert.equal(canCloseUncertainConversation(pending),false);
});

test('草稿图片入口独立于工作空间，首次发送和观察保持同一请求身份',async()=>{
  const calls=[],wire=[];
  const api=createAgentConversationsClient(async(url,init)=>{calls.push({url,body:init.body&&JSON.parse(init.body)});return {revision:'images-1',images:[]};},session,async(url,init)=>{wire.push({url,init});return new Response(JSON.stringify({revision:'images-2',images:[]}));});
  await api.draftImages('draft-id');await api.uploadDraftImage('draft-id','images-1',new File([new Uint8Array([137,80,78,71,13,10,26,10])],'picture.png',{type:'image/png'}));
  await api.startDraft('selected-workspace','draft-id',{connectionId:'codex',text:'one',expectedDraftRevision:'images-2',clientRequestId:'same-request'});
  await api.lookupDraft('selected-workspace','draft-id','same-request');
  assert.equal(calls[0].url,'/api/v1/app/agent-service/conversations/drafts/draft-id');
  assert.equal(wire[0].url,'/api/v1/app/agent-service/conversations/drafts/draft-id/attachments');assert.equal(wire[0].init.headers['x-buildr-draft-revision'],'images-1');
  assert.equal(calls[1].url,'/api/v1/workspaces/selected-workspace/agent-conversations/drafts/draft-id/send');assert.equal(calls[1].body.clientRequestId,'same-request');
  assert.equal(calls[2].url,'/api/v1/workspaces/selected-workspace/agent-conversations/drafts/draft-id/submissions/same-request');
  assert.equal(calls.some(call=>call.url.endsWith('/agent-conversations')),false,'图片准备没有创建真实对话请求');
});

test('对话 Markdown 图片按可访问来源解析，拒绝脚本与不安全协议',()=>{
  assert.deepEqual(conversationImageSource('/work','https://example.org/a.png'),{href:'https://example.org/a.png'});
  assert.deepEqual(conversationImageSource('/work','data:image/png;base64,AAAA'),{href:'data:image/png;base64,AAAA'});
  assert.deepEqual(conversationImageSource('/work','blob:https://example.org/id'),{href:'blob:https://example.org/id'});
  const absolute=conversationImageSource('/work','/tmp/图 片.PNG?size=1#preview');
  assert.equal(absolute.path,'/tmp/图 片.PNG');
  const relative=conversationImageSource('/work','images/a.png');
  assert.equal(relative.path,'/work/images/a.png');
  assert.equal(conversationImageSource(undefined,'images/a.png'),null);
  for(const href of ['javascript:alert(1)','file:///tmp/a.png','//example.org/a.png','a%zz.png','a\0b.png']) assert.equal(conversationImageSource('/work',href),null,href);
});

test('本机截图链接复用认证图片来源，普通文件和不支持类型仍交给文件来源定位',()=>{
  for(const value of ['/tmp/验收 截图.PNG','images/photo.webp','<images/a.jpg>','images/a%2Egif?download=1#preview','C:\\temp\\shot.bmp']){
    assert.deepEqual(conversationImageLinkSource('/work',value),conversationImageSource('/work',value)?.path,value);
  }
  for(const value of ['/tmp/file.md','/tmp/page.svg','/tmp/shot.png:12','images/a.png%00','javascript:alert(1)','file:///tmp/a.png','//remote/a.png','https://example.org/a.png','data:image/png;base64,AAAA','blob:https://example.org/id','a%zz.png']){
    assert.equal(conversationImageLinkSource('/work',value),null,value);
  }
  assert.equal(conversationImageLinkSource(undefined,'relative.png'),null);
  assert.deepEqual(conversationImageLinkSource(undefined,'/tmp/shot.png'),'/tmp/shot.png');
});


test('结束轮次退出观察，未知/工具/待回应/待发送保持观察，失败与停止不冒充成功',()=>{
  const ended={...conversation,requests:[],run:{...conversation.run,status:'completed',tools:[],executionState:'ended'}};
  assert.equal(needsConversationObservation(null),false);
  assert.equal(needsConversationObservation({...ended,run:undefined}),false);
  for(const status of ['completed','failed','stopped']){
    const finished={...ended,run:{...ended.run,status}};
    assert.equal(needsConversationObservation(finished),false,status);
    assert.equal(conversationObservationKey(finished),null,status);
    for(const executionState of ['active','unknown'])assert.equal(needsConversationObservation({...finished,run:{...finished.run,executionState}}),true);
  }
  for(const status of ['starting','running','waiting-approval','waiting-question','stopping','tools-active','unknown'])assert.equal(needsConversationObservation({...ended,run:{...ended.run,status,resourcesReleased:true}}),true,status);
  for(const status of ['running','unknown'])assert.equal(needsConversationObservation({...ended,run:{...ended.run,tools:[{id:'tool',status}]}}),true,status);
  const old={...conversation.run,status:'unknown',tools:[{id:'uncertain',status:'unknown'}]};
  assert.equal(needsConversationObservation({...ended,retainedRuns:[old]}),true);
  const stoppedOld={...old,stopRequested:true,executionState:'unknown'};
  assert.equal(historicalStopSettled(stoppedOld),true);
  assert.equal(needsConversationObservation({...ended,retainedRuns:[stoppedOld]}),false,'已请求停止且无活动控制的历史未知轮不再维持观察');
  assert.equal(conversationObservationKey({...ended,retainedRuns:[stoppedOld]}),null);
  assert.equal(needsConversationObservation({...ended,retainedRuns:[{...stoppedOld,tools:[{id:'live',status:'running'}]}]}),true,'运行中的工具仍保护观察');
  assert.equal(needsConversationObservation({...ended,retainedRuns:[{...stoppedOld,executionState:'active'}]}),true,'活动执行仍保护观察');
  assert.equal(needsConversationObservation({...ended,retainedRuns:[{...old,supersededBy:ended.run.id}]}),false,'系统善后不维持前端观察循环');
  assert.equal(needsConversationObservation({...ended,requests:conversation.requests}),true);
  assert.equal(needsConversationObservation({...ended,pendingSend:{id:'queued',state:'waiting'}}),true);
  assert.equal(needsConversationObservation({...ended,entries:[{role:'assistant',text:'完成了'}],run:{...ended.run,status:'running'}}),true,'最后一段文字不是结束事实');
});

test('观察身份忽略普通输出变化，按新轮和待发送身份重建',()=>{
  const active={...conversation,run:{...conversation.run,tools:[]}};
  const key=conversationObservationKey(active);
  assert.equal(conversationObservationKey({...active,revision:'r2',entries:[{text:'进展'}]}),key);
  assert.notEqual(conversationObservationKey({...active,run:{...active.run,id:'new-run'}}),key);
  assert.notEqual(conversationObservationKey({...active,run:{...active.run,generation:'new-generation'}}),key);
  assert.notEqual(conversationObservationKey({...active,workspaceId:'another-workspace'}),key);
  assert.notEqual(conversationObservationKey({...active,pendingSend:{id:'queued'}}),key);
});


test('收到结束快照后取消订阅，流关闭不再报断联且不继续投递',async()=>{
  const controller=new AbortController(),event={cursor:1,generation:'g1',type:'snapshot',workspaceId:conversation.workspaceId,conversationId:conversation.id,payload:{conversation:{...conversation,run:{...conversation.run,status:'completed',tools:[]},requests:[]}}};
  const body=`data: ${JSON.stringify(event)}\n\n`;
  const api=createAgentConversationsClient(async()=>({}),session,async()=>new Response(body,{headers:{'content-type':'text/event-stream'}}));
  let received=0;
  await api.subscribe(conversation.workspaceId,conversation.id,controller.signal,()=>{received++;controller.abort();});
  assert.equal(received,1);assert.equal(controller.signal.aborted,true);
});

test('分叉请求绑定所选答复、来源对话和已观察版本，不发送新的工作指令',async()=>{
  const calls=[];
  const api=createAgentConversationsClient(async(url,init)=>{calls.push({url,body:JSON.parse(init.body)});return {...conversation,id:'child',forkedFrom:{conversationId:conversation.id}};},session);
  const child=await api.fork(conversation,'answer-id','stable-fork-request');
  assert.equal(calls.length,1);assert.equal(calls[0].url,'/api/v1/workspaces/saved%2Fws/agent-conversations/chat%2Fid/fork');
  assert.deepEqual(calls[0].body,{expectedRevision:conversation.revision,entryId:'answer-id',clientRequestId:'stable-fork-request'});
  assert.equal(child.forkedFrom.conversationId,conversation.id);
});

test('只在每轮最终答复提供分叉，后续执行不遮蔽较早答复',()=>{
  const view={...conversation,run:{id:'new',status:'running'},entries:[
    {id:'note',runId:'old',role:'assistant',kind:'message'},
    {id:'final',runId:'old',role:'assistant',kind:'message'},
    {id:'running',runId:'new',role:'assistant',kind:'message'},
  ]};
  // 连续助手段（note+final）同属一条最终答复，均可分叉；未结束的当前轮不提升。
  assert.deepEqual([...forkableReplyIds(view)],['note','final']);
  assert.deepEqual([...forkableReplyIds({...view,run:{id:'new',status:'completed'}})],['note','final','running']);
  assert.equal(forkableReplyIds({...view,forkState:{status:'failed'}}).size,0);
});

test('答复操作栏同时遵守当前与保留执行事实，输入可继续不等于本轮结束',()=>{
  const final={id:'stage',runId:'current',role:'assistant',kind:'message',status:'completed'};
  const view={...conversation,requests:[],entries:[final],run:{id:'current',status:'tools-active',canContinue:true,tools:[{id:'child',status:'running'}]}};
  for(const status of ['running','waiting-question','waiting-approval','unknown','tools-active']){
    const current={...view,run:{...view.run,status}};
    assert.equal(finalReplyIds(current).size,0);assert.equal(forkableReplyIds(current).size,0);
    const retained={...current,run:{id:'new',status:'completed',tools:[]},retainedRuns:[current.run]};
    assert.equal(finalReplyIds(retained).size,0);assert.equal(forkableReplyIds(retained).size,0);
  }
  const done={...view,run:{id:'current',status:'completed',executionState:'ended',tools:[]}};
  assert.deepEqual([...finalReplyIds(done)],['stage']);assert.deepEqual([...forkableReplyIds(done)],['stage']);
  for(const executionState of ['active','unknown'])assert.equal(finalReplyIds({...done,run:{...done.run,executionState}}).size,0);
  assert.equal(finalReplyIds({...done,requests:[{runId:'current'}]}).size,0);
  assert.equal(finalReplyIds({...done,run:{...done.run,status:'failed',accepted:false}}).size,0);
  assert.deepEqual([...finalReplyIds({...done,forkState:{status:'failed'}})],['stage']);
  assert.equal(forkableReplyIds({...done,forkState:{status:'failed'}}).size,0);
  assert.equal(finalReplyIds({...done,entries:[final,{...final,id:'streaming',status:'running'}]}).size,0);
});

test('子任务报告不能分叉或遮蔽同轮主助手的最终答复',()=>{
  const main={id:'main-answer',runId:'completed',role:'assistant',kind:'message',status:'completed'};
  const child={id:'child-answer',runId:'completed',role:'assistant',kind:'message',status:'completed',parentToolId:'agent-tool'};
  const view={...conversation,run:{id:'completed',status:'completed'},entries:[main,child]};
  assert.deepEqual([...forkableReplyIds(view)],['main-answer']);
  assert.deepEqual([...forkableReplyIds({...view,entries:[child]})],[]);
  assert.deepEqual([...forkableReplyIds({...view,entries:[main,{...child,status:'running'}]})],['main-answer']);
});


test('程序更新使用共用认证客户端，只读观察与主动检查不调用连接或安装入口',async()=>{
  const calls=[];
  const api=createAgentConversationsClient(async(url,init)=>{calls.push({url,init});return{programs:[]};},session);
  await api.programUpdates();await api.checkProgramUpdates();await api.checkProgramUpdates('codex');
  assert.deepEqual(calls.map(item=>item.url),['/api/v1/app/agent-service/program-updates','/api/v1/app/agent-service/program-updates/check','/api/v1/app/agent-service/program-updates/check']);
  assert.equal(calls[0].init.method,undefined);assert.deepEqual(JSON.parse(calls[1].init.body),{});assert.deepEqual(JSON.parse(calls[2].init.body),{connectionId:'codex'});
  assert.ok(calls.every(item=>item.init.headers['x-buildr-session']==='native-test-session'));
});

test('更新程序只提交已观察接入修订与精确发布版本，使用统一认证',async()=>{
  const calls=[];
  const api=createAgentConversationsClient(async(url,init)=>{calls.push({url,init});return{state:'downloading'};},session);
  await api.upgradeProgram('codex',{expectedRevision:'r-observed',expectedVersion:'0.164.0'});
  assert.equal(calls[0].url,'/api/v1/app/agent-service/connections/codex/program-upgrades');
  assert.equal(calls[0].init.method,'POST');assert.equal(calls[0].init.headers['x-buildr-session'],'native-test-session');
  assert.deepEqual(JSON.parse(calls[0].init.body),{expectedRevision:'r-observed',expectedVersion:'0.164.0'});
});

test('输入框支持原生追加，问题卡片始终回复原轮',async()=>{
 const {readFileSync}=await import('node:fs');
 const source=readFileSync(new URL('../../src/features/agent-conversations/ConversationPanel.tsx',import.meta.url),'utf8');
 assert.ok(source.includes('context.api.send('));
 assert.ok(source.includes('context.api.supplement('),'running input must use native supplement');
 assert.ok(source.includes('sameRunOnly:true'),'native rejection must not silently start a new round');
 assert.ok(!source.includes('上条追加消息已确认接收，无需重复发送。'),'successful supplement must settle without a notice');
 assert.ok(!source.includes('消息已进入当前执行，并已确认原生接收。'),'confirmed supplement must settle without a notice');
 const reply=source.slice(source.indexOf('const reply=async'),source.indexOf('const renderQuestion='));
 assert.ok(reply.includes('context.api.reply('));
 assert.ok(!reply.includes('prepare('),'card replies must not switch to a new turn when model selection changes');
});

test('工具完整内容读取绑定保存的对话、条目和已观察内容版本',async()=>{
 const calls=[];const api=createAgentConversationsClient(async(url,init)=>{calls.push({url,init});return {id:'tool/id',text:'complete'};},session);
 const controller=new AbortController();const entry={id:'tool/id',detail:{revision:'version-1'}};
 const result=await api.entry('saved/ws','chat/id',entry,controller.signal);
 assert.equal(calls[0].url,'/api/v1/workspaces/saved%2Fws/agent-conversations/chat%2Fid/entry-detail/tool%2Fid?revision=version-1');assert.equal(calls[0].init.signal,controller.signal);assert.equal(result.text,'complete');
});


test('核对完成必须明确反馈未知、已释放与真实终态，不能把请求成功当作执行成功',async()=>{
 const {conversationObservationFeedback}=await import('../../src/features/agent-conversations/conversation-state.ts');
 const unknown={status:'unknown',tools:[],resourcesReleased:true};
 assert.match(conversationObservationFeedback(unknown),/读取完成.*后台连接已释放.*未读到.*结束记录/);
 assert.doesNotMatch(conversationObservationFeedback(unknown),/已确认停止|执行成功/);
 assert.match(conversationObservationFeedback({...unknown,resourcesReleased:false}),/仍无法读取原执行状态.*停止/);
 assert.doesNotMatch(conversationObservationFeedback({...unknown,resourcesReleased:false}),/可发送新要求/);
 assert.match(conversationObservationFeedback({...unknown,resourcesReleased:false,diagnostic:'Antigravity 正文已结束，但仍有工具缺少完成回执；未报告为完整成功。'}),/仍有工具缺少完成回执.*点击“停止”/);
 assert.doesNotMatch(conversationObservationFeedback({...unknown,resourcesReleased:false,diagnostic:'Antigravity 正文已结束，但仍有工具缺少完成回执；未报告为完整成功。'}),/可发送新要求/);
 assert.match(conversationObservationFeedback({status:'running',tools:[]}),/仍在执行/);
 assert.match(conversationObservationFeedback({status:'stopped',tools:[]}),/已确认停止/);
 assert.match(conversationObservationFeedback({status:'completed',tools:[]}),/本轮已结束/);
});

test('提醒只读取摘要，列表消费者取消不取消共享网络且后续重新观察',async()=>{
 const calls=[];let release;
 const api=createAgentConversationsClient((url,init)=>{calls.push({url,init});return new Promise(resolve=>{release=resolve;});},session);
 const firstController=new AbortController(),first=api.pending(firstController.signal),second=api.pending();
 await new Promise(resolve=>setTimeout(resolve,5));assert.equal(calls.length,1);assert.match(calls[0].url,/\/pending-summary$/);
 firstController.abort();await assert.rejects(first,{name:'AbortError'});assert.equal(calls[0].init.signal.aborted,false);
 const result={conversations:[{conversationId:'chat',workspaceId:'workspace',title:'work',status:'unknown',count:2}]};release(result);assert.deepEqual(await second,result);
});

test('实时订阅协商增量并在客户端还原完整事件，重连不沿用旧基准',async()=>{
 const first={cursor:0,generation:'g',type:'snapshot',workspaceId:conversation.workspaceId,conversationId:conversation.id,revision:'r1',payload:{conversation:{...conversation,entries:[{id:'e',sequence:1,kind:'message',role:'assistant',text:'old',createdAt:'now'}]}}};
 const {entries,...metadata}=first.payload.conversation;
 const next={cursor:1,generation:'g',type:'conversation',workspaceId:conversation.workspaceId,conversationId:conversation.id,revision:'r2',payload:{delta:{baseCursor:0,baseRevision:'r1',conversation:{...metadata,revision:'r2'},entryIds:['e'],entries:[{...entries[0],text:'new'}]}}};
 let frames=[first,next],request;
 const api=createAgentConversationsClient(async()=>({}),session,async(url,init)=>{request={url,init};return new Response(frames.map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''));});
 const events=[];await assert.rejects(api.subscribe(conversation.workspaceId,conversation.id,new AbortController().signal,event=>events.push(event)),/连接已中断/);
 assert.equal(request.init.headers['x-buildr-conversation-transfer'],'delta-v2');assert.equal(events[1].payload.conversation.entries[0].text,'new');assert.equal(events[1].payload.delta,undefined);
 frames=[next];await assert.rejects(api.subscribe(conversation.workspaceId,conversation.id,new AbortController().signal,()=>assert.fail('must not assemble old baseline')),/基准/);
});

test('写入完成后的列表读取不复用写入前的在途观察',async()=>{
 const releases=[];let reads=0;
 const api=createAgentConversationsClient((url,init)=>init.method?Promise.resolve(conversation):new Promise(resolve=>{reads++;releases.push(resolve);}),session);
 const old=api.list('workspace',{taskId:'task'});await new Promise(resolve=>setTimeout(resolve,5));
 await api.update(conversation,{title:'changed'});
 const fresh=api.list('workspace',{taskId:'task'});await new Promise(resolve=>setTimeout(resolve,5));assert.equal(reads,2);
 releases[0]({conversations:[]});await old;releases[1]({conversations:[conversation]});assert.equal((await fresh).conversations.length,1);
});

test('新轮未受理或失败时旧卡片仍可回答，问题结束标记不丢失工具控制',async()=>{
 const {currentConversationRequests}=await import('../../src/features/agent-conversations/conversation-state.ts');
 const old={id:'old',participantId:'owner',generation:'generation',status:'waiting-question',tools:[{id:'tool',status:'running'}]};
 const request={id:'question',kind:'question',runId:'old',participantId:'owner',generation:'generation'};
 for(const status of ['starting','failed','unknown']){
  const view={run:{id:'new',participantId:'new-owner',generation:'generation',status},retainedRuns:[old],requests:[request]};
  assert.deepEqual(currentConversationRequests(view),[request]);
  const ended={...view,retainedRuns:[{...old,questionsEndedBy:'new'}],requests:[request,{...request,id:'approval',kind:'approval'}]};
  assert.deepEqual(currentConversationRequests(ended).map(value=>value.id),['approval']);assert.equal(ended.retainedRuns[0].tools[0].status,'running');
 }
});

test('实时订阅对旧HTTP服务只读回退v1，不重用失败基线',async()=>{
 const attempts=[],snapshot={cursor:0,generation:'g',type:'snapshot',workspaceId:conversation.workspaceId,conversationId:conversation.id,revision:conversation.revision,payload:{conversation}};
 const api=createAgentConversationsClient(async()=>({}),session,async(_url,init)=>{attempts.push(init.headers['x-buildr-conversation-transfer']);return attempts.length===1?new Response('{}',{status:400}):new Response('data: '+JSON.stringify(snapshot)+'\n\n');});
 const received=[];await assert.rejects(api.subscribe(conversation.workspaceId,conversation.id,new AbortController().signal,e=>received.push(e)),/连接已中断/);
 assert.deepEqual(attempts,['delta-v2','delta-v1']);assert.deepEqual(received,[snapshot]);
});

test('旧格式回退保留认证刷新，取消后不另开订阅',async()=>{
 let calls=0,refresh=0;const first={cursor:0,generation:'g',type:'snapshot',workspaceId:conversation.workspaceId,conversationId:conversation.id,revision:conversation.revision,payload:{conversation}};
 const localSession={writeHeaders:()=>({'x-buildr-session':String(refresh)}),refreshSession:async()=>{refresh++;return true;}};
 const api=createAgentConversationsClient(async()=>({}),localSession,async(_url,init)=>{calls++;if(calls===1)return new Response('{}',{status:400});if(calls===2)return new Response(JSON.stringify({error:{code:'session_forbidden'}}),{status:403});assert.equal(init.headers['x-buildr-conversation-transfer'],'delta-v1');assert.equal(init.headers['x-buildr-session'],'1');return new Response('data: '+JSON.stringify(first)+'\n\n');});
 const events=[];await assert.rejects(api.subscribe(conversation.workspaceId,conversation.id,new AbortController().signal,e=>events.push(e)),/连接已中断/);assert.equal(refresh,1);assert.equal(calls,3);assert.deepEqual(events,[first]);
 const abort=new AbortController();let cancelledCalls=0;const cancelled=createAgentConversationsClient(async()=>({}),session,async()=>{cancelledCalls++;abort.abort();return new Response('{}',{status:400});});await assert.rejects(cancelled.subscribe(conversation.workspaceId,conversation.id,abort.signal,()=>{}),{name:'AbortError'});assert.equal(cancelledCalls,1);
});

test('停止未确认时可显式继续原任务，不依赖受理或释放证明且不放宽关闭',async()=>{
 const {canContinueConversation,canCloseUncertainConversation,conversationRecoveryAction}=await import('../../src/features/agent-conversations/conversation-state.ts');
 for(const accepted of [true,false]){
  const view={...conversation,requests:[],retainedRuns:[],run:{...conversation.run,status:'unknown',stopRequested:true,accepted,resourcesReleased:false,executionState:'active',tools:[{id:'live',status:'running'}]}};
  assert.equal(canContinueConversation(view),true);
  assert.deepEqual(conversationRecoveryAction(view),{kind:'recover',label:'继续原任务'});
  assert.equal(canCloseUncertainConversation(view),false);
  assert.equal(canContinueConversation({...view,pendingSend:{id:'queued'}}),false);
  assert.equal(canContinueConversation({...view,run:{...view.run,stopRequested:false}}),false);
 }
});

test('专注模式分屏宽度优先保护右侧 800px 阅读宽度，窄窗口退回单栏',async()=>{
 const {
  FOCUS_HISTORY_MIN_WIDTH,
  FOCUS_HISTORY_DEFAULT_WIDTH,
  FOCUS_HISTORY_MAX_WIDTH,
  canSplitFocusHistory,
  focusHistoryMaxWidth,
  clampFocusHistoryWidth,
 }=await import('../../src/features/agent-conversations/conversation-state.ts');
 assert.equal(FOCUS_HISTORY_MIN_WIDTH,300);
 assert.equal(FOCUS_HISTORY_DEFAULT_WIDTH,340);
 assert.equal(FOCUS_HISTORY_MAX_WIDTH,420);
 // 宽屏桌面：最大 420px，默认 340px，最小 300px
 assert.equal(canSplitFocusHistory(1548,1600),true);
 assert.equal(focusHistoryMaxWidth(1548),420);
 assert.equal(clampFocusHistoryWidth(0,1548),340);
 assert.equal(clampFocusHistoryWidth(200,1548),300);
 assert.equal(clampFocusHistoryWidth(600,1548),420);
 // 中等桌面：动态上限为 panelWidth - 800，绝不压缩右侧 800px
 assert.equal(canSplitFocusHistory(1148,1200),true);
 assert.equal(focusHistoryMaxWidth(1148),348);
 assert.equal(clampFocusHistoryWidth(400,1148),348);
 // 紧凑桌面：上限钳制在 300px，确保右侧至少 560px
 assert.equal(canSplitFocusHistory(960,1012),true);
 assert.equal(focusHistoryMaxWidth(960),300);
 assert.equal(clampFocusHistoryWidth(360,960),300);
 // 过窄桌面或移动端视口退回单栏
 assert.equal(canSplitFocusHistory(859,911),false);
 assert.equal(canSplitFocusHistory(860,760),false);
});

test('仅专注模式分屏时跨刷新与切换保持历史列表展开',async()=>{
 const {shouldPreserveFocusHistory}=await import('../../src/features/agent-conversations/conversation-state.ts');
 assert.equal(shouldPreserveFocusHistory(true,'history'),true);
 assert.equal(shouldPreserveFocusHistory(true,'history',1280,1360),true);
 assert.equal(shouldPreserveFocusHistory(true,'history',859,911),false);
 assert.equal(shouldPreserveFocusHistory(true,'history',1024,760),false);
 assert.equal(shouldPreserveFocusHistory(true,'conversation',1280,1360),false);
 assert.equal(shouldPreserveFocusHistory(false,'history',1280,1360),false);
});

test('独立网页桌面宽屏默认展开对话列表，窄屏优先对话且不覆盖桌面偏好',async()=>{
 const {resolveInitialStandaloneView,shouldPersistStandaloneHistoryPreference}=await import('../../src/features/agent-conversations/conversation-state.ts');
 assert.equal(resolveInitialStandaloneView(null,1228,1280),'history');
 assert.equal(resolveInitialStandaloneView(undefined,1228,1280),'history');
 assert.equal(resolveInitialStandaloneView('true',1228,1280),'history');
 assert.equal(resolveInitialStandaloneView('false',1228,1280),'conversation');
 assert.equal(resolveInitialStandaloneView(null,448,500),'conversation');
 assert.equal(resolveInitialStandaloneView('true',448,500),'conversation');
 assert.equal(resolveInitialStandaloneView('true',859,911),'conversation');
 assert.equal(shouldPersistStandaloneHistoryPreference('history',1228,1280),true);
 assert.equal(shouldPersistStandaloneHistoryPreference('conversation',1228,1280),true);
 assert.equal(shouldPersistStandaloneHistoryPreference('conversation',448,500),false);
 assert.equal(shouldPersistStandaloneHistoryPreference('history',448,500),true);
});

test('对话列表与提醒浮窗状态采用无框静态样式，且执行中与待查看具备色彩和形状双重区分',async()=>{
 const {readFileSync}=await import('node:fs');
 const activityCss=readFileSync(new URL('../../src/features/agent-conversations/conversation-activity.css',import.meta.url),'utf8');
 const conversationCss=readFileSync(new URL('../../src/features/agent-conversations/agent-conversations.css',import.meta.url),'utf8');
 assert.match(activityCss,/\.ac-activity-status\{[^}]*color:#156f43[^}]*font-weight:600[^}]*\}/);
 assert.doesNotMatch(activityCss,/\.ac-activity-status\{[^}]*(?:background|border-radius)\s*:/);
 assert.match(activityCss,/\.ac-activity-status>i\{[^}]*width:6px;height:6px;border-radius:50%;background:#168a50/);
 assert.match(activityCss,/\.ac-history-row\.is-selected \.ac-activity-status\.is-running[^}]*color:#0f5935/);
 assert.match(activityCss,/\.ac-history-row\.is-selected \.ac-activity-status\.is-running>i[^}]*background:#117342/);
 assert.match(activityCss,/\.ac-activity-status\.is-unseen\{[^}]*color:#274675/);
 assert.match(activityCss,/\.ac-activity-status\.is-unseen>i\{[^}]*border-radius:1px;background:#355c96;transform:rotate\(45deg\)/);
 assert.match(activityCss,/\.ac-history-row\.is-selected \.ac-activity-status\.is-unseen[^}]*color:#1e375c/);
 assert.match(activityCss,/\.ac-history-row\.is-selected \.ac-activity-status\.is-unseen>i[^}]*background:#294a7a/);
 assert.doesNotMatch(activityCss,/\.ac-activity-status[^{]*\{[^}]*animation\s*:/);
 assert.match(conversationCss,/\.ac-draft-status\{[^}]*font-weight:550/);
 assert.doesNotMatch(conversationCss,/\.ac-draft-status\{[^}]*border-radius\s*:/);
 assert.match(conversationCss,/\.ac-draft-status::before\{[^}]*width:6px;height:6px[^}]*border:1\.5px solid #526e60;border-radius:50%/);
 assert.match(conversationCss,/\.ac-draft-status\{[^}]*animation:ac-draft-status-in/);
 assert.match(conversationCss,/prefers-reduced-motion:reduce\).*\.ac-draft-status\{animation:none;transition:none\}/);
});

test('登录尝试终态自动使共享账号与模型目录只读缓存失效', async()=>{
  const requests=[];
  let staleAccountsStarted=false;
  const staleStarted=Promise.withResolvers();
  const staleAccountsRelease=Promise.withResolvers();
  const base='/api/v1/app/agent-service';
  const api=createAgentConversationsClient(async(path)=>{
    requests.push(path);
    if(path===base+'/model-catalog')return{models:[{id:'m1'}],revision:'cat-r1'};
    if(path.startsWith(base+'/model-catalog?revision='))return{revision:'cat-r1',unchanged:true};
    if(path===base+'/model-accounts'){
      if(!staleAccountsStarted){staleAccountsStarted=true;staleStarted.resolve();return staleAccountsRelease.promise;}
      return{accounts:[{id:'native-codex',status:'ready'}],providers:[]};
    }
    if(path===base+'/connections/codex/login-attempts/att-1'){
      return requests.filter(item=>item.includes('login-attempts/att-1')).length===1
        ?{id:'codex',status:'not-authenticated',loginAttempt:{id:'att-1',state:'checking'}}
        :{id:'codex',status:'ready',loginAttempt:{id:'att-1',state:'completed'}};
    }
    throw new Error('unexpected:'+path);
  },session);

  assert.equal((await api.modelCatalog()).revision,'cat-r1');
  const staleRead=api.modelAccounts();
  await staleStarted.promise;
  assert.equal((await api.loginAttempt('codex','att-1')).loginAttempt.state,'checking');
  const sharedRead=api.modelAccounts();
  await Promise.resolve();
  assert.equal(requests.filter(item=>item===base+'/model-accounts').length,1,'checking 状态不打断并发中的账号列表共享读取');
  assert.equal((await api.modelCatalog()).models[0].id,'m1');
  assert.equal(requests.at(-1),base+'/model-catalog?revision=cat-r1');

  assert.equal((await api.loginAttempt('codex','att-1')).loginAttempt.state,'completed');
  const freshAccounts=await api.modelAccounts();
  assert.equal(freshAccounts.accounts[0].status,'ready');
  assert.equal(requests.filter(item=>item===base+'/model-accounts').length,2);
  await api.modelCatalog();
  assert.equal(requests.at(-1),base+'/model-catalog','登录完成后应清掉目录 revision 快照以拉取最新模型');
  staleAccountsRelease.resolve({accounts:[],providers:[]});
  await Promise.all([staleRead,sharedRead]);
});

test('后台自动续行上限暂停已释放时提供继续原任务出口并准确反馈核对结论',async()=>{
 const {canContinueConversation,canCloseUncertainConversation,conversationRecoveryAction,conversationObservationFeedback}=await import('../../src/features/agent-conversations/conversation-state.ts');
 const pausedRun={...conversation.run,status:'unknown',accepted:true,stopRequested:false,resourcesReleased:true,executionState:'unknown',diagnostic:'后台结果已取得，但自动续行次数已达上限；未报告为完成。',tools:[{id:'cmd-1',status:'completed'}]};
 const view={...conversation,requests:[],retainedRuns:[],run:pausedRun};
 assert.equal(canContinueConversation(view),true);
 assert.equal(canCloseUncertainConversation(view),true);
 assert.deepEqual(conversationRecoveryAction(view),{kind:'recover',label:'继续原任务'});
 assert.match(conversationObservationFeedback(pausedRun),/读取完成：后台自动续行已达上限，本轮已暂停并释放后台连接/);
 assert.match(conversationObservationFeedback({...pausedRun,resourcesReleased:false}),/正在释放或核对后台连接/);
});

test('首次和续聊丢回执，仅查询原提交；其他对话的回执不可替代',async()=>{
  const calls=[];const id=crypto.randomUUID();
  const api=createAgentConversationsClient(async(url,init)=>{
    calls.push(url);if(init.method==='POST')throw TypeError('Failed to fetch');
    assert.ok(url.endsWith('/submissions/'+id));return {found:true,conversation};
  },session);
  assert.deepEqual(await api.send(conversation,{clientRequestId:id}),{conversation});
  assert.deepEqual(await api.startDraft(conversation.workspaceId,'draft',{clientRequestId:id}),{conversation});
  assert.equal(calls.length,4);
  let writes=0;
  const other=createAgentConversationsClient(async(_,init)=>{if(init.method==='POST'){writes++;throw TypeError();}return {found:true,conversation:{...conversation,id:'other'}};},session);
  await assert.rejects(other.send(conversation,{clientRequestId:id}),{code:'delivery_unknown'});assert.equal(writes,1);
});
test('附件回执丢失后按同一标识读取原文件，不重新上传',async()=>{
  let id,writes=0;const bytes=new Uint8Array([1,2,3]);
  const api=createAgentConversationsClient(async()=>conversation,session,async(url,init)=>{
    if(init.method==='POST'){writes++;id=init.headers['x-buildr-upload-id'];throw TypeError();}
    assert.ok(id&&url.endsWith('/attachments/'+id));return new Response(bytes);
  });
  const saved=await api.upload(conversation,new File([bytes],'a.txt',{type:'text/plain'}));
  assert.equal(saved.id,id);assert.equal(writes,1);
});
test('追加消息必须等待原执行接受，而不是只看提交存在',async()=>{
  let writes=0,reads=0;
  const api=createAgentConversationsClient(async(url,init)=>{
    if(init.method==='POST'){writes++;throw TypeError();}
    assert.ok(url.endsWith('/submissions/original'));
    return {found:true,runId:'run',accepted:++reads===2,conversation};
  },session);
  const result=await api.supplement({...conversation,run:{id:'run'}},{clientRequestId:'original',text:'继续'});
  assert.equal(result.delivery,'accepted');assert.equal(reads,2);assert.equal(writes,1);
});
