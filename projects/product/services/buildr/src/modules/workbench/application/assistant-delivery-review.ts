import type {Host} from './assistant-goal-loop.ts';
import {choice,generate,requireThat,modelBudget,directoryBytes,type Job} from './assistant-contract.ts';
import {checkpointTurn} from './bot-turn-checkpoint.ts';
import {boundCompletion,coversGoal} from './assistant-lifecycle.ts';
import {jsonResult} from './assistant-planner.ts';
import {messageFacts} from './assistant-window.ts';
import {deliveryMaterials} from './assistant-delivery-materials.ts';

// This capability only records a pending delivery. No dispatch, publication,
// approval or user-visible generation is available on this path.
export async function assessDelivery(host:Host,job:Job,peers:Job[],stamp:number,current:()=>Promise<boolean>) {
  const {store,goals,port}=host;
  const permit=job.replyRecovery!;
  const deadline=performance.now()+240000;
  const goal=goals.read(job.goal);
  const revision=permit.revision;
  const progression=[...new Set(peers.map(p=>p.scope))].map(scope=>({scope,...goals.readProgression(scope)}));
  const unchanged=async()=>await current() && progression.every(p=>goals.readProgression(p.scope).revision===p.revision);
  const reports=store.reportHistory(goal.id,peers.map(p=>p.id));
  const tasks=peers.map(p=>{
    const r=store.receipt(p,p.run!);
    const published=reports.find(h=>h.task===p.id && h.conversation===p.conversation && h.run===p.run);
    requireThat(boundCompletion(p,r) && r.final.trim() && published && published.message.id===p.lastReport?.messageId &&
      !p.taskDelivery && !p.management && !p.deliveryCheck && !p.requests.length &&
      (p.id===job.id || (p.phase==='delivered' && p.checkedRun===p.run)) &&
      (!p.verifier || peers.some(v=>v.verifies?.task===p.id && v.verifies.run===p.run && v.review &&
        v.binding?.selection.model===p.verifier!.selection.model && v.binding?.selection.identity===p.verifier!.selection.identity)),
      '缺少有效的已汇报执行依据。',409);
    return {task:p.id,run:r.run,scope:p.scope,assignment:p.assignment,readOnly:p.review,
      direct:p.direct,interventions:p.interventions,verifies:p.verifies,
      receipt:{run:r.run,status:r.status,final:r.final,sources:r.sources,receivedAt:r.receivedAt,files:r.files}};
  });
  const sources=[...new Set(peers.flatMap(p=>p.sources))];
  const messages=store.events(sources).sort((a,b)=>a.at-b.at);
  const records=store.instructionEvents(goal.id);
  const instructions=records.map(m=>m.text);
  const requirements=[...instructions,...messages.map(m=>m.text)];
  const extra=records.filter(t=>!messages.some(m=>m.id===t.id && m.text===t.text)).map(messageFacts);
  const keys=['expected',...messages.map((_,i)=>'m'+i),...extra.map((_,i)=>'i'+i),
    ...tasks.map((_,i)=>'t'+i),...progression.map((_,i)=>'p'+i)];
  requireThat(!goal.delivery && goal.revision===revision && goal.status==='active' && !goal.attention &&
    messages.length===sources.length && messages.length>0 && messages.every(m=>m.role==='user') && await unchanged(),'目标依据已更新。',409);
  const publishedRuns=new Set(reports.map(h=>JSON.stringify([h.task,h.conversation,h.run])));
  const prior=store.receipts(peers.map(p=>p.id),{goal:goal.id}).filter(r=>r.goal===goal.id &&
    publishedRuns.has(JSON.stringify([r.task,r.conversation,r.run])) &&
    peers.some(p=>p.id===r.task && p.scope===r.scope && p.conversation===r.conversation && p.run!==r.run));
  if(prior.length)keys.push('verification');
  const evidence={source:'delivery_review',goalId:goal.id,revision,goal:goal.title,expected:goal.expected,
    progress:goal.progress,nextStep:goal.nextStep,formalTasks:goal.formalTasks,progression,
    original:messages.map(m=>({...messageFacts(m),reviewOnly:m.reviewOnly})),instructions:extra,tasks,
    history:prior.map(({task,run,status,assignment,receivedAt,sources},index)=>({index,task,run,status,assignment,receivedAt,sources})),
    priorReview:peers.flatMap(p=>p.reviewCheckpoint?[{task:p.id,...p.reviewCheckpoint,historicalOnly:true,
      sameRun:p.reviewCheckpoint.run===p.run,sameRevision:p.reviewCheckpoint.revision===revision}]:[]),
    coverageKeys:keys};
  const pick=permit.model ? {...job.assistant,model:permit.model} : store.currentAssistant(job.assistant);
  const model=choice((await port.catalog()).models,pick,true);
  const spaces=
    [...new Set([...(goal.workspaceIds??[]),...peers.map(p=>p.scope),...(goal.formalTasks??[]).map(t=>t.workspaceId),
      ...peers.flatMap(p=>p.links.map(t=>t.workspaceId))])];
  const workspaceDirectory=port.workspaceDirectory && Object.fromEntries(Object.entries(port.workspaceDirectory).filter(([id])=>spaces.includes(id)));
  const materials=deliveryMaterials(evidence,prior,reports,workspaceDirectory,spaces,
    modelBudget(model)-directoryBytes({...port,workspaceDirectory}));
  const scoped={...port,workspaceDirectory:materials.directory};
  const attempt=crypto.randomUUID();
  let turn=0;
  const ask=async({prompt,append,full}:{prompt:string;append?:number;full?:boolean})=>{
    const remaining=Math.floor(deadline-performance.now());
    requireThat(remaining>0,'本次复核已达到累计时限。',409);
    const parent=attempt+':'+(turn-1);
    const checkpointId=attempt+':'+turn++;
    const response=await generate(checkpointTurn(scoped,store,job,stamp,'decision',permit.roster),
      model,pick,'decision',prompt,undefined,job.goal,'check',{incremental:true,recheck:true,remaining,
        checkpointId,...(append && {previousCheckpoint:parent,append,lookup:true}),
        fullEvidence:full,receipt:{goal:goal.id,task:job.id,run:job.run}});
    return jsonResult(response.raw);
  };
  let decision=await ask({prompt:materials.first,full:materials.full});
  while(decision && (decision.readReview!==undefined || decision.read!==undefined)){
    requireThat(await unchanged(),'补读期间资料已变化。',409);
    decision=await ask(materials.next(decision));
  }
  requireThat(await unchanged(),'核对期间资料已变化。',409);
  // Persist the model's own finding with immutable source identities. This is
  // historical context only, never a new approval or an execution receipt.
  const checkpoint=(verdict:string,summary:string,coverage:NonNullable<Job['reviewCheckpoint']>['coverage'])=>({
    verdict,summary,run:permit.run,revision,sources,coverage:coverage.map(({key,status,basis})=>({key,status,basis})),
    evidence:{messages:messages.map(m=>m.id),instructions:extra.map(m=>m.id),
      tasks:tasks.map(t=>[t.task,t.run]),progression:progression.map(p=>[p.scope,p.revision])},
  });
  const note={role:'notice' as const,text:'',task:job.id,goal:goal.id};
  if (typeof decision?.hold==='string' && decision.hold.trim()) {
    store.settle(stamp,peers,[{...job,phase:'delivered',checkedRun:job.run,replyRecovery:undefined,
      reviewCheckpoint:checkpoint('hold',decision.hold.trim(),[]),
      detail:decision.hold.trim().slice(0,1200)}],note);
    return;
  }
  requireThat(decision?.ready===true && Object.keys(decision).every(k=>['ready','coverage','deliveryConditions'].includes(k)) &&
    coversGoal(keys,decision.coverage) && decision.coverage.every((c:{key:string;status:string})=>
      (!c.key.startsWith('t') && !c.key.startsWith('p') && c.key!=='verification') || c.status==='met'),'交付要求未全部核实。',409);
  const plan=goals.deliveryEvidence.snapshot(goal,peers,requirements,progression,decision.deliveryConditions);
  const changes:Job[]=peers.map(p=>({...p,replyRecovery:undefined,phase:'delivered',delivery:'ready',
    reviewCheckpoint:p.id===job.id ? checkpoint('ready',job.goalSummary ?? '',decision.coverage) : p.reviewCheckpoint,
    checkedRun:p.run,closeout:'recorded',detail:p.id===job.id ? job.goalSummary : p.detail}));
  store.settle(stamp,peers,changes,note,()=>{
    requireThat(progression.every(p=>goals.readProgression(p.scope).revision===p.revision),'交付条件已变化。',409);
    const saved=goals.reviewedDelivery(goal.id,revision,{plan,
      releaseJobs:peers.map(({id,version,run,request})=>({id,version,run,request})),summary:job.goalSummary || goal.progress || goal.title,
      source:job.lastReport!.messageId});
    for (const p of changes) p.goalRevision=p.closedRevision=saved.revision;
  });
}
