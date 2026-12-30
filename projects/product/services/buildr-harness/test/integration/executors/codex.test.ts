import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createAgentService } from '../../../build/index.js';
import { createCodexExecutor } from '../../../build/executors/codex/index.js';
import type { ExecutorEvent, AgentRuntime, ContextRef, ExecutionRef } from '../../../src/contracts.ts';
import { PendingSends } from '../../../src/process/pending-sends.ts';

const source = readFileSync(new URL('./fixtures/codex-cli.mjs', import.meta.url), 'utf8');
async function eventually(condition: () => unknown, timeout = 1000) { const until = Date.now() + timeout; while (!condition()) { if (Date.now() > until) throw new Error('condition timeout'); await new Promise(resolve => setTimeout(resolve, 5)); } }

test('Codex resume, history, observation and forks use metadata plus bounded pages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-codex-pagination-'));
  let runtime: AgentRuntime | undefined;
  try {
    const executable = join(root, 'codex.mjs'), requests = join(root, 'requests.jsonl');
    await writeFile(executable, source.replace('const m=JSON.parse(l);', `const m=JSON.parse(l);fs.appendFileSync(${JSON.stringify(requests)},JSON.stringify(m)+'\\n');`));
    const open = () => createCodexExecutor().open({ connectionId: 'codex', configRoot: root, executable, environment: { PATH: process.env.PATH ?? '' } });
    runtime = await open();
    const contextRef = await runtime.createContext({ cwd: root }), events: ExecutorEvent[] = [];
    await runtime.send({ contextRef, cwd: root, text: '[finish]', images: [], clientRequestId: 'history-request', onEvent: event => events.push(event) });
    const accepted = events.find(event => event.type === 'accepted'); assert.equal(accepted?.type, 'accepted');
    await runtime.close(); runtime = undefined;
    const statePath = join(root, 'codex-home/state.json'), state = JSON.parse(await readFile(statePath, 'utf8'));
    const turn = state[contextRef.id].turns[0];
    for (let index = 0; index < 25; index++) turn.items.push({ id: 'history-' + index, type: 'agentMessage', text: 'history ' + index });
    await writeFile(statePath, JSON.stringify(state));
    await writeFile(requests, '');
    runtime = await open();
    await runtime.resumeContext({ contextRef, cwd: root });
    const history = await runtime.readHistory({ contextRef, cwd: root });
    assert.equal(history.filter(item => /^history-\d+$/.test(item.id)).length, 25);
    assert.equal((await runtime.observe({ contextRef })).status, 'idle');
    let child: ContextRef | undefined;
    await runtime.forkContext!({ source: runtime, contextRef, cwd: root, executionRef: accepted.executionRef, itemId: 'history-0', onCreated: value => { child = value; } });
    assert.ok(child);
    assert.equal((await runtime.readHistory({ contextRef: child, cwd: root })).filter(item => /^history-\d+$/.test(item.id)).length, 25);
    const sent = (await readFile(requests, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    assert.ok(sent.filter(row => row.method === 'thread/resume').every(row => row.params.excludeTurns === true));
    assert.ok(sent.filter(row => row.method === 'thread/read').every(row => row.params.includeTurns === false));
    assert.ok(sent.filter(row => row.method === 'thread/turns/list').every(row => row.params.itemsView === 'notLoaded'));
    const itemPages = sent.filter(row => row.method === 'thread/items/list');
    assert.ok(itemPages.length >= 5, 'history and observation must fetch per-turn item pages');
    assert.ok(itemPages.every(row => row.params.limit === 20));
    assert.ok(sent.filter(row => row.method === 'thread/fork').every(row => row.params.excludeTurns === true));
  } finally { await runtime?.close(); await rm(root, { recursive: true, force: true }); }
});

test('Codex projects child collaboration, reads exact bounded child details, and retains the parent wait and receipt',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-codex-subagent-'));let runtime:AgentRuntime|undefined;
  try{
    const executable=join(root,'codex.mjs');await writeFile(executable,source);
    runtime=await createCodexExecutor().open({connectionId:'codex',configRoot:root,executable,environment:{PATH:process.env.PATH??''}});
    const contextRef=await runtime.createContext({cwd:root}),events:ExecutorEvent[]=[];
    await runtime.send({contextRef,cwd:root,text:'[subagent]',images:[],clientRequestId:'subagent',onEvent:event=>events.push(event)});
    await eventually(()=>events.some(event=>event.type==='item'&&event.item.subagent?.label==='Independent review'),4000);
    const markers=events.flatMap(event=>event.type==='item'&&event.item.subagent?[event.item]:[]);
    const key=markers[0]?.subagent?.key;
    assert.ok(key);
    assert.ok(events.some(event=>event.type==='observation'&&event.observation.status==='running'&&event.observation.waitingSubagents?.includes(key)));
    assert.ok(markers.some(marker=>marker.subagent?.returned&&marker.text==='Review passed'));
    assert.ok(events.some(event=>event.type==='item'&&event.item.parentToolId===key&&event.item.text==='Only the child says this'));
    assert.ok(events.some(event=>event.type==='item'&&!event.item.parentToolId&&event.item.text==='Parent continued'));
    assert.equal((await runtime.observe({contextRef})).status,'idle');
    const history=await runtime.readHistory({contextRef,cwd:root});
    assert.ok(history.some(item=>item.subagent?.key===key&&item.subagent.returned));
  }finally{await runtime?.close();await rm(root,{recursive:true,force:true});}
});

test('whole-round stop terminates the known command even when terminal listing fails',async()=>{
 const root=await mkdtemp(join(tmpdir(),'buildr-codex-stop-observation-'));let runtime:AgentRuntime|undefined;
 try{
  const executable=join(root,'codex.mjs');
  await writeFile(executable,source.replace('const m=JSON.parse(l);',"const m=JSON.parse(l);fs.appendFileSync(path.join(process.env.CODEX_HOME,'requests.jsonl'),JSON.stringify(m)+'\\n');"));
  runtime=await createCodexExecutor().open({connectionId:'codex',configRoot:root,executable,environment:{PATH:process.env.PATH??''}});
  const contextRef=await runtime.createContext({cwd:root}),events:ExecutorEvent[]=[];
  await runtime.send({contextRef,cwd:root,text:'[retain-command]',images:[],clientRequestId:'first',onEvent:event=>events.push(event)});
  const accepted=events.find(event=>event.type==='accepted');assert.equal(accepted?.type,'accepted');
  await writeFile(join(root,'codex-home/fail-terminal-observation'),'fail');
  const before=(await readFile(join(root,'codex-home/requests.jsonl'),'utf8')).trim().split('\n').length;
  await runtime.stop({contextRef,executionRef:accepted.executionRef});
  const methods=(await readFile(join(root,'codex-home/requests.jsonl'),'utf8')).trim().split('\n').slice(before).map(line=>JSON.parse(line).method);
  assert.ok(methods.indexOf('thread/backgroundTerminals/terminate')<methods.indexOf('thread/backgroundTerminals/list'),'cancel exact tools before waiting for terminal observations');
  await rm(join(root,'codex-home/fail-terminal-observation'));
  assert.equal((await runtime.observe({contextRef,executionRef:accepted.executionRef})).tools.some(tool=>tool.status!=='completed'),false);
 }finally{await runtime?.close();await rm(root,{recursive:true,force:true});}
});

test('normal completion retains command control across turns without letting a late old receipt end the new turn', async () => {
  const root=await mkdtemp(join(tmpdir(),'buildr-codex-retained-'));let runtime:AgentRuntime|undefined;
  try {
    const executable=join(root,'codex.mjs');await writeFile(executable,source);
    runtime=await createCodexExecutor().open({connectionId:'codex',configRoot:root,executable,environment:{PATH:process.env.PATH??''}});
    const contextRef=await runtime.createContext({cwd:root}),first:ExecutorEvent[]=[],second:ExecutorEvent[]=[];
    await runtime.send({contextRef,cwd:root,text:'[retain-command]',images:[],clientRequestId:'first',onEvent:event=>first.push(event)});
    const accepted=first.find(event=>event.type==='accepted');assert.equal(accepted?.type,'accepted');
    const retained=await runtime.observe({contextRef,executionRef:accepted.executionRef});
    assert.equal(retained.canContinue,true);assert.equal(retained.status,'tools-active');
    assert.equal(await runtime.canRelease!({contextRef,executionRef:accepted.executionRef}),false,'input readiness cannot release retained native command control');
    await assert.rejects(runtime.send({contextRef,cwd:root,text:'[reject-start]',images:[],clientRequestId:'rejected',onEvent(){}}),/agent_native_request_failed/);
    assert.equal((await runtime.observe({contextRef,executionRef:accepted.executionRef})).canContinue,true,'a rejected next turn cannot discard the previous command control');
    const sending=runtime.send({contextRef,cwd:root,text:'new requirement',images:[],clientRequestId:'second',onEvent:event=>second.push(event)});
    sending.catch(()=>{});
    await eventually(()=>second.some(event=>event.type==='request'));
    const next=second.find(event=>event.type==='accepted');assert.equal(next?.type,'accepted');
    assert.notEqual(next.executionRef.id,accepted.executionRef.id);
    const stopped=await runtime.stop({contextRef,executionRef:next.executionRef,toolId:'command-turn-0'});
    assert.equal(stopped.status,'waiting','stopping an old command must not interrupt the new model wait');
    await eventually(()=>second.some(event=>event.type==='item'&&event.item.id==='command-turn-0'&&event.item.status==='completed'));
    const receipt=second.find(event=>event.type==='item'&&event.item.id==='command-turn-0');assert.equal(receipt?.type,'item');
    assert.equal(receipt.item.executionId,accepted.executionRef.id);
    assert.equal(second.some(event=>event.type==='completed'),false);
    assert.equal((await runtime.readHistory({contextRef,cwd:root})).filter(item=>item.role==='user').length,2);
    await runtime.stop({contextRef,executionRef:next.executionRef});await sending;
  } finally { await runtime?.close();await rm(root,{recursive:true,force:true}); }
});

test('unknown observations and unconfirmed whole-run stops revoke continuation without guessing that commands ended', async () => {
  const root=await mkdtemp(join(tmpdir(),'buildr-codex-retained-unknown-'));let runtime:AgentRuntime|undefined;
  try {
    const executable=join(root,'codex.mjs');await writeFile(executable,source);
    runtime=await createCodexExecutor().open({connectionId:'codex',configRoot:root,executable,environment:{PATH:process.env.PATH??''}});
    const contextRef=await runtime.createContext({cwd:root});
    await runtime.send({contextRef,cwd:root,text:'[retain-command]',images:[],clientRequestId:'first',onEvent(){}});
    await writeFile(join(root,'codex-home/fail-terminal-observation'),'fail');
    const unknown=await runtime.observe({contextRef});
    assert.equal(unknown.canContinue,false);assert.equal(unknown.status,'unknown');
    assert.equal(unknown.tools[0]?.status,'unknown');assert.equal(unknown.tools[0]?.canStop,false);
    await rm(join(root,'codex-home/fail-terminal-observation'));
    const live=await runtime.observe({contextRef});assert.equal(live.canContinue,true);
    await writeFile(join(root,'codex-home/fail-terminal-stop'),'fail');
    const stopping=await runtime.stop({contextRef,executionRef:live.executionRef!});
    assert.equal(stopping.status,'tools-active');assert.equal(stopping.canContinue,false);
    assert.equal((await runtime.observe({contextRef})).canContinue,false,'later live command observation cannot undo the user stop');
    await rm(join(root,'codex-home/fail-terminal-stop'));
  } finally { await runtime?.close();await rm(root,{recursive:true,force:true}); }
});

test('queued same-selection recovery creates one context and preserves old receipt ownership', async () => {
  const root=await mkdtemp(join(tmpdir(),'buildr-codex-queued-retained-'));
  const dataRoot=join(root,'profile');let service:ReturnType<typeof createAgentService>|undefined;
  try {
    const executable=join(root,'codex.mjs');await writeFile(executable,source);
    service=createAgentService({dataRoot,executors:[createCodexExecutor()],modelProviders:[],environment:{PATH:process.env.PATH??''},resolveWorkspace(){return {rootPath:root};}});
    await service.connections.connect('codex',{expectedRevision:service.connections.read('codex').revision,executable});
    const chat=await service.conversations.create('workspace',{}),id=chat.id;
    const draft={expectedRevision:chat.revision,connectionId:'codex',text:'[retain-command]'};
    const preview=service.conversations.prepareSend('workspace',id,draft);
    service.conversations.send('workspace',id,{...draft,previewToken:preview.token,clientRequestId:'first'});
    await eventually(()=>service!.conversations.read('workspace',id).run?.canContinue && !service!.conversationInputBusy('workspace',id));
    const before=service.conversations.read('workspace',id),ownerRunId=before.run!.id;
    assert.equal(service.conversationBusy('workspace',id),true);
    assert.equal(service.conversationInputBusy('workspace',id),false);
    assert.equal(service!.conversations.prepareSend('workspace',id,{expectedRevision:before.revision,connectionId:'codex',text:'change permissions',permissionMode:'full-access'}).fits,true);
    service.conversations.queueSend('workspace',id,{expectedRevision:before.revision,connectionId:'codex',text:'[finish]',clientRequestId:'queued-next'});
    const pump=new PendingSends({dataRoot,service,active:()=>true,generationAlive:()=>true,conversationBusy:async(scope,id)=>service!.conversationInputBusy(scope,id)});
    await pump.pump();
    assert.equal(service.conversations.read('workspace',id).pendingSend,undefined);
    await eventually(()=>service!.conversations.read('workspace',id).run?.id!==ownerRunId && service!.conversations.read('workspace',id).run?.status==='completed');
    await pump.pump();
    const after=service.conversations.read('workspace',id);
    assert.equal(after.pendingSend,undefined);assert.equal(after.entries.filter(entry=>entry.role==='user'&&entry.text==='[finish]').length,1);
    const state=JSON.parse(await readFile(join(dataRoot,'agent-service/connections/codex/codex-home/state.json'),'utf8'));
    const contexts=(Object.values(state) as any[]).filter(context=>context.turns.some((turn:any)=>turn.items.some((item:any)=>['first','queued-next'].includes(item.id))));
    assert.equal(contexts.length,2);assert.equal(contexts.flatMap(context=>context.turns).filter((turn:any)=>turn.items.some((item:any)=>item.id==='queued-next')).length,1);
    const control=service.conversations.read('workspace',id),latest=control.run!,retained=control.retainedRuns!.find(run=>run.id===ownerRunId)!;
    await service.conversations.stop('workspace',id,{expectedRevision:control.revision,runId:retained.id,participantId:retained.participantId,generation:retained.generation,toolId:'command-turn-0'});
    await eventually(()=>service!.conversations.read('workspace',id).entries.some(entry=>entry.kind==='tool'&&entry.runId===ownerRunId&&entry.status==='completed'));
    const settled=service.conversations.read('workspace',id);
    assert.equal(settled.entries.filter(entry=>entry.kind==='tool'&&entry.runId===latest.id).length,0,'old receipt must not become a new tool execution');
    assert.equal(settled.run?.status,'completed');
  } finally { await service?.close();await rm(root,{recursive:true,force:true}); }
});

test('Codex supplementary text and local images bind to the exact active turn and client input identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-codex-supplement-')); let runtime: AgentRuntime | undefined;
  try {
    const executable = join(root,'codex.mjs'); await writeFile(executable, source);
    const imagePath=join(root,'image.png');await writeFile(imagePath,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5EsAAAAASUVORK5CYII=','base64'));
    runtime = await createCodexExecutor().open({connectionId:'codex',configRoot:root,executable,environment:{PATH:process.env.PATH??''}});
    const contextRef=await runtime.createContext({cwd:root}),events:ExecutorEvent[]=[];
    const sending=runtime.send({contextRef,cwd:root,text:'initial',images:[],clientRequestId:'initial-request',onEvent:event=>events.push(event)});
    sending.catch(()=>{});
    await eventually(()=>events.some(event=>event.type==='request'));
    const accepted=events.find(event=>event.type==='accepted');assert.equal(accepted?.type,'accepted');
    const receipt=await runtime.supplement!({contextRef,executionRef:accepted.executionRef,cwd:root,text:'extra',images:[{id:'image',path:imagePath,mimeType:'image/png'}],clientRequestId:'extra-request'});
    assert.equal(receipt.executionRef.id,accepted.executionRef.id);assert.equal(receipt.inputItemId,'extra-request');
    await eventually(()=>events.some(event=>event.type==='item'&&event.item.id==='native-extra-request'));
    const extra=events.find(event=>event.type==='item'&&event.item.id==='native-extra-request');assert.equal(extra?.type,'item');assert.equal(extra.item.clientRequestId,'extra-request');
    const history=await runtime.readHistory({contextRef,cwd:root});assert.deepEqual(history.filter(item=>item.role==='user').map(item=>[item.id,item.clientRequestId]),[['initial-request',undefined],['native-extra-request','extra-request']]);
    const state=JSON.parse(await readFile(join(root,'codex-home/state.json'),'utf8'));assert.equal(state[contextRef.id].turns.length,1);assert.ok(state[contextRef.id].turns[0].items[1].content.some((part:any)=>part.type==='localImage'&&part.path===imagePath));
    assert.equal((await runtime.observe({contextRef,executionRef:accepted.executionRef})).status,'waiting');
    await assert.rejects(runtime.supplement!({contextRef,executionRef:{id:'other'},cwd:root,text:'wrong',images:[],clientRequestId:'wrong'}),/stale/);
    await runtime.stop({contextRef,executionRef:accepted.executionRef});await sending;
    await runtime.close();runtime=await createCodexExecutor().open({connectionId:'codex',configRoot:root,executable,environment:{PATH:process.env.PATH??''}});
    await runtime.resumeContext({contextRef,cwd:root});
    assert.equal((await runtime.readHistory({contextRef,cwd:root})).find(item=>item.id==='native-extra-request')?.clientRequestId,'extra-request');
  } finally { await runtime?.close();await rm(root,{recursive:true,force:true}); }
});
test('Codex supplementary native identities repair legacy history and allow a new turn in the same conversation', async () => {
  const root=await mkdtemp(join(tmpdir(),'buildr-codex-supplement-resume-'));
  const options={dataRoot:join(root,'profile'),executors:[createCodexExecutor()],modelProviders:[],environment:{PATH:process.env.PATH??''},resolveWorkspace(){return {rootPath:root};}};
  let service:ReturnType<typeof createAgentService>|undefined;
  try {
    const executable=join(root,'codex.mjs');await writeFile(executable,source.replace("process.stdout.write(JSON.stringify({id:'request-'+id,method:'item/tool/requestUserInput'", "if(workText==='initial')return;\nprocess.stdout.write(JSON.stringify({id:'request-'+id,method:'item/tool/requestUserInput'"));
    service=createAgentService(options);
    await service.connections.connect('codex',{expectedRevision:service.connections.read('codex').revision,executable});
    const view=await service.conversations.create('workspace',{}),id=view.id;
    const send=(text:string,clientRequestId:string)=>{const draft={expectedRevision:service!.conversations.read('workspace',id).revision,connectionId:'codex',text};const preview=service!.conversations.prepareSend('workspace',id,draft);return service!.conversations.send('workspace',id,{...draft,previewToken:preview.token,clientRequestId});};
    send('initial','initial-request');
    await eventually(()=>service!.conversations.read('workspace',id).run?.status==='running');
    const run=service.conversations.read('workspace',id).run!;
    // Identical content must still match the two explicit client identities.
    for(const clientRequestId of ['extra-one','extra-two']){
      assert.equal((await service.conversations.supplement('workspace',id,{runId:run.id,participantId:run.participantId,generation:run.generation,text:'same text',clientRequestId})).delivery,'accepted');
    }
    assert.equal(service.conversations.read('workspace',id).run?.status,'running');
    await service.conversations.stop('workspace',id,{expectedRevision:service.conversations.read('workspace',id).revision,runId:run.id,participantId:run.participantId,generation:run.generation});
    await service.close();service=undefined;
    // The old adapter saved the client id as the native id and never indexed
    // the native supplementary item. Recreate that existing persisted shape.
    const db=new DatabaseSync(join(options.dataRoot,'agent-service/conversations.sqlite'));
    let contextId:string;
    try {
      const row=db.prepare('SELECT body FROM conversations WHERE id=?').get(id) as {body:string};const record=JSON.parse(row.body);contextId=record.participants[0].contextRef.id;
      for(const attempt of record.attempts.filter((a:any)=>a.supplement)){delete record.sources[`${attempt.participantId}:message:${attempt.nativeInputItemId}`];attempt.nativeInputItemId=attempt.clientRequestId;record.sources[`${attempt.participantId}:message:${attempt.clientRequestId}`]=attempt.userEntryId;}
      db.prepare('UPDATE conversations SET body=? WHERE id=?').run(JSON.stringify(record),id);
    } finally {db.close();}
    service=createAgentService(options);
    await service.conversations.observe('workspace',id);
    assert.deepEqual(service.conversations.read('workspace',id).entries.filter(entry=>entry.role==='user').map(entry=>[entry.text,entry.status]),[['initial','accepted'],['same text','accepted'],['same text','accepted']]);
    send('next instruction','next-request');
    await eventually(()=>service!.conversations.read('workspace',id).run?.status==='waiting-question');
    const state=JSON.parse(await readFile(join(options.dataRoot,'agent-service/connections/codex/codex-home/state.json'),'utf8'));
    assert.deepEqual(Object.values(state).filter((thread:any)=>thread.turns.some((turn:any)=>turn.items.some((item:any)=>item.id==='next-request'))).map((thread:any)=>thread.id),[contextId!]);assert.equal(state[contextId!].turns.length,2);
    assert.deepEqual(state[contextId!].turns[0].items.filter((item:any)=>item.type==='userMessage').map((item:any)=>item.id),['initial-request','native-extra-one','native-extra-two']);
    const next=service.conversations.read('workspace',id).run!;await service.conversations.stop('workspace',id,{expectedRevision:service.conversations.read('workspace',id).revision,runId:next.id,participantId:next.participantId,generation:next.generation});
  } finally {await service?.close();await rm(root,{recursive:true,force:true});}
});
test('Codex retains a safe native failure after tools in completion and observation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-codex-error-')); let runtime: AgentRuntime | undefined;
  try {
    const executable = join(root,'codex.mjs');
    const original = "event('item/started',{threadId:active.threadId,turnId:active.id,item});";
    assert.ok(source.includes(original));
    await writeFile(executable,source.replace(original,original+"item.status='completed';event('item/completed',{threadId:active.threadId,turnId:active.id,item});active.status='failed';active.error={message:'Devin · 工具结果接续 / 响应流：permission_denied: MCP configuration issue. Authorization: Bearer native-secret'};save();event('turn/completed',{threadId:active.threadId,turn:active});"));
    runtime = await createCodexExecutor().open({connectionId:'codex',configRoot:root,executable,environment:{PATH:process.env.PATH??''}});
    const contextRef = await runtime.createContext({cwd:root}), events: ExecutorEvent[]=[];
    const sending=runtime.send({contextRef,cwd:root,text:'inspect',images:[],clientRequestId:'error-turn',onEvent:event=>events.push(event)});
    await eventually(()=>events.some(event=>event.type==='request'));
    const accepted=events.find(event=>event.type==='accepted'), request=events.find(event=>event.type==='request');
    assert.equal(accepted?.type,'accepted');assert.equal(request?.type,'request');
    await runtime.reply({contextRef,executionRef:accepted.executionRef,requestId:request.request.id,answer:{color:'蓝'}});await sending;
    const completed=events.find(event=>event.type==='completed');assert.equal(completed?.type,'completed');assert.equal(completed.status,'failed');
    assert.match(completed.diagnostic!,/工具调用后.*permission_denied.*MCP configuration issue/);assert.ok(!completed.diagnostic!.includes('native-secret'));
    assert.equal((await runtime.observe({contextRef,executionRef:accepted.executionRef})).diagnostic,completed.diagnostic);
    assert.ok(events.some(event=>event.type==='item'&&event.item.text==='你好'));
  } finally {await runtime?.close();await rm(root,{recursive:true,force:true});}
});
test('Codex native adapter preserves exact context, streams, answers and stops only its native terminal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-executor-codex-')); const workspace = join(root, 'workspace'); await mkdir(workspace);
  const executable = join(root, 'codex.mjs'); await writeFile(executable, source); const configRoot = join(root, 'connection');
  const options = { connectionId: 'codex', configRoot, executable, environment: { PATH: process.env.PATH ?? '', OPENAI_API_KEY: 'must-not-inherit', CODEX_APP_SERVER_TOKEN: 'must-not-inherit' } };
  let runtime: AgentRuntime | undefined; let reference: ContextRef;
  try {
    runtime = await createCodexExecutor().open(options); assert.equal((await runtime.inspectAccount()).status, 'ready'); assert.equal((await runtime.models())[0].id, 'fixture-model');
    reference = await runtime.createContext({ cwd: workspace }); const events: ExecutorEvent[] = [];
    const image = join(root, 'fixture.png'); await writeFile(image, Buffer.from('89504e470d0a1a0a', 'hex'));
    const sending = runtime.send({ contextRef: reference, cwd: workspace, text: '读取图片后执行', images: [{ id: 'image', path: image, mimeType: 'image/png' }], clientRequestId: 'client-1', onEvent: event => events.push(event) });
    await eventually(() => events.find(event => event.type === 'request'));
    const accepted = events.find(event => event.type === 'accepted'); assert.equal(accepted?.type, 'accepted'); const executionRef = (accepted as { executionRef: ExecutionRef }).executionRef;
    assert.equal(events[0].type, 'accepted'); assert.ok(events.some(event => event.type === 'item' && event.item.text === '你好'));
    const request = events.find(event => event.type === 'request'); assert.equal(request?.type, 'request');
    await assert.rejects(runtime.reply({ contextRef: reference, executionRef: { id: 'wrong' }, requestId: request.request.id, answer: { color: '蓝' } }), /stale/);
    await runtime.reply({ contextRef: reference, executionRef, requestId: request.request.id, answer: { color: '蓝' } });
    await eventually(() => events.some(event => event.type === 'item' && event.item.kind === 'tool'));
    await runtime.stop({ contextRef: reference, executionRef }); await sending;
    await eventually(() => events.some(event => event.type === 'item' && event.item.kind === 'tool' && event.item.status === 'completed'));
    assert.equal((await runtime.observe({ contextRef: reference, executionRef })).status, 'stopped');
    assert.ok(events.some(event => event.type === 'item' && event.item.name === 'command' && event.item.input === 'synthetic command'));
    assert.deepEqual(events.find(event=>event.type==='context-usage'),{type:'context-usage',usedTokens:12000,windowTokens:500000,cache:{request:`codex:${executionRef.id}:99999`,input:11000,cached:9000}});
    const nativeState = JSON.parse(await readFile(join(configRoot, 'codex-home/state.json'), 'utf8')); assert.equal(nativeState[reference.id].turns[0].items[0].content[1].type, 'localImage');
    const binding = runtime.bindingIdentity; await runtime.close(); runtime = await createCodexExecutor().open(options); assert.equal(runtime.bindingIdentity, binding);
    await runtime.resumeContext({ contextRef: reference, cwd: workspace });
    const history = await runtime.readHistory({ contextRef: reference, cwd: workspace }); assert.ok(history.some(item => item.id === 'client-1' && item.executionId === 'turn-0'));
    assert.equal(history.find(item=>item.id==='command-turn-0')?.status,'completed','completed native tool stays completed inside an interrupted turn');
    await assert.rejects(runtime.resumeContext({ contextRef: reference, cwd: root }), /binding_mismatch/);
    const prior={identity:runtime.bindingIdentity,data:runtime.bindingData};await runtime.close();
    await writeFile(executable,source.replace('codex 0.163.0','codex 0.164.0-alpha.11.1'));
    runtime=await createCodexExecutor().open({...options,binding:prior});
    assert.equal(runtime.bindingIdentity,binding);assert.equal(runtime.bindingData?.observedVersion,'0.164.0-alpha.11.1');
    await runtime.resumeContext({contextRef:reference,cwd:workspace});
    assert.ok((await runtime.readHistory({contextRef:reference,cwd:workspace})).some(item=>item.id==='client-1'));
    await runtime.close();runtime=undefined;
    await writeFile(executable,source.replace('codex 0.163.0','codex 1.0.0'));
    await assert.rejects(createCodexExecutor().open({...options,binding:prior}),/version_unsupported/);
  } finally { await runtime?.close(); await rm(root, { recursive: true, force: true }); }
});


test('closed Codex transport restores the exact interrupted execution from native history', async () => {
  const root=await mkdtemp(join(tmpdir(),'buildr-codex-transport-'));let runtime:AgentRuntime|undefined;
  try {
    const executable=join(root,'codex.mjs'),before="setTimeout(()=>{event('item/started'";
    assert.ok(source.includes(before));
    await writeFile(executable,source.replace(before,"setTimeout(()=>{active.status='interrupted';save();process.exit(0);event('item/started'"));
    const options={connectionId:'codex',configRoot:root,executable,environment:{PATH:process.env.PATH??''}};
    runtime=await createCodexExecutor().open(options);assert.equal(runtime.closed,false);
    const contextRef=await runtime.createContext({cwd:root}),events:ExecutorEvent[]=[];
    await assert.rejects(runtime.send({contextRef,cwd:root,text:'finish once',images:[],clientRequestId:'transport-loss',onEvent:event=>events.push(event)}),/codex_execution_observation_lost/);
    assert.equal(runtime.closed,true);
    const accepted=events.find(event=>event.type==='accepted');assert.equal(accepted?.type,'accepted');
    const binding=runtime.bindingIdentity;await runtime.close();
    runtime=await createCodexExecutor().open(options);assert.equal(runtime.closed,false);assert.equal(runtime.bindingIdentity,binding);
    await runtime.resumeContext({contextRef,cwd:root});
    const observation=await runtime.observe({contextRef,executionRef:accepted.executionRef});
    assert.equal(observation.status,'stopped');assert.equal(observation.executionRef?.id,accepted.executionRef.id);
    assert.equal((await runtime.readHistory({contextRef,cwd:root})).filter(item=>item.role==='user').length,1);
    await runtime.close();
    const statePath=join(root,'codex-home/state.json'),state=JSON.parse(await readFile(statePath,'utf8'));
    state[contextRef.id].turns[0].items.push({id:'unfinished',type:'commandExecution',command:'partially executed'});
    await writeFile(statePath,JSON.stringify(state));runtime=await createCodexExecutor().open(options);
    await runtime.resumeContext({contextRef,cwd:root});
    const uncertain=await runtime.observe({contextRef,executionRef:accepted.executionRef});
    assert.equal(uncertain.tools[0]?.status,'unknown');assert.equal(uncertain.tools[0]?.id,'unfinished');
    // A command failure is a terminal result, even when the enclosing turn was interrupted.
    await runtime.close(); runtime=undefined;
    state[contextRef.id].turns[0].items.push({id:'failed-command',type:'commandExecution',status:'failed',exitCode:1});
    await writeFile(statePath,JSON.stringify(state));runtime=await createCodexExecutor().open(options);
    await runtime.resumeContext({contextRef,cwd:root});
    assert.ok(!(await runtime.observe({contextRef,executionRef:accepted.executionRef})).tools.some(tool=>tool.id==='failed-command'));
    assert.equal((await runtime.stop({contextRef,executionRef:accepted.executionRef})).executionRef?.id,accepted.executionRef.id);
    const rawPath=state[contextRef.id].path;
    await writeFile(rawPath,(await readFile(rawPath,'utf8'))+JSON.stringify({type:'response_item',payload:{type:'function_call',call_id:'received-complete',name:'exec_command'}})+'\n');
    const receipt={id:'received-complete',kind:'tool' as const,role:'system' as const,text:'exit code 0',status:'completed' as const,executionId:accepted.executionRef.id};
    assert.ok((await runtime.observe({contextRef,executionRef:accepted.executionRef})).tools.some(tool=>tool.id===receipt.id));
    assert.ok(!(await runtime.observe({contextRef,executionRef:accepted.executionRef,knownItems:[receipt]})).tools.some(tool=>tool.id===receipt.id));
    for(const invalid of [{...receipt,executionId:'other'},{...receipt,text:'Process running with session ID 4'}]) assert.ok((await runtime.observe({contextRef,executionRef:accepted.executionRef,knownItems:[invalid]})).tools.some(tool=>tool.id===receipt.id));

  } finally {await runtime?.close();await rm(root,{recursive:true,force:true});}
});

test('Codex cold recovery links yielded commands to exact terminal poll receipts', async () => {
  const { codexUnsettledTools } = await import('../../../src/executors/codex/recovery.ts');
  const root = await mkdtemp(join(tmpdir(), 'buildr-codex-poll-recovery-')), sessions = join(root, 'sessions'); await mkdir(sessions);
  const path = join(sessions, 'exact.jsonl');
  const call = (id:string,name:string,args:unknown={}) => ({type:'response_item',payload:{type:'function_call',call_id:id,name,arguments:JSON.stringify(args)}});
  const output = (id:string,text:string) => ({type:'response_item',payload:{type:'function_call_output',call_id:id,output:text}});
  const rows = [
    {type:'session_meta',payload:{id:'context'}},
    {type:'event_msg',payload:{type:'task_started',turn_id:'exact'}},
    call('command','exec_command'),output('command','Process running with session ID 123'),
    call('other-command','exec_command'),output('other-command','Process running with session ID 456'),
    call('poll','write_stdin',{session_id:123}),output('poll','Process running with session ID 123'),
    call('wrong-poll','write_stdin',{session_id:789}),output('wrong-poll','Process exited with code 0'),
  ];
  try {
    const read = async () => {await writeFile(path,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');return(await codexUnsettledTools(path,root,'context','exact')).map(tool=>tool.id);};
    assert.ok((await read()).includes('command'));
    rows.push(call('failed-poll','write_stdin',{session_id:123}),output('failed-poll','Unknown session id 123'));
    assert.ok((await read()).includes('command'),'missing session is not a terminal receipt');
    rows.push(call('final-poll','write_stdin',{session_id:123}),output('final-poll','Process exited with code 1'));
    assert.deepEqual(await read(),['other-command']);
  } finally {await rm(root,{recursive:true,force:true});}
});


test('a local event consumer failure preserves native work and later terminal observation',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-codex-consumer-'));let runtime:AgentRuntime|undefined;
  try{
    const executable=join(root,'codex.mjs');await writeFile(executable,source);
    runtime=await createCodexExecutor().open({connectionId:'codex',configRoot:root,executable,environment:{PATH:process.env.PATH??''}});
    const contextRef=await runtime.createContext({cwd:root}),events:ExecutorEvent[]=[];let failed=false;
    const sending=runtime.send({contextRef,cwd:root,text:'work once',images:[],clientRequestId:'local-consumer-failure',onEvent:event=>{
      if(!failed&&event.type==='item'&&event.item.role==='assistant'){failed=true;throw Error('private local write error');}
      events.push(event);
    }});
    await assert.rejects(sending,/codex_event_observation_lost/);assert.equal(runtime.closed,false);
    await eventually(()=>events.some(event=>event.type==='request'));
    const accepted=events.find(event=>event.type==='accepted'),request=events.find(event=>event.type==='request');assert.equal(accepted?.type,'accepted');assert.equal(request?.type,'request');
    await runtime.reply({contextRef,executionRef:accepted.executionRef,requestId:request.request.id,answer:{color:'蓝'}});
    await eventually(()=>events.some(event=>event.type==='item'&&event.item.kind==='tool'));
    await runtime.stop({contextRef,executionRef:accepted.executionRef});
    assert.equal(runtime.closed,false);
    assert.ok(events.some(event=>event.type==='observation'&&event.observation.status==='tools-active'));
    assert.equal((await runtime.observe({contextRef,executionRef:accepted.executionRef})).status,'stopped');
  }finally{await runtime?.close();await rm(root,{recursive:true,force:true});}
});


test('a terminal projection error cannot strand the native send promise',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-codex-terminal-projection-'));let runtime:AgentRuntime|undefined;
  try{
    const executable=join(root,'codex.mjs');await writeFile(executable,source);
    runtime=await createCodexExecutor().open({connectionId:'codex',configRoot:root,executable,environment:{PATH:process.env.PATH??''}});
    const contextRef=await runtime.createContext({cwd:root}),events:ExecutorEvent[]=[];
    const sending=runtime.send({contextRef,cwd:root,text:'finish once',images:[],clientRequestId:'terminal-consumer-failure',onEvent:event=>{
      events.push(event);if(event.type==='completed')throw Error('local terminal projection failed');
    }});
    await eventually(()=>events.some(event=>event.type==='request'));
    const accepted=events.find(event=>event.type==='accepted');assert.equal(accepted?.type,'accepted');
    await runtime.stop({contextRef,executionRef:accepted.executionRef});
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{await Promise.race([sending,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('send remained pending')),1000);})]);}finally{clearTimeout(timer);}
    assert.equal(runtime.closed,false);assert.equal((await runtime.observe({contextRef,executionRef:accepted.executionRef})).status,'stopped');
  }finally{await runtime?.close();await rm(root,{recursive:true,force:true});}
});

test('Codex cold recovery detects an unfinished durable call omitted by thread/read', async () => {
  const { codexUnsettledTools } = await import('../../../src/executors/codex/recovery.ts');
  const root = await mkdtemp(join(tmpdir(), 'buildr-codex-unsettled-')), sessions = join(root, 'sessions'); await mkdir(sessions);
  const path = join(sessions, 'exact.jsonl');
  const rows = [{ type: 'session_meta', payload: { id: 'context' } }, { type: 'event_msg', payload: { type: 'task_started', turn_id: 'exact' } }, { type: 'response_item', payload: { type: 'function_call', call_id: 'effect', name: 'exec_command' } }];
  try {
    await writeFile(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    assert.deepEqual((await codexUnsettledTools(path, root, 'context', 'exact')).map(tool => tool.id), ['effect']);
    await assert.rejects(codexUnsettledTools(path, root, 'other', 'exact'), /mismatch/);
    await assert.rejects(codexUnsettledTools(path, root, 'context', 'other'), /incomplete/);
    await assert.rejects(codexUnsettledTools(undefined, root, 'context', 'exact'), /unavailable/);
    rows.push({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'effect', output: 'COMMITTED' } } as any);
    await writeFile(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    assert.deepEqual(await codexUnsettledTools(path, root, 'context', 'exact'), []);
    (rows.at(-1)!.payload as any).output = 'Process running with session ID 123';
    await writeFile(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    assert.equal((await codexUnsettledTools(path, root, 'context', 'exact'))[0].status, 'unknown');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Codex image viewing appears once in both live flow and durable history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-codex-image-view-')); let runtime: AgentRuntime | undefined;
  try {
    const executable = join(root, 'codex.mjs'), before = "event('item/agentMessage/delta'";
    await writeFile(executable, source.replace(before, "const imageView={id:'native-image',type:'imageView',path:'file:///test/image.png'};active.items.push(imageView);save();event('item/completed',{threadId:p.threadId,turnId:id,item:imageView});" + before));
    runtime = await createCodexExecutor().open({ connectionId: 'codex', configRoot: root, executable, environment: { PATH: process.env.PATH ?? '' } });
    const contextRef = await runtime.createContext({ cwd: root }), events: ExecutorEvent[] = [];
    const sending = runtime.send({ contextRef, cwd: root, text: 'view image', images: [], clientRequestId: 'image-request', onEvent: event => events.push(event) }); sending.catch(() => {});
    await eventually(() => events.some(event => event.type === 'request'));
    const live = events.filter(event => event.type === 'item' && event.item.id === 'native-image'); assert.equal(live.length, 1);
    assert.equal(live[0].type === 'item' && live[0].item.name, 'view-image');
    const history = await runtime.readHistory({ contextRef, cwd: root }); assert.equal(history.filter(item => item.id === 'native-image').length, 1);
    assert.equal(history.find(item => item.id === 'native-image')?.status, 'completed');
    const accepted = events.find(event => event.type === 'accepted'); assert.equal(accepted?.type, 'accepted');
    await runtime.stop({ contextRef, executionRef: accepted.executionRef }); await sending;
  } finally { await runtime?.close(); await rm(root, { recursive: true, force: true }); }
});

 test('codex: unanswered question can end and a distinct turn starts in the same native conversation', {timeout:15000}, async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-codex-question-next-'));let runtime:AgentRuntime|undefined;
  try{
    const executable=join(root,'codex.mjs');await writeFile(executable,source);
    runtime=await createCodexExecutor().open({connectionId:'codex',configRoot:join(root,'config'),executable,environment:{PATH:process.env.PATH??''}});
    const contextRef=await runtime.createContext({cwd:root});const first:ExecutorEvent[]=[],second:ExecutorEvent[]=[];
    const sending=runtime.send({contextRef,cwd:root,text:'wait for user',images:[],clientRequestId:'first-question',onEvent:event=>first.push(event)});sending.catch(()=>{});
    await eventually(()=>first.some(event=>event.type==='request'));const accepted=first.find(event=>event.type==='accepted');assert.equal(accepted?.type,'accepted');
    const request=first.find(event=>event.type==='request');assert.equal(request?.type,'request');
    assert.equal(await runtime.endQuestionWait!({contextRef,executionRef:accepted.executionRef,requestIds:['wrong-request']}),undefined);
    const released=await runtime.endQuestionWait!({contextRef,executionRef:accepted.executionRef,requestIds:[request.request.id]});
    assert.equal(released?.status,'stopped');await sending;
    await assert.rejects(runtime.reply({contextRef,executionRef:accepted.executionRef,requestId:request.request.id,answer:{color:'蓝'}}));
    const next=runtime.send({contextRef,cwd:root,text:'[finish]',images:[],clientRequestId:'second-instruction',onEvent:event=>second.push(event)});next.catch(()=>{});
    await eventually(()=>second.some(event=>event.type==='accepted'));const started=second.find(event=>event.type==='accepted');assert.equal(started?.type,'accepted');assert.notEqual(started.executionRef.id,accepted.executionRef.id);
    await runtime.stop({contextRef,executionRef:started.executionRef});await next;
  }finally{await runtime?.close();await rm(root,{recursive:true,force:true});}
 });


test('native command output deltas use ordinary tool events with their original identity',async()=>{
 const root=await mkdtemp(join(tmpdir(),'buildr-codex-tool-stream-'));let runtime:AgentRuntime|undefined;
 try {
  const executable=join(root,'codex.mjs');await writeFile(executable,source);
  runtime=await createCodexExecutor().open({connectionId:'codex',configRoot:root,executable,environment:{PATH:process.env.PATH??''}});
  const contextRef=await runtime.createContext({cwd:root}),events:ExecutorEvent[]=[];
  await runtime.send({contextRef,cwd:root,text:'[stream-tool-output]',images:[],clientRequestId:'stream-request',onEvent:event=>events.push(event)});
  const tools=events.filter((event):event is Extract<ExecutorEvent,{type:'item'}>=>event.type==='item'&&event.item.kind==='tool').map(event=>event.item);
  const partial=tools.find(item=>item.status==='running'&&item.text.endsWith('first second'));
  assert.ok(partial,'the latest cumulative output crosses the completion barrier');
  assert.ok(tools.indexOf(partial)<tools.length-1);
  assert.ok(tools.every(item=>item.nativeTool===true&&item.id===tools[0]!.id&&item.executionId===tools[0]!.executionId));
  assert.equal(tools.some(item=>item.text.includes('foreign')),false);
  assert.equal(tools.at(-1)!.status,'completed');
 } finally {await runtime?.close();await rm(root,{recursive:true,force:true});}
});

test('Codex compaction lifecycle is exact, repeat-safe and absent after completion', async () => {
 const root=await mkdtemp(join(tmpdir(),'codex-compaction-'));let runtime:AgentRuntime|undefined;
 try {
  const executable=join(root,'codex.mjs');
  const marker="setTimeout(()=>{event('item/started'";
  assert.ok(source.includes(marker));
  await writeFile(executable,source.replace(marker,`setTimeout(()=>{
   event('item/started',{threadId:p.threadId,turnId:'old-turn',item:{type:'contextCompaction',id:'foreign'}});
   event('item/started',{threadId:p.threadId,turnId:id,item:{type:'contextCompaction',id:'compact'}});
   event('item/started',{threadId:p.threadId,turnId:id,item:{type:'contextCompaction',id:'compact'}});
   event('item/completed',{threadId:p.threadId,turnId:id,item:{type:'contextCompaction',id:'other'}});
   event('item/completed',{threadId:p.threadId,turnId:id,item:{type:'contextCompaction',id:'compact'}});
   event('item/started'`));
  runtime=await createCodexExecutor().open({connectionId:'codex',configRoot:root,executable,environment:{PATH:process.env.PATH??''}});
  const contextRef=await runtime.createContext({cwd:root}),events:ExecutorEvent[]=[];
  await runtime.send({contextRef,cwd:root,text:'[finish]',images:[],clientRequestId:'compact',onEvent:e=>events.push(e)});
  const phases=events.filter((e):e is Extract<ExecutorEvent,{type:'observation'}>=>e.type==='observation').map(e=>e.observation.contextCompaction);
  const active=phases.filter(p=>p?.id==='compact');assert.equal(active.length,3);
  assert.equal(new Set(active.map(p=>p!.startedAt)).size,1);assert.equal(phases.some(p=>p?.id==='foreign'),false);
  assert.equal(phases.at(-1),null);assert.equal((await runtime.observe({contextRef})).contextCompaction,null);
 } finally {await runtime?.close();await rm(root,{recursive:true,force:true});}
});

test('Codex retains a child after parent end and projects image metadata without inline bytes',async t=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-codex-child-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const executable=join(root,'codex.mjs'); await writeFile(executable,source);
  const rt=await createCodexExecutor().open({connectionId:'codex',configRoot:root,executable,environment:{PATH:process.env.PATH??''}});
  t.after(()=>rt.close());
  const contextRef=await rt.createContext({cwd:root}),events:ExecutorEvent[]=[];
  await rt.send({contextRef,cwd:root,text:'[subagent] [late-child]',images:[],clientRequestId:'delayed',onEvent:e=>events.push(e)});
  const during=await rt.observe({contextRef});
  assert.equal(during.status,'tools-active'); assert.equal(during.backgroundWork,true);
  assert.equal(await rt.canRelease!({contextRef,executionRef:during.executionRef!}),false);
  await eventually(()=>events.some(e=>e.type==='item'&&e.item.subagent?.status==='failed'&&!e.item.subagent.returned),3000);
  assert.equal((await rt.observe({contextRef})).status,'idle');
  const img=(await rt.readHistory({contextRef,cwd:root})).find(i=>i.id==='image');
  assert.equal(img?.presentedFiles?.[0]?.path,join(root,'image.png'));
  assert.doesNotMatch(JSON.stringify(img),/not-for-history/);
});

test('Codex stops the exact remaining child; a cold spawn alone is not a terminal receipt',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-codex-stop-child-'));
  let runtime:AgentRuntime|undefined;
  try {
    const executable=join(root,'codex.mjs'), interrupts=join(root,'interrupts.jsonl');
    await writeFile(executable,source.replace('const m=JSON.parse(l);',`const m=JSON.parse(l);
      if(m.method==='turn/interrupt')fs.appendFileSync(${JSON.stringify(interrupts)},JSON.stringify(m.params)+'\\n');`));
    const open=()=>createCodexExecutor().open({connectionId:'codex',configRoot:root,executable,environment:{PATH:process.env.PATH??''}});
    runtime=await open();
    const contextRef=await runtime.createContext({cwd:root}),events:ExecutorEvent[]=[];
    await runtime.send({contextRef,cwd:root,text:'[subagent] [late-child] [hold-child]',images:[],clientRequestId:'hold',onEvent:e=>events.push(e)});
    const active=await runtime.observe({contextRef});
    assert.equal(active.status,'tools-active');
    const input={contextRef,executionRef:active.executionRef!};
    assert.equal((await runtime.stop(input)).status,'stopped');
    const state=JSON.parse(await readFile(join(root,'codex-home/state.json'),'utf8'));
    assert.equal(state[contextRef.id].turns[0].status,'completed');
    assert.equal(state['child-'+contextRef.id].turns[0].status,'interrupted');
    const knownItems=events.flatMap(e=>e.type==='item' && e.item.subagent?.status==='stopped'?[e.item]:[]);
    assert.deepEqual([...new Set(knownItems.map(item=>item.subagent!.key))],['codex-subagent:child-'+contextRef.id]);
    await runtime.close();
    assert.deepEqual((await readFile(interrupts,'utf8')).trim().split('\n').map(line=>JSON.parse(line)),
      [{threadId:'child-'+contextRef.id,turnId:'child-turn'}]);
    runtime=await open();
    await runtime.resumeContext({contextRef,cwd:root});
    assert.equal((await runtime.observe(input)).status,'unknown');
    assert.equal((await runtime.observe({...input,knownItems})).status,'idle');
  } finally {await runtime?.close();await rm(root,{recursive:true,force:true});}
});
