import type { AssistantStore } from '../persistence/assistant-store.ts';
import type { CloseoutBatch } from '../persistence/closeout-batch.ts';
import { diagnostic, requireThat, type Goals, type Job, type Event } from './assistant-contract.ts';
import { buildLifecycleUpdates, validateGoalLifecycle } from './assistant-lifecycle.ts';

export function managementSnapshot(store:AssistantStore, goals:Goals, scopes:string[]) {
  const jobs = store.jobs().filter(j=>!j.archived && !j.cancelled && !j.replacedBy);
  const rows = [];
  let cursor:string|undefined;
  do {
    const page = goals.list({status:'open',limit:100,cursor});
    for (const item of page.tasks) {
      const g = goals.read(item.id);
      if (!g.workspaceIds?.length || !g.workspaceIds.every(id=>scopes.includes(id))) continue;
      const peers = jobs.filter(j=>j.goal===g.id);
      if (!peers.every(j=>g.workspaceIds!.includes(j.scope))) continue;
      rows.push({index:rows.length,id:g.id,revision:g.revision,title:g.title,expected:g.expected,
        attention:g.attention,reviewableDecision:g.attention?.kind==='decision' && goals.reviewableDecision(g.id,g.revision),delivery:g.delivery,progress:g.progress?.slice(-900),instructions:store.instructions(g.id),
        tasks:peers.map(j=>{
          const receipt=j.run ? store.receipt(j,j.run) : undefined;
          return {id:j.id,version:j.version,run:j.run,title:j.title,phase:j.phase,
            goalRevision:j.goalRevision,receiptStatus:receipt?.status,pendingRequests:j.requests.length,
            dispatchUnconfirmed:!!j.priorRequest,priorReview:j.goalSummary?.slice(-500),receipt:receipt?.final.slice(-1200)};
        })});
    }
    cursor=page.nextCursor??undefined;
  } while(cursor);
  return rows;
}

export function prepareCloseouts(store:AssistantStore, goals:Goals, scopes:string[], manager:Job, event:Event, results:unknown) {
  const request = manager.management!;
  const batch:CloseoutBatch={source:event.id,quote:event.text.slice(0,160),manager:manager.id,targets:[],retained:[]};
  const updates:Job[]=[];
  const jobs=store.jobs().filter(j=>!j.archived&&!j.cancelled&&!j.replacedBy);
  requireThat(Array.isArray(results) && results.length===request.rows.length && results.every((r,i)=>
    r?.index===i && ['archive','report','verify'].includes(r.action) && typeof r.reason==='string' && r.reason.trim()),'管理回执缺项或顺序不符，未提交归档。');
  for (const [index,row] of request.rows.entries()) {
    const label=`「${row.title}」`;
    const result=results[index];
    if(result.action==='report') { batch.retained.push(label+result.reason.slice(0,400)); continue; }
    try {
      const goal=goals.read(row.id);
      const peers=jobs.filter(j=>j.goal===row.id);
      requireThat(goal.id!==manager.goal && goal.revision===row.revision && goal.workspaceIds?.length &&
        goal.workspaceIds.every(id=>scopes.includes(id)&&event.input?.scopes.includes(id)) &&
        peers.length===row.tasks.length && peers.every(j=>row.tasks.some(t=>t.id===j.id&&t.version===j.version&&t.run===j.run)), '目标范围或版本已变化');
      const verify=result.action==='verify';
      const internal=goal.attention?.kind==='decision';
      requireThat(goal.delivery!=='keep' && (!internal || (verify && result.internalOnly===true &&
        goals.reviewableDecision(goal.id,row.revision))), '明确保留或仍需决定');
      validateGoalLifecycle({goal,peers,mode:'archive',expectedGoalRevision:row.revision,userRequested:true,allowedPhases:['delivered','blocked']});
      requireThat(peers.length && peers.every(j=>j.run && store.receipt(j,j.run)?.status==='completed'), '缺少完成回执');
      const pending=buildLifecycleUpdates({lifecycleId:event.id,mode:'archive',goal,peers,sent:[],userRequested:true,appendSources:[event.id]});
      if(verify) for(const job of pending) {
        job.lifecycle!.evidenceGap=result.reason.trim().slice(0,600);
        if(internal) job.lifecycle!.internalReview=row.revision;
      }
      updates.push(...pending);
      batch.targets.push({goal:goal.id,title:goal.title,tasks:peers.map(j=>j.id)});
    } catch(error) { batch.retained.push(label+'未归档：'+diagnostic(error)); }
  }
  return {batch,updates};
}
