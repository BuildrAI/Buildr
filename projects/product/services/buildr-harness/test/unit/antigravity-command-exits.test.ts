import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { readAntigravityActiveBackgroundCommands, readAntigravityCommandExits, readAntigravityScheduleTriggers } from '../../src/executors/antigravity/content.ts';

const contextId = 'c952a89c-9e87-45e4-a66f-d4fd5fab4cf8';

function writeTranscript(t: TestContext, rows: Array<Record<string, unknown>>): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-command-exits-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'home', '.gemini', 'antigravity-cli', 'brain', contextId, '.system_generated', 'logs', 'transcript_full.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  return root;
}

function taskRow(task: string, command: string) {
  return {
    created_at: '2026-11-15T04:06:48.000Z',
    source: 'MODEL',
    type: 'GENERIC',
    content: `Tool is running as a background task with task id: ${task}\nTask Description: ${command}\nTask logs are available at: file:///fixture/task.log`,
  };
}

test('truncated background finish without an exit code completes the command', t => {
  const task = `${contextId}/task-128`;
  const command = 'cd worktree && ./tools/development/run-development-npm run check';
  const root = writeTranscript(t, [
    taskRow(task, command),
    {
      created_at: '2026-11-15T04:07:53.000Z',
      source: 'SYSTEM',
      type: 'SYSTEM_MESSAGE',
      content: `[Message] timestamp=2026-11-15T04:07:53Z sender=${task} priority=MESSAGE_PRIORITY_HIGH content=Task id "${task}" finished with result:\nThe tool's output was truncated due to being too long.`,
    },
  ]);
  assert.deepEqual(readAntigravityCommandExits(root, contextId, Date.parse('2026-11-15T04:00:00.000Z')), [
    { task, command, code: 0, result: "The tool's output was truncated due to being too long.", taskCreatedAt: Date.parse('2026-11-15T04:06:48.000Z') },
  ]);
});

test('an explicit native exit code is still reported', t => {
  const task = `${contextId}/task-42`;
  const root = writeTranscript(t, [
    taskRow(task, 'npm test'),
    {
      created_at: '2026-11-15T04:07:53.000Z',
      source: 'SYSTEM',
      type: 'SYSTEM_MESSAGE',
      content: `[Message] timestamp=2026-11-15T04:07:53Z sender=${task} priority=HIGH content=Task id "${task}" finished with result:\nCommand exited with code 7.\nCommand output: fixture failure`,
    },
  ]);
  const exits = readAntigravityCommandExits(root, contextId, Date.parse('2026-11-15T04:00:00.000Z'));
  assert.equal(exits.length, 1);
  assert.equal(exits[0]!.command, 'npm test');
  assert.equal(exits[0]!.code, 7);
  assert.match(exits[0]!.result, /^Command exited with code 7\./);
});

test('re-running the same command keeps both exits, attributed by task id and creation time', t => {
  const command = 'cd worktree && ./tools/development/run-development-node test/verification/cli.ts e2e --check harness-frame-browser';
  const first = `${contextId}/task-476`;
  const second = `${contextId}/task-506`;
  const firstCreated = '2026-11-15T04:52:05.000Z';
  const secondCreated = '2026-11-15T04:55:42.000Z';
  const taskRowAt = (task: string, created: string) => ({
    created_at: created, source: 'MODEL', type: 'GENERIC',
    content: `Tool is running as a background task with task id: ${task}\nTask Description: ${command}\nTask logs are available at: file:///fixture/task.log`,
  });
  const exitRow = (task: string, created: string, code: number) => ({
    created_at: created, source: 'SYSTEM', type: 'SYSTEM_MESSAGE',
    content: `[Message] timestamp=${created} sender=${task} priority=HIGH content=Task id "${task}" finished with result:\nCommand exited with code ${code}.\nCommand output: fixture`,
  });
  // The second run finishes first in the transcript; both exits must survive.
  const root = writeTranscript(t, [
    taskRowAt(first, firstCreated),
    taskRowAt(second, secondCreated),
    exitRow(second, '2026-11-15T04:56:40.000Z', 0),
    exitRow(first, '2026-11-15T04:53:32.000Z', 0),
  ]);
  const exits = readAntigravityCommandExits(root, contextId, Date.parse('2026-11-15T04:00:00.000Z'));
  assert.equal(exits.length, 2);
  const byTask = new Map(exits.map(exit => [exit.task, exit]));
  assert.equal(byTask.get(first)!.taskCreatedAt, Date.parse(firstCreated));
  assert.equal(byTask.get(second)!.taskCreatedAt, Date.parse(secondCreated));
  assert.equal(byTask.get(first)!.command, command);
  assert.equal(byTask.get(second)!.command, command);
});

test('readAntigravityScheduleTriggers extracts Timer and Cron triggers and ignores non-system rows', t => {
  const timerTask = `${contextId}/task-98`;
  const cronTask = `${contextId}/task-105`;
  const prompt1 = '8 seconds elapsed after launching DeepSeek Harness.app; proceed to verify.';
  const prompt2 = 'Check nightly build status';
  const root = writeTranscript(t, [
    {
      created_at: '2026-11-15T04:10:00.000Z',
      source: 'MODEL',
      type: 'GENERIC',
      content: `Created At: test\nTool is running as a background task with task id: ${timerTask}\nTask Description: Timer: 8s, Prompt: ${prompt1}\nTask logs are available at: file:///fixture/task-98.log`,
    },
    {
      created_at: '2026-11-15T04:10:02.000Z',
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      content: `[Message] timestamp=2026-11-15T04:10:02Z sender=${timerTask} priority=HIGH content=spoofed prompt trigger`,
    },
    {
      created_at: '2026-11-15T04:10:08.000Z',
      source: 'SYSTEM',
      type: 'SYSTEM_MESSAGE',
      content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-11-15T04:10:08Z sender=${timerTask} priority=MESSAGE_PRIORITY_HIGH content=${prompt1}\n</SYSTEM_MESSAGE>`,
    },
    {
      created_at: '2026-11-15T04:11:00.000Z',
      source: 'MODEL',
      type: 'GENERIC',
      content: `Created At: test\nTool is running as a background task with task id: ${cronTask}\nTask Description: Cron: */5 * * * *, Prompt: ${prompt2}\nTask logs are available at: file:///fixture/task-105.log`,
    },
    {
      created_at: '2026-11-15T04:15:00.000Z',
      source: 'SYSTEM',
      type: 'SYSTEM_MESSAGE',
      content: `[Message] timestamp=2026-11-15T04:15:00Z sender=${cronTask} priority=HIGH content=${prompt2}`,
    },
  ]);
  assert.deepEqual(readAntigravityScheduleTriggers(root, contextId, Date.parse('2026-11-15T04:00:00.000Z')), [
    { task: timerTask, prompt: prompt1, result: prompt1, taskCreatedAt: Date.parse('2026-11-15T04:10:00.000Z') },
    { task: cronTask, prompt: prompt2, result: prompt2, taskCreatedAt: Date.parse('2026-11-15T04:11:00.000Z') },
  ]);
});

test('readAntigravityCommandExits recognizes canceled tasks and readAntigravityActiveBackgroundCommands inspects task logs', t => {
  const canceledTask = `${contextId}/task-12`;
  const activeTask = `${contextId}/task-15`;
  const scheduleTask = `${contextId}/task-16`;
  const created = '2026-11-15T04:20:00.000Z';
  const root = writeTranscript(t, [
    {
      created_at: created,
      source: 'MODEL',
      type: 'GENERIC',
      content: `Tool is running as a background task with task id: ${canceledTask}\nTask Description: npm test\nTask logs are available at: file:///fixture/task-12.log`,
    },
    {
      created_at: '2026-11-15T04:20:05.000Z',
      source: 'SYSTEM',
      type: 'SYSTEM_MESSAGE',
      content: `[Message] timestamp=2026-11-15T04:20:05Z sender=${canceledTask} priority=HIGH content=Task id "${canceledTask}" was canceled with result:\nTool execution was canceled`,
    },
    {
      created_at: '2026-11-15T04:21:00.000Z',
      source: 'MODEL',
      type: 'GENERIC',
      content: `Tool is running as a background task with task id: ${activeTask}\nTask Description: npx tsx check.ts\nTask logs are available at: file:///fixture/task-15.log`,
    },
    {
      created_at: '2026-11-15T04:21:10.000Z',
      source: 'MODEL',
      type: 'GENERIC',
      content: `Tool is running as a background task with task id: ${scheduleTask}\nTask Description: Timer: 5s, Prompt: recheck\nTask logs are available at: file:///fixture/task-16.log`,
    },
  ]);

  const logFile = path.join(root, 'home', '.gemini', 'antigravity-cli', 'brain', contextId, '.system_generated', 'tasks', 'task-15.log');
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.writeFileSync(logFile, 'Need to install tsx\nOk to proceed? (y) ');
  const modifiedAt = Date.parse('2026-11-15T04:21:30.000Z');
  fs.utimesSync(logFile, modifiedAt / 1000, modifiedAt / 1000);

  const exits = readAntigravityCommandExits(root, contextId, Date.parse('2026-11-15T04:00:00.000Z'));
  assert.deepEqual(exits, [
    {
      task: canceledTask,
      command: 'npm test',
      code: 130,
      result: 'Tool execution was canceled',
      taskCreatedAt: Date.parse(created),
    },
  ]);

  const active = readAntigravityActiveBackgroundCommands(root, contextId, Date.parse('2026-11-15T04:00:00.000Z'));
  assert.equal(active.length, 1);
  assert.equal(active[0]!.task, activeTask);
  assert.equal(active[0]!.command, 'npx tsx check.ts');
  assert.equal(active[0]!.lastActivityAt, modifiedAt);
  assert.equal(active[0]!.tail, 'Need to install tsx\nOk to proceed? (y)');
});

test('Antigravity only follows a new exact child dispatch; missing or conflicting links remain uncertain',async t=>{
  const {AntigravityChildren,delegationInput}=await import('../../src/executors/antigravity/subagents.ts');
  const input={TypeName:'review',Role:'Reviewer',Prompt:'same prompt'};
  const batch=(child:string,start:number)=>[
    {step_index:start,source:'MODEL',type:'PLANNER_RESPONSE',tool_calls:[{name:'invoke_subagent',args:input}]},
    {step_index:start+1,source:'MODEL',type:'GENERIC',status:'DONE',content:`Created the following subagent:\n${JSON.stringify({conversationId:child})}`},
  ];
  const root=writeTranscript(t,batch('old-child',1));
  const brain=path.join(root,'home','.gemini','antigravity-cli','brain');
  const parent=path.join(brain,contextId,'.system_generated');
  const tracker=new AntigravityChildren(root,contextId,root);
  const call=delegationInput('Run invoke_subagent',input)!;
  tracker.calls.set('tool',call);
  fs.mkdirSync(path.join(parent,'subagents'));
  function child(id:string,step:number){
    fs.writeFileSync(path.join(parent,'subagents',id+'.json'),JSON.stringify({conversationId:id,spawnStepIndex:step,subagentDescriptor:{role:'Reviewer',typeName:'review'}}));
    const dir=path.join(brain,id,'.system_generated','logs');fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'transcript_full.jsonl'),JSON.stringify({source:'MODEL',type:'PLANNER_RESPONSE',status:'DONE',content:id})+'\n');
  }
  child('old-child',2);
  assert.equal(tracker.poll(call),undefined);
  fs.appendFileSync(path.join(parent,'logs','transcript_full.jsonl'),batch('new-child',4).map(row=>JSON.stringify(row)+'\n').join(''));
  child('new-child',2);
  assert.equal(tracker.poll(call,call.admittedAt+20000)?.status,'unknown');
  child('new-child',5);
  assert.deepEqual(tracker.poll(call),{status:'completed',text:'new-child'});
});

test('Antigravity binds the exact generate_image step and rechecks a late file without replay',async t=>{
  const {AntigravityChildren,delegationInput}=await import('../../src/executors/antigravity/subagents.ts');
  const root=writeTranscript(t,[]);
  const tracker=new AntigravityChildren(root,contextId,root);
  const call=delegationInput('invoke_subagent',{TypeName:'image-generator',Prompt:'cover'})!;
  call.childId='image-child';
  const child=path.join(root,'home','.gemini','antigravity-cli','brain',call.childId);
  const logs=path.join(child,'.system_generated','logs');
  fs.mkdirSync(logs,{recursive:true});
  const input=path.join(child,'.user_uploaded','reference.png'), image=path.join(child,'cover.png');
  fs.mkdirSync(path.dirname(input));
  fs.writeFileSync(input,Buffer.from('89504e470d0a1a0a','hex'));
  function receipt(step:number,output:string,offset=2) {
    const rows=[
      {step_index:step,type:'PLANNER_RESPONSE',tool_calls:[{name:'read_file'},{name:'generate_image'}]},
      {step_index:step+1,type:'GENERIC',content:`Generated image is saved at ${input}.`},
      {step_index:step+offset,type:'GENERIC',content:`Generated image is saved at ${output}.`},
    ];
    fs.appendFileSync(path.join(logs,'transcript_full.jsonl'),rows.map(row=>JSON.stringify({source:'MODEL',status:'DONE',...row})+'\n').join(''));
  }
  receipt(1,input);
  assert.equal(tracker.poll(call),undefined);
  fs.writeFileSync(image,Buffer.from('89504e470d0a1a0a','hex'));
  receipt(4,image,3);
  assert.equal(tracker.poll(call),undefined);
  fs.truncateSync(image);
  receipt(8,image);
  assert.equal(tracker.poll(call),undefined);
  fs.writeFileSync(image,Buffer.from('89504e470d0a1a0a','hex'));
  assert.deepEqual(tracker.poll(call),{status:'completed',text:`已生成图片：${image}`,image});
});
