import { Button } from 'antd';
import { HarnessRequestCard } from '../../../../../buildr-harness-web/src/conversation';
import { WorkbenchMarkdown } from '../components/WorkbenchMarkdown';
import { phase, type Job } from './api';
import { conclusion, report } from './job-reading';

export function JobOverview({ job, live, busy, reply, evidence, resume }: {
  job: Job; live?: string; busy: boolean; reply(id: string, answer: unknown): void;
  evidence(): void; resume(): void;
}) {
  const detail = report(job, phase(job));
  const pending = !job.archived && !job.cancelled && job.requests.length > 0;
  const delivered = job.phase === 'delivered';
  const lead = job.result && conclusion(job.result);
  const showDetail = detail && detail !== job.result?.trim() && detail !== live && !job.requests.some(r => r.title === detail);
  return <>
    {pending && <section className="job-pending">
      <div className="job-heading"><h3>待处理 · {job.requests.length}</h3>
        <Button size="small" type="link" onClick={evidence}>详情与证据</Button>
      </div>
      {job.requests.map(request => <HarnessRequestCard key={request.id} request={request} provider={job.connection}
        busy={busy || !!job.stopping} onReply={answer => reply(request.id, answer)} />)}
    </section>}
    {(!pending || showDetail || live || delivered || job.executionCompleted) && <section>
      <div className="job-heading"><h3>{delivered ? '交付结果' : job.executionCompleted ? '执行已结束' : job.archived ? '任务记录' : '当前进展'}</h3>
        {!pending && <Button size="small" type="link" onClick={evidence}>详情与证据{job.links.length ? ` · ${job.links.length}` : ''}</Button>}
      </div>
      {delivered ? <small>执行方已交付，不代表已验收。</small> : job.executionCompleted && <small>执行结束不代表已交付或验收。</small>}
      {lead && job.result && job.result.indexOf(lead) > 120 && <WorkbenchMarkdown text={lead} />}
      {showDetail && <WorkbenchMarkdown text={detail} maxHeight={job.result ? 120 : undefined} />}
      {live && <WorkbenchMarkdown text={live} />}
      {!detail && !live && !job.result && !pending && <p className="bot-muted">{job.archived ? '没有保存执行回报。' : '暂无进展回报。'}</p>}
    </section>}
    {job.result && <section><h3>执行方原始答复</h3><WorkbenchMarkdown text={job.result} /></section>}
    {!job.conversation && <p className="bot-muted">该任务暂未绑定执行对话。</p>}
    {job.conversation && !job.archived && !job.cancelled && !job.stopping && <div className="job-resume">
      <Button size="small" disabled={busy} onClick={resume}>请助手续办</Button><small>回到助手填写要求，不会自动发送。</small>
    </div>}
  </>;
}
