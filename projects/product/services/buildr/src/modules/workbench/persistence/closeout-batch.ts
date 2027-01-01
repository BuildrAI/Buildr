import type { DatabaseSync } from 'node:sqlite';
import type { Event, Job } from '../domain/assistant.ts';

export type CloseoutBatch = {manager?:string;source:string;quote:string;targets:{goal:string;title:string;tasks:string[]}[];retained:string[]};
// Only unfinished batches need an index. The final notice is the durable result.
export function collectCloseouts(db:DatabaseSync, append:(db:DatabaseSync,event:Partial<Event>&{text:string})=>unknown) {
  for(const row of db.prepare('SELECT body FROM pending_closeouts').all()) {
    const batch:CloseoutBatch=JSON.parse(String(row.body));
    const read=db.prepare('SELECT body FROM jobs WHERE id=?');
    const results=batch.targets.map(({goal,title,tasks})=>{
      const jobs=tasks.map(id=>JSON.parse(String(read.get(id)?.body??'null')) as Job|null);
      const label=`「${title}」`;
      if(jobs.some(j=>!j || j.goal!==goal || !j.sources.includes(batch.source) || (j.lifecycle && j.lifecycle.id!==batch.source)))return label+'工作已变化，保留原结果';
      const peers=jobs as Job[];
      if(peers.every(j=>j.archived))return label+'已完成';
      if(peers.some(j=>j.cancelled || j.paused || j.replacedBy))return label+'已停止、暂停或更换任务，未统一收尾';
      if(peers.some(j=>j.phase==='blocked'||j.phase==='unknown'||j.closeout==='manual')){
        // A previous review may still be present on a reused job. Only carry a
        // reason tied to this manager's hidden response and the checked run.
        const blocked=peers.find(j=>j.phase==='blocked' && !j.lifecycle && j.run && j.checkedRun===j.run &&
          j.sources.at(-1)===batch.source && j.summaryMessage && j.goalSummary);
        if(batch.manager && blocked?.summaryMessage) {
          const event=JSON.parse(String(db.prepare('SELECT body FROM messages WHERE id=?').get(blocked.summaryMessage)?.body??'null')) as Event|null;
          if(event?.visible===false && event.quoteId===batch.source && event.task && tasks.includes(event.task))
            return label+'收尾受阻，需核对：'+blocked.goalSummary!.slice(0,500);
        }
        return label+'收尾受阻，需核对';
      }
      if(peers.some(j=>j.lifecycle || j.phase!=='delivered'||j.closeout!=='recorded'))return;
      if(peers.some(j=>j.delivery==='ready'))return label+'待交付';
      return label+(peers.some(j=>j.delivery)?'已交付，保留目标':'已交付，待验收');
    });
    if(results.includes(undefined))continue;
    const lines=[...results,...batch.retained];
    append(db,{id:`closeout:${batch.source}`,role:'notice',visible:!batch.manager,confirmation:!batch.manager,task:batch.manager,quoteId:batch.source,quote:batch.quote,
      text:`本次核对 ${lines.length} 个目标：${lines.join('；')}。`});
    db.prepare('DELETE FROM pending_closeouts WHERE source=?').run(batch.source);
  }
}
