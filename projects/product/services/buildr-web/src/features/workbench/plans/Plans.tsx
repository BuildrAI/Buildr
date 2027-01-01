import { useEffect, useState } from 'react';
import { Alert, Button, Input, Select } from 'antd';
import {
  BellOutlined,
  CalendarOutlined,
  ClockCircleOutlined,
  FileSearchOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { problem } from '../assistant/api';
import { botLabel } from '../assistant/BotPicker';
import { PlanDrawer, type OpenPlan } from './PlanDrawer';
import { label, post, read, rule, statuses, url, when, type Index, type Plan } from './plan-api';
import './plans.css';

const lastIndexByPath = new Map<string, Index>();
function fallbackIndex(): Index {
  return { zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', owners: [], workspaces: {}, plans: [] };
}

export function usePlans(owner?: string, active = true) {
  const path = url(owner);
  const [index, show] = useState<Index | undefined>(() => lastIndexByPath.get(path));
  const [drawer, open] = useState<OpenPlan>();
  const [error, fail] = useState('');
  const [revision, bump] = useState(0);
  const [busy, working] = useState(false);
  const refresh = () => bump((n) => n + 1);
  const [status, filter] = useState<Plan['status']>('enabled');
  const [selected, select] = useState('all');
  const [query, search] = useState('');
  useEffect(() => {
    if (!active && !drawer) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const data = await read<Index>(path, controller.signal);
        if (!controller.signal.aborted) {
          lastIndexByPath.set(path, data);
          show(data);
          fail('');
        }
      } catch (e) {
        if (!controller.signal.aborted) fail(problem(e));
      }
      if (!controller.signal.aborted) timer = setTimeout(load, document.hidden ? 30000 : 5000);
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [active, revision, path, !!drawer]);
  async function toggle(plan: Plan) {
    working(true);
    try {
      await post(path, { action: plan.status === 'paused' ? 'resume' : 'pause', id: plan.id, version: plan.version });
      refresh();
    } catch (e) {
      fail(problem(e));
    } finally {
      working(false);
    }
  }
  function row(plan: Plan, card = false) {
    return (
      <div className={'plan-row' + (card ? ' plan-card' : '')} key={plan.id}>
        <button type="button" className="plan-main" onClick={() => open({ plan, edit: false })}>
          <span className={'plan-icon ' + plan.mode} data-status={plan.status}>
            {plan.mode === 'read' ? <FileSearchOutlined /> : <BellOutlined />}
          </span>
          <span>
            <strong>{plan.name}</strong>
            <small>
              {plan.next ? `下次 ${when(plan.next, plan.zone)}` : statuses[plan.status]} · {rule(plan.schedule)}
            </small>
            <small data-result={plan.last?.state}>
              上次：{label(plan.last)}
              {plan.last?.delivery === 'failed' ? ' · 汇报失败' : ''}
            </small>
          </span>
        </button>
        {!owner && <span className="plan-owner">{plan.owner ? botLabel(plan.owner) : '全局'}</span>}
        {card && (
          <Button size="small" type="link" onClick={() => open({ plan, edit: false })}>
            查看计划
          </Button>
        )}
        {plan.status !== 'ended' && (
          <div className="plan-actions">
            {card && (
              <Button size="small" type="text" onClick={() => open({ plan, edit: true })}>
                编辑
              </Button>
            )}
            <Button size="small" type="text" disabled={busy} onClick={() => toggle(plan)}>
              {plan.status === 'paused' ? '恢复' : '暂停'}
            </Button>
          </div>
        )}
      </div>
    );
  }
  function cards(ids: string[]) {
    return ids.map((id) => {
      const plan = index?.plans.find((item) => item.id === id);
      return plan ? (
        row(plan, true)
      ) : (
        <Button key={id} type="link" onClick={refresh}>
          {error || (index ? '刷新计划' : '读取计划…')}
        </Button>
      );
    });
  }
  const term = query.trim().toLowerCase();
  const rows = index?.plans
    .filter((p) => selected === 'all' || (p.owner ?? 'global') === selected)
    .filter((p) => {
      if (!term) return true;
      return [p.name, p.instruction, p.owner ? botLabel(p.owner) : '全局', rule(p.schedule)]
        .some((field) => field?.toLowerCase().includes(term));
    });
  const visible = rows?.filter((p) => p.status === status);
  const filters = (
    <div className="plans-status" role="group" aria-label="计划状态">
      {Object.entries(statuses).map(([key, title]) => (
        <button key={key} type="button" aria-pressed={key === status} onClick={() => filter(key as Plan['status'])}>
          {title} <small>{rows?.filter((p) => p.status === key).length}</small>
        </button>
      ))}
    </div>
  );
  const list = (
    <div className="plans-list">
      <div className="plans-toolbar">
        {owner ? filters : <h2><CalendarOutlined /> 计划</h2>}
        <div className="plans-controls">
          <Button type="text" aria-label="刷新计划" title="刷新计划" icon={<ReloadOutlined />} onClick={refresh} />
          <Button
            type="primary"
            aria-label="新建计划"
            title="新建计划"
            icon={<PlusOutlined />}
            onClick={() => open({ edit: true })}
          >
            <span className="plans-create-label">新建计划</span>
          </Button>
        </div>
      </div>
      {!owner && (
        <div className="plans-filter">
          {filters}
          <div className="plans-filter-end">
            <Select
              aria-label="按归属筛选"
              value={selected}
              onChange={select}
              options={[
                { value: 'all', label: '全部归属' },
                { value: 'global', label: '全局' },
                ...(index?.owners ?? []).map((id) => ({ value: id, label: botLabel(id) })),
              ]}
            />
            <Input
              allowClear
              prefix={<SearchOutlined />}
              aria-label="搜索计划"
              placeholder="搜索名称或内容"
              value={query}
              onChange={(event) => search(event.target.value)}
            />
          </div>
        </div>
      )}
      {error && <Alert type="error" message={error} />}
      <div className="plans-scroll" key={`${selected}:${status}:${term}`}>
        {visible?.length ? (
          visible.map((plan, i) => {
            const date = when(plan.next, plan.zone).split(' ')[0],
              prev = visible[i - 1];
            return (
              <div key={plan.id}>
                {!owner && plan.next && (!prev || date !== when(prev.next, prev.zone).split(' ')[0]) && <h4>{date}</h4>}
                {row(plan)}
              </div>
            );
          })
        ) : (
          <div className="plans-empty">
            <ClockCircleOutlined />
            <strong>
              {!index
                ? '正在读取计划…'
                : !index.plans.length
                  ? '还没有计划'
                  : term
                    ? '没有匹配的计划'
                    : `没有${statuses[status]}的计划`}
            </strong>
            {index && !index.plans.length && (
              <span>
                {owner ? '在主聊安排提醒，或新建一个只读检查。' : '无需创建助手，也可以安排到期事项或只读检查。'}
              </span>
            )}
            {index && !!index.plans.length && (term || selected !== 'all') && (
              <Button type="link" onClick={() => { search(''); select('all'); }}>
                {term && selected === 'all' ? '清除搜索' : '清除筛选'}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
  return {
    list,
    cards,
    drawer: drawer && (
      <PlanDrawer
        owner={owner}
        initial={drawer}
        index={index ?? fallbackIndex()}
        close={() => open(undefined)}
        changed={(plan) => {
          if (drawer.edit) {
            filter(plan.status);
            if (selected !== 'all') select(plan.owner ?? 'global');
          }
          refresh();
        }}
      />
    ),
  };
}
export function PlansPage() {
  const plans = usePlans();
  return (
    <section className="plans-page" aria-label="计划">
      {plans.list}
      {plans.drawer}
    </section>
  );
}
