import { useEffect, useState } from 'react';
import { Alert, Button, Input, Popconfirm, Select } from 'antd';
import { ModalShell } from '../../../components/ModalShell';
import { botLabel } from '../assistant/BotPicker';
import { problem } from '../assistant/api';
import {
  days,
  frequencies,
  label,
  post,
  read,
  rule,
  statuses,
  url,
  when,
  type Index,
  type Model,
  type Plan,
  type Run,
  type Schedule,
} from './plan-api';

const globalHint = '结果保存在计划详情的「最近运行」中，目前不会主动通知你。';
const audit = '根目录 npm-audit.json 的依赖告警摘要（不联网）';
const tasks = '开放任务的名称与状态（最多 100 条）';
const options = (items: Record<string, string>) => Object.entries(items).map(([value, label]) => ({ value, label }));
function localValue(time?: number) {
  if (!time) return '';
  const date = new Date(time);
  return new Date(time - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function fresh(owner: string | undefined, zone: string): Plan {
  return {
    id: crypto.randomUUID(),
    version: 0,
    owner: owner ?? null,
    zone,
    status: 'enabled',
    name: '',
    instruction: '',
    next: null,
    mode: 'due',
    schedule: { kind: 'once', at: Math.ceil((Date.now() + 3600000) / 60000) * 60000 },
    source: 'tasks',
    notify: 'always',
  };
}
export type OpenPlan = { plan?: Plan; edit: boolean };
export function PlanDrawer({
  owner,
  index,
  initial,
  close,
  changed,
}: {
  owner?: string;
  index: Index;
  initial: OpenPlan;
  close(): void;
  changed(plan: Plan): void;
}) {
  const path = url(owner);
  const [draft, set] = useState(() => initial.plan ?? fresh(owner, index.zone));
  const [edit, editing] = useState(initial.edit);
  const [original, save] = useState(initial.plan);
  const [busy, working] = useState(false),
    [error, fail] = useState('');
  const [models, choices] = useState<Model[]>([]),
    [modelIssue, issue] = useState('');
  const [runs, history] = useState<Run[]>();
  const [preview, show] = useState<{ next?: number; error?: string }>({});
  const update = (fields: Partial<Plan>) => set((old) => ({ ...old, ...fields }));
  const schedule = draft.schedule;
  const time = (fields: Partial<Schedule>) => {
    show({});
    update({ schedule: { ...schedule, ...fields } });
  };
  useEffect(() => {
    if (!edit || draft.mode !== 'read') return;
    const controller = new AbortController();
    issue('');
    read<Model[]>(path + '?models', controller.signal)
      .then((items) => {
        choices(items);
        if (!items.length) issue('暂无可用的无工具模型，请先在设置中配置。');
      })
      .catch((e) => {
        if (!controller.signal.aborted) issue(problem(e));
      });
    return () => controller.abort();
  }, [edit, draft.mode, path]);
  useEffect(() => {
    if (!edit) return;
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        post<{ next: number }>(path, { action: 'preview', id: original?.id, schedule }, controller.signal)
          .then((p) => {
            if (!controller.signal.aborted) show(p);
          })
          .catch((e) => {
            if (!controller.signal.aborted) show({ error: problem(e) });
          }),
      160,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [edit, schedule, original?.id, path]);
  useEffect(() => {
    if (edit || busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const data = await read<{ plan: Plan; runs: Run[] }>(`${path}?id=${draft.id}`, controller.signal);
        if (controller.signal.aborted) return;
        set(data.plan);
        save(data.plan);
        history(data.runs);
      } catch (e) {
        if (!controller.signal.aborted) fail(problem(e));
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 4000);
    }
    void refresh();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [path, draft.id, edit, busy]);
  async function submit(action: string) {
    working(true);
    fail('');
    try {
      const body = edit
        ? { ...draft, last: undefined, action }
        : { id: draft.id, version: draft.version, action, confirm: action === 'end' };
      const plan = await post<Plan>(path, body);
      changed(plan);
      save(plan);
      set(plan);
      editing(false);
      if (edit) close();
    } catch (e) {
      fail(problem(e) + ' 如结果不确定，请先关闭并刷新核对。');
    } finally {
      working(false);
    }
  }
  const cancel = () => {
    if (edit && original) {
      set(original);
      editing(false);
      fail('');
    } else close();
  };
  const mutable = draft.status !== 'ended';
  const footer = edit ? (
    <>
      <Button onClick={cancel} disabled={busy}>
        取消
      </Button>
      <Button
        type="primary"
        loading={busy}
        disabled={
          !preview.next ||
          !draft.name.trim() ||
          !draft.instruction.trim() ||
          (draft.mode === 'read' &&
            (!draft.scope ||
              !models.some((m) => m.model === draft.model?.model && m.identity === draft.model.identity)))
        }
        onClick={() => submit(original ? 'edit' : 'create')}
      >
        {original ? '保存修改' : '创建并启用'}
      </Button>
    </>
  ) : mutable ? (
    <>
      <Popconfirm
        title="结束计划？"
        description="不再安排新轮次，保留历史和在途工作。"
        okText="结束计划"
        cancelText="取消"
        onConfirm={() => submit('end')}
      >
        <Button className="plans-footer-leading" danger type="text" disabled={busy}>
          结束
        </Button>
      </Popconfirm>
      <Button disabled={busy} onClick={() => submit(draft.status === 'paused' ? 'resume' : 'pause')}>
        {draft.status === 'paused' ? '恢复' : '暂停'}
      </Button>
      <Button disabled={busy || runs?.some((r) => r.state === 'running')} onClick={() => submit('run')}>
        立即执行一次
      </Button>
      <Button
        type="primary"
        disabled={busy}
        onClick={() => {
          show({});
          editing(true);
        }}
      >
        编辑计划
      </Button>
    </>
  ) : (
    <Button onClick={close}>关闭</Button>
  );
  return (
    <ModalShell
      open
      width="min(640px, calc(100vw - 32px))"
      title={edit ? (original ? '编辑计划' : '新建计划') : '计划详情'}
      sub={original ? (original.owner ? botLabel(original.owner) : '全局') : undefined}
      onClose={close}
      closeDisabled={busy}
      keyboard={!busy}
      maskClosable={!busy}
      rootClassName="plan-modal"
      footer={<div className="plans-footer">{footer}</div>}
    >
      <div className="plans-form">
        {!draft.owner && <Alert type="info" showIcon message={globalHint} />}
        {error && <Alert type="error" message={error} />}
        {edit ? (
          <>
            <label>
              计划名称
              <Input
                maxLength={100}
                value={draft.name}
                placeholder="例如：每周项目回顾"
                onChange={(e) => update({ name: e.target.value })}
              />
            </label>
            <label>
              归属
              <Select
                aria-label="归属"
                disabled={!!original || !!owner}
                value={draft.owner ?? ''}
                options={[
                  { value: '', label: '全局' },
                  ...index.owners.map((id) => ({ value: id, label: botLabel(id) })),
                ]}
                onChange={(v) => update({ owner: v || null })}
              />
            </label>
            <label>
              要做的事
              <Input.TextArea
                rows={3}
                maxLength={3000}
                value={draft.instruction}
                onChange={(e) => update({ instruction: e.target.value })}
              />
            </label>
            <label>
              到时怎么做
              <Select
                aria-label="到时怎么做"
                value={draft.mode}
                options={options({ due: draft.owner ? '仅提醒' : '到期记录', read: '只读执行' })}
                onChange={(mode) => update({ mode, source: draft.source ?? 'tasks' })}
              />
            </label>
            {draft.mode === 'read' && (
              <>
                <label>
                  工作空间
                  <Select
                    aria-label="工作空间"
                    placeholder="选择一个工作空间"
                    value={draft.scope}
                    options={options(index.workspaces)}
                    onChange={(scope) => update({ scope })}
                  />
                </label>
                <label>
                  只读资料
                  <Select
                    aria-label="只读资料"
                    value={draft.source ?? 'tasks'}
                    options={options({ tasks, audit })}
                    onChange={(source) => update({ source })}
                  />
                </label>
                <label>
                  账号与模型
                  <Select
                    aria-label="账号与模型"
                    placeholder="选择无工具模型"
                    value={
                      models.find((m) => m.model === draft.model?.model && m.identity === draft.model.identity)?.model
                    }
                    options={models.map((m) => ({ value: m.model, label: m.label }))}
                    onChange={(key) =>
                      update({ model: models.find((m) => m.model === key), source: draft.source ?? 'tasks' })
                    }
                  />
                </label>
                {modelIssue && <Alert type="warning" message={modelIssue} />}
                <small>仅把所选摘要和工作要求发给指定模型，不能运行命令、写入或发布。</small>
                {draft.owner && (
                  <label>
                    主聊汇报
                    <Select
                      aria-label="主聊汇报"
                      value={draft.notify === 'findings' ? 'findings' : 'always'}
                      options={options({ always: '每次汇报', findings: '仅有发现或失败时' })}
                      onChange={(notify) => update({ notify })}
                    />
                  </label>
                )}
              </>
            )}
            <label>
              频率
              <Select
                aria-label="频率"
                value={schedule.kind}
                options={options(frequencies)}
                onChange={(kind) =>
                  time({
                    kind,
                    time: schedule.time ?? '09:00',
                    minutes: schedule.minutes ?? 60,
                    day: schedule.day ?? 1,
                  })
                }
              />
            </label>
            {schedule.kind === 'weekly' && (
              <label>
                星期
                <Select
                  aria-label="星期"
                  value={schedule.day}
                  options={Array.from(days, (d, i) => ({ value: i, label: `周${d}` }))}
                  onChange={(day) => time({ day })}
                />
              </label>
            )}
            {schedule.kind === 'once' ? (
              <label>
                执行时间
                <input
                  type="datetime-local"
                  value={localValue(schedule.at)}
                  onChange={(e) => time({ at: Date.parse(e.target.value) })}
                />
              </label>
            ) : schedule.kind === 'interval' ? (
              <label>
                间隔（分钟）
                <input
                  type="number"
                  min="1"
                  max="525600"
                  value={schedule.minutes || ''}
                  onChange={(e) => time({ minutes: Number(e.target.value) })}
                />
              </label>
            ) : (
              <label>
                执行时间
                <input type="time" value={schedule.time} onChange={(e) => time({ time: e.target.value })} />
              </label>
            )}
            <div className="plan-summary">
              {draft.zone} ·{' '}
              {preview.error ||
                (preview.next
                  ? `${draft.status === 'paused' ? '保持暂停，若现在启用' : '下次执行'} ${when(preview.next, draft.zone)}`
                  : '正在计算…')}
              <br />
              仅在本机后台运行时执行。休眠或退出可能错过，过期不补跑。
            </div>
          </>
        ) : (
          <>
            <h3>{draft.name}</h3>
            <div>
              {draft.owner ? botLabel(draft.owner) : '全局'} · {statuses[draft.status]} · {rule(schedule)}
            </div>
            <div className="plan-summary">
              下次执行　{when(draft.next, draft.zone)} · {draft.zone}
            </div>
            <div className="plan-text">{draft.instruction}</div>
            <small>
              {draft.mode === 'read'
                ? `只读执行 · ${index.workspaces[draft.scope!] ?? '空间不可用'} · ${draft.source === 'audit' ? audit : tasks} · ${draft.model?.model} · 无写入权限`
                : draft.owner
                  ? '仅提醒，不调用模型'
                  : '到期记录，不调用模型'}
              {draft.owner && (draft.notify === 'findings' ? ' · 仅有发现或失败时汇报' : ' · 每次在主聊汇报')}
            </small>
            {mutable && <small>手动执行不改下次时间。暂停不停止在途工作，恢复不补跑。</small>}
          </>
        )}

        {!edit && (
          <>
            <h4>最近运行</h4>
            {!runs
              ? '读取中…'
              : runs.length === 0
                ? '尚未运行'
                : runs.map((r) => (
                    <article className="plan-run" key={r.id}>
                      <strong data-result={r.state}>{label(r)}</strong> · {r.manual ? '手动执行' : '自动调度'}
                      {r.delivery === 'sent'
                        ? ' · 已发送到主聊'
                        : r.delivery === 'failed'
                          ? ' · 主聊发送失败'
                          : r.delivery === 'pending'
                            ? ' · 待汇报'
                            : ''}
                      <small>
                        预定 {when(r.due, r.plan.zone)}　实际 {r.actual ? when(r.actual, r.plan.zone) : '未执行'}
                      </small>
                      <div className="plan-text">{r.summary}</div>
                      <details>
                        <summary>运行时的要求</summary>
                        {r.plan.name} · {rule(r.plan.schedule)} · {r.plan.instruction}
                      </details>
                    </article>
                  ))}
          </>
        )}
      </div>
    </ModalShell>
  );
}
