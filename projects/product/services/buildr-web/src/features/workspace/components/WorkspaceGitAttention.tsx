import { useEffect, useState } from 'react';
import { Alert, Button, Space } from 'antd';
import { Link } from 'react-router-dom';
import { workspaceHref } from '../../../lib/labels';
import { codeApi, type CodeGitAttention } from '../../code/api/code-api';
import { subscribeSourceControlChanges } from '../../code/source-control-events';

function reason(item: CodeGitAttention['items'][number]) {
  switch (item.kind) {
    case 'operation': return [...item.operations, ...(item.conflictCount ? [`${item.conflictCount} 个索引冲突`] : [])].join(' · ');
    case 'diverged': return `与上游分叉 · 领先 ${item.ahead}，落后 ${item.behind}`;
    case 'ahead': return `${item.ahead} 个提交待同步`;
    case 'no-upstream': return '本机提交待确认去向 · 未设置上游';
    case 'unknown': return '本机提交待核对 · 上游状态未知';
  }
}

export function WorkspaceGitAttention({workspaceId, active}: {workspaceId: string; active: boolean}) {
  const [reading, setReading] = useState<{workspaceId: string; result?: CodeGitAttention; failed?: boolean}>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let inFlight = false;
    const read = async () => {
      if (inFlight || controller.signal.aborted || document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        const result = await codeApi.gitAttention(workspaceId, controller.signal);
        if (!controller.signal.aborted) setReading({workspaceId, result});
      } catch {
        if (!controller.signal.aborted) setReading(prior => ({ workspaceId, result: prior?.workspaceId === workspaceId ? prior.result : undefined, failed: true }));
      } finally { inFlight = false; }
    };
    void read();
    const timer = window.setInterval(read, 20000);
    const unsubscribe = subscribeSourceControlChanges(notice => { if (notice.workspaceId === workspaceId) void read(); });
    document.addEventListener('visibilitychange', read);
    window.addEventListener('focus', read);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      unsubscribe();
      document.removeEventListener('visibilitychange', read);
      window.removeEventListener('focus', read);
    };
  }, [workspaceId, active, refresh]);

  const current = reading?.workspaceId === workspaceId ? reading : undefined;
  if (!current?.result?.items.length && !current?.result?.incomplete && !current?.failed) return null;
  const items = current.result?.items || [];
  return <Alert showIcon type={items.some(item => item.kind === 'operation' || item.kind === 'diverged') ? 'warning' : 'info'}
    message={items.length ? 'Git 待处理' : 'Git 状态尚未完整读取'}
    action={(current.failed || current.result?.incomplete) && <Button size="small" onClick={() => setRefresh(value => value + 1)}>重读</Button>}
    description={<Space direction="vertical" size={4}>
      {items.map(item => {
        const query = new URLSearchParams({ repositoryId:item.repositoryId, worktreeId:item.worktreeId });
        return <div key={item.repositoryId + ':' + item.worktreeId}>
          <Link to={workspaceHref(workspaceId, '/code/source-control?' + query)} title={item.location}>{item.repositoryName} · {item.branch || item.location}</Link>
          {'　'}{reason(item)}
          {item.conflicts.length > 0 && <div className="mono">{item.conflicts.join('、')}</div>}
        </div>;
      })}
      {current.failed && <span>本次读取失败，先前结果待核对。</span>}
      {current.result?.incomplete && <Link to={workspaceHref(workspaceId, '/code/source-control')}>在源代码管理查看其他工作树</Link>}
    </Space>} />;
}
