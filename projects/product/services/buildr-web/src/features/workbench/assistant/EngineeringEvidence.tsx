import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from 'antd';
import { api, type ApiClient } from '../../../api';
import { taskStatusLabel } from '../../../lib/taskLabels';
import { workspaceHref } from '../../../lib/labels';
import { codeApi } from '../../code/api/code-api';
import { createTaskClient } from '../../task/api/task-api';
import { createTaskProfessionalClient } from '../../task/api/task-professional-api';
import { reviewSummary, verificationSummary } from '../../task/components/taskWorkContent';
import type { TaskWorkContextsResponse } from '../../../../build/generated/workbench-dto';
import { problem } from './api';

/** Never let the active page's workspace substitute for a linked task's owner. */
export function EngineeringEvidence({ workspaceId, taskId, name }: { workspaceId: string; taskId: string; name: string }) {
  const [facts, set] = useState<Record<string, string>>({}),
    [revision, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController(),
      signal = controller.signal;
    const scoped: ApiClient = (route, options) => {
      if (!route.startsWith('/api/v1/tasks')) throw Error('只允许读取指定空间的任务。');
      return api(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}` + route.slice('/api/v1'.length), options);
    };
    const tasks = createTaskClient(scoped),
      professional = createTaskProfessionalClient(scoped);
    set({});
    function read(label: string, load: () => Promise<string>) {
      void load()
        .catch(problem)
        .then((value) => {
          if (!signal.aborted) set((old) => ({ ...old, [label]: value }));
        });
    }
    read('空间任务', async () => {
      const { record } = await tasks.detail(taskId, { signal });
      return `${record.title} · ${taskStatusLabel(record.status)}${record.result ? ' · ' + record.result.summary : ''}`;
    });
    read('进展', async () => {
      const result = (await scoped('/api/v1/tasks/work-contexts?' + new URLSearchParams({ ids: taskId }), {
        signal,
      })) as TaskWorkContextsResponse;
      const item = result.items.find((i) => i.taskId === taskId)?.context;
      return item ? [item.progress, item.nextStep].filter(Boolean).join(' · ') : '暂无工作摘要';
    });
    read('资料', async () => {
      const info = await tasks.materials(taskId, { signal });
      return (
        info.documents
          .map((d) => `${d.role === 'delivery' ? '交付 · ' : ''}${d.title}${d.exists ? '' : '（不可用）'}`)
          .join('、') || '暂无登记资料'
      );
    });
    read('工作树', async () => {
      const info = await codeApi.repositories(workspaceId, taskId, signal);
      return (
        info.worktrees
          .filter((t) => t.taskId === taskId)
          .map((t) => `${t.branch || t.path}${t.available ? '' : '（不可用）'}`)
          .join('、') || '未发现绑定的工作树'
      );
    });
    read('代码', async () => {
      const info = await tasks.commits(taskId, { signal });
      return `${info.commits.length} 次任务提交${info.status === 'partial' ? '（部分记录）' : ''}${info.commits[0] ? ' · ' + info.commits[0].subject : ''}`;
    });
    read('审查', async () => {
      const { slots } = await professional.reviews(taskId, { signal });
      return `方案：${reviewSummary(slots.planning)} · 实现：${reviewSummary(slots.completion)}`;
    });
    read('验证', async () => verificationSummary(await professional.verification(taskId, { signal })));
    return () => controller.abort();
  }, [workspaceId, taskId, revision]);
  return (
    <section className="bot-evidence">
      <div className="bot-line">
        <Link to={workspaceHref(workspaceId, '/tasks/' + encodeURIComponent(taskId))}>
          {name} / {taskId} ↗
        </Link>
        <Button type="text" size="small" onClick={() => refresh((v) => v + 1)}>
          刷新证据
        </Button>
      </div>
      <dl>
        {['空间任务', '进展', '资料', '工作树', '代码', '审查', '验证'].map((k) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{facts[k] || '读取中…'}</dd>
          </div>
        ))}
      </dl>
      <small>以上为原任务记录，当前成果及交付范围请在空间任务中核对。</small>
    </section>
  );
}
