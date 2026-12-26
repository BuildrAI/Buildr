import { useEffect, useState } from 'react';
import { Alert, Button, Input, Modal, Select } from 'antd';
import { ArrowLeftOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { api } from '../../../api';
import { WorkbenchMarkdown } from '../components/WorkbenchMarkdown';
import { WorkMaterialsSection } from '../components/WorkMaterialsSection';
import { FormalTaskSection } from '../components/FormalTaskSection';
import { endpoint, get, problem, phase, type Goal, type Job, type Workspace } from './api';

const statuses: Record<string, string> = {
  open: '未结束',
  review: '待处理',
  active: '进行中',
  todo: '待办',
  completed: '已完成',
  abandoned: '已取消',
  all: '全部',
};
type Props = {
  goal?: Goal;
  workspaces: Workspace[];
  jobs: Job[];
  select(goal?: Goal): void;
  focus(job: Job): void;
  attach(id: string, scope: string): void;
};
export function GoalPanel({ goal, workspaces, jobs, select, focus, attach }: Props) {
  const [q, query] = useState(''),
    [status, filter] = useState('open'),
    [page, show] = useState<{ tasks: Goal[]; nextCursor?: string }>({ tasks: [] });
  const [error, fail] = useState(''),
    [tick, reload] = useState(0),
    [busy, saving] = useState(false);
  const [form, edit] = useState<{
    id?: string;
    revision?: number;
    title: string;
    expected: string;
    progress?: string;
    scope: string[];
    request: string;
  }>();
  const [closing, close] = useState<'completed' | 'abandoned'>(),
    [summary, describe] = useState('');
  const [cursor, more] = useState('');
  const [reading, setReading] = useState(false);
  const openGoal = async (id: string) => {
    setReading(true);
    try {
      select(await get<Goal>('tasks/' + id));
    } catch (e) {
      fail(problem(e));
    } finally {
      setReading(false);
    }
  };
  const names = Object.fromEntries(workspaces.map((w) => [w.id, w.name]));
  const revisionKey = jobs.map((j) => `${j.goal}:${j.phase}`).join();
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ q, status, limit: '25', ...(cursor ? { cursor } : {}) });
    const timer = setTimeout(() => {
      const signal = controller.signal;
      const request = goal
        ? get<Goal>('tasks/' + goal.id, signal).then((item) => {
            if (!signal.aborted) select(item);
          })
        : get<typeof page>('tasks?' + params, signal).then((next) => {
            if (!signal.aborted)
              show((old) =>
                cursor
                  ? { ...next, tasks: [...new Map([...old.tasks, ...next.tasks].map((row) => [row.id, row])).values()] }
                  : next,
              );
          });
      void request
        .then(() => {
          if (!signal.aborted) fail('');
        })
        .catch((e) => {
          if (!signal.aborted) fail(problem(e));
        });
    }, 100);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q, status, tick, cursor, goal?.id, revisionKey]);
  const update = async (revision: number, change: object) => {
    if (!goal) throw Error('请先选择目标。');
    const saved = (await api(endpoint + 'tasks/' + goal.id, {
      method: 'PATCH',
      body: JSON.stringify({ expectedRevision: revision, ...change }),
    })) as Goal;
    select(saved);
    fail('');
  };
  const save = async () => {
    saving(true);
    try {
      if (form) {
        const values = { title: form.title, expected: form.expected, workspaceIds: form.scope };
        if (form.id && form.id === goal?.id) await update(form.revision!, { ...values, progress: form.progress });
        else if (!form.id)
          select(
            (await api(endpoint + 'tasks', {
              method: 'POST',
              body: JSON.stringify({ ...values, requestId: form.request }),
            })) as Goal,
          );
        else throw Error('已离开原目标，未保存。');
      } else if (goal && closing) await update(goal.revision, { status: closing, result: { summary } });
      edit(undefined);
      close(undefined);
      fail('');
    } catch (e) {
      fail(problem(e));
    } finally {
      saving(false);
    }
  };
  return (
    <section className="bot-goals" aria-label="目标工作台">
      <div className="bot-line">
        {goal ? (
          <Button
            type="text"
            icon={<ArrowLeftOutlined />}
            onClick={() => {
              select();
              more('');
            }}
          >
            全部目标
          </Button>
        ) : (
          <>
            <Input
              type="search"
              aria-label="搜索目标"
              placeholder="搜索标题或预期"
              value={q}
              onChange={(e) => {
                query(e.target.value);
                more('');
              }}
              allowClear
            />
            <Select
              aria-label="目标状态"
              value={status}
              onChange={(v) => {
                filter(v);
                more('');
              }}
              options={Object.entries(statuses).map(([value, label]) => ({ value, label }))}
            />
          </>
        )}
        <Button
          type="text"
          aria-label="刷新目标"
          icon={<ReloadOutlined />}
          onClick={() => {
            more('');
            reload(tick + 1);
          }}
        />
        {!goal && (
          <Button
            aria-label="新建目标"
            icon={<PlusOutlined />}
            onClick={() => edit({ title: '', expected: '', scope: [], request: crypto.randomUUID() })}
          />
        )}
      </div>
      {error && !form && !closing && <Alert type="warning" message={error} />}
      {!goal ? (
        <>
          {page.tasks.map((item) => (
            <button
              type="button"
              className="bot-row"
              key={item.id}
              disabled={reading}
              onClick={() => void openGoal(item.id)}
            >
              <b>{item.title}</b>
              <small>
                {statuses[item.status]} · {item.workspaceIds?.map((id) => names[id] || id).join('、') || '未指定工作空间'}
              </small>
              <span>{item.attention?.reason || item.expected}</span>
            </button>
          ))}
          {!page.tasks.length && <p className="bot-muted">没有匹配的目标。可以直接告诉助手想完成什么。</p>}
          {page.nextCursor && <Button onClick={() => more(page.nextCursor!)}>更多目标</Button>}
        </>
      ) : (
        <>
          <h3>{goal.title}</h3>
          <small>
            {statuses[goal.status]} · {goal.workspaceIds?.map((id) => names[id] || id).join('、') || '未指定工作空间'}
          </small>
          {goal.attention && <Alert message={goal.attention.reason} type="info" />}
          {(
            [
              ['预期结果', goal.expected],
              ['进展', goal.progress],
              ['下一步', goal.nextStep],
              ['结论', goal.result?.summary],
            ] as const
          ).map(
            ([label, value]) =>
              value && (
                <div key={label}>
                  <h4>{label}</h4>
                  <WorkbenchMarkdown text={value} />
                </div>
              ),
          )}
          {['todo', 'active'].includes(goal.status) && (
            <div className="bot-line">
              <Button
                onClick={() =>
                  edit({
                    id: goal.id,
                    revision: goal.revision,
                    title: goal.title,
                    expected: goal.expected,
                    progress: goal.progress,
                    scope: goal.workspaceIds || [],
                    request: crypto.randomUUID(),
                  })
                }
              >
                编辑目标
              </Button>
              {goal.status === 'active' && (
                <Button
                  onClick={() => {
                    describe('');
                    close('completed');
                  }}
                >
                  验收完成
                </Button>
              )}
              <Button
                type="text"
                onClick={() => {
                  describe('');
                  close('abandoned');
                }}
              >
                取消目标
              </Button>
            </div>
          )}
          <h4>执行任务</h4>
          {jobs
            .filter((j) => j.goal === goal.id)
            .map((j) => (
              <button className="bot-row" key={j.id} onClick={() => focus(j)}>
                <b>{j.title}</b>
                <small>
                  {phase(j)} · {names[j.scope] || j.scope}
                </small>
              </button>
            ))}
          <WorkMaterialsSection
            key={`materials:${goal.id}`}
            taskUrl={endpoint + 'tasks/' + goal.id}
            links={goal.links}
            materials={goal.materials}
            taskWorkspaceIds={goal.workspaceIds}
            workspaceNames={names}
            revision={goal.revision}
            onUpdate={update}
          />
          {goal.materials?.map((m) => (
            <Button type="link" key={m.id} onClick={() => attach(m.id, m.workspaceId)}>
              随下一条转交：{m.label}
            </Button>
          ))}
          <FormalTaskSection key={`tasks:${goal.id}`} tasks={goal.formalTasks} revision={goal.revision} onUpdate={update} />
        </>
      )}
      <Modal
        title={form ? (form.id ? '编辑目标' : '新建目标') : closing === 'completed' ? '验收完成' : '取消目标'}
        open={!!form || !!closing}
        okText="保存"
        cancelText="返回"
        confirmLoading={busy}
        onOk={save}
        onCancel={() => {
          edit(undefined);
          close(undefined);
          fail('');
        }}
      >
        {form ? (
          <div className="bot-form">
            <Input
              placeholder="目标标题"
              aria-label="目标标题"
              maxLength={160}
              value={form.title}
              onChange={(e) => edit({ ...form, title: e.target.value })}
            />
            <Input.TextArea
              placeholder="预期结果"
              aria-label="目标预期"
              rows={4}
              value={form.expected}
              onChange={(e) => edit({ ...form, expected: e.target.value })}
            />
            {form.id && (
              <Input.TextArea
                placeholder="进展"
                aria-label="目标进展"
                rows={3}
                value={form.progress}
                onChange={(e) => edit({ ...form, progress: e.target.value })}
              />
            )}
            <Select
              mode="multiple"
              placeholder="关联工作空间"
              value={form.scope}
              onChange={(scope) => edit({ ...form, scope })}
              options={workspaces.map((w) => ({ label: w.name, value: w.id }))}
            />
          </div>
        ) : (
          <>
            <p>只更新目标记录，不停止现有执行或清理资源。</p>
            <Input.TextArea
              placeholder="完成结论或取消原因"
              rows={4}
              value={summary}
              onChange={(e) => describe(e.target.value)}
            />
          </>
        )}
        {error && <Alert type="error" message={error} />}
      </Modal>
    </section>
  );
}
