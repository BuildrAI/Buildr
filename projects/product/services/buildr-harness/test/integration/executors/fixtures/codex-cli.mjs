import{createInterface}from'node:readline';
import fs from'node:fs';
import path from'node:path';
if(process.argv.includes('--version')){console.log('codex 0.163.0');
process.exit(0)}const r=createInterface({input:process.stdin});
const file=path.join(process.env.CODEX_HOME,'state.json');
let state=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):{};
let active;
const reply=(id,result)=>process.stdout.write(JSON.stringify({id,result})+'\n');
const event=(method,params)=>process.stdout.write(JSON.stringify({method,params})+'\n');
const exposed=(m,thread)=>m.params?.excludeTurns===true||m.params?.includeTurns===false?{...thread,turns:[]}:thread;
const page=(values,p,map)=>{
 const ordered=p.sortDirection==='desc'?[...values].reverse():[...values];
 const start=Number(p.cursor??0),limit=Math.max(0,Number(p.limit??ordered.length));
 const selected=ordered.slice(start,start+limit);
 return{data:selected.map(map),nextCursor:start+limit<ordered.length?String(start+limit):null};
};
const save=()=>{for(const t of Object.values(state)){t.path=path.join(process.env.CODEX_HOME,'sessions',t.id+'.jsonl');fs.mkdirSync(path.dirname(t.path),{recursive:true});const rows=[{type:'session_meta',payload:{id:t.id,fixtureThread:{id:t.id,cwd:t.cwd,turns:t.turns}}}];for(const turn of t.turns){rows.push({type:'event_msg',payload:{type:'task_started',turn_id:turn.id}});for(const item of turn.items??[]){if(item.type!=='commandExecution')continue;rows.push({type:'response_item',payload:{type:'function_call',call_id:item.id,name:'exec_command'}});if(item.status==='completed')rows.push({type:'response_item',payload:{type:'function_call_output',call_id:item.id,output:'done'}});}}fs.writeFileSync(t.path,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');}fs.writeFileSync(file+'.next',JSON.stringify(state));fs.renameSync(file+'.next',file);};
r.on('line',l=>{const m=JSON.parse(l);
if(m.method==='initialize'){if(process.env.OPENAI_API_KEY||process.env.CODEX_APP_SERVER_TOKEN)throw Error('credential leak');
reply(m.id,{userAgent:'fixture'});
return;
}
if(m.method==='initialized')return;
if(m.method==='account/read'){reply(m.id,{account:{type:'chatgpt',planType:'fixture'}});
return;
}
if(m.method==='model/list'){reply(m.id,{data:[{id:'fixture-model',displayName:'Fixture'}]});
return;
}
if(m.method==='thread/start'){let t={id:'thread-'+Object.keys(state).length,cwd:m.params.cwd,turns:[]};
state[t.id]=t;
save();
reply(m.id,{thread:t});
return;
}
if(m.method==='thread/resume'||m.method==='thread/read'){reply(m.id,{thread:exposed(m,state[m.params.threadId])});
return;
}
if(m.method==='thread/turns/list'){
const turns=state[m.params.threadId]?.turns??[];
const itemsView=m.params.itemsView??'summary';
const result=page(turns,m.params,turn=>({...turn,itemsView,items:itemsView==='notLoaded'?[]:itemsView==='summary'?(turn.items??[]).filter((item)=>item.type==='userMessage'||item.type==='agentMessage'):(turn.items??[])}));
reply(m.id,result);return;
}
if(m.method==='thread/items/list'){
const turn=state[m.params.threadId]?.turns.find(value=>value.id===m.params.turnId);
const items=turn?.items??[];
reply(m.id,page(items,m.params,item=>({item,turnId:m.params.turnId,startedAtMs:null,completedAtMs:null})));return;
}
if(m.method==='thread/fork'){
const p=m.params,source=p.path?JSON.parse(fs.readFileSync(p.path,'utf8').split('\n')[0]).payload.fixtureThread:state[p.threadId];
const boundary=source.turns.findIndex(turn=>turn.id===p.lastTurnId);
const t={...structuredClone(source),id:'fork-'+Date.now()+'-'+Object.keys(state).length,turns:structuredClone(source.turns.slice(0,boundary+1))};
state[t.id]=t;save();reply(m.id,{thread:exposed(m,t)});return;
}
if(m.method==='turn/start'){const p=m.params;
const originalText=p.input.find(part=>part.type==='text')?.text??'';const workText=originalText.includes('\n\n本次用户要求：\n')?originalText.slice(originalText.lastIndexOf('\n\n本次用户要求：\n')+'\n\n本次用户要求：\n'.length):originalText;
if(p.input.some(part=>part.text?.includes('[reject-start]'))){process.stdout.write(JSON.stringify({id:m.id,error:{code:-32600,message:'start rejected'}})+'\n');return;}
const id='turn-'+state[p.threadId].turns.length;
const user={id:p.clientUserMessageId??'user-'+id,type:'userMessage',content:p.input};
active={id,threadId:p.threadId,status:'inProgress',items:[user]};
state[p.threadId].turns.push(active);
save();
reply(m.id,{turn:active});
setTimeout(()=>{event('item/started',{threadId:p.threadId,turnId:id,item:user});
event('item/agentMessage/delta',{threadId:p.threadId,turnId:id,itemId:'assistant-'+id,delta:'你好'});
if(workText.includes('[subagent]')){
const childId='child-'+p.threadId,childTurn={id:'child-turn',status:'completed',items:[{type:'agentMessage',id:'child-final',text:'Only the child says this'}]};
state[childId]={id:childId,cwd:state[p.threadId].cwd,agentNickname:'Independent review',turns:[childTurn]};
const dispatch={type:'collabAgentToolCall',id:'spawn',tool:'spawnAgent',senderThreadId:p.threadId,receiverThreadIds:[childId],status:'completed',agentsStates:{[childId]:{status:'running'}},prompt:'Review independently'};
const wait={...dispatch,id:'wait',tool:'wait',status:'inProgress'};
active.items.push(dispatch);save();event('item/completed',{threadId:p.threadId,turnId:id,item:dispatch});
if(workText.includes('[late-child]')){
  childTurn.status='inProgress';
  const image={id:'image',type:'imageGeneration',status:'completed',savedPath:path.join(state[p.threadId].cwd,'image.png'),result:'not-for-history'};
  active.items.push(image);active.status='completed';save();
  event('item/completed',{threadId:p.threadId,turnId:id,item:image});
  event('turn/started',{threadId:childId,turn:childTurn});
  event('turn/completed',{threadId:p.threadId,turn:active});
  if(!workText.includes('[hold-child]'))setTimeout(()=>{childTurn.status='failed';save();event('turn/completed',{threadId:childId,turn:childTurn});},400);
  return;
}
event('item/started',{threadId:p.threadId,turnId:id,item:wait});
event('item/completed',{threadId:childId,turnId:childTurn.id,item:childTurn.items[0]});
const returned={...wait,status:'completed',agentsStates:{[childId]:{status:'completed',message:'Review passed'}}};
active.items.push(returned);event('item/completed',{threadId:p.threadId,turnId:id,item:returned});
const answer={id:'assistant-'+id,type:'agentMessage',text:'Parent continued'};active.items.push(answer);event('item/completed',{threadId:p.threadId,turnId:id,item:answer});
active.status='completed';save();event('turn/completed',{threadId:p.threadId,turn:active});return;
}
if(workText.includes('[stream-tool-output]')){
const tool={id:'stream-'+id,type:'commandExecution',command:'synthetic stream',status:'inProgress'};
active.items.push(tool);event('item/started',{threadId:p.threadId,turnId:id,item:tool});
event('item/commandExecution/outputDelta',{threadId:p.threadId,turnId:'foreign-turn',itemId:tool.id,delta:'foreign'});
event('item/commandExecution/outputDelta',{threadId:p.threadId,turnId:id,itemId:tool.id,delta:'first '});
event('item/commandExecution/outputDelta',{threadId:p.threadId,turnId:id,itemId:tool.id,delta:'second'});
tool.status='completed';tool.aggregatedOutput='first second';tool.exitCode=0;
event('item/completed',{threadId:p.threadId,turnId:id,item:tool});
active.status='completed';save();event('turn/completed',{threadId:p.threadId,turn:active});return;
}
if(workText.includes('[retain-command]')||workText.includes('[finish]')){
if(workText.includes('[retain-command]')){const item={id:'command-'+id,type:'commandExecution',command:'synthetic retained command',status:'inProgress',processId:'native-process-'+id};active.items.push(item);event('item/started',{threadId:p.threadId,turnId:id,item});}
const answer={id:'assistant-'+id,type:'agentMessage',text:'正常答复',phase:'final_answer'};active.items.push(answer);event('item/completed',{threadId:p.threadId,turnId:id,item:answer});
active.status='completed';save();event('turn/completed',{threadId:p.threadId,turn:active});return;
}
process.stdout.write(JSON.stringify({id:'request-'+id,method:'item/tool/requestUserInput',params:{threadId:p.threadId,turnId:id,questions:[{id:'color',question:'颜色',options:[{label:'蓝'}]}]}})+'\n');
},10);
return;
}
if(!m.method&&m.id?.startsWith('request-')){if(m.result.answers.color.answers[0]!=='蓝')throw Error('wrong answer');
const item={id:'command-'+active.id,type:'commandExecution',command:'synthetic command',processId:'native-process-'+active.id};
active.items.push(item);
event('thread/tokenUsage/updated',{threadId:active.threadId,tokenUsage:{total:{totalTokens:99999,inputTokens:80000,cachedInputTokens:60000},last:{totalTokens:12000,inputTokens:11000,cachedInputTokens:9000},modelContextWindow:500000}});
event('item/started',{threadId:active.threadId,turnId:active.id,item});
return;
}
if(m.method==='turn/interrupt'&&m.params.threadId.startsWith('child-')){
const target=state[m.params.threadId].turns.find(turn=>turn.id===m.params.turnId);
if(!target||target.status!=='inProgress')throw Error('wrong child turn');
target.status='interrupted';save();reply(m.id,{});
event('turn/completed',{threadId:m.params.threadId,turn:target});return;
}
if(m.method==='turn/interrupt'){active.status='interrupted';
save();
reply(m.id,{});
event('turn/completed',{threadId:active.threadId,turn:active});
return;
}
if(m.method==='turn/steer'){
const p=m.params;
if(!active||active.status!=='inProgress'||p.expectedTurnId!==active.id||p.threadId!==active.threadId){process.stdout.write(JSON.stringify({id:m.id,error:{code:-32600,message:'inactive turn'}})+'\n');return;}
const user={id:'native-'+p.clientUserMessageId,clientId:p.clientUserMessageId,type:'userMessage',content:p.input};active.items.push(user);save();reply(m.id,{turnId:active.id});event('item/completed',{threadId:active.threadId,turnId:active.id,item:user});return;
}
if(m.method==='thread/backgroundTerminals/list'){
if(fs.existsSync(path.join(process.env.CODEX_HOME,'fail-terminal-observation'))){process.stdout.write(JSON.stringify({id:m.id,error:{code:-32603,message:'observation unavailable'}})+'\n');return;}
reply(m.id,{data:(state[m.params.threadId]?.turns??[]).flatMap(turn=>turn.items.filter(i=>i.type==='commandExecution'&&i.status!=='completed').map(i=>({itemId:i.id,processId:i.processId}))),nextCursor:null});
return;
}
if(m.method==='thread/backgroundTerminals/terminate'){
if(fs.existsSync(path.join(process.env.CODEX_HOME,'fail-terminal-stop'))){process.stdout.write(JSON.stringify({id:m.id,error:{code:-32603,message:'stop unavailable'}})+'\n');return;}
const owner=state[m.params.threadId]?.turns.find(turn=>turn.items.some(i=>i.processId===m.params.processId));if(!owner)throw Error('wrong process');
const item=owner.items.find(i=>i.processId===m.params.processId);
item.status='completed';
save();
reply(m.id,{});
event('item/completed',{threadId:owner.threadId,turnId:owner.id,item});
return;
}reply(m.id,{});
});
