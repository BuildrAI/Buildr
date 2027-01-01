import {createAgentService} from '../../src/application/agent-service.ts';
import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ConversationRepository,CONVERSATION_SCHEMA_VERSION} from '../../src/persistence/conversation-repository.ts';
import {ConversationReadModel} from '../../src/persistence/conversation-read-model.ts';
import {ConversationEntryStore} from '../../src/persistence/conversation-entry-store.ts';
import {writeLegacyConversationDatabase} from '../support/legacy-conversation-database.ts';
import {BUSY_STATES,unfinishedRun,type StoredConversation} from '../../src/domain/agent-state.ts';

function fixture(t:TestContext){const root=fs.mkdtempSync(path.join(os.tmpdir(),'buildr-read-model-'));const repo=new ConversationRepository(root);t.after(()=>{repo.stopReadModels();fs.rmSync(root,{recursive:true,force:true});});return repo;}
function record(id='one'):StoredConversation{return {view:{id,workspaceId:'ws',revision:'r1',title:'history',cwd:'/workspace',updatedAt:'2026-10-31T00:00:00Z',hidden:false,entries:[],requests:[],participants:[]},participants:[],sources:{},attempts:[],requests:{},attachments:{}};}
const run=(status='completed',tools:any[]=[])=>({id:'run',participantId:'p',provider:'codex' as const,generation:'g',status:status as any,accepted:true,tools,startedAt:'now',updatedAt:'now'});
function priorPending(r:StoredConversation,active:boolean){return Boolean(r.view.requests.length||r.view.retainedRuns?.some(unfinishedRun)||r.view.run?.tools.some(t=>t.status!=='completed')||(active?[...BUSY_STATES]:['unknown','tools-active']).includes(r.view.run?.status??'' as any));}

test('streaming participation refresh leaves current canonical messages untouched and repairs stale messages',t=>{
 const repo=fixture(t),r=record();
 r.view.entries=Array.from({length:2000},(_,i)=>({id:'e'+i,sequence:i+1,kind:'message',role:'assistant',text:'history '+i,createdAt:'now'}));
 r.inheritedContext={entries:[structuredClone(r.view.entries.at(-1)!)],outcomes:{},pendingQuestions:[]};
 repo.saveConversation(r);repo.stopReadModels();
 const db=new DatabaseSync(repo.filename);t.after(()=>db.close());
 db.exec(`CREATE TABLE refresh_writes(kind TEXT);
 CREATE TRIGGER count_header_refresh AFTER UPDATE ON conversation_read_states BEGIN INSERT INTO refresh_writes VALUES('header'); END;
 CREATE TRIGGER count_entry_refresh AFTER UPDATE ON conversation_read_entries BEGIN INSERT INTO refresh_writes VALUES('entry'); END;
 CREATE TRIGGER count_content_cleanup AFTER DELETE ON conversation_entry_contents BEGIN INSERT INTO refresh_writes VALUES('content'); END;`);
 for(let i=2;i<=4;i++){
  const prior=r.view.revision;r.view.revision='r'+i;r.view.entries.at(-1)!.text+='字';repo.saveConversation(r,prior);
  db.exec('DELETE FROM refresh_writes');
  repo.rebuildReadModel(r.view.id);
  assert.deepEqual(db.prepare('SELECT kind FROM refresh_writes').all(),[],'participation-only refresh must not rewrite the message projection');
  assert.equal(repo.participationProjections('ws').incomplete,false);
  assert.equal(repo.readPage(r.view.id,undefined,1)!.view.entries[0].text,r.view.entries.at(-1)!.text);
  assert.equal(db.prepare('SELECT count(*) AS n FROM conversation_entry_contents').get()!.n,2001,'obsolete streamed revisions are removed while the inherited revision remains pinned');
  assert.equal(repo.readConversation(r.view.id)!.inheritedContext!.entries[0].text,'history 1999');
 }
 db.prepare('UPDATE conversation_read_states SET message_revision=NULL WHERE id=?').run(r.view.id);
 repo.rebuildReadModel(r.view.id);
 assert.ok(db.prepare('SELECT 1 FROM refresh_writes WHERE kind=?').get('header'));
 assert.equal(repo.readPage(r.view.id,undefined,1)!.view.entries[0].text,r.view.entries.at(-1)!.text);
});

test('text-only saves carry exact participation forward and repair stale or invalid projections',t=>{
 const repo=fixture(t),r=record();repo.saveConversation(r);repo.stopReadModels();repo.rebuildReadModel(r.view.id);
 const db=new DatabaseSync(repo.filename);t.after(()=>db.close());
 const before=JSON.parse((db.prepare('SELECT body FROM conversation_participation WHERE id=?').get(r.view.id)!.body as string));
 r.view.entries.push({id:'a',sequence:1,kind:'message',role:'assistant',text:'fragment',createdAt:'now'});
 const prior=r.view.revision;r.view.revision='text-1';repo.saveConversation(r,prior,{participationUnchanged:true});
 const current=JSON.parse(db.prepare('SELECT body FROM conversation_participation WHERE id=?').get(r.view.id)!.body as string);
 assert.deepEqual(current,{...before,revision:r.view.revision});assert.equal(repo.participationProjections('ws').incomplete,false);
 for(const bad of ['missing','stale','invalid','old-parser']){
  if(bad==='missing')db.prepare('DELETE FROM conversation_participation WHERE id=?').run(r.view.id);
  else db.prepare('UPDATE conversation_participation SET revision=?,body=? WHERE id=?').run(bad==='stale'?'old':r.view.revision,bad==='invalid'?'broken':JSON.stringify({...current,parserVersion:bad==='old-parser'?0:1}),r.view.id);
  const previous=r.view.revision;r.view.revision='text-'+bad;r.view.entries[0].text+='字';repo.saveConversation(r,previous,{participationUnchanged:true});repo.stopReadModels();
  assert.equal(repo.participationProjections('ws').incomplete,true,bad);
  repo.stopReadModels();repo.rebuildReadModel(r.view.id);assert.equal(repo.participationProjections('ws').incomplete,false,bad);
 }
 const previous=r.view.revision;r.view.revision='normal-update';repo.saveConversation(r,previous);repo.stopReadModels();
 assert.equal(repo.participationProjections('ws').incomplete,true,'ordinary mutations still invalidate participation');
});

test('consecutive text updates preserve other positions, inherited pins and atomic revision protection',t=>{
 const repo=fixture(t),r=record();
 r.view.entries=[{id:'u',sequence:1,runId:'run',kind:'message',role:'user',text:'input',createdAt:'now'},
  {id:'a',sequence:2,runId:'run',kind:'message',role:'assistant',text:'initial',status:'running',createdAt:'now'},
  {id:'tool',sequence:3,runId:'run',kind:'tool',role:'system',text:'stored tool body',status:'completed',createdAt:'now'}];
 r.inheritedContext={entries:[structuredClone(r.view.entries[1])],outcomes:{},pendingQuestions:[]};
 repo.saveConversation(r);repo.stopReadModels();repo.rebuildReadModel(r.view.id);
 const db=new DatabaseSync(repo.filename);t.after(()=>db.close());
 const untouched=db.prepare("SELECT scope,sequence,content_revision FROM conversation_read_entries WHERE conversation_id=? AND NOT(scope='main' AND id='a') ORDER BY scope,sequence").all(r.view.id);
 for(let i=0;i<8;i++){
  const prior=r.view.revision;r.view.revision='chunk-'+i;r.view.entries[1].text+='字';
  repo.saveConversation(r,prior,{participationUnchanged:true,textEntryId:'a'});
  const cold=repo.readConversation(r.view.id)!;
  assert.equal(cold.view.entries[1].text,r.view.entries[1].text);assert.equal(cold.inheritedContext!.entries[0].text,'initial');
  assert.deepEqual(db.prepare("SELECT scope,sequence,content_revision FROM conversation_read_entries WHERE conversation_id=? AND NOT(scope='main' AND id='a') ORDER BY scope,sequence").all(r.view.id),untouched);
  assert.equal(db.prepare('SELECT count(*) AS n FROM conversation_entry_contents WHERE conversation_id=?').get(r.view.id)!.n,4,'only the inherited pin and current text revision remain');
 }
 // A new item cannot use the one-existing-position update path.
 r.view.entries.push({id:'new',sequence:4,runId:'run',kind:'message',role:'assistant',text:'new item',createdAt:'now'});
 let prior=r.view.revision;r.view.revision='new-item';repo.saveConversation(r,prior,{participationUnchanged:true,textEntryId:'new'});
 assert.equal(repo.readConversation(r.view.id)!.view.entries.length,4);
 db.exec(`CREATE TRIGGER fail_text_write BEFORE UPDATE ON conversation_read_entries WHEN NEW.id='a' BEGIN SELECT RAISE(ABORT,'text_write_failed'); END;`);
 prior=r.view.revision;r.view.revision='rejected';r.view.entries[1].text='must roll back';
 assert.throws(()=>repo.saveConversation(r,prior,{participationUnchanged:true,textEntryId:'a'}),/text_write_failed/);
 assert.equal(repo.readRevision(r.view.id)!.revision,prior);assert.notEqual(repo.readConversation(r.view.id)!.view.entries[1].text,'must roll back');
 db.exec('DROP TRIGGER fail_text_write');
 const current=repo.readConversation(r.view.id)!,old=current.view.revision;current.view.title='external';current.view.revision='external';repo.saveConversation(current,old);
 r.view.revision='stale';assert.throws(()=>repo.saveConversation(r,prior,{participationUnchanged:true,textEntryId:'a'}),{code:'agent_revision_conflict'});
 assert.equal(repo.readConversation(r.view.id)!.view.title,'external');
});

test('compact status exactly preserves pending semantics, including retained work and tools after completion',t=>{
 const repo=fixture(t);const records:StoredConversation[]=[];
 for(const status of ['starting','running','waiting-approval','waiting-question','stopping','stopped','unknown','tools-active','completed','failed']){
  for(const mode of ['none','tool','retained','request']){const r=record(status+mode);r.view.run=run(status,mode==='tool'?[{id:'t',label:'tool',status:'unknown'}]:[]);if(mode==='retained')r.view.retainedRuns=[run('completed',[{id:'old',label:'old tool',status:'running'}])];if(mode==='request')r.view.requests=[{id:'q'} as any];r.view.entries=[{id:'large',sequence:1,kind:'tool',role:'system',text:'x'.repeat(64*1024),createdAt:'now'}];repo.saveConversation(r);records.push(r);}
 }
 for(const active of [false,true]){assert.deepEqual(repo.listPendingStates(active).map(r=>r.view.id).sort(),records.filter(r=>priorPending(r,active)).map(r=>r.view.id).sort());assert.ok(repo.listPendingStates(active).every(r=>r.view.entries.length===0));}
 const db=new DatabaseSync(repo.filename,{readOnly:true});t.after(()=>db.close());
 for(const field of ['pending','active'])assert.match(JSON.stringify(db.prepare(`EXPLAIN QUERY PLAN SELECT state FROM conversation_read_states WHERE ${field}=1 ORDER BY updated_at DESC`).all()),/USING INDEX conversation_read_/);
 assert.equal(db.prepare('PRAGMA user_version').get()!.user_version,CONVERSATION_SCHEMA_VERSION);
 const old=new DatabaseSync(repo.filename);try{for(const r of records){r.view.revision+='-old';assert.throws(()=>old.prepare('UPDATE conversations SET body=?,revision=? WHERE id=?').run(JSON.stringify(r),r.view.revision,r.view.id),/agent_storage_writer_incompatible/);}}finally{old.close();}
 for(const active of [false,true])assert.deepEqual(repo.listPendingStates(active).map(r=>r.view.id).sort(),records.filter(r=>priorPending(r,active)).map(r=>r.view.id).sort(),'old writer status must match all pending cases');
});

test('thinking entries keep their process-only flag through the read model',t=>{
 const repo=fixture(t),r=record();r.view.entries=[{id:'think',sequence:1,kind:'message',role:'assistant',text:'内部推理',thinking:true,createdAt:'now'},{id:'say',sequence:2,kind:'message',role:'assistant',text:'答复',createdAt:'now'}];repo.saveConversation(r);
 const page=repo.readPage(r.view.id)!;
 assert.deepEqual(page.view.entries.map(entry=>[entry.id,entry.thinking===true,entry.text]),[['think',true,'内部推理'],['say',false,'答复']]);
});

test('continuation source prompt remains available when the source round is outside the selected page',t=>{
 const repo=fixture(t),r=record('continuation-page');
 r.view.entries=[{id:'source-input',sequence:1,kind:'message',role:'user',text:'原要求必须精确保留',runId:'source',createdAt:'now'}];
 for(let round=1;round<=6;round++)r.view.entries.push(
  {id:'prompt-'+round,sequence:round*2,kind:'message',role:'user',text:'后续轮次 '+round,runId:'round-'+round,createdAt:'now'},
  {id:'answer-'+round,sequence:round*2+1,kind:'message',role:'assistant',text:'答复 '+round,runId:'round-'+round,status:'completed',createdAt:'now'},
 );
 const current={id:'current',participantId:'p',provider:'codex' as const,generation:'g',status:'running' as const,accepted:true,tools:[],startedAt:'now',updatedAt:'now'};
 r.view.run=current;
 r.view.entries.push({id:'continue-notice',sequence:14,kind:'notice',role:'system',text:'已请求继续上次执行。',runId:'current',createdAt:'now'});
 r.attempts=[
  {clientRequestId:'source',inputDigest:'d',runId:'source',participantId:'p',through:1,userEntryId:'source-input',accepted:true},
  {clientRequestId:'current',inputDigest:'d',runId:'current',participantId:'p',through:14,userEntryId:'continue-notice',accepted:true,continuationOf:'source'},
 ];
 repo.saveConversation(r);
 const page=repo.readPage(r.view.id,undefined,undefined,true)!;
 assert.ok(!page.view.entries.some(entry=>entry.id==='source-input'),'the source prompt is outside the five-round page');
 assert.equal(page.continuations?.current?.runId,'source');
 assert.equal(page.continuations?.current?.prompt?.text,'原要求必须精确保留');
});

test('legacy read headers without continuation facts are repaired instead of falling back on every page read',t=>{
 const repo=fixture(t),r=record('continuation-migration');
 r.view.entries=[{id:'source-input',sequence:1,kind:'message',role:'user',text:'迁移后仍要保留的原要求',runId:'source',createdAt:'now'}];
 for(let round=1;round<=6;round++)r.view.entries.push(
  {id:'prompt-'+round,sequence:round*2,kind:'message',role:'user',text:'后续轮次 '+round,runId:'round-'+round,createdAt:'now'},
  {id:'answer-'+round,sequence:round*2+1,kind:'message',role:'assistant',text:'答复 '+round,runId:'round-'+round,status:'completed',createdAt:'now'},
 );
 r.view.run={id:'current',participantId:'p',provider:'codex',generation:'g',status:'running',accepted:true,tools:[],startedAt:'now',updatedAt:'now'};
 r.view.entries.push({id:'continue-notice',sequence:14,kind:'notice',role:'system',text:'已请求继续上次执行。',runId:'current',createdAt:'now'});
 r.attempts=[
  {clientRequestId:'source',inputDigest:'d',runId:'source',participantId:'p',through:1,userEntryId:'source-input',accepted:true},
  {clientRequestId:'current',inputDigest:'d',runId:'current',participantId:'p',through:14,userEntryId:'continue-notice',accepted:true,continuationOf:'source'},
 ];
 repo.saveConversation(r);repo.stopReadModels();
 const db=new DatabaseSync(repo.filename);t.after(()=>db.close());
 db.prepare("UPDATE conversation_read_states SET state=json_remove(state,'$.continuations','$.continuationVersion') WHERE id=?").run(r.view.id);
 assert.equal(repo.readPage(r.view.id,undefined,undefined,true),undefined,'a legacy header cannot serve continuation provenance from the visible page alone');
 repo.rebuildReadModel(r.view.id);
 const migrated=repo.readPage(r.view.id,undefined,undefined,true)!;
 assert.equal(migrated.continuationVersion,2);
 assert.equal(migrated.continuations?.current?.prompt?.text,'迁移后仍要保留的原要求');
 assert.deepEqual(migrated.continuationLinks,{current:{runId:'source',userEntryId:'source-input',noticeEntryId:'continue-notice'}});
});

test('page reads retrieve a bounded suffix and every original entry remains reachable in order',t=>{
 const repo=fixture(t),r=record();r.view.entries=Array.from({length:1000},(_,i)=>({id:'e'+i,sequence:i+1,kind:i%2?'tool':'message',role:i%2?'system':'user',runId:'round'+Math.floor(i/10),text:'x'.repeat(i===999?100*1024:100),input:i===999?'command '+ 'a'.repeat(20000):undefined,createdAt:'now'}));repo.saveConversation(r);
 const compact=repo.readPage(r.view.id,undefined,undefined,true)!;assert.ok(compact.view.entries.length<=50);assert.ok(JSON.stringify(compact).length<256*1024);const last=compact.view.entries.at(-1)!;assert.ok(last.detail);assert.equal(repo.readEntry(r.view.id,last.id,last.detail!.revision)?.input,r.view.entries.at(-1)!.input);
 assert.throws(()=>repo.readEntry(r.view.id,last.id,'0'.repeat(64)),{code:'agent_entry_changed'});
 const all=[];let before: number|undefined;
 do{const page=repo.readPage(r.view.id,before)!;all.unshift(...page.view.entries);before=page.view.nextEntryCursor;}while(before!==undefined);
 assert.deepEqual(all,JSON.parse(JSON.stringify(r.view.entries)));assert.deepEqual(repo.readConversation(r.view.id)!.view.entries,JSON.parse(JSON.stringify(r.view.entries)));
});

test('normalized writers update positions atomically and stale pages retain revision protection',t=>{
 const repo=fixture(t),r=record();r.view.entries=[{id:'tool',sequence:1,kind:'tool',role:'system',text:'x'.repeat(17000),createdAt:'now'}];repo.saveConversation(r);const preview=repo.readPage(r.view.id,undefined,undefined,true)!.view.entries[0];
 const db=new DatabaseSync(repo.filename);t.after(()=>db.close());r.view.run=run('waiting-question');r.view.revision='old-writer-2';r.view.entries[0].text+='new result';
 db.exec('BEGIN IMMEDIATE');ConversationEntryStore.save(db,r);db.prepare('UPDATE conversations SET body=?,revision=? WHERE id=?').run(ConversationEntryStore.header(r),r.view.revision,r.view.id);
 const separate=new ConversationRepository(path.dirname(repo.filename));assert.equal(separate.listPendingStates().length,0,'uncommitted old output is not visible');separate.stopReadModels();db.exec('COMMIT');
 assert.equal(repo.listPendingStates(true)[0].view.revision,'old-writer-2');assert.equal(repo.readPage(r.view.id),undefined,'stale projected messages must never escape');
 assert.throws(()=>repo.readEntry(r.view.id,'tool',preview.detail!.revision),{code:'agent_entry_changed'});
 repo.rebuildReadModel(r.view.id);assert.deepEqual(JSON.parse(JSON.stringify(repo.readPage(r.view.id)!.view.entries)),r.view.entries);assert.equal(repo.readConversation(r.view.id)!.view.run?.status,'waiting-question');
 r.view.revision='old-writer-3';r.view.run=run('completed');db.prepare('UPDATE conversations SET body=?,revision=? WHERE id=?').run(ConversationEntryStore.header(r),r.view.revision,r.view.id);assert.equal(repo.listPendingStates(true).length,0);
});

test('legacy reads are zero-write and verified migration preserves content before deleting its backup',t=>{
 const repo=fixture(t),r=record();r.view.entries=[{id:'m',sequence:1,kind:'message',role:'user',text:'original',createdAt:'now'}];
 writeLegacyConversationDatabase(repo.filename,[r]);
 const before=fs.readFileSync(repo.filename);assert.equal(repo.readPage(r.view.id),undefined);repo.listPendingStates();assert.deepEqual(fs.readFileSync(repo.filename),before);
 repo.rebuildReadModel(r.view.id);const check=new DatabaseSync(repo.filename,{readOnly:true});t.after(()=>check.close());assert.equal(check.prepare('PRAGMA user_version').get()!.user_version,CONVERSATION_SCHEMA_VERSION);assert.deepEqual(repo.readPage(r.view.id)!.view.entries,r.view.entries);
 assert.deepEqual(JSON.parse(JSON.stringify(repo.readConversation(r.view.id)!.view.entries)),r.view.entries);assert.equal(fs.readdirSync(path.dirname(repo.filename)).some(name=>name.startsWith(`conversations.pre-v${CONVERSATION_SCHEMA_VERSION}-`)),false);
});

test('status and projected pages do not parse canonical bodies, even when unrelated history is unreadable',t=>{
 const repo=fixture(t),r=record();r.view.entries=[{id:'m',sequence:1,kind:'message',role:'user',text:'visible',createdAt:'now'}];repo.saveConversation(r);const other=record('unrelated');repo.saveConversation(other);
 const db=new DatabaseSync(repo.filename);t.after(()=>db.close());db.exec('DROP TRIGGER conversation_read_legacy_1;DROP TRIGGER conversation_body_format_update;DROP INDEX conversations_list_summary;');db.prepare('UPDATE conversations SET body=?').run('invalid original body');
 assert.deepEqual(repo.listPendingStates(),[]);assert.equal(repo.hasUnfinishedWork(),false);assert.equal(repo.readPage(r.view.id)!.view.entries[0].text,'visible');
});

test('deleting a source removes only its projections and round inference matches legacy untagged entries',t=>{
 const repo=fixture(t),r=record();r.view.entries=[{id:'a',sequence:1,kind:'message',role:'user',text:'first',createdAt:'now'},{id:'b',sequence:2,kind:'tool',role:'system',runId:'native-round',text:'result',createdAt:'now'}];repo.saveConversation(r);assert.equal(repo.readPage(r.view.id)!.view.nextEntryCursor,undefined);
 const db=new DatabaseSync(repo.filename);t.after(()=>db.close());db.prepare('DELETE FROM conversations WHERE id=?').run(r.view.id);assert.equal(repo.readPage(r.view.id),undefined);assert.equal(db.prepare('SELECT count(*) AS n FROM conversation_read_entries').get()!.n,0);
 assert.ok(ConversationReadModel.available(db));
});

test('seen updates from new and retained writers reach projected pages and observation versions without reading history',t=>{
 const repo=fixture(t),r=record();repo.saveConversation(r);const prior=r.view.revision;r.view.revision='r2';r.view.entries.push({id:'u',sequence:1,kind:'message',role:'user',text:'new message',createdAt:'now'});repo.saveConversation(r,prior);
 const version=r.view.activity!.version;repo.markSeen('ws',r.view.id,version);assert.equal(repo.readPage(r.view.id)!.view.activity!.seenThrough,version);assert.equal(repo.readRevision(r.view.id)!.seenThrough,version);
 const db=new DatabaseSync(repo.filename);t.after(()=>db.close());const summary=JSON.parse((db.prepare('SELECT summary FROM conversations WHERE id=?').get(r.view.id) as any).summary);summary.activity.seenThrough=0;db.prepare('UPDATE conversations SET summary=? WHERE id=?').run(JSON.stringify(summary),r.view.id);assert.equal(repo.readRevision(r.view.id)!.seenThrough,0);assert.equal(repo.readPage(r.view.id)!.view.activity!.seenThrough,0);
 db.exec('DROP TRIGGER conversation_read_legacy_1;DROP TRIGGER conversation_body_format_update;DROP INDEX conversations_list_summary;');db.prepare('UPDATE conversations SET body=?').run('unreadable original');assert.equal(repo.readPage(r.view.id)!.view.entries[0].text,'new message');assert.equal(repo.readRevision(r.view.id)!.seenThrough,0);
});


test('public snapshots omit native task IDs from current and retained tools', async t => {
 const base = fs.mkdtempSync(path.join(os.tmpdir(), 'buildr-legacy-tools-'));
 t.after(() => fs.rmSync(base, {recursive: true, force: true}));
 const repo = new ConversationRepository(path.join(base, 'agent-service'));
 const stored = record();
 const tool = {id: 'tool', label: 'Background task', status: 'completed' as const, canStop: true};
 const legacyTool = {...tool, taskId: 'native-task'};
 stored.view.run = {...run('completed', [legacyTool]), provider: 'claude'};
 stored.view.retainedRuns = [{...stored.view.run, id: 'retained'}];
 repo.saveConversation(stored);
 repo.stopReadModels();
 const service = createAgentService({dataRoot: base, executors: [], modelProviders: [], resolveWorkspace: () => ({rootPath: '/workspace'}), assertTask() {}});
 t.after(() => service.close());

 const view = service.conversations.read('ws', stored.view.id, {compactTools: true});
 assert.deepEqual(view.run?.tools, [tool]);
 assert.deepEqual(view.retainedRuns?.[0]?.tools, [tool]);
 assert.deepEqual(repo.readConversation(stored.view.id)?.view.run?.tools, [legacyTool]);
});

test('legacy present files survive compact paging without rewriting history or starting native work',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'buildr-presented-files-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const repo=new ConversationRepository(path.join(base,'agent-service')),r=record('presented');
 r.view.run={...run(),provider:'dsh'};
 const tool:any={id:'native-present',sequence:1,kind:'tool',role:'system',provider:'dsh',runId:'run',participantId:'p',name:'present',status:'completed',input:JSON.stringify({files:[{path:'/workspace/release-process.md',description:'发布记录'}],padding:'x'.repeat(20000)}),text:'Presented /workspace/release-process.md',createdAt:'now'};
 r.view.entries=[tool,{id:'reply',sequence:2,kind:'message',role:'assistant',runId:'run',participantId:'p',text:'已提供文件。',createdAt:'now',status:'completed'}];repo.saveConversation(r);
 const db=new DatabaseSync(repo.filename);t.after(()=>db.close());const original=db.prepare('SELECT body FROM conversations WHERE id=?').get(r.view.id)!.body;
 const compact=JSON.parse(db.prepare('SELECT compact FROM conversation_read_entries WHERE id=?').get(tool.id)!.compact as string);delete compact.presentedFiles;
 db.prepare('UPDATE conversation_read_entries SET compact=? WHERE id=?').run(JSON.stringify(compact),tool.id);
 const service=createAgentService({dataRoot:base,executors:[],resolveWorkspace:()=>({rootPath:'/workspace'}),assertTask(){}});t.after(()=>service.close());
 const readEntry=t.mock.method(ConversationRepository.prototype,'readEntry');
 const view=service.conversations.read('ws','presented',{compactTools:true});
 assert.deepEqual(view.entries[0].presentedFiles,[{path:'/workspace/release-process.md',description:'发布记录'}]);
 assert.equal(view.entries[0].input,undefined);assert.ok(view.entries[0].detail);
 assert.deepEqual(service.conversations.read('ws','presented').entries[0].presentedFiles,view.entries[0].presentedFiles);
 assert.equal(db.prepare('SELECT body FROM conversations WHERE id=?').get(r.view.id)!.body,original);
 assert.equal(service.conversations.read('ws','presented').run?.status,'completed');
 for(let i=0;i<20;i++)service.conversations.read('ws','presented',{compactTools:true});
 assert.equal(readEntry.mock.callCount(),1,'legacy file declarations are resolved once per exact revision');
});

test('old compressed tool bodies are validated only when detail is requested, not on snapshot or control saves',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'old-tool-snapshot-'));const repo=new ConversationRepository(path.join(base,'agent-service'));t.after(()=>{repo.stopReadModels();fs.rmSync(base,{recursive:true,force:true});});const r=record();r.view.entries=[{id:'large',sequence:1,kind:'tool',role:'system',text:'x'.repeat(20000),createdAt:'now',status:'completed'}];repo.saveConversation(r);
 const db=new DatabaseSync(repo.filename);t.after(()=>db.close());
 db.prepare("UPDATE conversation_entry_contents SET body=x'00' WHERE conversation_id=?").run(r.view.id);
 const service=createAgentService({dataRoot:base,executors:[],modelProviders:[],resolveWorkspace:()=>({rootPath:r.view.cwd}),assertTask(){}});t.after(()=>service.close());
 let view=service.conversations.read('ws',r.view.id,{compactTools:true});
 assert.ok(view.entries[0].detail);
 for(let i=0;i<10;i++)view=await service.conversations.update('ws',view.id,{expectedRevision:view.revision,title:'control '+i});
 assert.throws(()=>service.conversations.readEntry('ws',view.id,'large',view.entries[0].detail!.revision),{code:'agent_entry_corrupt'});
 assert.equal(Buffer.from(db.prepare('SELECT body FROM conversation_entry_contents WHERE conversation_id=?').get(r.view.id)!.body as Uint8Array).toString('hex'),'00');
});

test('lightweight reminders equal legacy pending projection including filtered questions and interrupted runs',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'buildr-reminder-summary-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const repo=new ConversationRepository(path.join(base,'agent-service'));
 const a=record('pending'),b=record('retained'),c=record('idle');
 a.view.run=run('running',[{id:'tool',label:'private invocation '.repeat(2000),status:'unknown'}]);
 a.view.requests=[{id:'valid',kind:'question',title:'private question',runId:'run',participantId:'p',generation:'g'},{id:'superseded',kind:'question',title:'old question',runId:'old',participantId:'p',generation:'g'}] as any;
 a.view.entries=[{id:'body',sequence:1,kind:'message',role:'user',text:'private body '.repeat(20000),createdAt:'now'}];
 b.view.run=run();b.view.retainedRuns=[{...run('completed',[{id:'old',label:'old tool',status:'running'}]),id:'retained'}];
 for(const record of [a,b,c])repo.saveConversation(record);
 const service=createAgentService({dataRoot:base,executors:[],resolveWorkspace:()=>({rootPath:'/workspace'}),assertTask(){}});t.after(()=>service.close());
 const legacy=service.conversations.pending(),summary=service.conversations.pendingSummary();
 assert.deepEqual(summary.conversations,legacy.conversations.map(view=>({conversationId:view.id,workspaceId:view.workspaceId,title:view.title,status:view.run?.status??'unknown',count:view.requests.length})));
 assert.equal(summary.conversations.find(row=>row.conversationId==='pending')!.count,1);
 assert.equal(summary.conversations.find(row=>row.conversationId==='pending')!.status,'unknown');
 assert.ok(JSON.stringify(summary).length<JSON.stringify(legacy).length/20);
 assert.doesNotMatch(JSON.stringify(summary),/private body|private invocation|private question|entries|tools/);
});

test('related lists preserve task scope, history search, header fallback and pagination',t=>{
 const repo=fixture(t),a=record('child-a'),b=record('child-b'),foreign=record('foreign'),draft=record('draft');
 for(const [i,r] of [a,b,foreign].entries()){
   r.view.updatedAt=`2026-11-0${i+1}T00:00:00Z`;
   r.view.entries=[{id:'large',sequence:1,kind:'message',role:'user',text:'history-token '+ 'x'.repeat(1024*1024),createdAt:'now'}];r.view.taskLinks=[{workspaceId:'ws',taskId:'task'}];
 }
 a.view.childOf={conversationId:'parent'} as any;b.view.childOf={conversationId:'parent'} as any;foreign.view.workspaceId='other';
 for(const r of [a,b,foreign,draft])repo.saveConversation(r);
 const first=repo.listConversations('ws',{parentConversationId:'parent',limit:1});assert.deepEqual(first.map(r=>r.view.id),['child-b']);assert.deepEqual(first[0].view.entries,[]);
 assert.deepEqual(repo.listConversations('ws',{parentConversationId:'parent',limit:1,before:first[0].view.updatedAt+'/'+first[0].view.id}).map(r=>r.view.id),['child-a']);
 assert.deepEqual(repo.listConversations('ws',{taskId:'task',workspaceIds:['ws','other'],limit:10}).map(r=>r.view.id),['foreign','child-b','child-a']);
 assert.equal(repo.listConversations('ws',{taskId:'task',workspaceIds:['ws'],query:'history-token',limit:10}).length,2);
 const db=new DatabaseSync(repo.filename);t.after(()=>db.close());db.prepare('DELETE FROM conversation_read_states WHERE id=?').run(a.view.id);
 const before=fs.readFileSync(repo.filename);assert.equal(repo.listConversations('ws',{parentConversationId:'parent',limit:10})[1].view.id,'child-a');assert.deepEqual(fs.readFileSync(repo.filename),before);
 db.prepare('UPDATE conversation_read_states SET revision=? WHERE id=?').run('stale',b.view.id);
 assert.deepEqual(repo.listConversations('ws',{parentConversationId:'parent',limit:10}).map(r=>r.view.id),['child-b','child-a']);
});

test('projected related reads never parse canonical history for empty children or task links',t=>{
 const repo=fixture(t),r=record('child');r.view.entries=[{id:'message',sequence:1,kind:'message',role:'user',text:'x'.repeat(1024*1024),createdAt:'now'}];
 r.view.childOf={conversationId:'parent'} as any;r.view.taskLinks=[{workspaceId:'ws',taskId:'task'}];repo.saveConversation(r);
 const parse=JSON.parse;JSON.parse=((value:string,...args:any[])=>{if(value.includes('x'.repeat(1024)))throw new Error('full history parsed');return parse(value,...args);}) as typeof JSON.parse;
 try{assert.deepEqual(repo.listConversations('ws',{parentConversationId:'none',limit:10}),[]);assert.equal(repo.listConversations('ws',{parentConversationId:'parent',limit:10})[0].view.id,'child');assert.equal(repo.listConversations('ws',{taskId:'task',limit:10})[0].view.id,'child');}finally{JSON.parse=parse;}
});

test('助手删除按跨空间首发草稿反查，阻止在途和迟到写入，保留普通与共享会话',t=>{
  const repo=fixture(t), owner=crypto.randomUUID(), root=path.dirname(repo.filename);
  const records=Array.from({length:4},(_,i)=>{
    const r=record(crypto.randomUUID());
    r.view.workspaceId=crypto.randomUUID();r.view.assistantManaged=i!==2;r.view.hidden=true;r.view.archived=true;
    r.initialDraft={id:crypto.randomUUID(),requestId:crypto.randomUUID(),digest:'test'};
    r.view.entries=[{id:'e',sequence:1,kind:'message',role:'user',text:'private',createdAt:'now'}];
    if(!i) r.view.retainedRuns=[run('running')];
    repo.saveConversation(r);repo.rebuildReadModel(r.view.id);return r;
  });
  const [first,second,normal,shared]=records;
  const input={jobs:records.map(r=>({id:r.initialDraft!.id,scope:r.view.workspaceId})),shared:[shared.view.id]};
  const preview=()=>repo.retireAssistant(owner,input,false);
  const remove=(expected:string)=>repo.retireAssistant(owner,{...input,expected},false);
  const busy=preview();assert.equal(busy.active,1);assert.throws(()=>remove(busy.revision));
  first.view.retainedRuns=[];first.view.revision='r2';repo.saveConversation(first,'r1');
  assert.throws(()=>remove(busy.revision));
  const dir=path.join(root,'attachments',first.view.id);fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,crypto.randomUUID()),'only copy');
  const pending=new DatabaseSync(path.join(root,'pending-sends.sqlite'));
  t.after(()=>pending.close());
  pending.exec('CREATE TABLE submissions(conversation_id TEXT,state TEXT)');
  pending.prepare('INSERT INTO submissions VALUES(?,?)').run(first.view.id,'failed');
  const confirmed=preview();assert.equal(confirmed.active,0);assert.equal(confirmed.retained,2);
  assert.deepEqual(remove(confirmed.revision).ids.sort(),[first.view.id,second.view.id].sort());
  assert.equal(fs.existsSync(dir),false);
  for(const r of [first,second]) {
    assert.equal(repo.readConversation(r.view.id),undefined);assert.equal(repo.readPage(r.view.id),undefined);
    assert.throws(()=>repo.saveConversation(r));
  }
  for(const r of [normal,shared])assert.equal(repo.readConversation(r.view.id)?.view.entries[0]?.text,'private');
  assert.equal(pending.prepare('SELECT count(*) n FROM submissions').get()!.n,0);
  assert.throws(()=>pending.prepare('INSERT INTO submissions VALUES(?,?)').run(first.view.id,'waiting'));
  shared.view.revision='r2';repo.saveConversation(shared,'r1');
  assert.equal(preview().committed,true);
});
